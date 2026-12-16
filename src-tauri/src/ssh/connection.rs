use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::Arc;

use russh::keys::PublicKey;
use russh::{ChannelMsg};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;
use thiserror::Error;

use std::time::Duration;

/// 镜像 save/load 空闲超时（秒）：连续该秒数无任何通道消息（含数据）即判定卡死。
/// 每次收到消息会自动重置计时，故慢速跨公网持续传输不会误杀，传完即结束。
/// 60s 远大于 docker save/load 正常层间停顿，避免误杀。
const IDLE_TIMEOUT_SECS: u64 = 60;
/// 空闲超时的 Duration 形式。
const IDLE_TIMEOUT: Duration = Duration::from_secs(IDLE_TIMEOUT_SECS);
/// 外层绝对上限兜底（秒）：固定 6h，防极端异常或资源泄漏导致永久挂起。
const TRANSFER_ABSOLUTE_TIMEOUT_SECS: u64 = 6 * 3600;
/// 并发 Agent/X11 桥接任务数量上限：超过后拒绝新通道，防止异常场景下 tokio::spawn 任务无限累积。
const MAX_BRIDGE_TASKS: usize = 64;
/// 当前活跃的 Agent/X11 桥接任务计数（spawn +1 / 结束 -1）。
static ACTIVE_BRIDGE_TASKS: AtomicUsize = AtomicUsize::new(0);

use super::agent::{AgentConnection, AgentSigner};
use super::keys::{load_key_pair, load_key_pair_from_content};

/// 校验并规范化本地私钥文件路径，防止路径遍历与注入攻击。
///
/// 安全检查：
/// 1. 拒绝 null 字节与控制字符（防止底层 C 函数截断/解析异常）
/// 2. 拒绝命令替换模式（`$(`、反引号）与 shell 元字符（`;|&` 等），防止路径被误用于日志/命令拼接
/// 3. 调用 `canonicalize` 解析 `..`、符号链接，得到真实绝对路径
/// 4. 确认目标为普通文件（拒绝指向设备文件/目录等异常类型）
///
/// 返回规范化后的安全路径；错误信息中不含原始路径，避免泄露（P1-5）。
fn validate_and_canonicalize_key_path(raw_path: &str) -> Result<PathBuf, SshError> {
    if raw_path.is_empty() {
        return Err(SshError::AuthFailed("Private key path is empty".into()));
    }

    // 1. null 字节 / 控制字符
    if raw_path.contains('\0') {
        return Err(SshError::AuthFailed("Invalid private key path: contains null byte".into()));
    }
    if raw_path.chars().any(|c| c.is_control() && c != '\t') {
        return Err(SshError::AuthFailed("Invalid private key path: contains control characters".into()));
    }

    // 2. 命令替换 / shell 元字符（defense-in-depth，防止路径进入日志或命令拼接时被利用）
    if raw_path.contains("$(") || raw_path.contains('`') {
        return Err(SshError::AuthFailed("Invalid private key path: contains command substitution pattern".into()));
    }
    for &bad in &[';', '|', '&', '\n', '\r'] {
        if raw_path.contains(bad) {
            return Err(SshError::AuthFailed("Invalid private key path: contains shell metacharacter".into()));
        }
    }

    // 3. 规范化：解析 `..`、符号链接，防止路径遍历到敏感系统文件
    let canonical = std::fs::canonicalize(raw_path).map_err(|_| {
        SshError::AuthFailed("Private key file not found or path cannot be resolved".into())
    })?;

    // 4. 确认为普通文件（防止指向 /dev/*、命名管道等异常文件类型）
    let metadata = std::fs::metadata(&canonical).map_err(|_| {
        SshError::AuthFailed("Cannot read private key file metadata".into())
    })?;
    if !metadata.is_file() {
        return Err(SshError::AuthFailed("Private key path does not point to a regular file".into()));
    }

    Ok(canonical)
}

#[derive(Debug, Error)]
pub enum SshError {
    #[error("SSH connection failed: {0}")]
    ConnectionFailed(String),
    #[error("SSH authentication failed: {0}")]
    AuthFailed(String),
    #[error("Not connected to server: {0}")]
    NotConnected(String),
    #[error("Connection lost to server: {0}")]
    ConnectionLost(String),
    #[error("Command timed out after {0}s")]
    CommandTimeout(u64),
    #[error("Command execution failed: {0}")]
    ExecutionFailed(String),
    #[error("Channel open failure: {0}")]
    ChannelOpenFailed(String),
    #[error("SFTP session failed: {0}")]
    SftpFailed(String),
    #[error("Shell creation failed: {0}")]
    ShellFailed(String),
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("SSH error: {0}")]
    Ssh(#[from] russh::Error),
    #[error("Host key verification failed: {0}")]
    HostKeyVerificationFailed(String),
    /// 用户主动取消（镜像导出/导入等长时间传输）
    #[error("Command cancelled: {0}")]
    CommandCancelled(String),
    /// russh::SendError 转换：Signer trait 要求 Error: From<SendError>
    #[error("SSH send error")]
    Send(#[from] russh::SendError),
}

pub type SshResult<T> = Result<T, SshError>;

#[derive(Debug, Clone)]
pub struct CommandOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
}

/// Bound memory used while collecting output from one-shot remote commands.
/// Commands such as `journalctl` or a noisy diagnostic must not be able to
/// grow a desktop process indefinitely.
const MAX_COMMAND_OUTPUT_BYTES: usize = 8 * 1024 * 1024;

fn append_limited_output(buffer: &mut Vec<u8>, data: &[u8], truncated: &mut bool) {
    if buffer.len() >= MAX_COMMAND_OUTPUT_BYTES {
        *truncated = true;
        return;
    }
    let remaining = MAX_COMMAND_OUTPUT_BYTES - buffer.len();
    let take = remaining.min(data.len());
    buffer.extend_from_slice(&data[..take]);
    if take < data.len() {
        *truncated = true;
    }
}

fn format_output(buffer: Vec<u8>, truncated: bool) -> String {
    let mut output = String::from_utf8_lossy(&buffer).into_owned();
    if truncated {
        output.push_str("\n[output truncated at 8 MiB]");
    }
    output
}

/// Validate the certificate properties that are independent of the server's
/// CA trust configuration. The server still performs the authoritative CA
/// signature and policy checks during SSH authentication.
fn validate_user_certificate_properties(
    is_user_certificate: bool,
    valid_after: u64,
    valid_before: u64,
    principals: &[String],
    username: &str,
) -> Result<(), SshError> {
    if !is_user_certificate {
        return Err(SshError::AuthFailed(
            "OpenSSH 证书类型不是用户证书，不能用于用户登录".into(),
        ));
    }

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| SshError::AuthFailed("无法读取本机系统时间，不能验证证书有效期".into()))?
        .as_secs();
    if now < valid_after || now >= valid_before {
        return Err(SshError::AuthFailed(format!(
            "OpenSSH 证书已不在有效期内（当前时间不在 {} - {} 范围内）",
            valid_after,
            valid_before
        )));
    }

    if !principals.is_empty() && !principals.iter().any(|principal| principal == username) {
        return Err(SshError::AuthFailed(format!(
            "OpenSSH 证书不允许用户 {} 登录（principal 不匹配）",
            username
        )));
    }
    Ok(())
}

/// Authentication method
///
/// 多方式 SSH 认证能力实现：
/// - `Password`: 密码认证
/// - `PrivateKey`: 私钥文件认证（支持 OpenSSH/PEM/PPK 格式）
/// - `SshAgent`: SSH Agent 认证（Unix ssh-agent / Windows Pageant）
/// - `Certificate`: OpenSSH 证书认证（私钥 + CA 签名的证书）
#[derive(Clone)]
pub enum AuthMethod {
    Password { password: String },
    PrivateKey { private_key_path: String, private_key_passphrase: Option<String> },
    /// SSH Agent 认证：使用系统 agent（Pageant/ssh-agent）中已加载的密钥
    ///
    /// `identity` 为 None 时使用 agent 返回的第一个身份（适合单密钥场景）；
    /// 指定具体公钥时用于多密钥场景选择特定身份。
    SshAgent { identity: Option<PublicKey> },
    /// OpenSSH 证书认证：私钥 + 证书（CA 签名）
    ///
    /// `private_key_path` 是与证书配对的私钥文件路径
    /// `certificate_path` 是 OpenSSH 证书文件路径（`-cert.pub`）
    Certificate {
        private_key_path: String,
        certificate_path: String,
        private_key_passphrase: Option<String>,
    },
    /// content-based 私钥认证（阶段 3）：私钥内容直接来自 `ssh_keys` 表解密结果，
    /// 不依赖文件路径。源文件被删除后仍可连接。
    PrivateKeyContent {
        private_key_content: String,
        private_key_passphrase: Option<String>,
    },
    /// content-based 证书认证（阶段 3）：私钥与证书内容均来自 `ssh_keys` 表。
    CertificateContent {
        private_key_content: String,
        certificate_content: String,
        private_key_passphrase: Option<String>,
    },
    /// 键盘交互式认证（RFC 4256：2FA / OTP / PAM Challenge-Response）。
    KeyboardInteractive,
    /// PKCS#11 智能卡 / 硬件令牌认证（YubiKey、OpenSC、UKey）。
    Pkcs11 {
        library_path: String,
        pin: Option<String>,
        key_label: Option<String>,
    },
    /// Kerberos / GSSAPI（RFC 4462 `gssapi-with-mic`）企业单点登录。
    Gssapi {
        target_spn: Option<String>,
        delegate_credentials: bool,
        principal: Option<String>,
        password: Option<String>,
    },
}

/// 建立 SSH 传输与认证时的附加连接选项。
#[derive(Debug, Clone, Copy, Default)]
pub struct ConnectOptions {
    pub forward_agent: bool,
    pub x11_forwarding: bool,
    pub auth_generation: u64,
}

/// russh client handler that verifies server host keys against SQLite database.
///
/// 字段说明：
/// - `host` / `port`：用于 known_hosts 校验
/// - `server_id`：用于 Remote 端口转发、Agent 转发及 X11 转发通道日志与路由
#[derive(Clone)]
struct ClientHandler {
    host: String,
    port: u16,
    server_id: String,
    forward_agent: bool,
    x11_forwarding: bool,
    banner: Arc<std::sync::Mutex<Option<String>>>,
}

// russh 0.64 的 Handler trait 用 RPITIT（方法返回 `impl Future`），
// 实现时直接用 native `async fn`，无需 `#[async_trait]`。
impl russh::client::Handler for ClientHandler {
    type Error = SshError;

    /// 接收服务端在认证阶段发送的欢迎词（SSH_MSG_USERAUTH_BANNER，RFC 4252 Section 5.4）
    async fn auth_banner(
        &mut self,
        banner: &str,
        _session: &mut russh::client::Session,
    ) -> Result<(), Self::Error> {
        if let Ok(mut b) = self.banner.lock() {
            match b.as_mut() {
                Some(existing) => existing.push_str(banner),
                None => *b = Some(banner.to_string()),
            }
        }
        Ok(())
    }

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        use russh::keys::PublicKeyBase64;

        // 0.64 的 check_server_key 接收 PublicKeyOrCertificate，
        // 提取内层 ssh_key::PublicKey 用于 known_hosts 校验
        let pk = server_public_key.public_key();
        let key_type = pk.algorithm().to_string();
        let key_value = pk.public_key_base64();

        match crate::db::check_known_host(&self.host, self.port as i32, &key_type, &key_value) {
            Ok(crate::db::KnownHostVerifyResult::Match) => Ok(true),
            Ok(crate::db::KnownHostVerifyResult::Mismatch) => {
                Err(SshError::HostKeyVerificationFailed(format!(
                    "Host key for {}:{} has changed or uses a new key type — possible man-in-the-middle attack. \
                     If this is expected (e.g. server key rotation), call 'ssh_reset_known_host' to clear the old fingerprint and retry.",
                    self.host, self.port
                )))
            }
            Ok(crate::db::KnownHostVerifyResult::NotFound) => {
                // Trust on first use (TOFU) - Save to SQLite
                crate::db::save_known_host(&self.host, self.port as i32, &key_type, &key_value)
                    .map_err(|e| SshError::HostKeyVerificationFailed(format!("Failed to record host key in DB: {}", e)))?;
                Ok(true)
            }
            Err(e) => {
                Err(SshError::HostKeyVerificationFailed(format!("Database error during host key check: {}", e)))
            }
        }
    }

    /// 服务器推送了一条 Remote 端口转发的入站连接。
    /// 转发给 port_forward 模块的分发器，由它路由到对应的消费任务。
    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<russh::client::Msg>,
        connected_address: &str,
        connected_port: u32,
        originator_address: &str,
        originator_port: u32,
        reply: russh::client::ChannelOpenHandle,
        _session: &mut russh::client::Session,
    ) -> Result<(), Self::Error> {
        // 0.64 需要显式 accept 转发 channel，否则会被自动拒绝
        reply.accept().await;
        let dispatched = crate::ssh::port_forward::dispatch_forwarded_channel(
            &self.server_id,
            connected_address,
            connected_port,
            channel,
        )
        .await;
        if !dispatched {
            eprintln!(
                "[SSH] 未找到转发消费任务：server={}, bind={}:{}, originator={}:{}",
                self.server_id, connected_address, connected_port,
                originator_address, originator_port
            );
        }
        Ok(())
    }

    /// 服务端请求打开 `auth-agent@openssh.com` Agent 转发通道。
    async fn server_channel_open_agent_forward(
        &mut self,
        channel: russh::Channel<russh::client::Msg>,
        reply: russh::client::ChannelOpenHandle,
        _session: &mut russh::client::Session,
    ) -> Result<(), Self::Error> {
        if !crate::ssh::agent_forward::should_accept_agent_forward_channel(self.forward_agent) {
            tracing::warn!(
                "[AgentForward] 拒绝未启用 Agent Forwarding 的连接打开 auth-agent 通道: server={}",
                self.server_id
            );
            reply
                .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        }
        // 限制并发桥接任务数量，超限直接拒绝通道，防止 tokio::spawn 任务无限累积
        if ACTIVE_BRIDGE_TASKS.fetch_add(1, Ordering::SeqCst) >= MAX_BRIDGE_TASKS {
            ACTIVE_BRIDGE_TASKS.fetch_sub(1, Ordering::SeqCst);
            reply
                .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        }
        reply.accept().await;
        let server_id = self.server_id.clone();
        tokio::spawn(async move {
            crate::ssh::agent_forward::bridge_agent_channel(channel, &server_id).await;
            ACTIVE_BRIDGE_TASKS.fetch_sub(1, Ordering::SeqCst);
        });
        Ok(())
    }

    /// 服务端请求打开 X11 图形转发通道。
    async fn server_channel_open_x11(
        &mut self,
        channel: russh::Channel<russh::client::Msg>,
        originator_address: &str,
        originator_port: u32,
        reply: russh::client::ChannelOpenHandle,
        _session: &mut russh::client::Session,
    ) -> Result<(), Self::Error> {
        if !crate::ssh::x11_forward::should_accept_x11_channel(self.x11_forwarding) {
            tracing::warn!(
                "[X11Forward] 拒绝未启用 X11 Forwarding 的连接打开 x11 通道: server={}",
                self.server_id
            );
            reply
                .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        }
        // 限制并发桥接任务数量，超限直接拒绝通道，防止 tokio::spawn 任务无限累积
        if ACTIVE_BRIDGE_TASKS.fetch_add(1, Ordering::SeqCst) >= MAX_BRIDGE_TASKS {
            ACTIVE_BRIDGE_TASKS.fetch_sub(1, Ordering::SeqCst);
            reply
                .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        }
        reply.accept().await;
        let server_id = self.server_id.clone();
        let orig_addr = originator_address.to_string();
        tokio::spawn(async move {
            let result = crate::ssh::x11_forward::bridge_x11_channel(
                channel,
                &server_id,
                &orig_addr,
                originator_port,
            )
            .await;
            ACTIVE_BRIDGE_TASKS.fetch_sub(1, Ordering::SeqCst);
            if let Err(err) = result {
                tracing::warn!(
                    "[X11Forward] X11 转发通道失败 ({} <- {}:{}): {} (提示：Windows 请确认已启动 VcXsrv/Xming，macOS 请确认已启动 XQuartz，Linux 请确认 $DISPLAY 可达)",
                    server_id,
                    orig_addr,
                    originator_port,
                    err
                );
            }
        });
        Ok(())
    }
}

// ============================================================================
// Transport：底层 TCP + SSH 握手 + 认证
// ============================================================================
//
// 将原 `SshConnection` 拆分为多个职责清晰的子模块，避免单对象过胖。
// `SshTransport` 仅负责建立并持有底层 `russh::client::Handle`，
// 业务能力通过 `ExecManager` / `FileManager` 等结构基于 transport 提供。
//
// 旧 API（`SshConnection::execute` / `create_shell_channel` / `create_sftp_session`）
// 通过 `SshConnection`（一个组合 facade）继续保留，对外不破坏调用方代码。

/// 终端交互连接（shell / exec）的 SSH 接收窗口默认值：1MB。
///
/// 小窗口 → Ctrl+C 中断时通道内积压的在途数据少，后端能迅速读完丢弃、立即恢复 prompt。
/// 取 1MB（对齐 OpenSSH 默认窗口量级）：内网 RTT < 5ms 时 BDP 只有几百 KB，
/// 1MB 已足够覆盖「背压暂停期间」的预取，不会拖慢海量日志「刷到最新」的吞吐。
pub const TERMINAL_WINDOW_SIZE_DEFAULT_KB: u32 = 1 * 1024;

/// 终端窗口大小（KB）的运行时配置：用户可在设置面板调整（256KB ~ 16MB）。
///
/// `window_size` 是 SSH 连接级配置、建立后无法修改，因此修改后需**重连**才生效。
static TERMINAL_WINDOW_SIZE_KB: AtomicU32 = AtomicU32::new(TERMINAL_WINDOW_SIZE_DEFAULT_KB);

/// 读取当前终端窗口大小（字节），clamp 到 256KB~16MB。
pub fn terminal_window_size_bytes() -> u32 {
    TERMINAL_WINDOW_SIZE_KB
        .load(Ordering::Relaxed)
        .clamp(256, 16 * 1024)
        * 1024
}

/// 设置终端窗口大小（KB），clamp 到 256KB~16MB。
pub fn set_terminal_window_size_kb(kb: u32) {
    TERMINAL_WINDOW_SIZE_KB.store(kb.clamp(256, 16 * 1024), Ordering::Relaxed);
}

/// 文件传输（SFTP）专用连接的 SSH 接收窗口：64MB。
///
/// 大窗口 → rekey 期间 pending 上限（2×window = 128MB）足以覆盖高带宽 × 高 RTT 下
/// 「64 并发下载」的在途数据，避免传大文件（如 1GB）时 `Error::Pending` 断连。
/// SFTP 走独立 SSH 连接，因此不会把大窗口的「中断慢」代价带给终端。
pub const TRANSFER_WINDOW_SIZE: u32 = 64 * 1024 * 1024;

/// russh 0.64 公开配置：每个 SSH channel 可缓存的未处理消息数（上游默认 100）。
///
/// SFTP 流水线并发深度为 64（`max_concurrent_writes` / 下载在途读请求），取 256 留出
/// 4 倍余量，避免接收侧稍慢就把背压过早传导到 TCP 流、打断流水线。
/// 注意：它作用于各 channel 的数据队列，与 0.45 时代 patch 里扩容的
/// `handle_sender` / `inbound_channel_sender`（上游仍硬编码 `channel(10)`）不是同一处，
/// 因此只是部分补回当时的效果。
pub const CHANNEL_BUFFER_SIZE: usize = 256;

/// SSH 读侧预读缓冲（字节），仅用于文件传输连接。
///
/// russh 解密层读每个加密报文要两次 `read_exact`（包长头 + 负载），Windows IOCP 下
/// 相当于每报文两次 WSARecv / 完成通知；包一层 BufReader 后一次大块预读可服务
/// 多个报文的逻辑读，把系统调用次数压下来。
/// 设为 0 即编译期关闭；也可用环境变量 `QSHELL_SSH_READ_BUFFER=0` 在不重新编译时关闭，
/// 便于 A/B 对比与回滚验证。
pub const SSH_READ_BUFFER_SIZE: usize = 256 * 1024;

/// 是否对当前连接启用读侧预读聚合。
///
/// 只作用于 SFTP / 大文件传输（`TRANSFER_WINDOW_SIZE` 大窗口）连接；终端连接保持原样，
/// 避免改变交互式流量的 TCP 读取节奏。
fn ssh_read_buffer_enabled(window_size: u32) -> bool {
    SSH_READ_BUFFER_SIZE > 0
        && window_size == TRANSFER_WINDOW_SIZE
        && std::env::var("QSHELL_SSH_READ_BUFFER")
            .map(|v| v != "0")
            .unwrap_or(true)
}

/// 底层 SSH 传输层：持有 russh handle，提供 channel 申请。
///
/// `handle` 包在 `tokio::sync::Mutex` 中：russh 的 `tcpip_forward` 要求 `&mut self`，
/// 而连接通过 `Arc<SshConnection>` 共享，必须用内部可变性。
/// 锁的持有时间极短（仅 channel_open / tcpip_forward 等握手消息），不影响并发数据传输。
pub struct SshTransport {
    handle: tokio::sync::Mutex<russh::client::Handle<ClientHandler>>,
    server_id: String,
    host: String,
    port: u16,
    banner: Arc<std::sync::Mutex<Option<String>>>,
}

// ============================================================================
// 跳板机配置（ProxyJump）
// ============================================================================

/// 链式跳板机单跳已解析配置
#[derive(Clone)]
pub struct ResolvedJumpHop {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: AuthMethod,
    pub timeout_secs: u32,
}

/// 跳板机配置：目标主机如何通过跳板机到达
///
/// 跳板机自己的认证方式与普通 SSH 一致（密码/私钥/Agent/证书）。
pub struct JumpConfig<'a> {
    /// 跳板机 host
    pub host: &'a str,
    /// 跳板机端口
    pub port: u16,
    /// 跳板机用户名
    pub username: &'a str,
    /// 跳板机认证方式
    pub auth: &'a AuthMethod,
    /// 跳板机连接超时（秒）
    pub timeout_secs: u32,
}

/// SOCKS5 / HTTP 代理传输配置（用于 SSH 外连经代理建立 TCP 隧道）。
/// 与 `JumpConfig`（SSH 跳板机）互斥：代理只做 TCP 层隧道，不做 SSH 认证。
#[derive(Clone)]
pub struct ProxyTransportConfig {
    /// 代理类型：`socks5` | `http`
    pub proxy_type: String,
    /// 代理服务器地址
    pub host: String,
    /// 代理服务器端口
    pub port: u16,
    /// 代理认证用户名（可选）
    pub username: Option<String>,
    /// 代理认证密码（可选）
    pub password: Option<String>,
    /// 代理连接超时（秒）
    pub timeout_secs: u32,
}

/// AsyncRead + AsyncWrite 的合集 trait（russh connect_stream 接受满足这两个 trait 的类型）
/// 因为 Rust 不允许多个非 auto trait 组成 trait object，必须用 supertrait 包装
pub trait AsyncReadWrite: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send> AsyncReadWrite for T {}

pub struct ChainedJumpStream {
    stream: russh::ChannelStream<russh::client::Msg>,
    _jump_handles: Vec<russh::client::Handle<ClientHandler>>,
}

impl tokio::io::AsyncRead for ChainedJumpStream {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.stream).poll_read(cx, buf)
    }
}

impl tokio::io::AsyncWrite for ChainedJumpStream {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        std::pin::Pin::new(&mut self.stream).poll_write(cx, buf)
    }

    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.stream).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}
use std::pin::Pin;

/// 通过多级跳板机链路建立到 (target_host, target_port) 的 TCP 隧道
///
/// 实现步骤：
/// 建立 TCP 连接并在握手前配置高性能网络套接字参数（BDP 吞吐量优化）
///
/// 理论依据（RFC 1323 / RFC 7323）：
/// TCP 窗口缩放因子（Window Scale Factor）仅在初始三次握手（SYN / SYN-ACK）单次协商锁定。
/// 在 Windows Winsock 体系下，非阻塞套接字若未在 connect() 前显式设置 SO_RCVBUF，
/// 系统默认锁定为 64KB（Window Scale 极低甚至为 0），导致往返时延（RTT）为 14ms~16ms 时，
/// 最大吞吐量严格受限于带宽时延积：Throughput <= 64KB / 0.016s = 4.0 MB/s。
///
/// 解决方案：
/// 使用 tokio::net::TcpSocket 在未绑定/未连接状态下显式配置 SO_RCVBUF 与 SO_SNDBUF 为 4MB，
/// 并开启 TCP_NODELAY，使 SYN 握手阶段即可向服务端通告大窗口缩放因子（可支撑 250MB/s+ 吞吐）。
pub(crate) async fn connect_tcp_with_buffer_tuning(
    addr_str: &str,
    timeout_duration: Duration,
) -> Result<TcpStream, std::io::Error> {
    use std::net::SocketAddr;
    use tokio::net::TcpSocket;

    let addrs: Vec<SocketAddr> = tokio::net::lookup_host(addr_str).await?.collect();
    if addrs.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AddrNotAvailable,
            format!("Failed to resolve address: {}", addr_str),
        ));
    }

    let mut last_err = None;
    for addr in addrs {
        let socket = match addr {
            SocketAddr::V4(_) => match TcpSocket::new_v4() {
                Ok(s) => s,
                Err(e) => {
                    last_err = Some(e);
                    continue;
                }
            },
            SocketAddr::V6(_) => match TcpSocket::new_v6() {
                Ok(s) => s,
                Err(e) => {
                    last_err = Some(e);
                    continue;
                }
            },
        };

        // 核心：在 connect() 握手前注入 4MB 接收与发送缓冲区
        socket.set_recv_buffer_size(4 * 1024 * 1024).ok();
        socket.set_send_buffer_size(4 * 1024 * 1024).ok();
        socket.set_nodelay(true).ok();

        let actual_rcvbuf = socket.recv_buffer_size().unwrap_or(0);
        let actual_sndbuf = socket.send_buffer_size().unwrap_or(0);

        match tokio::time::timeout(timeout_duration, socket.connect(addr)).await {
            Ok(Ok(stream)) => {
                stream.set_nodelay(true).ok();
                tracing::info!(
                    "[TCP Tuned] Connected to {} (SO_RCVBUF: {} KB, SO_SNDBUF: {} KB)",
                    addr,
                    actual_rcvbuf / 1024,
                    actual_sndbuf / 1024
                );
                return Ok(stream);
            }
            Ok(Err(e)) => last_err = Some(e),
            Err(_) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    format!("TCP connect to {} timed out after {:?}", addr_str, timeout_duration),
                ));
            }
        }
    }

    Err(last_err.unwrap_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::ConnectionRefused,
            format!("Connection to {} refused", addr_str),
        )
    }))
}

/// 1. TCP 连接第一级跳板机，完成握手与认证；
/// 2. 依次在第 i 级跳板机通道内 direct_tcpip 打开第 i+1 级跳板机，在其上完成握手与认证；
/// 3. 在最后一级跳板机通道内 direct_tcpip 连接目标 (host, port)；
/// 4. 返回包装了全部中间 Handle 的 ChainedJumpStream，当外层断开时 RAII 自动逆序释放全部跳板连接。
pub async fn connect_via_chained_jump(
    _config: &russh::client::Config,
    server_id: &str,
    generation: u64,
    target_host: &str,
    target_port: u16,
    deadline: &std::time::Instant,
    hops: &[ResolvedJumpHop],
) -> SshResult<Pin<Box<dyn AsyncReadWrite + Send>>> {
    if hops.is_empty() {
        return Err(SshError::ConnectionFailed("跳板链不能为空".into()));
    }

    let mut jump_handles = Vec::with_capacity(hops.len());

    let jump_config = Arc::new(russh::client::Config {
        inactivity_timeout: None,
        keepalive_interval: Some(Duration::from_secs(15)),
        keepalive_max: 4,
        // 跳板机连接主要承载文件传输隧道，用大窗口避免 rekey pending 超限。
        window_size: TRANSFER_WINDOW_SIZE,
        maximum_packet_size: 65535,
        limits: russh::Limits {
            rekey_write_limit: usize::MAX,
            rekey_read_limit: usize::MAX,
            rekey_time_limit: Duration::from_secs(86400 * 365),
        },
        ..Default::default()
    });

    // 1. 第一跳：本地 TCP 直连到 hops[0]（带 4MB BDP 吞吐量优化）
    let hop0 = &hops[0];
    let hop0_addr = format!("{}:{}", hop0.host, hop0.port);
    let tcp_timeout = deadline.saturating_duration_since(std::time::Instant::now());
    let socket = connect_tcp_with_buffer_tuning(&hop0_addr, tcp_timeout)
        .await
        .map_err(|e| SshError::ConnectionFailed(format!("第 1 级跳板机 TCP 连接失败 ({}): {}", hop0_addr, e)))?;

    let handshake_timeout = deadline.saturating_duration_since(std::time::Instant::now());
    let mut handle_0 = timeout(
        handshake_timeout,
        russh::client::connect_stream(
            jump_config.clone(),
            socket,
            ClientHandler {
                host: hop0.host.clone(),
                port: hop0.port,
                server_id: server_id.to_string(),
                forward_agent: false,
                x11_forwarding: false,
                banner: Arc::new(std::sync::Mutex::new(None)),
            },
        ),
    )
    .await
    .map_err(|_| SshError::ConnectionFailed("第 1 级跳板机 SSH 握手超时".into()))?
    .map_err(|e| SshError::ConnectionFailed(format!("第 1 级跳板机 SSH 握手失败: {}", e)))?;

    let auth_timeout = deadline.saturating_duration_since(std::time::Instant::now()).max(Duration::from_secs(5));
    SshTransport::authenticate(&mut handle_0, server_id, &hop0.host, generation, &hop0.username, &hop0.auth, auth_timeout).await?;
    jump_handles.push(handle_0);

    // 2. 中间跳：在上一跳 channel 内 open_direct_tcpip 穿透并在其上握手
    for (i, hop) in hops.iter().enumerate().skip(1) {
        let channel_timeout = deadline.saturating_duration_since(std::time::Instant::now());
        let prev_handle = jump_handles
            .last_mut()
            .ok_or_else(|| SshError::ConnectionFailed("跳板机句柄列表为空".into()))?;
        let channel = timeout(
            channel_timeout,
            prev_handle.channel_open_direct_tcpip(
                hop.host.clone(),
                hop.port as u32,
                "127.0.0.1".to_string(),
                0,
            ),
        )
        .await
        .map_err(|_| SshError::ConnectionFailed(format!("第 {} 级跳板机通道开启超时 ({}:{})", i + 1, hop.host, hop.port)))?
        .map_err(|e| SshError::ConnectionFailed(format!("第 {} 级跳板机通道开启失败: {}", i + 1, e)))?;

        let stream = channel.into_stream();
        let handshake_timeout = deadline.saturating_duration_since(std::time::Instant::now());
        let mut handle_i = timeout(
            handshake_timeout,
            russh::client::connect_stream(
                jump_config.clone(),
                stream,
                ClientHandler {
                    host: hop.host.clone(),
                    port: hop.port,
                    server_id: server_id.to_string(),
                    forward_agent: false,
                    x11_forwarding: false,
                    banner: Arc::new(std::sync::Mutex::new(None)),
                },
            ),
        )
        .await
        .map_err(|_| SshError::ConnectionFailed(format!("第 {} 级跳板机 SSH 握手超时", i + 1)))?
        .map_err(|e| SshError::ConnectionFailed(format!("第 {} 级跳板机 SSH 握手失败: {}", i + 1, e)))?;

        let auth_timeout = deadline.saturating_duration_since(std::time::Instant::now()).max(Duration::from_secs(5));
        SshTransport::authenticate(&mut handle_i, server_id, &hop.host, generation, &hop.username, &hop.auth, auth_timeout).await?;
        jump_handles.push(handle_i);
    }

    // 3. 最后一跳：通过最后一个跳板机的 direct_tcpip 通道连接目标主机
    let last_handle = jump_handles
        .last_mut()
        .ok_or_else(|| SshError::ConnectionFailed("跳板机句柄列表为空".into()))?;
    let channel_timeout = deadline.saturating_duration_since(std::time::Instant::now());
    let target_channel = timeout(
        channel_timeout,
        last_handle.channel_open_direct_tcpip(
            target_host.to_string(),
            target_port as u32,
            "127.0.0.1".to_string(),
            0,
        ),
    )
    .await
    .map_err(|_| SshError::ConnectionFailed(format!("跳板机 → 目标主机 direct_tcpip 超时: {}:{}", target_host, target_port)))?
    .map_err(|e| SshError::ConnectionFailed(format!("跳板机 → 目标主机通道开启失败: {}", e)))?;

    let stream = target_channel.into_stream();

    Ok(Box::pin(ChainedJumpStream {
        stream,
        _jump_handles: jump_handles,
    }))
}

/// 通过单跳跳板机建立到 (target_host, target_port) 的 TCP 隧道（向下兼容 JumpConfig）
async fn connect_via_jump(
    config: &russh::client::Config,
    target_host: &str,
    target_port: u16,
    deadline: &std::time::Instant,
    jump: JumpConfig<'_>,
) -> SshResult<Pin<Box<dyn AsyncReadWrite + Send>>> {
    let hop = ResolvedJumpHop {
        host: jump.host.to_string(),
        port: jump.port,
        username: jump.username.to_string(),
        auth: jump.auth.clone(),
        timeout_secs: jump.timeout_secs,
    };
    connect_via_chained_jump(config, "", 0, target_host, target_port, deadline, &[hop]).await
}

/// 通过 SOCKS5 / HTTP 代理建立到 (target_host, target_port) 的 TCP 隧道
///
/// 实现步骤：
/// 1. TCP 连接到代理服务器
/// 2. 按代理协议完成握手（SOCKS5 CONNECT / HTTP CONNECT），建立到目标的隧道
/// 3. 返回该 TCP 流（已实现 AsyncRead + AsyncWrite），可喂给 russh 完成 SSH 握手
async fn connect_via_proxy(
    target_host: &str,
    target_port: u16,
    deadline: &std::time::Instant,
    proxy: &ProxyTransportConfig,
) -> SshResult<Pin<Box<dyn AsyncReadWrite + Send>>> {
    // 1. TCP 到代理服务器（带 4MB BDP 吞吐量优化）
    let proxy_addr = format!("{}:{}", proxy.host, proxy.port);
    let tcp_timeout = deadline.saturating_duration_since(std::time::Instant::now());
    let mut socket = connect_tcp_with_buffer_tuning(&proxy_addr, tcp_timeout)
        .await
        .map_err(|e| SshError::ConnectionFailed(format!("代理 TCP 连接失败 ({}): {}", proxy_addr, e)))?;

    // 2. 按代理类型完成握手
    let handshake_timeout = deadline.saturating_duration_since(std::time::Instant::now());
    let handshake_result = timeout(handshake_timeout, async {
        match proxy.proxy_type.as_str() {
            "socks5" => {
                socks5_connect(&mut socket, target_host, target_port, &proxy.username, &proxy.password).await
            }
            _ => {
                http_connect(&mut socket, target_host, target_port, &proxy.username, &proxy.password).await
            }
        }
    })
    .await;

    match handshake_result {
        Ok(Ok(())) => Ok(Box::pin(socket)),
        Ok(Err(e)) => Err(SshError::ConnectionFailed(format!("代理握手失败: {}", e))),
        Err(_) => Err(SshError::ConnectionFailed("代理握手超时".into())),
    }
}

/// SOCKS5 客户端握手（CONNECT 模式，支持无认证 / 用户名密码认证 RFC 1929）
async fn socks5_connect(
    tcp: &mut TcpStream,
    target_host: &str,
    target_port: u16,
    username: &Option<String>,
    password: &Option<String>,
) -> Result<(), String> {
    // 1. 方法协商
    let need_auth = username.as_ref().map(|u| !u.is_empty()).unwrap_or(false);
    let methods: Vec<u8> = if need_auth { vec![0x02, 0x00] } else { vec![0x00] };
    tcp.write_all(&[0x05, methods.len() as u8])
        .await.map_err(|e| format!("write greeting: {}", e))?;
    tcp.write_all(&methods).await.map_err(|e| format!("write methods: {}", e))?;
    let mut method_reply = [0u8; 2];
    tcp.read_exact(&mut method_reply).await.map_err(|e| format!("read method reply: {}", e))?;
    if method_reply[0] != 0x05 {
        return Err(format!("非法 SOCKS 版本: {}", method_reply[0]));
    }
    match method_reply[1] {
        0x00 => {}
        0x02 => {
            // 用户名/密码认证（RFC 1929）
            let user = username.clone().unwrap_or_default();
            let pass = password.clone().unwrap_or_default();
            if user.len() > 255 || pass.len() > 255 {
                return Err("SOCKS5 用户名/密码长度不能超过 255".to_string());
            }
            let mut auth_req = vec![0x01, user.len() as u8];
            auth_req.extend_from_slice(user.as_bytes());
            auth_req.push(pass.len() as u8);
            auth_req.extend_from_slice(pass.as_bytes());
            tcp.write_all(&auth_req).await.map_err(|e| format!("write auth: {}", e))?;
            let mut auth_reply = [0u8; 2];
            tcp.read_exact(&mut auth_reply).await.map_err(|e| format!("read auth reply: {}", e))?;
            if auth_reply[1] != 0x00 {
                return Err(format!("SOCKS5 认证失败 (status {})", auth_reply[1]));
            }
        }
        m => return Err(format!("代理拒绝支持的认证方法: {}", m)),
    }

    // 2. CONNECT 请求
    let mut req = vec![0x05, 0x01, 0x00];
    if let Ok(ip) = target_host.parse::<std::net::Ipv4Addr>() {
        req.push(0x01);
        req.extend_from_slice(&ip.octets());
    } else if let Ok(ip) = target_host.parse::<std::net::Ipv6Addr>() {
        req.push(0x04);
        req.extend_from_slice(&ip.octets());
    } else {
        let host_bytes = target_host.as_bytes();
        if host_bytes.len() > 255 {
            return Err("目标主机名过长".to_string());
        }
        req.push(0x03);
        req.push(host_bytes.len() as u8);
        req.extend_from_slice(host_bytes);
    }
    req.extend_from_slice(&target_port.to_be_bytes());
    tcp.write_all(&req).await.map_err(|e| format!("write CONNECT: {}", e))?;

    // 3. 读取响应
    let mut header = [0u8; 4];
    tcp.read_exact(&mut header).await.map_err(|e| format!("read reply header: {}", e))?;
    if header[0] != 0x05 {
        return Err(format!("非法 SOCKS 版本（响应）: {}", header[0]));
    }
    if header[1] != 0x00 {
        return Err(format!("SOCKS5 CONNECT 失败 (code {})", header[1]));
    }
    // 跳过 BND.ADDR / BND.PORT
    match header[3] {
        0x01 => {
            let mut b = [0u8; 4];
            tcp.read_exact(&mut b).await.map_err(|e| format!("read bnd v4: {}", e))?;
        }
        0x03 => {
            let mut l = [0u8; 1];
            tcp.read_exact(&mut l).await.map_err(|e| format!("read bnd len: {}", e))?;
            let mut b = vec![0u8; l[0] as usize];
            tcp.read_exact(&mut b).await.map_err(|e| format!("read bnd domain: {}", e))?;
        }
        0x04 => {
            let mut b = [0u8; 16];
            tcp.read_exact(&mut b).await.map_err(|e| format!("read bnd v6: {}", e))?;
        }
        _ => return Err(format!("非法 BND.ATYP: {}", header[3])),
    }
    let mut port_buf = [0u8; 2];
    tcp.read_exact(&mut port_buf).await.map_err(|e| format!("read bnd port: {}", e))?;

    Ok(())
}

/// HTTP CONNECT 代理握手（支持 Basic 认证）
async fn http_connect(
    tcp: &mut TcpStream,
    target_host: &str,
    target_port: u16,
    username: &Option<String>,
    password: &Option<String>,
) -> Result<(), String> {
    let target = format!("{}:{}", target_host, target_port);
    let mut request = format!("CONNECT {} HTTP/1.1\r\nHost: {}\r\n", target, target);
    if let (Some(user), Some(pass)) = (username, password) {
        if !user.is_empty() {
            use base64::engine::Engine;
            let cred = base64::engine::general_purpose::STANDARD
                .encode(format!("{}:{}", user, pass));
            request.push_str(&format!("Proxy-Authorization: Basic {}\r\n", cred));
        }
    }
    request.push_str("Proxy-Connection: keep-alive\r\n\r\n");
    tcp.write_all(request.as_bytes()).await.map_err(|e| format!("write CONNECT request: {}", e))?;

    // 读取响应头（逐字节直到 \r\n\r\n，避免吞掉隧道数据）
    let mut buf: Vec<u8> = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        let n = tcp.read(&mut byte).await.map_err(|e| format!("read response: {}", e))?;
        if n == 0 {
            return Err("HTTP 代理连接被关闭".to_string());
        }
        buf.push(byte[0]);
        if buf.len() >= 4 && &buf[buf.len() - 4..] == b"\r\n\r\n" {
            break;
        }
        if buf.len() > 65536 {
            return Err("HTTP 代理响应头过长".to_string());
        }
    }
    let head = String::from_utf8_lossy(&buf).to_string();
    let status_line = head.lines().next().unwrap_or("");
    if !status_line.contains(" 200 ") {
        return Err(format!("HTTP CONNECT 失败: {}", status_line));
    }
    Ok(())
}

impl SshTransport {
    /// 建立 TCP+SSH 握手并完成认证，返回传输层实例。
    ///
    /// `jump` 为 Some 时通过跳板机建立 TCP 隧道到达目标主机（ProxyJump / Jump Host）
    pub async fn connect(
        server_id: String,
        host: String,
        port: u16,
        username: &str,
        auth: &AuthMethod,
        connection_timeout: u32,
        jump: Option<JumpConfig<'_>>,
        proxy: Option<ProxyTransportConfig>,
        window_size: u32,
    ) -> SshResult<Self> {
        let chain = jump.map(|j| vec![ResolvedJumpHop {
            host: j.host.to_string(),
            port: j.port,
            username: j.username.to_string(),
            auth: j.auth.clone(),
            timeout_secs: j.timeout_secs,
        }]);
        Self::connect_routed(server_id, host, port, username, auth, connection_timeout, chain, proxy, window_size).await
    }

    /// 建立 TCP+SSH 握手并完成认证，返回传输层实例（支持多级链式跳板机或代理）。
    ///
    /// `window_size`：SSH 接收窗口大小。终端连接用 `TERMINAL_WINDOW_SIZE`（小窗口，
    /// Ctrl+C 中断时通道在途数据少、能快速丢弃）；SFTP 等文件传输连接用
    /// `TRANSFER_WINDOW_SIZE`（大窗口，避免高带宽 × 高 RTT 下 rekey pending 超限断连）。
    pub async fn connect_routed(
        server_id: String,
        host: String,
        port: u16,
        username: &str,
        auth: &AuthMethod,
        connection_timeout: u32,
        jump_chain: Option<Vec<ResolvedJumpHop>>,
        proxy: Option<ProxyTransportConfig>,
        window_size: u32,
    ) -> SshResult<Self> {
        Self::connect_routed_with_options(
            server_id,
            host,
            port,
            username,
            auth,
            connection_timeout,
            jump_chain,
            proxy,
            window_size,
            ConnectOptions::default(),
        )
        .await
    }

    pub async fn connect_routed_with_options(
        server_id: String,
        host: String,
        port: u16,
        username: &str,
        auth: &AuthMethod,
        connection_timeout: u32,
        jump_chain: Option<Vec<ResolvedJumpHop>>,
        proxy: Option<ProxyTransportConfig>,
        window_size: u32,
        options: ConnectOptions,
    ) -> SshResult<Self> {
        let start = std::time::Instant::now();
        tracing::info!("[SSH Perf] {} 开始连接 {}:{}{}",
            server_id, host, port,
            if jump_chain.is_some() { "（经链式跳板机）" } else if proxy.is_some() { "（经代理）" } else { "" });

        let deadline = std::time::Instant::now() + Duration::from_secs(connection_timeout as u64);

        // SSH config
        // rekey 相关配置（russh 0.64）：
        // 1. 禁用客户端主动 rekey（阈值设为最大值），由服务端在 1GiB 阈值自行发起 rekey。
        // 2. window_size 由调用方按用途指定（见 TERMINAL_WINDOW_SIZE / TRANSFER_WINDOW_SIZE）：
        //    终端用小窗口（中断时在途数据少、能快速丢弃）；文件传输用大窗口
        //    （rekey 期间 pending 上限 = 2×window，避免高带宽 × 高 RTT 下传大文件断连）。
        // 3. channel_buffer_size 放大每个 channel 的接收队列，避免 64 并发流水线被过早背压。
        let config = russh::client::Config {
            inactivity_timeout: None,
            keepalive_interval: Some(Duration::from_secs(15)),
            keepalive_max: 4,
            window_size,
            maximum_packet_size: 65535,
            channel_buffer_size: CHANNEL_BUFFER_SIZE,
            limits: russh::Limits {
                rekey_write_limit: usize::MAX,
                rekey_read_limit: usize::MAX,
                rekey_time_limit: Duration::from_secs(86400 * 365),
            },
            ..Default::default()
        };

        // ---------- 建立 TCP/Tunnel 传输层 ----------
        // 分三种路径：
        // A) 直连：直接 TCP 到 (host, port)
        // B) 经链式跳板机：通过逐级跳板握手并建立到目标的 direct_tcpip
        // C) 经 SOCKS5/HTTP 代理：与代理握手建立 TCP 隧道后，直接把流喂给 SSH 握手
        let (stream, tcp_elapsed) = if let Some(ref chain) = jump_chain {
            let t0 = std::time::Instant::now();
            let stream = connect_via_chained_jump(
                &config,
                &server_id,
                options.auth_generation,
                &host,
                port,
                &deadline,
                chain,
            )
            .await?;
            (stream, t0.elapsed())
        } else if let Some(ref p) = proxy {
            let t0 = std::time::Instant::now();
            let stream = connect_via_proxy(&host, port, &deadline, p).await?;
            (stream, t0.elapsed())
        } else {
            let addr = format!("{}:{}", host, port);
            let tcp_timeout = deadline.saturating_duration_since(std::time::Instant::now());
            let socket = connect_tcp_with_buffer_tuning(&addr, tcp_timeout)
                .await
                .map_err(|e| SshError::ConnectionFailed(format!("TCP connect to {} failed: {}", addr, e)))?;
            let elapsed = start.elapsed();
            tracing::info!("[SSH Perf] {} TCP connect: {:?} (累计 {:?})",
                server_id, elapsed, elapsed);
            // 用 AsyncRead+AsyncWrite 适配 russh 的 stream 参数
            (Box::pin(socket) as Pin<Box<dyn AsyncReadWrite + Send>>, elapsed)
        };
        let _ = tcp_elapsed;

        // 三条路径（直连 / 链式跳板 / 代理）已汇聚到同一个 stream，这里统一包装：
        // 仅文件传输连接启用读侧预读，终端连接完全不碰。
        let stream: Pin<Box<dyn AsyncReadWrite + Send>> = if ssh_read_buffer_enabled(window_size) {
            tracing::info!(
                "[SSH Perf] {} read-side buffering enabled ({} KB)",
                server_id,
                SSH_READ_BUFFER_SIZE / 1024
            );
            Box::pin(tokio::io::BufReader::with_capacity(SSH_READ_BUFFER_SIZE, stream))
                as Pin<Box<dyn AsyncReadWrite + Send>>
        } else {
            stream
        };

        // russh 内部完成 SSH 协议协商及握手
        let handshake_timeout = deadline.saturating_duration_since(std::time::Instant::now());
        let banner = Arc::new(std::sync::Mutex::new(None));
        let mut handle = timeout(handshake_timeout, russh::client::connect_stream(
            Arc::new(config),
            stream,
            ClientHandler {
                host: host.clone(),
                port,
                server_id: server_id.clone(),
                forward_agent: options.forward_agent,
                x11_forwarding: options.x11_forwarding,
                banner: banner.clone(),
            },
        ))
        .await
        .map_err(|_| SshError::ConnectionFailed(format!("SSH handshake timed out after {}s", connection_timeout)))?
        .map_err(|e| SshError::ConnectionFailed(format!("SSH connect to {}:{} failed: {}", host, port, e)))?;
        let handshake_elapsed = start.elapsed();
        tracing::info!("[SSH Perf] {} SSH handshake 完成: {:?}",
            server_id, handshake_elapsed);

        if options.auth_generation > 0 {
            crate::ssh::manager::emit_state_changed(&crate::ssh::state::ConnectionStateData {
                server_id: server_id.clone(),
                state: crate::ssh::state::ConnectionState::Authenticating,
                error: None,
                error_kind: None,
                generation: options.auth_generation,
            });
        }

        // Authenticate（非交互步骤使用剩余 deadline，交互式 OTP/MFA 每轮单独允许 90 秒等待用户）
        let auth_start = start.elapsed();
        let step_timeout = deadline
            .saturating_duration_since(std::time::Instant::now())
            .max(Duration::from_secs(5));
        Self::authenticate(
            &mut handle,
            &server_id,
            &host,
            options.auth_generation,
            username,
            auth,
            step_timeout,
        )
        .await?;
        let auth_elapsed = start.elapsed();
        tracing::info!("[SSH Perf] {} Auth: {:?} (累计 {:?})",
            server_id,
            auth_elapsed - auth_start,
            auth_elapsed);

        tracing::info!("[SSH Perf] {} Transport ready: 总耗时 {:?}", server_id, start.elapsed());
        Ok(Self { handle: tokio::sync::Mutex::new(handle), server_id, host, port, banner })
    }

    /// 根据服务端 `server-sig-algs` 扩展协商 RSA 签名算法。
    /// - 服务端支持 rsa-sha2-* 时返回 SHA-512/256（OpenSSH 8.8+ 必需）
    /// - 无扩展或只支持 ssh-rsa 时返回 None，保持对老设备（含网络设备）的兼容
    async fn negotiated_rsa_hash(
        handle: &russh::client::Handle<ClientHandler>,
    ) -> Option<russh::keys::HashAlg> {
        handle.best_supported_rsa_hash().await.ok().flatten().flatten()
    }

    fn should_continue_with_kbdint(
        result: &russh::client::AuthResult,
        allow_non_partial: bool,
    ) -> Option<bool> {
        match result {
            russh::client::AuthResult::Failure {
                remaining_methods,
                partial_success,
            } if remaining_methods.contains(&russh::MethodKind::KeyboardInteractive)
                && (*partial_success || allow_non_partial) =>
            {
                Some(*partial_success)
            }
            _ => None,
        }
    }

    fn is_plain_password_prompt(prompt: &str, echo: bool) -> bool {
        if echo {
            return false;
        }
        let lower = prompt.to_ascii_lowercase();
        lower.contains("password")
            && !lower.contains("one-time")
            && !lower.contains("otp")
            && !lower.contains("token")
            && !lower.contains("verification")
            && !lower.contains("code")
    }

    async fn authenticate_keyboard_interactive_loop(
        handle: &mut russh::client::Handle<ClientHandler>,
        server_id: &str,
        generation: u64,
        username: &str,
        step_timeout: Duration,
        fallback_password: Option<&str>,
        partial_success_seen: bool,
    ) -> SshResult<()> {
        use crate::ssh::auth_interaction::{
            sanitize_auth_text, AuthInteractionRegistry, AuthInteractionRequest, AuthPrompt,
            AUTH_INTERACTION_TIMEOUT_SECS, MAX_AUTH_ROUNDS,
        };
        use tauri::Emitter;

        let mut resp = timeout(
            step_timeout,
            handle.authenticate_keyboard_interactive_start(username, None::<String>),
        )
        .await
        .map_err(|_| SshError::AuthFailed("启动键盘交互式认证超时".into()))?
        .map_err(|e| SshError::AuthFailed(format!("Keyboard-interactive auth start failed: {}", e)))?;

        for round in 0..MAX_AUTH_ROUNDS {
            match resp {
                russh::client::KeyboardInteractiveAuthResponse::Success => return Ok(()),
                russh::client::KeyboardInteractiveAuthResponse::Failure { .. } => {
                    return Err(SshError::AuthFailed(
                        "键盘交互式认证（MFA/OTP）失败或被服务器拒绝".into(),
                    ));
                }
                russh::client::KeyboardInteractiveAuthResponse::InfoRequest {
                    name,
                    instructions,
                    prompts,
                } => {
                    let responses = if prompts.is_empty() {
                        Vec::new()
                    } else if !partial_success_seen
                        && round == 0
                        && prompts.len() == 1
                        && fallback_password.is_some_and(|pw| !pw.is_empty())
                        && Self::is_plain_password_prompt(&prompts[0].prompt, prompts[0].echo)
                    {
                        vec![fallback_password.unwrap_or_default().to_string()]
                    } else {
                        let app = crate::ssh::manager::app_handle().ok_or_else(|| {
                            SshError::AuthFailed(
                                "需要交互式认证（OTP/MFA），但应用界面句柄尚未就绪".into(),
                            )
                        })?;
                        if generation > 0 {
                            crate::ssh::manager::emit_state_changed(
                                &crate::ssh::state::ConnectionStateData {
                                    server_id: server_id.to_string(),
                                    state: crate::ssh::state::ConnectionState::Authenticating,
                                    error: None,
                                    error_kind: None,
                                    generation,
                                },
                            );
                        }
                        let (guard, rx) = AuthInteractionRegistry::global().register(server_id);
                        let req = AuthInteractionRequest {
                            request_id: guard.request_id().to_string(),
                            server_id: server_id.to_string(),
                            generation,
                            title: sanitize_auth_text(&name),
                            instructions: sanitize_auth_text(&instructions),
                            prompts: prompts
                                .iter()
                                .map(|p| AuthPrompt {
                                    prompt: sanitize_auth_text(&p.prompt),
                                    echo: p.echo,
                                })
                                .collect(),
                            timeout_secs: AUTH_INTERACTION_TIMEOUT_SECS,
                        };
                        let _ = app.emit("ssh:auth-interaction-required", &req);

                        let user_res = timeout(
                            Duration::from_secs(AUTH_INTERACTION_TIMEOUT_SECS),
                            rx,
                        )
                        .await;
                        guard.disarm();

                        match user_res {
                            Ok(Ok(Some(mut answers))) => {
                                answers.resize(prompts.len(), String::new());
                                answers
                            }
                            Ok(Ok(None)) => {
                                return Err(SshError::AuthFailed("用户已取消交互式认证".into()));
                            }
                            Ok(Err(_)) => {
                                return Err(SshError::AuthFailed("交互式认证通道已关闭".into()));
                            }
                            Err(_) => {
                                return Err(SshError::AuthFailed(format!(
                                    "交互式认证超时（{} 秒内未响应）",
                                    AUTH_INTERACTION_TIMEOUT_SECS
                                )));
                            }
                        }
                    };

                    resp = timeout(
                        step_timeout,
                        handle.authenticate_keyboard_interactive_respond(responses),
                    )
                    .await
                    .map_err(|_| SshError::AuthFailed("提交键盘交互式认证响应超时".into()))?
                    .map_err(|e| {
                        SshError::AuthFailed(format!("Keyboard-interactive respond failed: {}", e))
                    })?;
                }
            }
        }

        if matches!(resp, russh::client::KeyboardInteractiveAuthResponse::Success) {
            Ok(())
        } else {
            Err(SshError::AuthFailed("交互式认证往返次数超出上限".into()))
        }
    }

    /// 认证逻辑（从 connect 抽出，避免与 jump 分支耦合）
    async fn authenticate(
        handle: &mut russh::client::Handle<ClientHandler>,
        server_id: &str,
        host: &str,
        generation: u64,
        username: &str,
        auth: &AuthMethod,
        step_timeout: Duration,
    ) -> SshResult<()> {
        match auth {
            AuthMethod::KeyboardInteractive => {
                Self::authenticate_keyboard_interactive_loop(
                    handle,
                    server_id,
                    generation,
                    username,
                    step_timeout,
                    None,
                    false,
                )
                .await?;
            }
            AuthMethod::Pkcs11 {
                library_path,
                pin,
                key_label,
            } => {
                let effective_pin = if let Some(p) = pin.as_ref().filter(|s| !s.is_empty()) {
                    Some(p.clone())
                } else if let Some(app) = crate::ssh::manager::app_handle() {
                    use crate::ssh::auth_interaction::{
                        AuthInteractionRegistry, AuthInteractionRequest, AuthPrompt,
                        AUTH_INTERACTION_TIMEOUT_SECS,
                    };
                    use tauri::Emitter;

                    if generation > 0 {
                        crate::ssh::manager::emit_state_changed(
                            &crate::ssh::state::ConnectionStateData {
                                server_id: server_id.to_string(),
                                state: crate::ssh::state::ConnectionState::Authenticating,
                                error: None,
                                error_kind: None,
                                generation,
                            },
                        );
                    }
                    let (guard, rx) = AuthInteractionRegistry::global().register(server_id);
                    let req = AuthInteractionRequest {
                        request_id: guard.request_id().to_string(),
                        server_id: server_id.to_string(),
                        generation,
                        title: "PKCS#11 Smart Card".into(),
                        instructions: format!(
                            "Enter PIN for hardware token ({})",
                            library_path.trim()
                        ),
                        prompts: vec![AuthPrompt {
                            prompt: "PIN:".into(),
                            echo: false,
                        }],
                        timeout_secs: AUTH_INTERACTION_TIMEOUT_SECS,
                    };
                    let _ = app.emit("ssh:auth-interaction-required", &req);
                    let user_res = timeout(
                        Duration::from_secs(AUTH_INTERACTION_TIMEOUT_SECS),
                        rx,
                    )
                    .await;
                    guard.disarm();
                    match user_res {
                        Ok(Ok(Some(answers))) => answers.into_iter().next().filter(|s| !s.is_empty()),
                        Ok(Ok(None)) => {
                            return Err(SshError::AuthFailed("用户已取消智能卡 PIN 输入".into()));
                        }
                        Ok(Err(_)) => {
                            return Err(SshError::AuthFailed("智能卡 PIN 交互通道已关闭".into()));
                        }
                        Err(_) => {
                            return Err(SshError::AuthFailed(format!(
                                "智能卡 PIN 输入超时（{} 秒内未响应）",
                                AUTH_INTERACTION_TIMEOUT_SECS
                            )));
                        }
                    }
                } else {
                    None
                };

                tracing::info!(
                    "[PKCS11] {} 开始加载驱动库: {}, has_pin={}, key_label={:?}",
                    server_id,
                    library_path,
                    effective_pin.is_some(),
                    key_label
                );
                let mut signer = crate::ssh::pkcs11::load_pkcs11_signer(
                    library_path.clone(),
                    effective_pin,
                    key_label.clone(),
                )
                .await
                .map_err(SshError::AuthFailed)?;

                let pubkey = signer.public_key().clone();
                tracing::info!(
                    "[PKCS11] {} 驱动加载成功: label={}, alg={:?}",
                    server_id,
                    signer.key_label(),
                    pubkey.algorithm()
                );
                let negotiated = if matches!(pubkey.algorithm(), russh::keys::Algorithm::Rsa { .. }) {
                    Self::negotiated_rsa_hash(handle).await
                } else {
                    None
                };
                let attempts: Vec<Option<russh::keys::HashAlg>> = if negotiated.is_some() {
                    vec![negotiated, None]
                } else {
                    vec![None]
                };

                let mut authenticated = false;
                let mut kbdint_partial: Option<bool> = None;
                let mut last_error: Option<String> = None;
                for hash_alg in attempts {
                    let effective_hash = if matches!(pubkey.algorithm(), russh::keys::Algorithm::Rsa { .. }) {
                        hash_alg
                    } else {
                        None
                    };
                    tracing::info!(
                        "[PKCS11] {} 调用 authenticate_publickey_with: hash={:?}",
                        server_id,
                        effective_hash
                    );
                    let auth_result = timeout(
                        step_timeout.max(Duration::from_secs(15)),
                        handle.authenticate_publickey_with(
                            username,
                            pubkey.clone(),
                            effective_hash,
                            &mut signer,
                        ),
                    )
                    .await
                    .map_err(|_| SshError::AuthFailed("PKCS#11 智能卡签名认证超时".into()))?;
                    tracing::info!(
                        "[PKCS11] {} authenticate_publickey_with 返回: {:?}",
                        server_id,
                        auth_result.as_ref().map(|r| r.success())
                    );
                    match auth_result {
                        Ok(result) if result.success() => {
                            authenticated = true;
                            break;
                        }
                        Ok(result) => {
                            if let Some(partial) = Self::should_continue_with_kbdint(&result, false) {
                                kbdint_partial = Some(partial);
                                break;
                            }
                        }
                        Err(e) => last_error = Some(e.to_string()),
                    }
                }
                drop(signer);
                if let Some(partial) = kbdint_partial {
                    return Self::authenticate_keyboard_interactive_loop(
                        handle,
                        server_id,
                        generation,
                        username,
                        step_timeout,
                        None,
                        partial,
                    )
                    .await;
                }
                if !authenticated {
                    return Err(SshError::AuthFailed(last_error.unwrap_or_else(|| {
                        "PKCS#11 智能卡公钥被服务端拒绝".into()
                    })));
                }
            }
            AuthMethod::Gssapi {
                target_spn,
                delegate_credentials,
                principal,
                password,
            } => {
                let mut gss = crate::ssh::gssapi::Krb5GssapiAuthenticator::new(
                    host,
                    target_spn.as_deref(),
                    *delegate_credentials,
                    principal.as_deref(),
                    password.as_deref(),
                )
                .await
                .map_err(SshError::AuthFailed)?;

                let auth_result = timeout(
                    step_timeout.max(Duration::from_secs(15)),
                    handle.authenticate_gssapi_with_mic(
                        username,
                        vec![crate::ssh::gssapi::KRB5_MECH_OID.to_vec()],
                        &mut gss,
                    ),
                )
                .await
                .map_err(|_| SshError::AuthFailed("Kerberos / GSSAPI 认证超时".into()))?
                .map_err(|e| SshError::AuthFailed(format!("Kerberos / GSSAPI 认证失败: {}", e)))?;

                if !auth_result.success() {
                    if let Some(partial) = Self::should_continue_with_kbdint(&auth_result, false) {
                        return Self::authenticate_keyboard_interactive_loop(
                            handle,
                            server_id,
                            generation,
                            username,
                            step_timeout,
                            None,
                            partial,
                        )
                        .await;
                    }
                    return Err(SshError::AuthFailed(
                        "Kerberos / GSSAPI 认证被服务端拒绝".into(),
                    ));
                }
            }
            AuthMethod::Password { password } => {
                let result = timeout(
                    step_timeout,
                    handle.authenticate_password(username, password),
                )
                .await
                .map_err(|_| SshError::AuthFailed("密码认证请求超时".into()))?
                .map_err(|e| SshError::AuthFailed(format!("Password auth failed: {}", e)))?;
                if !result.success() {
                    if let Some(partial) = Self::should_continue_with_kbdint(&result, true) {
                        return Self::authenticate_keyboard_interactive_loop(
                            handle,
                            server_id,
                            generation,
                            username,
                            step_timeout,
                            Some(password.as_str()),
                            partial,
                        )
                        .await;
                    }
                    return Err(SshError::AuthFailed("Password authentication rejected".into()));
                }
            }
            AuthMethod::PrivateKey {
                private_key_path,
                private_key_passphrase,
            } => {
                let key_path = validate_and_canonicalize_key_path(private_key_path)?;
                let key_pair = load_key_pair(&key_path, private_key_passphrase.as_deref())
                    .map_err(|e| SshError::AuthFailed(e.user_friendly_message()))?;
                let hash_alg = if matches!(key_pair.algorithm(), russh::keys::Algorithm::Rsa { .. }) {
                    Self::negotiated_rsa_hash(handle).await
                } else {
                    None
                };
                let key = Arc::new(key_pair);
                let mut result = timeout(
                    step_timeout,
                    handle.authenticate_publickey(
                        username,
                        russh::keys::PrivateKeyWithHashAlg::new(Arc::clone(&key), hash_alg),
                    ),
                )
                .await
                .map_err(|_| SshError::AuthFailed("公钥认证超时".into()))?
                .map_err(|e| SshError::AuthFailed(format!("Public key auth failed: {}", e)))?;
                // 协商到 SHA-2 却被拒绝时，回退到改动前的 ssh-rsa 再试一次，
                // 兼容「通告了 rsa-sha2-* 却实际不接受」的服务端。
                if !result.success()
                    && hash_alg.is_some()
                    && Self::should_continue_with_kbdint(&result, false).is_none()
                {
                    result = timeout(
                        step_timeout,
                        handle.authenticate_publickey(
                            username,
                            russh::keys::PrivateKeyWithHashAlg::new(Arc::clone(&key), None),
                        ),
                    )
                    .await
                    .map_err(|_| SshError::AuthFailed("公钥认证超时".into()))?
                    .map_err(|e| SshError::AuthFailed(format!("Public key auth failed: {}", e)))?;
                }
                if !result.success() {
                    if let Some(partial) = Self::should_continue_with_kbdint(&result, false) {
                        return Self::authenticate_keyboard_interactive_loop(
                            handle,
                            server_id,
                            generation,
                            username,
                            step_timeout,
                            None,
                            partial,
                        )
                        .await;
                    }
                    return Err(SshError::AuthFailed("Public key authentication rejected".into()));
                }
            }
            AuthMethod::SshAgent { identity } => {
                const AGENT_TIMEOUT: Duration = Duration::from_secs(8);
                let mut agent_conn = timeout(AGENT_TIMEOUT, AgentConnection::connect_env())
                    .await
                    .map_err(|_| SshError::AuthFailed("连接 SSH Agent 超时（8 秒）".into()))??;
                let identities = timeout(AGENT_TIMEOUT, agent_conn.request_identities())
                    .await
                    .map_err(|_| SshError::AuthFailed("读取 SSH Agent 身份超时（8 秒）".into()))??;
                if identities.is_empty() {
                    return Err(SshError::AuthFailed(
                        "SSH Agent 中没有已加载的密钥，请先通过 ssh-add / Pageant 添加密钥".into()
                    ));
                }
                let candidates = if let Some(target) = identity {
                    vec![identities.into_iter().find(|pk| {
                        use russh::keys::PublicKeyBase64;
                        pk.public_key_base64() == target.public_key_base64()
                    }).ok_or_else(|| SshError::AuthFailed(
                        "未在 SSH Agent 中找到指定的身份，请检查公钥选择".into()
                    ))?]
                } else {
                    identities
                };
                let mut signer = AgentSigner::new(agent_conn);
                let mut last_error = None;
                let mut authenticated = false;
                let mut kbdint_partial: Option<bool> = None;
                // 仅当候选里存在 RSA 身份时才协商，避免 Ed25519 场景白白等待 1 秒 EXT_INFO
                let negotiated = if candidates.iter().any(|pk| {
                    matches!(pk.algorithm(), russh::keys::Algorithm::Rsa { .. })
                }) {
                    Self::negotiated_rsa_hash(handle).await
                } else {
                    None
                };
                // 协商到 SHA-2 但整轮被拒时，回退到改动前的 ssh-rsa 再试一轮，
                // 兼容「通告了 rsa-sha2-* 却实际拒绝」的服务端或不支持新 flags 的老 agent。
                let attempts: Vec<Option<russh::keys::HashAlg>> = if negotiated.is_some() {
                    vec![negotiated, None]
                } else {
                    vec![None]
                };
                'auth: for alg in attempts {
                    for pubkey in candidates.iter().cloned() {
                        let hash_alg = if matches!(pubkey.algorithm(), russh::keys::Algorithm::Rsa { .. }) {
                            alg
                        } else {
                            None
                        };
                        let auth_result = timeout(
                            AGENT_TIMEOUT,
                            handle.authenticate_publickey_with(username, pubkey, hash_alg, &mut signer),
                        )
                        .await
                        .map_err(|_| SshError::AuthFailed("SSH Agent 签名认证超时（8 秒）".into()))?;
                        match auth_result {
                            Ok(result) if result.success() => {
                                authenticated = true;
                                break 'auth;
                            }
                            Ok(result) => {
                                if let Some(partial) = Self::should_continue_with_kbdint(&result, false) {
                                    kbdint_partial = Some(partial);
                                    break 'auth;
                                }
                            }
                            Err(e) => last_error = Some(e.to_string()),
                        }
                    }
                }
                drop(signer);
                if let Some(partial) = kbdint_partial {
                    return Self::authenticate_keyboard_interactive_loop(
                        handle,
                        server_id,
                        generation,
                        username,
                        step_timeout,
                        None,
                        partial,
                    )
                    .await;
                }
                if !authenticated {
                    return Err(SshError::AuthFailed(last_error
                        .map(|e| format!("SSH Agent 认证失败: {}", e))
                        .unwrap_or_else(|| {
                            "SSH Agent 中的身份均被服务器拒绝，请确认公钥已被服务器授权".into()
                        })));
                }
            }
            AuthMethod::Certificate {
                private_key_path,
                certificate_path,
                private_key_passphrase,
            } => {
                let key_path = validate_and_canonicalize_key_path(private_key_path)?;
                let key_pair = load_key_pair(&key_path, private_key_passphrase.as_deref())
                    .map_err(|e| SshError::AuthFailed(e.user_friendly_message()))?;
                let cert_path = validate_and_canonicalize_key_path(certificate_path)?;
                let certificate = russh::keys::load_openssh_certificate(&cert_path)
                    .map_err(|e| SshError::AuthFailed(format!(
                        "加载 OpenSSH 证书失败: {}。请确认文件为 *-cert.pub 格式", e
                    )))?;
                validate_user_certificate_properties(
                    certificate.cert_type().is_user(),
                    certificate.valid_after(),
                    certificate.valid_before(),
                    certificate.valid_principals(),
                    username,
                )?;
                let result = timeout(
                    step_timeout,
                    handle.authenticate_openssh_cert(username, Arc::new(key_pair), certificate),
                )
                .await
                .map_err(|_| SshError::AuthFailed("证书认证超时".into()))?
                .map_err(|e| SshError::AuthFailed(format!("Certificate auth failed: {}", e)))?;
                if !result.success() {
                    if let Some(partial) = Self::should_continue_with_kbdint(&result, false) {
                        return Self::authenticate_keyboard_interactive_loop(
                            handle,
                            server_id,
                            generation,
                            username,
                            step_timeout,
                            None,
                            partial,
                        )
                        .await;
                    }
                    return Err(SshError::AuthFailed(
                        "证书认证被服务器拒绝，请确认证书未过期且 CA 已被服务器信任".into()
                    ));
                }
            }
            AuthMethod::PrivateKeyContent {
                private_key_content,
                private_key_passphrase,
            } => {
                let key_pair = load_key_pair_from_content(
                    private_key_content,
                    private_key_passphrase.as_deref(),
                )
                .map_err(|e| SshError::AuthFailed(e.user_friendly_message()))?;
                let hash_alg = if matches!(key_pair.algorithm(), russh::keys::Algorithm::Rsa { .. }) {
                    Self::negotiated_rsa_hash(handle).await
                } else {
                    None
                };
                let key = Arc::new(key_pair);
                let mut result = timeout(
                    step_timeout,
                    handle.authenticate_publickey(
                        username,
                        russh::keys::PrivateKeyWithHashAlg::new(Arc::clone(&key), hash_alg),
                    ),
                )
                .await
                .map_err(|_| SshError::AuthFailed("公钥认证超时".into()))?
                .map_err(|e| SshError::AuthFailed(format!("Public key auth failed: {}", e)))?;
                // 协商到 SHA-2 却被拒绝时，回退到改动前的 ssh-rsa 再试一次，
                // 兼容「通告了 rsa-sha2-* 却实际不接受」的服务端。
                if !result.success()
                    && hash_alg.is_some()
                    && Self::should_continue_with_kbdint(&result, false).is_none()
                {
                    result = timeout(
                        step_timeout,
                        handle.authenticate_publickey(
                            username,
                            russh::keys::PrivateKeyWithHashAlg::new(Arc::clone(&key), None),
                        ),
                    )
                    .await
                    .map_err(|_| SshError::AuthFailed("公钥认证超时".into()))?
                    .map_err(|e| SshError::AuthFailed(format!("Public key auth failed: {}", e)))?;
                }
                if !result.success() {
                    if let Some(partial) = Self::should_continue_with_kbdint(&result, false) {
                        return Self::authenticate_keyboard_interactive_loop(
                            handle,
                            server_id,
                            generation,
                            username,
                            step_timeout,
                            None,
                            partial,
                        )
                        .await;
                    }
                    return Err(SshError::AuthFailed("Public key authentication rejected".into()));
                }
            }
            AuthMethod::CertificateContent {
                private_key_content,
                certificate_content,
                private_key_passphrase,
            } => {
                let key_pair = load_key_pair_from_content(
                    private_key_content,
                    private_key_passphrase.as_deref(),
                )
                .map_err(|e| SshError::AuthFailed(e.user_friendly_message()))?;

                use std::io::Write;
                let tmp_dir = std::env::temp_dir();
                let tmp_file_name = format!(
                    "ssh_cert_{}_{}.tmp",
                    std::process::id(),
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_nanos())
                        .unwrap_or(0)
                );
                let tmp_path = tmp_dir.join(&tmp_file_name);

                #[cfg(unix)]
                let mut f = {
                    use std::os::unix::fs::OpenOptionsExt;
                    std::fs::OpenOptions::new()
                        .create_new(true)
                        .write(true)
                        .mode(0o600)
                        .open(&tmp_path)
                        .map_err(|e| SshError::AuthFailed(format!("创建临时证书文件失败: {}", e)))?
                };
                #[cfg(not(unix))]
                let mut f = std::fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&tmp_path)
                    .map_err(|e| SshError::AuthFailed(format!("创建临时证书文件失败: {}", e)))?;

                f.write_all(certificate_content.as_bytes())
                    .map_err(|e| SshError::AuthFailed(format!("写入临时证书文件失败: {}", e)))?;
                f.sync_all().ok();
                drop(f);

                let cert_result = russh::keys::load_openssh_certificate(&tmp_path);
                let _ = std::fs::remove_file(&tmp_path);

                let certificate = cert_result.map_err(|e| SshError::AuthFailed(format!(
                    "解析 OpenSSH 证书内容失败: {}。请确认内容为 *-cert.pub 格式", e
                )))?;
                validate_user_certificate_properties(
                    certificate.cert_type().is_user(),
                    certificate.valid_after(),
                    certificate.valid_before(),
                    certificate.valid_principals(),
                    username,
                )?;

                let result = timeout(
                    step_timeout,
                    handle.authenticate_openssh_cert(username, Arc::new(key_pair), certificate),
                )
                .await
                .map_err(|_| SshError::AuthFailed("证书认证超时".into()))?
                .map_err(|e| SshError::AuthFailed(format!("Certificate auth failed: {}", e)))?;
                if !result.success() {
                    if let Some(partial) = Self::should_continue_with_kbdint(&result, false) {
                        return Self::authenticate_keyboard_interactive_loop(
                            handle,
                            server_id,
                            generation,
                            username,
                            step_timeout,
                            None,
                            partial,
                        )
                        .await;
                    }
                    return Err(SshError::AuthFailed(
                        "证书认证被服务器拒绝，请确认证书未过期且 CA 已被服务器信任".into()
                    ));
                }
            }
        }
        Ok(())
    }

    /// 打开一个 session channel（exec/shell/sftp 都基于此）。
    pub async fn open_session_channel(&self) -> SshResult<russh::Channel<russh::client::Msg>> {
        self.handle.lock().await.channel_open_session()
            .await
            .map_err(|e| SshError::ChannelOpenFailed(format!("{}", e)))
    }

    /// 打开一条 direct-tcpip 通道（Local / Dynamic 端口转发使用）。
    ///
    /// 客户端通过 SSH 通道连接到 `host_to_connect:port_to_connect`，
    /// `originator_*` 用于服务端审计/日志（一般填本地 TCP 对端地址）。
    pub async fn open_direct_tcpip(
        &self,
        host_to_connect: String,
        port_to_connect: u32,
        originator_host: String,
        originator_port: u32,
    ) -> SshResult<russh::Channel<russh::client::Msg>> {
        self.handle.lock().await
            .channel_open_direct_tcpip(
                host_to_connect,
                port_to_connect,
                originator_host,
                originator_port,
            )
            .await
            .map_err(|e| SshError::ChannelOpenFailed(format!("direct-tcpip: {}", e)))
    }

    /// 请求服务端监听指定地址端口，开始 Remote 端口转发。
    ///
    /// 返回服务端实际绑定的端口（当 `port=0` 时由 OS 分配）。
    pub async fn tcpip_forward(
        &self,
        bind_address: &str,
        port: u32,
    ) -> SshResult<u32> {
        self.handle.lock().await
            .tcpip_forward(bind_address.to_string(), port)
            .await
            .map_err(|e| SshError::ChannelOpenFailed(format!("tcpip-forward: {}", e)))
    }

    /// 取消服务端的 Remote 端口转发监听。
    pub async fn cancel_remote_forward(
        &self,
        bind_address: &str,
        port: u32,
    ) -> SshResult<()> {
        self.handle.lock().await
            .cancel_tcpip_forward(bind_address.to_string(), port)
            .await
            .map_err(|e| SshError::ChannelOpenFailed(format!("cancel-tcpip-forward: {}", e)))
    }

    /// 是否已关闭（连接已断）
    ///
    /// 用 `try_lock` 避免在 sync 上下文阻塞；若锁被占用（极少发生，仅 tcpip_forward 调用瞬间），
    /// 视为"未关闭"（alive）——保守策略，避免误判触发断线。
    pub fn is_closed(&self) -> bool {
        match self.handle.try_lock() {
            Ok(guard) => guard.is_closed(),
            Err(_) => false,
        }
    }

    /// 是否仍然存活
    pub fn is_alive(&self) -> bool {
        !self.is_closed()
    }

    /// 主动向远端发送 SSH keepalive/ping 探测真实网络连通性（不占用会话通道，避免触发 MaxSessions）。
    /// 用于系统唤醒、网络切换后快速识别未收到 FIN/RST 的黑洞死连接。
    pub async fn probe_alive(&self, timeout_dur: Duration) -> bool {
        if !self.is_alive() {
            return false;
        }
        let Ok(guard) = tokio::time::timeout(Duration::from_millis(250), self.handle.lock()).await else {
            return self.is_alive();
        };
        if guard.is_closed() {
            return false;
        }
        match tokio::time::timeout(timeout_dur, guard.send_ping()).await {
            Ok(Ok(())) => !guard.is_closed(),
            Ok(Err(_)) | Err(_) => false,
        }
    }

    /// 主动发送 SSH disconnect 消息
    pub async fn disconnect(&self) {
        let _ = self.handle.lock().await
            .disconnect(russh::Disconnect::ByApplication, "", "")
            .await;
    }

    pub fn server_id(&self) -> &str {
        &self.server_id
    }

    pub fn host(&self) -> &str {
        &self.host
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// 获取服务端在 SSH 用户认证阶段发送的欢迎词（SSH_MSG_USERAUTH_BANNER）
    pub fn auth_banner(&self) -> Option<String> {
        self.banner.lock().ok().and_then(|b| b.clone())
    }
}

// ============================================================================
// ExecManager：一次性命令执行
// ============================================================================

/// 命令执行器：基于 transport 提供同步 exec 能力。
pub struct ExecManager<'a> {
    transport: &'a SshTransport,
}

impl<'a> ExecManager<'a> {
    pub fn new(transport: &'a SshTransport) -> Self {
        Self { transport }
    }

    /// Execute a command on the remote server (async).
    ///
    /// 整个 `exec + 收集输出` 流程都被包裹在单一 `timeout` 中。
    pub async fn execute(&self, command: &str, timeout_secs: u64) -> SshResult<CommandOutput> {
        timeout(
            Duration::from_secs(timeout_secs),
            async {
                let mut channel = self.transport.open_session_channel().await?;

                channel.exec(true, command)
                    .await
                    .map_err(|e| SshError::ExecutionFailed(format!("{}", e)))?;

                let mut stdout = Vec::new();
                let mut stderr = Vec::new();
                let mut exit_code = -1i32;
                let mut stdout_truncated = false;
                let mut stderr_truncated = false;

                loop {
                    match channel.wait().await {
                        Some(ChannelMsg::Data { data }) => append_limited_output(&mut stdout, &data, &mut stdout_truncated),
                        Some(ChannelMsg::ExtendedData { data, ext: 1 }) => append_limited_output(&mut stderr, &data, &mut stderr_truncated),
                        Some(ChannelMsg::ExitStatus { exit_status }) => exit_code = exit_status as i32,
                        Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) => break,
                        None => break,
                        _ => {}
                    }
                }

                Ok(CommandOutput {
                    stdout: format_output(stdout, stdout_truncated),
                    stderr: format_output(stderr, stderr_truncated),
                    exit_code,
                })
            },
        )
        .await
        .map_err(|_| SshError::CommandTimeout(timeout_secs))?
    }

    /// 流式执行命令：每收到一段 stdout 就实时回调一次（Compose 部署输出面板用）。
    ///
    /// 与 execute 的区别：输出不落盘等待，而是边收边推给调用方，实现"部署过程实时可见"。
    /// UTF-8 安全：跨 chunk 截断的多字节字符暂存到尾部缓冲，只在完整边界处回调。
    /// 命令应使用 2>&1 合并 stderr（compose 系命令均如此），本方法只收集 stdout。
    pub async fn execute_streaming(
        &self,
        command: &str,
        timeout_secs: u64,
        on_chunk: impl FnMut(&str),
    ) -> SshResult<CommandOutput> {
        self.execute_streaming_cancelable(command, timeout_secs, None, on_chunk)
            .await
    }

    /// 带取消信号的流式命令执行，支持前端主动关闭日志流时立即终止远端 SSH channel。
    pub async fn execute_streaming_cancelable(
        &self,
        command: &str,
        timeout_secs: u64,
        mut cancel_rx: Option<tokio::sync::watch::Receiver<bool>>,
        mut on_chunk: impl FnMut(&str),
    ) -> SshResult<CommandOutput> {
        if cancel_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
            return Ok(CommandOutput {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            });
        }

        timeout(
            Duration::from_secs(timeout_secs),
            async {
                let mut channel = self.transport.open_session_channel().await?;

                channel.exec(true, command)
                    .await
                    .map_err(|e| SshError::ExecutionFailed(format!("{}", e)))?;

                let mut stdout = Vec::new();
                let mut pending: Vec<u8> = Vec::new(); // UTF-8 跨 chunk 残部
                // 流式命令（docker logs/compose）返回的完整 stdout 上限：防止超长输出无界增长。
                // on_chunk 回调仍会收到全量数据（用于实时展示），这里只限制返回缓冲。
                const MAX_STREAM_STDOUT_BYTES: usize = 16 * 1024 * 1024;
                let mut exit_code = -1i32;
                // Eof/Close 后给个 200ms 兜底窗口：部分服务端/代理把 ExitStatus 排在
                // Close 之后甚至丢失，直接 break 会让 exit_code 永远停留在初始的 -1i32，
                // 表现是 docker compose build/down/restart 等成功完成的命令仍被判为失败。
                let mut end_signaled = false;

                loop {
                    if cancel_rx.as_ref().is_some_and(|rx| *rx.borrow()) {
                        let _ = timeout(Duration::from_secs(2), channel.close()).await;
                        exit_code = 0;
                        break;
                    }

                    let next_msg = tokio::select! {
                        msg = async {
                            if end_signaled {
                                // 兜底：短超时再读一次，捕获迟到的 ExitStatus
                                tokio::time::timeout(Duration::from_millis(200), channel.wait())
                                    .await
                                    .unwrap_or_default() // 兜底窗口耗尽，正常结束
                            } else {
                                channel.wait().await
                            }
                        } => msg,
                        _ = async {
                            match cancel_rx.as_mut() {
                                Some(rx) => {
                                    let _ = rx.changed().await;
                                }
                                None => std::future::pending::<()>().await,
                            }
                        } => {
                            let _ = timeout(Duration::from_secs(2), channel.close()).await;
                            exit_code = 0;
                            break;
                        }
                    };

                    match next_msg {
                        Some(ChannelMsg::Data { data }) => {
                            if stdout.len() < MAX_STREAM_STDOUT_BYTES {
                                let room = MAX_STREAM_STDOUT_BYTES - stdout.len();
                                let take = data.len().min(room);
                                stdout.extend_from_slice(&data[..take]);
                            }
                            pending.extend_from_slice(&data);
                            // 只回调完整 UTF-8 前缀，残部留待下个 chunk
                            let valid = match std::str::from_utf8(&pending) {
                                Ok(s) => s.len(),
                                Err(e) => e.valid_up_to(),
                            };
                            if valid > 0 {
                                on_chunk(&String::from_utf8_lossy(&pending[..valid]));
                                pending.drain(..valid);
                            }
                        }
                        Some(ChannelMsg::ExitStatus { exit_status }) => {
                            exit_code = exit_status as i32;
                            if end_signaled { break; }
                        }
                        Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) => {
                            if exit_code != -1 { break; }
                            // 还没拿到 exit status：进入兜底窗口再试一次
                            end_signaled = true;
                        }
                        None => break,
                        _ => {}
                    }
                }
                // 冲刷 UTF-8 残部（截断的尾字符，lossy 容错）
                if !pending.is_empty() {
                    on_chunk(&String::from_utf8_lossy(&pending));
                }

                Ok(CommandOutput {
                    stdout: String::from_utf8_lossy(&stdout).to_string(),
                    stderr: String::new(),
                    exit_code,
                })
            },
        )
        .await
        .map_err(|_| SshError::CommandTimeout(timeout_secs))?
    }

    /// 执行命令并通过 stdin 传输数据（用于 PowerShell 文件上传回退）。
    ///
    /// 整个 `exec + 写 stdin + 收集输出` 流程都被包裹在单一 `timeout` 中。
    /// stdin_data 分块写入（32KB/块），避免大块数据导致 SSH channel 流控阻塞。
    /// 写入完成后发送 EOF，通知服务端 stdin 结束。
    pub async fn execute_with_stdin(
        &self,
        command: &str,
        stdin_data: &[u8],
        timeout_secs: u64,
    ) -> SshResult<CommandOutput> {
        timeout(
            Duration::from_secs(timeout_secs),
            async {
                let mut channel = self.transport.open_session_channel().await?;

                channel.exec(true, command)
                    .await
                    .map_err(|e| SshError::ExecutionFailed(format!("{}", e)))?;

                // 等待远端命令启动，避免 stdin 数据在命令准备好前到达
                // 对 DefaultShell=cmd 启动 powershell.exe 的场景尤为重要：
                // cmd 需要先启动、解析命令行、再启动 powershell.exe 子进程
                // 在此期间 SSH channel 缓冲的 stdin 数据可能被 cmd 拦截或丢失
                tokio::time::sleep(Duration::from_millis(500)).await;

                // 分块写入 stdin 数据，避免大块数据阻塞 SSH channel 流控
                // 32KB 块大小在 SSH channel 窗口范围内，且能让服务端及时处理
                const STDIN_CHUNK: usize = 32 * 1024;
                for chunk in stdin_data.chunks(STDIN_CHUNK) {
                    channel.data(chunk).await
                        .map_err(|e| SshError::ExecutionFailed(format!("Failed to write stdin chunk: {}", e)))?;
                    // 让出控制权，让服务端有机会处理数据并更新窗口
                    tokio::task::yield_now().await;
                }

                // 短暂延迟后发送 eof，确保所有数据被服务端缓冲并交付给子进程
                tokio::time::sleep(Duration::from_millis(200)).await;
                let _ = channel.eof().await;

                let mut stdout = Vec::new();
                let mut stderr = Vec::new();
                let mut exit_code = -1i32;
                let mut stdout_truncated = false;
                let mut stderr_truncated = false;

                loop {
                    match channel.wait().await {
                        Some(ChannelMsg::Data { data }) => append_limited_output(&mut stdout, &data, &mut stdout_truncated),
                        Some(ChannelMsg::ExtendedData { data, ext: 1 }) => append_limited_output(&mut stderr, &data, &mut stderr_truncated),
                        Some(ChannelMsg::ExitStatus { exit_status }) => exit_code = exit_status as i32,
                        Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) => break,
                        None => break,
                        _ => {}
                    }
                }

                Ok(CommandOutput {
                    stdout: format_output(stdout, stdout_truncated),
                    stderr: format_output(stderr, stderr_truncated),
                    exit_code,
                })
            },
        )
        .await
        .map_err(|_| SshError::CommandTimeout(timeout_secs))?
    }

    /// 镜像导出（方案 A）：远端 `docker save` 的 tar 字节流直接落盘到**本地文件**（客户端侧），
    /// 不经由宿主机临时文件、不在内存中整段缓冲。逐块把 stdout 写入本地文件，仅把 stderr 收集为错误。
    /// 内存占用恒定（单块 64KB），超大镜像也不会撑爆进程。
    pub async fn execute_save_to_file(
        &self,
        command: &str,
        timeout_secs: u64,
        local_path: &str,
        on_progress: &(dyn Fn(u64, u64) + Send + Sync),
        cancel: Arc<AtomicBool>,
    ) -> SshResult<CommandOutput> {
        // 外层固定绝对上限（兜底，防极端异常/资源泄漏）；真正卡死保护靠循环内的 idle 超时。
        let absolute = timeout_secs.max(TRANSFER_ABSOLUTE_TIMEOUT_SECS);
        timeout(
            Duration::from_secs(absolute),
            async {
                let mut channel = self.transport.open_session_channel().await?;
                channel.exec(true, command).await
                    .map_err(|e| SshError::ExecutionFailed(format!("{}", e)))?;

                let mut file = tokio::fs::File::create(local_path).await
                    .map_err(|e| SshError::ExecutionFailed(format!("无法创建本地文件 {}: {}", local_path, e)))?;

                let mut stderr = Vec::new();
                let mut stderr_truncated = false;
                let mut exit_code = -1i32;
                let mut transferred = 0u64;
                let mut end_signaled = false;

                loop {
                    if cancel.load(Ordering::Relaxed) {
                        // 用户取消：删除不完整的本地文件并返回取消错误
                        let _ = tokio::fs::remove_file(local_path).await;
                        return Err(SshError::CommandCancelled("用户取消了导出".into()));
                    }
                    let next_msg = if end_signaled {
                        tokio::time::timeout(Duration::from_millis(200), channel.wait())
                            .await
                            .unwrap_or_default()
                    } else {
                        // 空闲超时：连续 IDLE_TIMEOUT_SECS 秒无任何通道消息即判定数据流卡死。
                        // 每次收到消息自动重置，慢速持续传输不会被误杀。
                        match tokio::time::timeout(IDLE_TIMEOUT, channel.wait()).await {
                            Ok(opt) => opt,
                            Err(_) => return Err(SshError::CommandTimeout(IDLE_TIMEOUT_SECS)),
                        }
                    };
                    match next_msg {
                        Some(ChannelMsg::Data { data }) => {
                            file.write_all(&data).await
                                .map_err(|e| SshError::ExecutionFailed(format!("写入本地文件失败: {}", e)))?;
                            transferred += data.len() as u64;
                            on_progress(transferred, 0);
                        }
                        Some(ChannelMsg::ExtendedData { data, ext: 1 }) => {
                            append_limited_output(&mut stderr, &data, &mut stderr_truncated);
                        }
                        Some(ChannelMsg::ExitStatus { exit_status }) => {
                            exit_code = exit_status as i32;
                            if end_signaled { break; }
                        }
                        Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) => {
                            if exit_code != -1 { break; }
                            end_signaled = true;
                        }
                        None => break,
                        _ => {}
                    }
                }
                let _ = file.flush().await;
                let _ = file.sync_all().await;

                if exit_code != 0 {
                    // 导出失败：删除可能不完整的文件，并把 stderr 作为错误返回
                    let _ = tokio::fs::remove_file(local_path).await;
                }
                Ok(CommandOutput {
                    stdout: String::new(),
                    stderr: format_output(stderr, stderr_truncated),
                    exit_code,
                })
            },
        )
        .await
        .map_err(|_| SshError::CommandTimeout(absolute))?
    }

    /// 镜像导入（方案 A，对称）：本地 tar 文件逐块经 SSH 通道 stdin 喂给远端 `docker load`，
    /// 同样不落宿主机磁盘、不整段缓冲。先发数据再发 EOF；远端 stdout/stderr 收集为结果。
    pub async fn execute_load_from_file(
        &self,
        command: &str,
        timeout_secs: u64,
        local_path: &str,
        on_progress: &(dyn Fn(u64, u64) + Send + Sync),
        cancel: Arc<AtomicBool>,
    ) -> SshResult<CommandOutput> {
        // 外层固定绝对上限（兜底，防极端异常/资源泄漏）；真正卡死保护靠循环内的 idle 超时。
        let absolute = timeout_secs.max(TRANSFER_ABSOLUTE_TIMEOUT_SECS);
        timeout(
            Duration::from_secs(absolute),
            async {
                let mut channel = self.transport.open_session_channel().await?;
                channel.exec(true, command).await
                    .map_err(|e| SshError::ExecutionFailed(format!("{}", e)))?;

                // 等待远端命令启动，避免 stdin 在 docker 准备好前到达（与 execute_with_stdin 一致）
                tokio::time::sleep(Duration::from_millis(500)).await;

                let mut file = tokio::fs::File::open(local_path).await
                    .map_err(|e| SshError::ExecutionFailed(format!("无法打开本地文件 {}: {}", local_path, e)))?;
                let total = file.metadata().await.map(|m| m.len()).unwrap_or(0);

                const STDIN_CHUNK: usize = 32 * 1024;
                let mut buf = vec![0u8; STDIN_CHUNK];
                let mut transferred = 0u64;
                loop {
                    if cancel.load(Ordering::Relaxed) {
                        return Err(SshError::CommandCancelled("用户取消了导入".into()));
                    }
                    let n = file.read(&mut buf).await
                        .map_err(|e| SshError::ExecutionFailed(format!("读取本地文件失败: {}", e)))?;
                    if n == 0 { break; }
                    // 空闲超时：远端持续不消费 stdin（窗口满/卡死）超过 IDLE_TIMEOUT_SECS 即判定失败。
                    match tokio::time::timeout(IDLE_TIMEOUT, channel.data(&buf[..n])).await {
                        Ok(res) => res
                            .map_err(|e| SshError::ExecutionFailed(format!("写入 stdin 失败: {}", e)))?,
                        Err(_) => return Err(SshError::CommandTimeout(IDLE_TIMEOUT_SECS)),
                    }
                    transferred += n as u64;
                    on_progress(transferred, total);
                    tokio::task::yield_now().await;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
                let _ = channel.eof().await;

                let mut stdout = Vec::new();
                let mut stderr = Vec::new();
                let mut stdout_truncated = false;
                let mut stderr_truncated = false;
                let mut exit_code = -1i32;
                let mut end_signaled = false;
                loop {
                    let next_msg = if end_signaled {
                        tokio::time::timeout(Duration::from_millis(200), channel.wait())
                            .await
                            .unwrap_or_default()
                    } else {
                        // 空闲超时：连续 IDLE_TIMEOUT_SECS 秒无响应消息即判定数据流卡死。
                        match tokio::time::timeout(IDLE_TIMEOUT, channel.wait()).await {
                            Ok(opt) => opt,
                            Err(_) => return Err(SshError::CommandTimeout(IDLE_TIMEOUT_SECS)),
                        }
                    };
                    match next_msg {
                        Some(ChannelMsg::Data { data }) => append_limited_output(&mut stdout, &data, &mut stdout_truncated),
                        Some(ChannelMsg::ExtendedData { data, ext: 1 }) => append_limited_output(&mut stderr, &data, &mut stderr_truncated),
                        Some(ChannelMsg::ExitStatus { exit_status }) => {
                            exit_code = exit_status as i32;
                            if end_signaled { break; }
                        }
                        Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) => {
                            if exit_code != -1 { break; }
                            end_signaled = true;
                        }
                        None => break,
                        _ => {}
                    }
                }
                Ok(CommandOutput {
                    stdout: format_output(stdout, stdout_truncated),
                    stderr: format_output(stderr, stderr_truncated),
                    exit_code,
                })
            },
        )
        .await
        .map_err(|_| SshError::CommandTimeout(absolute))?
    }

    /// 简易探活：执行 `echo ok`，仅用于心跳保活
    pub async fn ping(&self) -> SshResult<()> {
        self.execute("echo ok", 10).await.map(|_| ())
    }
}

// ============================================================================
// FileManager：SFTP 子系统接入
// ============================================================================

/// 文件管理器：基于 transport 提供 SFTP 会话与文件流。
pub struct FileManager<'a> {
    /// 终端连接（回退用）
    transport: &'a SshTransport,
    /// SFTP 专用连接（64MB 大窗口）；None 时回退到 transport。
    sftp_transport: Option<&'a SshTransport>,
}

impl<'a> FileManager<'a> {
    pub fn new(transport: &'a SshTransport) -> Self {
        Self { transport, sftp_transport: None }
    }

    /// 使用 SFTP 专用连接（大窗口）构造，避免终端小窗口拖累文件传输。
    pub fn with_sftp_transport(
        transport: &'a SshTransport,
        sftp_transport: &'a SshTransport,
    ) -> Self {
        Self { transport, sftp_transport: Some(sftp_transport) }
    }

    /// SFTP 实际使用的连接（优先专用大窗口连接）。
    fn sftp_conn(&self) -> &SshTransport {
        self.sftp_transport.unwrap_or(self.transport)
    }

    /// 创建一个 SFTP 子系统会话
    ///
    /// 带超时保护（20 秒）和一次自动重试。
    /// Windows OpenSSH Server 的 DefaultShell 如果设为 PowerShell/Bash，
    /// 启动 profile 打印的输出可能干扰 SFTP 协议握手导致超时。
    /// 重试一次可以在偶发性超时时提高成功率。
    pub async fn create_sftp_session(&self) -> SshResult<russh_sftp::client::SftpSession> {
        match self.create_sftp_session_inner().await {
            Ok(sftp) => Ok(sftp),
            Err(first_err) => {
                // 首次失败，判断是否为超时类错误或通道争用/释放延迟瞬态错误
                let err_msg = first_err.to_string();
                let is_timeout = err_msg.contains("Timeout") || err_msg.contains("timeout");
                let is_channel_open = matches!(first_err, SshError::ChannelOpenFailed(_))
                    || err_msg.contains("Channel open failure")
                    || err_msg.contains("ConnectFailed");
                if !is_timeout && !is_channel_open {
                    return Err(first_err);
                }
                // 通道争用或服务端刚关闭通道尚在清理：等待片刻退避重试（350ms）
                if is_channel_open {
                    tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                }
                match self.create_sftp_session_inner().await {
                    Ok(sftp) => Ok(sftp),
                    Err(retry_err) => {
                        let retry_msg = retry_err.to_string();
                        let is_channel_open_2 = matches!(retry_err, SshError::ChannelOpenFailed(_))
                            || retry_msg.contains("Channel open failure")
                            || retry_msg.contains("ConnectFailed");
                        if is_channel_open_2 {
                            // 二次退避重试（600ms），给予服务端充分时间回收断开会话的 MaxSessions 槽位
                            tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                            if let Ok(sftp) = self.create_sftp_session_inner().await {
                                return Ok(sftp);
                            }
                        }
                        // 重试也失败，返回带诊断信息的错误
                        if let Ok(server) = crate::commands::ssh::load_server_config(self.transport.server_id()).await {
                            if server.target_type.eq_ignore_ascii_case("windows") {
                                return Err(SshError::SftpFailed(format!(
                                    "SFTP session init failed after retry: {}.                                     This is a common issue when connecting to Windows OpenSSH Server                                     with DefaultShell set to PowerShell or Bash, where startup profiles                                     print banners/prompts/outputs. Please configure your profile ($PROFILE)                                     to exit early on non-interactive/SFTP sessions, or reset DefaultShell to cmd.exe.",
                                    retry_msg
                                )));
                            }
                        }
                        Err(SshError::SftpFailed(format!("SFTP session init failed after retry: {}", retry_msg)))
                    }
                }
            }
        }
    }

    /// SFTP session 创建的内部实现（单次尝试，带 30 秒超时）
    async fn create_sftp_session_inner(&self) -> SshResult<russh_sftp::client::SftpSession> {
        // 走 SFTP 专用连接（大窗口，若由 SshConnection 注入），否则回退到终端连接
        let channel = self.sftp_conn().open_session_channel().await?;
        // want_reply=false：不等待服务端确认 subsystem 启动，直接开始 SFTP 握手。
        // Windows OpenSSH 在某些配置下 subsystem 启动慢（如 DefaultShell=PowerShell
        // 的 profile 输出），want_reply=true 会导致等待确认超时。
        channel.request_subsystem(false, "sftp")
            .await
            .map_err(|e| SshError::SftpFailed(format!("Request subsystem failed: {}", e)))?;

        // 开启流水线并发写入（64 深度并发请求）与 60s 请求超时，显著提升高延迟/长距离传输吞吐量
        let sftp_cfg = russh_sftp::client::Config {
            max_packet_len: 256 * 1024,
            max_concurrent_writes: 64,
            request_timeout_secs: 60,
        };

        // 用 timeout 包装 SftpSession::new_with_config，防止无限等待
        // Windows OpenSSH DefaultShell=PowerShell/Bash 时 profile 输出可能导致握手卡住
        let sftp_res = timeout(
            Duration::from_secs(30),
            russh_sftp::client::SftpSession::new_with_config(channel.into_stream(), sftp_cfg),
        )
        .await;

        match sftp_res {
            Ok(Ok(sftp)) => Ok(sftp),
            Ok(Err(e)) => {
                Err(SshError::SftpFailed(format!("SFTP session init failed: {}", e)))
            }
            Err(_) => {
                // tokio timeout
                Err(SshError::SftpFailed("SFTP session init timed out (30s)".to_string()))
            }
        }
    }
}

// ============================================================================
// SshConnection：facade（向后兼容旧 API）
// ============================================================================
//
// 保留旧 API（execute / create_shell_channel / create_sftp_session / is_connected /
// server_id / disconnect / keepalive_send），上层 manager.rs 不需要立即改写。
// 内部委托给 Transport + ExecManager + FileManager。

/// 建立连接所需的全部参数：供「SFTP 专用独立连接」复用同一主机/认证/跳板/代理配置。
///
/// 终端连接用 4MB 小窗口（中断快），SFTP 需要 64MB 大窗口（rekey 不断连）；
/// russh 的 window_size 是连接级配置、无法按 channel 区分，因此 SFTP 单独建一条连接。
#[derive(Clone)]
struct ConnectParams {
    server_id: String,
    host: String,
    port: u16,
    username: String,
    auth: AuthMethod,
    connection_timeout: u32,
    jump_chain: Option<Vec<ResolvedJumpHop>>,
    proxy: Option<ProxyTransportConfig>,
    forward_agent: bool,
    x11_forwarding: bool,
}

pub struct SshConnection {
    transport: SshTransport,
    /// Application heartbeat：由 manager 启动的后台任务通过此 flag 取消。
    /// 简单的 atomic flag，不依赖 tokio-util。
    heartbeat_cancel: Arc<AtomicBool>,
    /// SFTP session 缓存：避免每次操作都新建 channel + SftpSession。
    /// 所有 SFTP 方法都是 &self，Arc<SftpSession> 可安全共享。
    /// session 在连接断开时随 SshConnection 一起 drop。
    sftp_cache: tokio::sync::Mutex<Option<std::sync::Arc<russh_sftp::client::SftpSession>>>,
    /// 确保首次打开终端交互式 PTY Shell 优先于后台非交互通道（SFTP / exec），
    /// 防止非交互通道抢先触发 OpenSSH PAM pam_open_session 导致 loginmsg (MOTD) 被提前清除。
    first_shell_ready: Arc<AtomicBool>,
    first_shell_notify: Arc<tokio::sync::Notify>,
    /// 建立连接参数：SFTP 独立连接复用（见 sftp_transport）。
    connect_params: Arc<ConnectParams>,
    /// SFTP 专用的独立传输层（大窗口）：懒创建，避免终端小窗口拖累文件传输。
    sftp_transport: tokio::sync::Mutex<Option<Arc<SshTransport>>>,
    /// 断开连接时取消正在进行的 SFTP 专用连接建连（避免 disconnect 死等 sftp_transport 锁）
    sftp_connect_cancelled: Arc<AtomicBool>,
    sftp_connect_cancel_notify: Arc<tokio::sync::Notify>,
}

impl SshConnection {
    fn from_parts(transport: SshTransport, connect_params: ConnectParams) -> Self {
        Self {
            transport,
            heartbeat_cancel: Arc::new(AtomicBool::new(false)),
            sftp_cache: tokio::sync::Mutex::new(None),
            first_shell_ready: Arc::new(AtomicBool::new(false)),
            first_shell_notify: Arc::new(tokio::sync::Notify::new()),
            connect_params: Arc::new(connect_params),
            sftp_transport: tokio::sync::Mutex::new(None),
            sftp_connect_cancelled: Arc::new(AtomicBool::new(false)),
            sftp_connect_cancel_notify: Arc::new(tokio::sync::Notify::new()),
        }
    }

    async fn wait_sftp_connect_cancelled(&self) {
        if self.sftp_connect_cancelled.load(Ordering::SeqCst) {
            return;
        }
        loop {
            let notified = self.sftp_connect_cancel_notify.notified();
            if self.sftp_connect_cancelled.load(Ordering::SeqCst) {
                return;
            }
            notified.await;
            if self.sftp_connect_cancelled.load(Ordering::SeqCst) {
                return;
            }
        }
    }
    /// Connect to a remote SSH server (async).
    pub async fn connect(
        server_id: String,
        host: String,
        port: u16,
        username: &str,
        auth: &AuthMethod,
        connection_timeout: u32,
    ) -> SshResult<Self> {
        Self::connect_with_options(
            server_id,
            host,
            port,
            username,
            auth,
            connection_timeout,
            ConnectOptions::default(),
        )
        .await
    }

    pub async fn connect_with_options(
        server_id: String,
        host: String,
        port: u16,
        username: &str,
        auth: &AuthMethod,
        connection_timeout: u32,
        options: ConnectOptions,
    ) -> SshResult<Self> {
        let connect_params = ConnectParams {
            server_id: server_id.clone(),
            host: host.clone(),
            port,
            username: username.to_string(),
            auth: auth.clone(),
            connection_timeout,
            jump_chain: None,
            proxy: None,
            forward_agent: options.forward_agent,
            x11_forwarding: options.x11_forwarding,
        };
        let transport = SshTransport::connect_routed_with_options(
            server_id, host, port, username, auth, connection_timeout, None, None, terminal_window_size_bytes(), options,
        ).await?;
        Ok(Self::from_parts(transport, connect_params))
    }

    /// Connect via a jump host (async).
    pub async fn connect_via_jump(
        server_id: String,
        host: String,
        port: u16,
        username: &str,
        auth: &AuthMethod,
        connection_timeout: u32,
        jump: JumpConfig<'_>,
    ) -> SshResult<Self> {
        // 保存跳板链，供 SFTP 独立连接复用同一路径
        let jump_chain = vec![ResolvedJumpHop {
            host: jump.host.to_string(),
            port: jump.port,
            username: jump.username.to_string(),
            auth: jump.auth.clone(),
            timeout_secs: jump.timeout_secs,
        }];
        let connect_params = ConnectParams {
            server_id: server_id.clone(),
            host: host.clone(),
            port,
            username: username.to_string(),
            auth: auth.clone(),
            connection_timeout,
            jump_chain: Some(jump_chain),
            proxy: None,
            forward_agent: false,
            x11_forwarding: false,
        };
        let transport = SshTransport::connect(
            server_id, host, port, username, auth, connection_timeout, Some(jump), None, terminal_window_size_bytes(),
        ).await?;
        Ok(Self::from_parts(transport, connect_params))
    }

    /// Connect via a multi-hop chained jump host (async).
    pub async fn connect_via_jump_chain(
        server_id: String,
        host: String,
        port: u16,
        username: &str,
        auth: &AuthMethod,
        connection_timeout: u32,
        hops: Vec<ResolvedJumpHop>,
    ) -> SshResult<Self> {
        Self::connect_via_jump_chain_with_options(
            server_id,
            host,
            port,
            username,
            auth,
            connection_timeout,
            hops,
            ConnectOptions::default(),
        )
        .await
    }

    pub async fn connect_via_jump_chain_with_options(
        server_id: String,
        host: String,
        port: u16,
        username: &str,
        auth: &AuthMethod,
        connection_timeout: u32,
        hops: Vec<ResolvedJumpHop>,
        options: ConnectOptions,
    ) -> SshResult<Self> {
        let connect_params = ConnectParams {
            server_id: server_id.clone(),
            host: host.clone(),
            port,
            username: username.to_string(),
            auth: auth.clone(),
            connection_timeout,
            jump_chain: Some(hops.clone()),
            proxy: None,
            forward_agent: options.forward_agent,
            x11_forwarding: options.x11_forwarding,
        };
        let transport = SshTransport::connect_routed_with_options(
            server_id, host, port, username, auth, connection_timeout, Some(hops), None, terminal_window_size_bytes(), options,
        ).await?;
        Ok(Self::from_parts(transport, connect_params))
    }

    /// Connect via a SOCKS5 / HTTP proxy (async).
    pub async fn connect_via_proxy(
        server_id: String,
        host: String,
        port: u16,
        username: &str,
        auth: &AuthMethod,
        connection_timeout: u32,
        proxy: ProxyTransportConfig,
    ) -> SshResult<Self> {
        Self::connect_via_proxy_with_options(
            server_id,
            host,
            port,
            username,
            auth,
            connection_timeout,
            proxy,
            ConnectOptions::default(),
        )
        .await
    }

    pub async fn connect_via_proxy_with_options(
        server_id: String,
        host: String,
        port: u16,
        username: &str,
        auth: &AuthMethod,
        connection_timeout: u32,
        proxy: ProxyTransportConfig,
        options: ConnectOptions,
    ) -> SshResult<Self> {
        let connect_params = ConnectParams {
            server_id: server_id.clone(),
            host: host.clone(),
            port,
            username: username.to_string(),
            auth: auth.clone(),
            connection_timeout,
            jump_chain: None,
            proxy: Some(proxy.clone()),
            forward_agent: options.forward_agent,
            x11_forwarding: options.x11_forwarding,
        };
        let transport = SshTransport::connect_routed_with_options(
            server_id, host, port, username, auth, connection_timeout, None, Some(proxy), terminal_window_size_bytes(), options,
        ).await?;
        Ok(Self::from_parts(transport, connect_params))
    }

    /// 当前会话是否允许向远端开放 SSH Agent Forwarding。
    pub fn forward_agent_enabled(&self) -> bool {
        self.connect_params.forward_agent
    }

    /// 当前会话是否启用了 SSH X11 图形转发。
    pub fn x11_forwarding_enabled(&self) -> bool {
        self.connect_params.x11_forwarding
    }

    /// 确保终端交互式 PTY Shell 优先建立，避免后台通道（SFTP / exec）抢占首个会话通道导致服务端的 PAM MOTD 欢迎词被提前清空。
    pub async fn wait_for_first_shell(&self, max_wait_ms: u64) {
        if self.first_shell_ready.load(Ordering::SeqCst) {
            return;
        }
        let notified = self.first_shell_notify.notified();
        if self.first_shell_ready.load(Ordering::SeqCst) {
            return;
        }
        let _ = tokio::time::timeout(std::time::Duration::from_millis(max_wait_ms), notified).await;
    }

    /// Execute a command on the remote server (async).
    pub async fn execute(&self, command: &str, timeout_secs: u64) -> SshResult<CommandOutput> {
        self.wait_for_first_shell(150).await;
        ExecManager::new(&self.transport).execute(command, timeout_secs).await
    }

    /// 执行命令并通过 stdin 传输数据（用于 PowerShell 文件上传回退）。
    pub async fn execute_with_stdin(
        &self,
        command: &str,
        stdin_data: &[u8],
        timeout_secs: u64,
    ) -> SshResult<CommandOutput> {
        self.wait_for_first_shell(150).await;
        ExecManager::new(&self.transport).execute_with_stdin(command, stdin_data, timeout_secs).await
    }

    /// Create an interactive shell channel (returns the channel for PTY setup).
    pub async fn create_shell_channel(&self) -> SshResult<russh::Channel<russh::client::Msg>> {
        let ch = self.transport.open_session_channel().await?;
        if !self.first_shell_ready.swap(true, Ordering::SeqCst) {
            self.first_shell_notify.notify_waiters();
        }
        Ok(ch)
    }

    /// 打开一条 direct-tcpip 通道（Local / Dynamic 端口转发使用）。
    pub async fn open_direct_tcpip(
        &self,
        host_to_connect: String,
        port_to_connect: u32,
        originator_host: String,
        originator_port: u32,
    ) -> SshResult<russh::Channel<russh::client::Msg>> {
        self.transport
            .open_direct_tcpip(host_to_connect, port_to_connect, originator_host, originator_port)
            .await
    }

    /// 请求服务端监听指定地址端口，开始 Remote 端口转发。
    pub async fn tcpip_forward(&self, bind_address: &str, port: u32) -> SshResult<u32> {
        self.transport.tcpip_forward(bind_address, port).await
    }

    /// 取消服务端的 Remote 端口转发监听。
    pub async fn cancel_remote_forward(
        &self,
        bind_address: &str,
        port: u32,
    ) -> SshResult<()> {
        self.transport.cancel_remote_forward(bind_address, port).await
    }

    /// 获取（或懒创建）SFTP 专用传输层（64MB 大窗口）。
    ///
    /// 终端连接用 4MB 小窗口（Ctrl+C 中断时在途数据少、能快速丢弃），SFTP 需要 64MB
    /// 大窗口（rekey 期间 pending 上限 2×window，避免高带宽 × 高 RTT 下传大文件断连）。
    /// russh 的 window_size 是连接级配置、无法按 channel 区分，所以为 SFTP 单独建一条
    /// 复用同一 host / 认证 / 跳板 / 代理的 SSH 连接，两者互不拖累。
    async fn get_or_create_sftp_transport(&self) -> SshResult<Arc<SshTransport>> {
        if self.sftp_connect_cancelled.load(Ordering::SeqCst) {
            return Err(SshError::ConnectionLost("Connection disconnected".into()));
        }
        let mut guard = self.sftp_transport.lock().await;
        if self.sftp_connect_cancelled.load(Ordering::SeqCst) {
            return Err(SshError::ConnectionLost("Connection disconnected".into()));
        }
        if let Some(t) = guard.as_ref() {
            if t.is_alive() {
                return Ok(t.clone());
            }
            *guard = None;
        }
        let p = &*self.connect_params;
        let transport = tokio::select! {
            biased;
            _ = self.wait_sftp_connect_cancelled() => {
                return Err(SshError::ConnectionLost(
                    "SFTP transport creation cancelled on disconnect".into(),
                ));
            }
            res = SshTransport::connect_routed(
                p.server_id.clone(),
                p.host.clone(),
                p.port,
                &p.username,
                &p.auth,
                p.connection_timeout,
                p.jump_chain.clone(),
                p.proxy.clone(),
                TRANSFER_WINDOW_SIZE,
            ) => res?,
        };
        if self.sftp_connect_cancelled.load(Ordering::SeqCst) {
            let _ = tokio::time::timeout(Duration::from_secs(1), transport.disconnect()).await;
            return Err(SshError::ConnectionLost("Connection disconnected".into()));
        }
        let transport = Arc::new(transport);
        *guard = Some(transport.clone());
        Ok(transport)
    }

    /// 判断连接（含跳板链）是否包含需要人工交互的认证方式（2FA/OTP 或 PKCS#11 智能卡）。
    /// 此类认证无法在后台静默新建第二条专用传输连接，SFTP 应直接复用主连接。
    fn requires_interactive_sftp_reuse(params: &ConnectParams) -> bool {
        let is_interactive = |auth: &AuthMethod| {
            matches!(auth, AuthMethod::KeyboardInteractive | AuthMethod::Pkcs11 { .. })
        };
        if is_interactive(&params.auth) {
            return true;
        }
        params
            .jump_chain
            .as_ref()
            .is_some_and(|hops| hops.iter().any(|h| is_interactive(&h.auth)))
    }

    /// 使用 SFTP 专用连接（优先）或主连接（回退）创建 SFTP 会话。
    async fn open_sftp_session_with_fallback(&self) -> SshResult<russh_sftp::client::SftpSession> {
        if Self::requires_interactive_sftp_reuse(&self.connect_params) {
            tracing::info!(
                "[SFTP] {} 使用交互式/硬件认证，SFTP 会话直接复用主 SSH 连接（跳过独立二次建连）",
                self.server_id()
            );
            return FileManager::new(&self.transport).create_sftp_session().await;
        }
        match self.get_or_create_sftp_transport().await {
            Ok(sftp_transport) => {
                match FileManager::with_sftp_transport(&self.transport, &sftp_transport)
                    .create_sftp_session()
                    .await
                {
                    Ok(sftp) => Ok(sftp),
                    Err(err) => {
                        if !sftp_transport.is_alive() {
                            let mut guard = self.sftp_transport.lock().await;
                            if guard.as_ref().map_or(false, |t| Arc::ptr_eq(t, &sftp_transport)) {
                                *guard = None;
                            }
                            drop(guard);
                            if self.transport.is_alive() {
                                tracing::warn!(
                                    "[SFTP] {} 专用连接已断开 ({})，回退到主连接创建 SFTP 会话",
                                    self.server_id(),
                                    err
                                );
                                return FileManager::new(&self.transport).create_sftp_session().await;
                            }
                        }
                        Err(err)
                    }
                }
            }
            Err(err) => {
                if self.transport.is_alive() {
                    tracing::warn!(
                        "[SFTP] {} 建立专用连接失败 ({})，回退到主连接创建 SFTP 会话",
                        self.server_id(),
                        err
                    );
                    FileManager::new(&self.transport).create_sftp_session().await
                } else {
                    Err(err)
                }
            }
        }
    }

    /// Create an SFTP session over this SSH connection.
    /// 创建/获取 SFTP 子系统会话（带缓存）。
    ///
    /// 首次调用时创建新 session 并缓存；后续调用直接返回缓存的 `Arc<SftpSession>`。
    /// 所有 SFTP 方法都是 `&self`，`Arc<SftpSession>` 可安全共享。
    /// 避免每次操作都新建 channel + SftpSession（解决 session 竞争导致的超时）。
    pub async fn create_sftp_session(&self) -> SshResult<std::sync::Arc<russh_sftp::client::SftpSession>> {
        // 先检查缓存：命中时 0ms 瞬间返回，绝不等待任何锁或超时
        {
            let cache = self.sftp_cache.lock().await;
            if let Some(ref sftp) = *cache {
                return Ok(std::sync::Arc::clone(sftp));
            }
        }
        // 缓存为空需首次建连时，非 sftp 专属连接才做短时避让
        if !self.server_id().starts_with("sftp:") {
            self.wait_for_first_shell(200).await;
        }
        // 缓存为空，创建新 session（带超时、专用连接健康检查及主连接回退）
        let sftp = self.open_sftp_session_with_fallback().await?;
        let sftp = std::sync::Arc::new(sftp);
        // 放入缓存
        let mut cache = self.sftp_cache.lock().await;
        *cache = Some(std::sync::Arc::clone(&sftp));
        Ok(sftp)
    }

    /// 创建独立的 SFTP 会话（不走缓存，不复用已有 session）。
    ///
    /// 用于文件传输等长时间操作：Windows sftp-server.exe 不支持在同一 SFTP session
    /// 上交错执行 readdir + write，会导致 write 返回 SSH_FX_FAILURE。
    /// 传输使用独立 session 可与目录浏览操作互不干扰。
    /// session 用完自动 drop 时关闭 channel。
    pub async fn create_dedicated_sftp_session(&self) -> SshResult<russh_sftp::client::SftpSession> {
        if !self.server_id().starts_with("sftp:") {
            self.wait_for_first_shell(200).await;
        }
        // 走 SFTP 专用连接（64MB 大窗口），失败时自动检查健康度或回退主连接
        self.open_sftp_session_with_fallback().await
    }

    /// 清空 SFTP session 缓存，强制下次操作重建 session。
    /// 在 SFTP 操作返回连接错误时调用，让后续操作能自动恢复。
    pub async fn invalidate_sftp_cache(&self) {
        {
            let mut cache = self.sftp_cache.lock().await;
            *cache = None;
        }
        let mut guard = self.sftp_transport.lock().await;
        if let Some(t) = guard.as_ref() {
            if !t.is_alive() {
                *guard = None;
            }
        }
    }

    /// Check if this connection is still alive.
    pub fn is_connected(&self) -> bool {
        self.transport.is_alive()
    }

    /// Actively probe underlying transport liveness with timeout.
    pub async fn probe_alive(&self, timeout_dur: Duration) -> bool {
        self.transport.probe_alive(timeout_dur).await
    }

    /// Get the server ID.
    pub fn server_id(&self) -> &str {
        self.transport.server_id()
    }

    /// Disconnect by sending SSH disconnect message.
    ///
    /// 注意：本方法只在「连接丢失（心跳）/ 用户主动断开 / 应用退出」时调用，
    /// 正常 SFTP 传输期间不会触发，因此不会打断进行中的文件传输。
    pub async fn disconnect(&self) {
        // 先广播取消正在进行的 SFTP 专用连接建连（如慢握手/2FA），避免下方加锁永久挂起
        self.sftp_connect_cancelled.store(true, Ordering::SeqCst);
        self.sftp_connect_cancel_notify.notify_waiters();
        crate::ssh::auth_interaction::AuthInteractionRegistry::global()
            .cancel_for_server(self.server_id());

        // 一并断开 SFTP 专用连接（独立连接，避免泄漏）。
        // 加超时保护：即使建连或断开无响应，也不让断开流程永久挂起。
        if let Ok(mut guard) =
            tokio::time::timeout(Duration::from_millis(500), self.sftp_transport.lock()).await
        {
            if let Some(t) = guard.take() {
                let _ = tokio::time::timeout(Duration::from_secs(3), t.disconnect()).await;
            }
        }
        self.transport.disconnect().await;
    }

    /// Send a keepalive / check connection health without opening a channel (avoids MaxSessions competition).
    pub async fn keepalive_send(&self) -> SshResult<()> {
        if !self.is_connected() {
            return Err(SshError::NotConnected(self.server_id().to_string()));
        }
        Ok(())
    }

    /// Application heartbeat：返回一个 CancelToken，配合 manager 启动后台 ping 任务
    pub fn start_heartbeat(&self) -> Arc<AtomicBool> {
        // 复位并返回一个新的取消标记
        self.heartbeat_cancel.store(false, Ordering::Relaxed);
        self.heartbeat_cancel.clone()
    }

    /// 停止心跳任务（设置取消标记）
    pub fn stop_heartbeat(&self) {
        self.heartbeat_cancel.store(true, Ordering::Relaxed);
    }

    /// 心跳任务是否已被请求取消
    pub fn is_heartbeat_cancelled(&self) -> bool {
        self.heartbeat_cancel.load(Ordering::Relaxed)
    }

    /// Transport 引用（供 shell/tail 直接使用）
    pub fn transport(&self) -> &SshTransport {
        &self.transport
    }

    /// 获取服务端在 SSH 用户认证阶段发送的欢迎词（SSH_MSG_USERAUTH_BANNER）
    pub fn auth_banner(&self) -> Option<String> {
        self.transport.auth_banner()
    }
}

/// Determine if a host is on the intranet (private network / local)
#[allow(dead_code)]
pub async fn is_intranet_host(host: &str) -> bool {
    let host_lower = host.to_lowercase();
    if host_lower == "localhost"
        || host_lower.ends_with(".local")
        || host_lower.ends_with(".lan")
        || host_lower.ends_with(".internal")
        || host_lower.ends_with(".home")
    {
        return true;
    }

    // Try parsing as raw IP first
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(ipv4) => ipv4.is_loopback() || ipv4.is_private() || ipv4.is_link_local(),
            std::net::IpAddr::V6(ipv6) => {
                ipv6.is_loopback()
                    || (ipv6.segments()[0] & 0xfe00) == 0xfc00
                    || (ipv6.segments()[0] & 0xffc0) == 0xfe80
            }
        };
    }

    // Try resolving host via DNS
    let addr_str = format!("{}:22", host);
    if let Ok(mut addrs) = tokio::net::lookup_host(&addr_str).await {
        if let Some(socket_addr) = addrs.next() {
            let ip = socket_addr.ip();
            return match ip {
                std::net::IpAddr::V4(ipv4) => ipv4.is_loopback() || ipv4.is_private() || ipv4.is_link_local(),
                std::net::IpAddr::V6(ipv6) => {
                    ipv6.is_loopback()
                        || (ipv6.segments()[0] & 0xfe00) == 0xfc00
                        || (ipv6.segments()[0] & 0xffc0) == 0xfe80
                }
            };
        }
    }

    false
}

/// Test TCP connectivity to a host:port (no SSH) and verify SSH banner.
///
/// 探测策略（降低在线设备被误判为离线的概率）：
/// 1. TCP 连接建立即认为端口可达（首要判据）
/// 2. 尝试读取 SSH banner 作为辅助验证，但不作为硬性判据
///    原因：Windows sshd 启动慢、Defender 扫描、防火墙/代理缓冲 banner、
///    高负载连接队列拥塞等场景下 banner 可能延迟到达，严格校验会导致误判
/// 3. 超时分层：连接超时 + banner 读取超时独立计算，避免叠加截断
pub async fn test_tcp_connection(host: &str, port: u16, timeout_secs: u64) -> bool {
    use tokio::io::AsyncReadExt;
    let addr = format!("{}:{}", host, port);
    let connect_dur = Duration::from_secs(timeout_secs);

    // 第一层：TCP 连接可达性（主要判据）
    // 连接成功即认为端口开放，即使后续 banner 读取失败也不轻易判定离线
    let connect_result = timeout(connect_dur, TcpStream::connect(&addr)).await;
    let mut stream = match connect_result {
        Ok(Ok(s)) => s,
        _ => return false, // 连接超时或被拒绝，判定离线
    };

    // 第二层：尝试读取 SSH banner（辅助验证，失败不影响判定）
    // 给 2 秒读取窗口：覆盖 Windows sshd 启动慢、网络抖动等场景
    // 读取到非 SSH banner（如代理错误页）也不改判，因为 TCP 端口确实可达
    let mut buf = [0u8; 4];
    let _ = tokio::time::timeout(Duration::from_millis(2000), stream.read(&mut buf)).await;
    // 忽略读取结果：TCP 连接已建立即判定在线
    true
}

/// 私钥路径校验的回归测试。
///
/// 该函数是加载本地私钥前的唯一闸门：绕过它既能读取任意系统文件，
/// 也能让恶意路径流入日志或命令拼接。
#[cfg(test)]
mod key_path_tests {
    use super::{validate_and_canonicalize_key_path, SshError};
    use std::path::PathBuf;

    /// 断言被拒绝，并返回 AuthFailed 的错误文本以便核对具体原因
    fn rejection(r: Result<PathBuf, SshError>) -> String {
        match r {
            Ok(p) => panic!("expected rejection, got Ok({})", p.display()),
            Err(SshError::AuthFailed(msg)) => msg,
            Err(e) => panic!("expected AuthFailed, got {e:?}"),
        }
    }

    #[test]
    fn rejects_empty_path() {
        assert!(rejection(validate_and_canonicalize_key_path("")).contains("empty"));
    }

    #[test]
    fn rejects_null_byte() {
        assert!(rejection(validate_and_canonicalize_key_path("a\0b")).contains("null byte"));
    }

    #[test]
    fn rejects_control_characters() {
        for p in ["a\u{1}b", "a\u{7f}b"] {
            assert!(
                rejection(validate_and_canonicalize_key_path(p)).contains("control characters"),
                "payload: {p:?}"
            );
        }
    }

    #[test]
    fn tabs_are_not_treated_as_control_characters() {
        // tab 明确放行，会继续走"文件不存在"分支
        let r = validate_and_canonicalize_key_path("qshell-no-such-key\tx");
        assert!(rejection(r).contains("not found"));
    }

    #[test]
    fn rejects_command_substitution() {
        assert!(rejection(validate_and_canonicalize_key_path("$(whoami)"))
            .contains("command substitution"));
        assert!(
            rejection(validate_and_canonicalize_key_path("`id`")).contains("command substitution")
        );
        assert!(rejection(validate_and_canonicalize_key_path("/tmp/$(id)/key"))
            .contains("command substitution"));
    }

    #[test]
    fn rejects_shell_metacharacters() {
        for p in ["a;b", "a|b", "a&b"] {
            assert!(
                rejection(validate_and_canonicalize_key_path(p)).contains("shell metacharacter"),
                "payload: {p:?}"
            );
        }
        // 换行/回车属于控制字符，会被更早的一道闸拦下
        for p in ["a\nb", "a\rb"] {
            assert!(
                rejection(validate_and_canonicalize_key_path(p)).contains("control characters"),
                "payload: {p:?}"
            );
        }
    }

    #[test]
    fn rejects_missing_file() {
        let missing = std::env::temp_dir().join("qshell-no-such-private-key-1765432");
        let msg = rejection(validate_and_canonicalize_key_path(missing.to_str().unwrap()));
        assert!(msg.contains("not found"));
    }

    #[test]
    fn rejects_directory() {
        let dir = std::env::temp_dir();
        let msg = rejection(validate_and_canonicalize_key_path(dir.to_str().unwrap()));
        assert!(msg.contains("regular file"));
    }

    #[test]
    fn accepts_regular_file_and_returns_absolute_canonical_path() {
        let dir = std::env::temp_dir().join(format!("qshell-key-ok-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let key = dir.join("id_ed25519");
        std::fs::write(&key, b"-----BEGIN OPENSSH PRIVATE KEY-----\n").unwrap();

        let resolved = validate_and_canonicalize_key_path(key.to_str().unwrap()).unwrap();
        assert!(resolved.is_absolute());
        assert_eq!(resolved.file_name().unwrap(), "id_ed25519");
        assert!(!resolved.to_string_lossy().contains(".."));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn resolves_dotdot_segments() {
        let dir = std::env::temp_dir().join(format!("qshell-key-dotdot-{}", std::process::id()));
        let nested = dir.join("a").join("b");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("key.pem"), b"x").unwrap();

        // 路径里带 `..`，canonicalize 必须把它消掉后再返回
        let with_dotdot = dir.join("a").join("b").join("..").join("b").join("key.pem");
        let resolved = validate_and_canonicalize_key_path(with_dotdot.to_str().unwrap()).unwrap();
        assert_eq!(
            resolved,
            std::fs::canonicalize(nested.join("key.pem")).unwrap()
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(test)]
mod kbdint_tests {
    use super::SshTransport;
    use russh::client::AuthResult;
    use russh::{MethodKind, MethodSet};

    #[test]
    fn test_should_continue_with_kbdint_on_partial_success() {
        let partial = AuthResult::Failure {
            remaining_methods: MethodSet::from(&[MethodKind::KeyboardInteractive][..]),
            partial_success: true,
        };
        assert_eq!(SshTransport::should_continue_with_kbdint(&partial, false), Some(true));
        assert_eq!(SshTransport::should_continue_with_kbdint(&partial, true), Some(true));
    }

    #[test]
    fn test_should_not_continue_kbdint_for_key_without_partial_success() {
        let rejected = AuthResult::Failure {
            remaining_methods: MethodSet::from(
                &[MethodKind::KeyboardInteractive, MethodKind::Password][..],
            ),
            partial_success: false,
        };
        assert_eq!(SshTransport::should_continue_with_kbdint(&rejected, false), None);
        assert_eq!(SshTransport::should_continue_with_kbdint(&rejected, true), Some(false));
    }

    #[test]
    fn test_is_plain_password_prompt_rejects_otp_prompts() {
        assert!(SshTransport::is_plain_password_prompt("Password:", false));
        assert!(!SshTransport::is_plain_password_prompt("Password:", true));
        assert!(!SshTransport::is_plain_password_prompt("One-time password (OTP):", false));
        assert!(!SshTransport::is_plain_password_prompt("Verification code:", false));
    }
}

