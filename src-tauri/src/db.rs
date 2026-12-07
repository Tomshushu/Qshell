use rusqlite::{params, Connection, Result as SqliteResult};
use serde::{Deserialize, Serialize};
use std::sync::{LazyLock, Mutex, OnceLock};
use uuid::Uuid;
use chrono::Utc;

use crate::crypto;

const PASSWORD_PLACEHOLDER: &str = "\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}"; // "•••••"

/// 顶级分组「主机」的固定 ID；所有未分组服务器及新建分组默认归属它，形成单一树根。
const HOST_GROUP_ID: &str = "host";
/// 顶级分组「主机」的默认名称。
const HOST_GROUP_NAME: &str = "主机";

// ============================================================================
// 自定义反序列化
// ============================================================================

/// tags 字段自定义反序列化。
///
/// 前端发送的 tags 是数组（如 `["tag1","tag2"]`），但数据库存储为 JSON 字符串。
/// Electron 版在 ipc.js 中通过 `JSON.stringify(server.tags || [])` 转换，
/// Tauri 版在反序列化边界统一处理：接受 String 或 Array，均转为 String。
fn deserialize_tags<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value: Option<serde_json::Value> = Option::deserialize(deserializer)?;
    match value {
        None => Ok(None),
        Some(serde_json::Value::String(s)) => Ok(Some(s)),
        Some(other) => Ok(Some(other.to_string())),
    }
}

/// serde 默认值：连接目标类型，缺省时回退为 linux（兼容旧数据）。
fn default_target_type() -> String {
    "linux".to_string()
}

/// serde 默认值：连接协议，缺省时回退为 ssh（兼容旧数据）。
fn default_protocol() -> String {
    "ssh".to_string()
}

/// serde 默认值：SSH 认证方式，缺省时回退为 password。
fn default_auth_type() -> Option<String> {
    Some("password".to_string())
}

/// serde 默认值：空 JSON 数组字符串。
fn default_empty_array() -> String {
    "[]".to_string()
}

/// serde 默认值：启用的协议列表，缺省时回退为 ["ssh"]（兼容旧数据）。
fn default_protocols() -> String {
    "[\"ssh\"]".to_string()
}

/// serde 默认值：RDP 端口，缺省时回退为 3389。
fn default_rdp_port() -> i32 {
    3389
}

/// serde 默认值：VNC 端口，缺省时回退为 5900。
fn default_vnc_port() -> i32 {
    5900
}

/// serde 默认值：BMC Redfish HTTPS 端口，缺省时回退为 443。
fn default_bmc_port() -> i32 {
    443
}

/// BMC TLS 校验默认开启；自签名设备必须由用户显式选择允许不受信任证书。
fn default_bmc_allow_invalid_certs() -> bool {
    false
}

// ============================================================================
// Data structures
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: i32,
    pub username: String,
    pub auth_type: String,
    pub password: Option<String>,
    pub private_key_path: Option<String>,
    pub private_key_passphrase: Option<String>,
    /// SSH Agent 认证：指定 agent 中的具体身份（OpenSSH 公钥字符串 `ssh-ed25519 AAAA...`）。
    /// 为 None 时使用 agent 中的第一个身份。
    #[serde(default)]
    pub agent_identity: Option<String>,
    /// OpenSSH 证书认证：证书文件路径（`*-cert.pub`）。
    /// 配合 `private_key_path`（私钥）+ `private_key_passphrase`（如加密）使用。
    #[serde(default)]
    pub certificate_path: Option<String>,
    /// 关联的 SSH 密钥 ID（指向 `ssh_keys` 表 `id`）。
    /// 阶段 3 content-based 连接：设置后，`ssh_connect` 优先通过此 id 调用
    /// `ssh_keys_get_raw` 加载解密后的私钥/证书内容 + passphrase 进行连接，
    /// 不再依赖 `private_key_path` / `private_key_passphrase` / `certificate_path` 字段。
    /// 为 None 时回退到旧的路径模式（兼容已有数据）。
    #[serde(default)]
    pub ssh_key_id: Option<String>,
    /// 是否启用 SSH Agent 转发（AllowAgentForwarding，默认关闭，存在远端信任边界风险）
    #[serde(default)]
    pub forward_agent: bool,
    /// 是否启用 SSH X11 图形转发（默认关闭）
    #[serde(default)]
    pub x11_forwarding: bool,
    /// 关联的全局身份凭证 ID（指向 `auth_profiles` 表 `id`；None 表示使用服务器独立认证配置）
    #[serde(default)]
    pub auth_profile_id: Option<String>,
    /// 单服务器终端 TERM 类型覆写（None 表示继承全局 `terminalType` 设置）
    #[serde(default)]
    pub terminal_type: Option<String>,
    /// 自定义会话图标：预设图标 ID、emoji 或 `data:image/...` 数据 URL（None 表示按默认规则渲染）
    #[serde(default)]
    pub icon: Option<String>,
    pub tags: String,
    pub notes: Option<String>,
    pub connection_timeout: i32,
    pub favorite: bool,
    pub status: String,
    pub last_accessed_at: Option<i64>,
    pub os_type: Option<String>,
    pub os_info: Option<String>,
    /// 最后一次断开连接的时间（运行时状态由 SshManager 维护，DB 仅记录历史）
    pub last_disconnected_at: Option<i64>,
    /// 最后一次错误信息（如认证失败/网络不可达），便于用户排查
    pub last_error: Option<String>,
    /// 连接目标类型（linux/windows/network/unix/bmc/xinchuang），默认 linux
    #[serde(default = "default_target_type")]
    pub target_type: String,
    /// 连接协议（ssh/winrm/telnet/vnc），默认 ssh
    #[serde(default = "default_protocol")]
    pub protocol: String,
    /// 用户启用的协议列表（JSON 数组字符串，如 `["ssh","rdp"]`），默认 ["ssh"]
    /// 用于工作区按协议显示对应标签页（SSH→终端/SFTP，RDP→远程桌面）
    #[serde(default = "default_protocols")]
    pub protocols: String,
    /// RDP 端口，默认 3389
    #[serde(default = "default_rdp_port")]
    pub rdp_port: i32,
    /// VNC 端口，默认 5900
    #[serde(default = "default_vnc_port")]
    pub vnc_port: i32,
    /// VNC 独立密码（加密存储；为 None 时回退复用主密码）
    #[serde(default)]
    pub vnc_password: Option<String>,
    /// BMC Redfish HTTPS 端口，默认 443
    #[serde(default = "default_bmc_port")]
    pub bmc_port: i32,
    /// 是否允许 HTTPS 设备使用自签名/无效 TLS 证书，默认关闭。
    /// 列名是 BMC 时代的遗留命名，语义已泛化到所有 HTTPS 设备（决策 4）；
    /// 保留物理列名可避免迁移已有数据，对外统一通过 `allow_invalid_tls_certs()` 读取。
    #[serde(default = "default_bmc_allow_invalid_certs")]
    pub bmc_allow_invalid_certs: bool,
    /// 遗留的代理 ID 列表字段。为兼容旧数据库保留，但连接流程不再读取。
    #[serde(default = "default_empty_array")]
    pub proxy_ids: String,
    /// 遗留的默认代理 ID 字段。为兼容旧数据库保留，但连接流程不再读取。
    #[serde(default)]
    pub default_proxy_id: Option<String>,
    /// 遗留的隧道 ID 列表字段。为兼容旧数据库保留，但连接流程不再读取。
    #[serde(default = "default_empty_array")]
    pub tunnel_ids: String,
    /// 内联代理配置（JSON 字符串，加密存储于 DB，随服务器保存）。
    /// 形如 `{"type":"ssh_jump","host":"...","port":22,...}`，type=none 表示直连。
    /// 为空/缺失时表示直连，不再回退到独立代理资源。
    #[serde(default)]
    pub proxy_config: Option<String>,
    /// 内联隧道（端口转发）配置（JSON 数组字符串，明文存储）。
    /// 形如 `[{"type":"local","bindAddress":"127.0.0.1","bindPort":8080,"targetHost":"localhost","targetPort":80}]`。
    /// 连接成功后自动启动。为空/缺失时不启动隧道。
    #[serde(default)]
    pub tunnels_config: Option<String>,
    #[serde(default)]
    pub keys_config: Option<String>,
    #[serde(default)]
    pub serial_config: Option<String>,
    /// 文件传输配置（JSON 字符串，加密存储）：支持 SFTP（默认复用 SSH）/ FTP / FTPS。
    #[serde(default)]
    pub file_transfer_config: Option<String>,
    /// 设备专属凭据配置（JSON 字符串，加密存储）：token / kubeconfig / VNC 密码等。
    /// Phase 0 预留给未来的 HTTPS / 容器 / 外部启动器设备；现有设备不使用。
    #[serde(default)]
    pub credentials_config: Option<String>,
    /// 登录自动化与交互式会话脚本配置（Send-Expect，JSON 字符串，加密存储）
    #[serde(default)]
    pub logon_scripts_config: Option<String>,
    /// 自动化会话日志落盘配置（JSON 字符串）
    #[serde(default)]
    pub session_logging_config: Option<String>,
    /// RDP 高级连接与重定向配置（JSON 字符串）
    #[serde(default)]
    pub rdp_config: Option<String>,
    /// 所属服务器分组 ID（指向 server_groups 表 id），NULL 表示未分组
    #[serde(default)]
    pub group_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    /// 回收站删除时间（毫秒时间戳）；NULL 表示正常，非 NULL 表示待删除
    #[serde(default)]
    pub deleted_at: Option<i64>,
}

impl Server {
    /// 泛化入口：所有 HTTPS 设备统一通过此方法读取证书校验开关。
    pub fn allow_invalid_tls_certs(&self) -> bool {
        self.bmc_allow_invalid_certs
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub host: String,
    pub port: Option<i32>,
    pub username: String,
    pub auth_type: Option<String>,
    pub password: Option<String>,
    pub private_key_path: Option<String>,
    pub private_key_passphrase: Option<String>,
    #[serde(default)]
    pub agent_identity: Option<String>,
    #[serde(default)]
    pub certificate_path: Option<String>,
    /// 关联的 SSH 密钥 ID（指向 `ssh_keys` 表）。None 时回退路径模式。
    #[serde(default)]
    pub ssh_key_id: Option<String>,
    #[serde(default)]
    pub forward_agent: Option<bool>,
    #[serde(default)]
    pub x11_forwarding: Option<bool>,
    /// 绑定的全局身份凭证 ID（指向 `auth_profiles` 表）
    #[serde(default)]
    pub auth_profile_id: Option<String>,
    /// 单服务器终端 TERM 类型覆写
    #[serde(default)]
    pub terminal_type: Option<String>,
    /// 自定义会话图标（预设 ID / emoji / data URL）
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(deserialize_with = "deserialize_tags", default)]
    pub tags: Option<String>,
    pub notes: Option<String>,
    pub connection_timeout: Option<i32>,
    pub favorite: Option<bool>,
    pub status: Option<String>,
    pub os_type: Option<String>,
    pub os_info: Option<String>,
    /// 连接目标类型，缺省 linux（None 时由 servers_add 回退）
    pub target_type: Option<String>,
    /// 连接协议，缺省 ssh（None 时由 servers_add 回退）
    pub protocol: Option<String>,
    /// 用户启用的协议列表（JSON 数组字符串），缺省 ["ssh"]
    #[serde(deserialize_with = "deserialize_tags", default)]
    pub protocols: Option<String>,
    pub rdp_port: Option<i32>,
    #[serde(default)]
    pub vnc_port: Option<i32>,
    #[serde(default)]
    pub vnc_password: Option<String>,
    pub bmc_port: Option<i32>,
    #[serde(default)]
    pub bmc_allow_invalid_certs: Option<bool>,
    /// 泛化后的 TLS 开关（新前端/新导出文件写入）；为 None 时回退读取旧字段。
    #[serde(default)]
    pub tls_allow_invalid_certs: Option<bool>,
    /// 关联的代理 ID 列表（JSON 数组字符串）
    #[serde(default)]
    pub proxy_ids: Option<String>,
    /// 默认代理 ID
    #[serde(default)]
    pub default_proxy_id: Option<String>,
    /// 关联的隧道 ID 列表（JSON 数组字符串）
    #[serde(default)]
    pub tunnel_ids: Option<String>,
    /// 内联代理配置（JSON 字符串，加密存储）。None 表示不设置。
    #[serde(default)]
    pub proxy_config: Option<String>,
    /// 内联隧道配置（JSON 数组字符串）。None 表示不设置。
    #[serde(default)]
    pub tunnels_config: Option<String>,
    #[serde(default)]
    pub keys_config: Option<String>,
    #[serde(default)]
    pub serial_config: Option<String>,
    /// 文件传输配置（JSON 字符串，加密存储）：支持 SFTP（默认复用 SSH）/ FTP / FTPS。
    #[serde(default)]
    pub file_transfer_config: Option<String>,
    /// 设备专属凭据配置（JSON 字符串，加密存储）：token / kubeconfig / VNC 密码等。
    /// Phase 0 预留给未来的 HTTPS / 容器 / 外部启动器设备；现有设备不使用。
    #[serde(default)]
    pub credentials_config: Option<String>,
    #[serde(default)]
    pub logon_scripts_config: Option<String>,
    #[serde(default)]
    pub session_logging_config: Option<String>,
    /// RDP 高级连接与重定向配置（JSON 字符串）
    #[serde(default)]
    pub rdp_config: Option<String>,
    /// 所属分组 ID（None 表示未分组）
    #[serde(default)]
    pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerUpdate {
    pub name: Option<String>,
    pub host: Option<String>,
    pub port: Option<i32>,
    pub username: Option<String>,
    pub auth_type: Option<String>,
    pub password: Option<String>,
    pub private_key_path: Option<String>,
    pub private_key_passphrase: Option<String>,
    #[serde(default)]
    pub agent_identity: Option<String>,
    #[serde(default)]
    pub certificate_path: Option<String>,
    #[serde(default)]
    pub ssh_key_id: Option<String>,
    #[serde(default)]
    pub forward_agent: Option<bool>,
    #[serde(default)]
    pub x11_forwarding: Option<bool>,
    /// 绑定的全局身份凭证 ID（指向 `auth_profiles` 表）
    #[serde(default)]
    pub auth_profile_id: Option<String>,
    /// 单服务器终端 TERM 类型覆写
    #[serde(default)]
    pub terminal_type: Option<String>,
    /// 自定义会话图标（预设 ID / emoji / data URL）
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(deserialize_with = "deserialize_tags", default)]
    pub tags: Option<String>,
    pub notes: Option<String>,
    pub connection_timeout: Option<i32>,
    pub favorite: Option<bool>,
    pub status: Option<String>,
    pub os_type: Option<String>,
    pub os_info: Option<String>,
    pub last_accessed_at: Option<i64>,
    pub last_disconnected_at: Option<i64>,
    pub last_error: Option<String>,
    pub target_type: Option<String>,
    pub protocol: Option<String>,
    #[serde(deserialize_with = "deserialize_tags", default)]
    pub protocols: Option<String>,
    pub rdp_port: Option<i32>,
    #[serde(default)]
    pub vnc_port: Option<i32>,
    #[serde(default)]
    pub vnc_password: Option<String>,
    pub bmc_port: Option<i32>,
    #[serde(default)]
    pub bmc_allow_invalid_certs: Option<bool>,
    /// 泛化后的 TLS 开关（新前端/新导出文件写入）；为 None 时回退读取旧字段。
    #[serde(default)]
    pub tls_allow_invalid_certs: Option<bool>,
    /// 关联的代理 ID 列表（JSON 数组字符串；None 表示不修改）
    #[serde(default)]
    pub proxy_ids: Option<String>,
    /// 默认代理 ID（None 表示不修改，空字符串表示清除）
    #[serde(default)]
    pub default_proxy_id: Option<String>,
    /// 关联的隧道 ID 列表（JSON 数组字符串；None 表示不修改）
    #[serde(default)]
    pub tunnel_ids: Option<String>,
    /// 内联代理配置（JSON 字符串；None 表示不修改，空字符串表示清除）
    #[serde(default)]
    pub proxy_config: Option<String>,
    /// 内联隧道配置（JSON 数组字符串；None 表示不修改）
    #[serde(default)]
    pub tunnels_config: Option<String>,
    /// 内联密钥配置（JSON 数组字符串；None 表示不修改）
    #[serde(default)]
    pub keys_config: Option<String>,
    /// 串口配置（JSON 字符串；None 表示不修改）
    #[serde(default)]
    pub serial_config: Option<String>,
    /// 文件传输配置（JSON 字符串，加密存储）：支持 SFTP（默认复用 SSH）/ FTP / FTPS。
    #[serde(default)]
    pub file_transfer_config: Option<String>,
    /// 设备专属凭据配置（JSON 字符串，加密存储）：token / kubeconfig / VNC 密码等。
    /// Phase 0 预留给未来的 HTTPS / 容器 / 外部启动器设备；现有设备不使用。
    #[serde(default)]
    pub credentials_config: Option<String>,
    #[serde(default)]
    pub logon_scripts_config: Option<String>,
    #[serde(default)]
    pub session_logging_config: Option<String>,
    /// RDP 高级连接与重定向配置（JSON 字符串）
    #[serde(default)]
    pub rdp_config: Option<String>,
    /// 所属分组 ID（None 表示不修改，空字符串表示移出到根目录）
    #[serde(default)]
    pub group_id: Option<String>,
}

/// 批量编辑服务器补丁（`servers_batch_update` 使用，单事务原子执行）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerBatchPatch {
    /// 目标分组 ID（Some("") 归入根分组，Some(id) 移至指定分组，None 不修改）
    #[serde(default)]
    pub group_id: Option<String>,
    /// 标签调整模式: "add" | "remove" | "replace"
    #[serde(default)]
    pub tags_mode: Option<String>,
    /// 标签列表
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    /// 连接超时（秒，1..=300）
    #[serde(default)]
    pub connection_timeout: Option<i32>,
    /// SSH Agent 转发开关
    #[serde(default)]
    pub forward_agent: Option<bool>,
    /// SSH X11 图形转发开关
    #[serde(default)]
    pub x11_forwarding: Option<bool>,
    /// 绑定的全局身份凭证 ID（Some("") 解除绑定，Some(id) 绑定，None 不修改）
    #[serde(default)]
    pub auth_profile_id: Option<String>,
    /// 单服务器终端 TERM 类型覆写（Some("") 恢复继承全局设置，None 不修改）
    #[serde(default)]
    pub terminal_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogBookmark {
    pub id: String,
    pub server_id: String,
    pub path: String,
    pub alias: String,
    pub created_at: i64,
}

// ============================================================================
// Internal helpers
// ============================================================================

/// Global database path (set once during app setup).
static DB_PATH: OnceLock<String> = OnceLock::new();

/// Global master key for password encryption (set once during app setup).
///
/// 改造说明（方案 A）：
/// - 旧实现使用 `String` 类型的 encryption_key + argon2id 派生 AES key（1.3s/次）
/// - 新实现直接持有 32 字节随机 master_key（来自 OS keychain）
/// - 数据库密码用 master_key + AES-256-GCM 加密，单次 <1ms
static MASTER_KEY: OnceLock<crate::crypto::MasterKey> = OnceLock::new();

/// Set the master key global. Called once during app setup.
/// Subsequent calls are no-ops (first-set wins).
pub fn set_master_key(key: crate::crypto::MasterKey) {
    let _ = MASTER_KEY.set(key);
}

/// Get the master key as &'static reference (panics if not initialized).
pub fn master_key() -> &'static crate::crypto::MasterKey {
    MASTER_KEY
        .get()
        .expect("master key not initialized")
}

/// Get the database path as &'static str (panics if not initialized).
fn db_path() -> &'static str {
    DB_PATH
        .get()
        .expect("db path not initialized")
        .as_str()
}

/// Global connection pool: caches a single Connection per db_path.
/// For a desktop app with a single database file, one cached connection is
/// sufficient and avoids the overhead of opening a new connection on every call.
/// Access is serialized via the Mutex, which is the desired behaviour for SQLite.
static DB_CONN: LazyLock<Mutex<Option<(String, Connection)>>> =
    LazyLock::new(|| Mutex::new(None));

/// RAII guard that holds the Mutex lock and derefs to the cached `Connection`.
pub(crate) struct DbGuard<'a> {
    guard: std::sync::MutexGuard<'a, Option<(String, Connection)>>,
}

impl<'a> std::ops::Deref for DbGuard<'a> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        // SAFETY: `get_conn` guarantees the entry is `Some` before returning.
        &self.guard.as_ref().expect("db connection not initialized").1
    }
}

/// Acquire the cached connection, opening (and caching) a new one on first use.
/// Recovers from a poisoned mutex by reusing the inner data.
pub(crate) fn get_conn() -> Result<DbGuard<'static>, String> {
    let db_path = db_path();
    let mut guard = DB_CONN.lock().unwrap_or_else(|e| e.into_inner());

    let need_reopen = match guard.as_ref() {
        Some((cached_path, _)) => cached_path != db_path,
        None => true,
    };

    if need_reopen {
        let conn = Connection::open(db_path)
            .map_err(|e| format!("Failed to open database: {}", e))?;
        // foreign_keys is a per-connection pragma; set it every time we open.
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| format!("Failed to enable foreign keys: {}", e))?;
        *guard = Some((db_path.to_string(), conn));
    }

    Ok(DbGuard { guard })
}

fn create_tables(conn: &Connection) -> SqliteResult<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS servers (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            host TEXT NOT NULL,
            port INTEGER DEFAULT 22,
            username TEXT NOT NULL,
            auth_type TEXT DEFAULT 'password',
            password TEXT,
            private_key_path TEXT,
            private_key_passphrase TEXT,
            agent_identity TEXT,
            certificate_path TEXT,
            tags TEXT DEFAULT '[]',
            notes TEXT,
            connection_timeout INTEGER DEFAULT 15,
            favorite INTEGER DEFAULT 0,
            status TEXT DEFAULT 'unknown',
            last_accessed_at INTEGER,
            os_type TEXT,
            os_info TEXT,
            last_disconnected_at INTEGER,
            last_error TEXT,
            target_type TEXT DEFAULT 'linux',
            protocol TEXT DEFAULT 'ssh',
            protocols TEXT DEFAULT '[\"ssh\"]',
            rdp_port INTEGER DEFAULT 3389,
            vnc_port INTEGER DEFAULT 5900,
            vnc_password TEXT,
            bmc_port INTEGER DEFAULT 443,
            bmc_allow_invalid_certs INTEGER DEFAULT 0,
            forward_agent INTEGER DEFAULT 0,
            x11_forwarding INTEGER DEFAULT 0,
            auth_profile_id TEXT,
            ssh_key_id TEXT,
            proxy_ids TEXT DEFAULT '[]',
            default_proxy_id TEXT,
            tunnel_ids TEXT DEFAULT '[]',
            proxy_config TEXT,
            tunnels_config TEXT,
            keys_config TEXT,
            serial_config TEXT,
            file_transfer_config TEXT,
            credentials_config TEXT,
            logon_scripts_config TEXT,
            session_logging_config TEXT,
            rdp_config TEXT,
            terminal_type TEXT,
            icon TEXT,
            group_id TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            deleted_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS log_bookmarks (
            id TEXT PRIMARY KEY,
            server_id TEXT NOT NULL,
            path TEXT NOT NULL,
            alias TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS known_hosts (
            host TEXT NOT NULL,
            port INTEGER NOT NULL,
            key_type TEXT NOT NULL,
            key_value TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (host, port, key_type)
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
            id TEXT PRIMARY KEY,
            timestamp INTEGER NOT NULL,
            log_type TEXT NOT NULL,
            server_name TEXT,
            event TEXT NOT NULL,
            status TEXT NOT NULL,
            details TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs(timestamp);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_type ON audit_logs(log_type);

        CREATE TABLE IF NOT EXISTS ssh_keys (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            key_type TEXT NOT NULL DEFAULT 'private',
            private_key_path TEXT,
            private_key_content TEXT,
            private_key_passphrase TEXT,
            public_key TEXT,
            certificate_path TEXT,
            certificate_content TEXT,
            notes TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS proxies (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            proxy_type TEXT NOT NULL DEFAULT 'ssh_jump',
            host TEXT NOT NULL,
            port INTEGER NOT NULL DEFAULT 22,
            username TEXT,
            auth_type TEXT DEFAULT 'password',
            password TEXT,
            private_key_path TEXT,
            private_key_passphrase TEXT,
            agent_identity TEXT,
            certificate_path TEXT,
            ssh_key_id TEXT,
            proxy_username TEXT,
            proxy_password TEXT,
            notes TEXT,
            connection_timeout INTEGER DEFAULT 30,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tunnels (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            tunnel_type TEXT NOT NULL DEFAULT 'local',
            bind_address TEXT NOT NULL DEFAULT '127.0.0.1',
            local_port INTEGER NOT NULL,
            remote_host TEXT,
            remote_port INTEGER,
            notes TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS server_groups (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            parent_id TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_server_groups_parent ON server_groups(parent_id);

        CREATE TABLE IF NOT EXISTS tags (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS compose_projects (
            id TEXT PRIMARY KEY,
            server_id TEXT NOT NULL,
            name TEXT NOT NULL,
            project_dir TEXT NOT NULL,
            config_file TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_compose_projects_server ON compose_projects(server_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_compose_projects_unique
            ON compose_projects(server_id, project_dir, config_file);

        CREATE TABLE IF NOT EXISTS network_runs (
            id TEXT PRIMARY KEY,
            server_id TEXT NOT NULL,
            spec_json TEXT NOT NULL,
            spec_fingerprint TEXT NOT NULL,
            status TEXT NOT NULL,
            started_at INTEGER NOT NULL,
            finished_at INTEGER,
            steps_json TEXT NOT NULL DEFAULT '[]',
            verdict_json TEXT,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_net_runs_server_time ON network_runs(server_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_net_runs_fp ON network_runs(server_id, spec_fingerprint);

        CREATE TABLE IF NOT EXISTS secret_vault (
            key TEXT PRIMARY KEY,
            encrypted_value TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );
        "
    )?;
    apply_schema_migrations(conn)?;
    ensure_host_group(conn)?;
    // servers.group_id 的索引必须在迁移补列之后再建：
    // 老库 servers 表已存在时 CREATE TABLE IF NOT EXISTS 不会新增列，
    // 先建索引会因列不存在而失败（panic: no such column: group_id）。
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_servers_group_id ON servers(group_id)",
        [],
    )?;
    Ok(())
}

/// 当前数据库结构版本号（通过 SQLite 内置 `PRAGMA user_version` 追踪）。
/// v2：新增全局身份凭证表 `auth_profiles` 与 `servers.auth_profile_id` 关联列。
/// v3：为 `servers` 表新增单服务器终端 `terminal_type` 列。
/// v4：修复已处于 v1/v2/v3 的历史库补齐遗漏的 `servers.forward_agent` 等列。
/// v6：新增 `servers.rdp_config` 列以持久化每台服务器的 RDP 高级启动与重定向配置。
/// v7：新增 `servers.x11_forwarding` 列以支持每台服务器的 SSH X11 图形转发开关。
pub const CURRENT_SCHEMA_VERSION: i32 = 8;

pub(crate) fn read_schema_version(conn: &Connection) -> SqliteResult<i32> {
    conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i32>(0))
}

fn write_schema_version(conn: &Connection, version: i32) -> SqliteResult<()> {
    conn.pragma_update(None, "user_version", version)
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> SqliteResult<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({})", table))?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
    for name in rows {
        if name? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn table_exists(conn: &Connection, table: &str) -> SqliteResult<bool> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![table],
        |row| row.get(0),
    )?;
    Ok(count > 0)
}

/// 幂等补列：表不存在则跳过（老库可能无此表）；列已存在则跳过（duplicate column）；
/// 仅真实失败（锁、磁盘满等）向上传播，避免静默留下缺列仍推进 user_version。
fn add_column_if_missing(conn: &Connection, table: &str, column: &str, ddl: &str) -> SqliteResult<()> {
    if !table_exists(conn, table)? {
        return Ok(());
    }
    if column_exists(conn, table, column)? {
        return Ok(());
    }
    conn.execute(ddl, [])?;
    Ok(())
}

/// 版本化迁移调度入口（兼容 `user_version == 0` 的老库平滑接入）。
fn apply_schema_migrations(conn: &Connection) -> SqliteResult<()> {
    let mut version = read_schema_version(conn)?;

    // v0 -> v1：兼容老版本未追踪版本号的数据库，幂等补齐所有历史列并标定为 v1。
    if version < 1 {
        migrate_servers_table(conn)?;
        migrate_ssh_keys_table(conn)?;
        migrate_proxies_table(conn)?;
        migrate_server_groups_table(conn)?;
        write_schema_version(conn, 1)?;
        version = 1;
    }

    // v1 -> v2：在单事务内创建 auth_profiles 表并补齐 servers.auth_profile_id + 索引。
    if version < 2 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS auth_profiles (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                username TEXT NOT NULL DEFAULT '',
                auth_type TEXT NOT NULL DEFAULT 'password',
                password TEXT,
                ssh_key_id TEXT,
                private_key_path TEXT,
                private_key_passphrase TEXT,
                agent_identity TEXT,
                certificate_path TEXT,
                forward_agent INTEGER DEFAULT 0,
                notes TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            ",
        )?;
        if !column_exists(&tx, "servers", "auth_profile_id")? {
            tx.execute("ALTER TABLE servers ADD COLUMN auth_profile_id TEXT", [])?;
        }
        if !column_exists(&tx, "servers", "forward_agent")? {
            tx.execute("ALTER TABLE servers ADD COLUMN forward_agent INTEGER DEFAULT 0", [])?;
        }
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_servers_auth_profile_id ON servers(auth_profile_id)",
            [],
        )?;
        write_schema_version(&tx, 2)?;
        tx.commit()?;
        version = 2;
    }

    // v2 -> v3：为 servers 表新增单服务器终端类型 terminal_type 列。
    if version < 3 {
        let tx = conn.unchecked_transaction()?;
        if !column_exists(&tx, "servers", "forward_agent")? {
            tx.execute("ALTER TABLE servers ADD COLUMN forward_agent INTEGER DEFAULT 0", [])?;
        }
        if !column_exists(&tx, "servers", "terminal_type")? {
            tx.execute("ALTER TABLE servers ADD COLUMN terminal_type TEXT", [])?;
        }
        write_schema_version(&tx, 3)?;
        tx.commit()?;
        version = 3;
    }

    // v3 -> v4：补齐早期从 v1 升级上来的数据库可能缺失的 servers.forward_agent 等后续新增列。
    if version < 4 {
        let tx = conn.unchecked_transaction()?;
        if !column_exists(&tx, "servers", "forward_agent")? {
            tx.execute("ALTER TABLE servers ADD COLUMN forward_agent INTEGER DEFAULT 0", [])?;
        }
        if !column_exists(&tx, "servers", "auth_profile_id")? {
            tx.execute("ALTER TABLE servers ADD COLUMN auth_profile_id TEXT", [])?;
        }
        if !column_exists(&tx, "servers", "terminal_type")? {
            tx.execute("ALTER TABLE servers ADD COLUMN terminal_type TEXT", [])?;
        }
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_servers_auth_profile_id ON servers(auth_profile_id)",
            [],
        )?;
        write_schema_version(&tx, 4)?;
        tx.commit()?;
        version = 4;
    }

    // v4 -> v5：新增 servers.session_logging_config 并对历史库做一次完整幂等补列巡检。
    if version < 5 {
        migrate_servers_table(conn)?;
        migrate_ssh_keys_table(conn)?;
        migrate_proxies_table(conn)?;
        migrate_server_groups_table(conn)?;
        let tx = conn.unchecked_transaction()?;
        if !column_exists(&tx, "servers", "forward_agent")? {
            tx.execute("ALTER TABLE servers ADD COLUMN forward_agent INTEGER DEFAULT 0", [])?;
        }
        if !column_exists(&tx, "servers", "auth_profile_id")? {
            tx.execute("ALTER TABLE servers ADD COLUMN auth_profile_id TEXT", [])?;
        }
        if !column_exists(&tx, "servers", "terminal_type")? {
            tx.execute("ALTER TABLE servers ADD COLUMN terminal_type TEXT", [])?;
        }
        if !column_exists(&tx, "servers", "session_logging_config")? {
            tx.execute("ALTER TABLE servers ADD COLUMN session_logging_config TEXT", [])?;
        }
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_servers_auth_profile_id ON servers(auth_profile_id)",
            [],
        )?;
        write_schema_version(&tx, 5)?;
        tx.commit()?;
        version = 5;
    }

    // v5 -> v6：新增 servers.rdp_config 列
    if version < 6 {
        let tx = conn.unchecked_transaction()?;
        if !column_exists(&tx, "servers", "rdp_config")? {
            tx.execute("ALTER TABLE servers ADD COLUMN rdp_config TEXT", [])?;
        }
        write_schema_version(&tx, 6)?;
        tx.commit()?;
        version = 6;
    }

    // v6 -> v7：新增 servers.x11_forwarding 列
    if version < 7 {
        let tx = conn.unchecked_transaction()?;
        if !column_exists(&tx, "servers", "x11_forwarding")? {
            tx.execute("ALTER TABLE servers ADD COLUMN x11_forwarding INTEGER DEFAULT 0", [])?;
        }
        write_schema_version(&tx, 7)?;
        tx.commit()?;
    }

    // v7 -> v8：新增 servers.icon 自定义会话图标列（预设 ID / emoji / data URL）。
    // 单独成段而非塞进 migrate_servers_table，是因为该函数仅在 v0→v1、v4→v5 运行，
    // 已经升到 v5+ 的历史库会漏补此列，导致服务器新增/编辑保存失败。
    if version < 8 {
        let tx = conn.unchecked_transaction()?;
        if !column_exists(&tx, "servers", "icon")? {
            tx.execute("ALTER TABLE servers ADD COLUMN icon TEXT", [])?;
        }
        write_schema_version(&tx, 8)?;
        tx.commit()?;
    }

    Ok(())
}

// ==================== Compose 项目注册表 ====================
//
// 背景：`docker compose ls` 靠扫描容器的 com.docker.compose.project 标签聚合项目，
// 执行 down 后容器被删除，项目会从列表里彻底消失（连 `ls --all` 也列不出，
// 因为 --all 只覆盖"容器存在但已停止"，不含"容器已删除"）。
// 行业做法（Dockge/Portainer）是自建项目注册表：把"项目"与"容器状态"解耦——
// 项目是持久的部署单元，容器只是它当前的运行状态。列表 = 注册表 ∪ 实时状态。

/// 登记/更新一个已知 Compose 项目（幂等，按 server_id + dir + config_file 去重）
pub fn upsert_compose_project(
    server_id: &str,
    name: &str,
    project_dir: &str,
    config_file: &str,
) -> Result<(), String> {
    if server_id.is_empty() || project_dir.is_empty() {
        return Ok(());
    }
    let conn = get_conn()?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    // 先查是否已存在同 (server_id, project_dir, config_file) 的记录
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM compose_projects
             WHERE server_id = ?1 AND project_dir = ?2 AND config_file = ?3",
            rusqlite::params![server_id, project_dir, config_file],
            |row| row.get(0),
        )
        .ok();
    match existing {
        Some(id) => {
            conn.execute(
                "UPDATE compose_projects SET name = ?1, updated_at = ?2 WHERE id = ?3",
                rusqlite::params![name, now, id],
            )
            .map_err(|e| format!("Failed to update compose project: {}", e))?;
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO compose_projects
                 (id, server_id, name, project_dir, config_file, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                rusqlite::params![id, server_id, name, project_dir, config_file, now, now],
            )
            .map_err(|e| format!("Failed to insert compose project: {}", e))?;
        }
    }
    Ok(())
}

/// 列出某服务器已登记的 Compose 项目
pub fn list_compose_projects(
    server_id: &str,
) -> Result<Vec<(String, String, String)>, String> {
    let conn = get_conn()?;
    let mut stmt = conn
        .prepare(
            "SELECT name, project_dir, config_file FROM compose_projects
             WHERE server_id = ?1 ORDER BY name",
        )
        .map_err(|e| format!("Failed to prepare list_compose_projects: {}", e))?;
    let rows = stmt
        .query_map([server_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| format!("Failed to query compose projects: {}", e))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("Failed to read compose project row: {}", e))?);
    }
    Ok(out)
}

/// 忘记（注销）一个已登记项目：仅从注册表移除，不触碰服务器上任何文件/容器
pub fn forget_compose_project(
    server_id: &str,
    project_dir: &str,
    config_file: &str,
) -> Result<(), String> {
    let conn = get_conn()?;
    conn.execute(
        "DELETE FROM compose_projects
         WHERE server_id = ?1 AND project_dir = ?2 AND config_file = ?3",
        rusqlite::params![server_id, project_dir, config_file],
    )
    .map_err(|e| format!("Failed to forget compose project: {}", e))?;
    Ok(())
}

/// 老库升级：补齐 servers.group_id 列（服务器分组树）。
/// 不建外键约束，删除分组时由 server_groups_delete 显式清理关联。
fn migrate_server_groups_table(conn: &Connection) -> SqliteResult<()> {
    add_column_if_missing(conn, "servers", "group_id", "ALTER TABLE servers ADD COLUMN group_id TEXT")
}

/// 确保「主机」顶级分组存在，并把老库中未分组服务器 / 其它顶级分组挂到「主机」下，形成单一树根。
fn ensure_host_group(conn: &Connection) -> SqliteResult<()> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM server_groups WHERE id = ?1",
            params![HOST_GROUP_ID],
            |row| row.get(0),
        )
        .unwrap_or(0);
    let now = Utc::now().timestamp_millis();
    if exists == 0 {
        conn.execute(
            "INSERT INTO server_groups (id, name, parent_id, created_at, updated_at) VALUES (?1, ?2, NULL, ?3, ?4)",
            params![HOST_GROUP_ID, HOST_GROUP_NAME, now, now],
        )?;
    }
    // 迁移：未分组（NULL/空串/指向已删除分组）的服务器挂到「主机」
    conn.execute(
        "UPDATE servers SET group_id = ?1 WHERE group_id IS NULL OR group_id = '' OR group_id NOT IN (SELECT id FROM server_groups)",
        params![HOST_GROUP_ID],
    )?;
    // 迁移：其它顶级分组挂到「主机」下，形成单一根
    conn.execute(
        "UPDATE server_groups SET parent_id = ?1 WHERE parent_id IS NULL AND id != ?1",
        params![HOST_GROUP_ID],
    )?;
    Ok(())
}

/// 老库升级：补齐 ssh_keys 表的新列。
/// 表不存在（老库无此表）或列已存在时跳过，仅真实失败向上传播。
fn migrate_ssh_keys_table(conn: &Connection) -> SqliteResult<()> {
    add_column_if_missing(conn, "ssh_keys", "key_type", "ALTER TABLE ssh_keys ADD COLUMN key_type TEXT DEFAULT 'private'")?;
    add_column_if_missing(conn, "ssh_keys", "private_key_content", "ALTER TABLE ssh_keys ADD COLUMN private_key_content TEXT")?;
    add_column_if_missing(conn, "ssh_keys", "certificate_content", "ALTER TABLE ssh_keys ADD COLUMN certificate_content TEXT")
}

/// 老库升级：补齐 proxies 表的新列（仅旧库已建表但缺列时生效）。
fn migrate_proxies_table(conn: &Connection) -> SqliteResult<()> {
    add_column_if_missing(conn, "proxies", "proxy_type", "ALTER TABLE proxies ADD COLUMN proxy_type TEXT DEFAULT 'ssh_jump'")?;
    add_column_if_missing(conn, "proxies", "ssh_key_id", "ALTER TABLE proxies ADD COLUMN ssh_key_id TEXT")?;
    add_column_if_missing(conn, "proxies", "proxy_username", "ALTER TABLE proxies ADD COLUMN proxy_username TEXT")?;
    add_column_if_missing(conn, "proxies", "proxy_password", "ALTER TABLE proxies ADD COLUMN proxy_password TEXT")?;
    add_column_if_missing(conn, "proxies", "connection_timeout", "ALTER TABLE proxies ADD COLUMN connection_timeout INTEGER DEFAULT 30")
}

/// 老库升级：补齐 last_disconnected_at / last_error / target_type / protocol / protocols / rdp_port 列。
/// 表不存在或列已存在时跳过，仅真实失败（锁/磁盘满）向上传播。
fn migrate_servers_table(conn: &Connection) -> SqliteResult<()> {
    add_column_if_missing(conn, "servers", "auth_type", "ALTER TABLE servers ADD COLUMN auth_type TEXT DEFAULT 'password'")?;
    add_column_if_missing(conn, "servers", "password", "ALTER TABLE servers ADD COLUMN password TEXT")?;
    add_column_if_missing(conn, "servers", "private_key_path", "ALTER TABLE servers ADD COLUMN private_key_path TEXT")?;
    add_column_if_missing(conn, "servers", "private_key_passphrase", "ALTER TABLE servers ADD COLUMN private_key_passphrase TEXT")?;
    add_column_if_missing(conn, "servers", "tags", "ALTER TABLE servers ADD COLUMN tags TEXT DEFAULT '[]'")?;
    add_column_if_missing(conn, "servers", "notes", "ALTER TABLE servers ADD COLUMN notes TEXT")?;
    add_column_if_missing(conn, "servers", "connection_timeout", "ALTER TABLE servers ADD COLUMN connection_timeout INTEGER DEFAULT 15")?;
    add_column_if_missing(conn, "servers", "favorite", "ALTER TABLE servers ADD COLUMN favorite INTEGER DEFAULT 0")?;
    add_column_if_missing(conn, "servers", "status", "ALTER TABLE servers ADD COLUMN status TEXT DEFAULT 'unknown'")?;
    add_column_if_missing(conn, "servers", "last_accessed_at", "ALTER TABLE servers ADD COLUMN last_accessed_at INTEGER")?;
    add_column_if_missing(conn, "servers", "os_type", "ALTER TABLE servers ADD COLUMN os_type TEXT")?;
    add_column_if_missing(conn, "servers", "os_info", "ALTER TABLE servers ADD COLUMN os_info TEXT")?;
    add_column_if_missing(conn, "servers", "last_disconnected_at", "ALTER TABLE servers ADD COLUMN last_disconnected_at INTEGER")?;
    add_column_if_missing(conn, "servers", "last_error", "ALTER TABLE servers ADD COLUMN last_error TEXT")?;
    add_column_if_missing(conn, "servers", "target_type", "ALTER TABLE servers ADD COLUMN target_type TEXT DEFAULT 'linux'")?;
    add_column_if_missing(conn, "servers", "protocol", "ALTER TABLE servers ADD COLUMN protocol TEXT DEFAULT 'ssh'")?;
    add_column_if_missing(conn, "servers", "protocols", "ALTER TABLE servers ADD COLUMN protocols TEXT DEFAULT '[\"ssh\"]'")?;
    add_column_if_missing(conn, "servers", "rdp_port", "ALTER TABLE servers ADD COLUMN rdp_port INTEGER DEFAULT 3389")?;
    add_column_if_missing(conn, "servers", "vnc_port", "ALTER TABLE servers ADD COLUMN vnc_port INTEGER DEFAULT 5900")?;
    add_column_if_missing(conn, "servers", "vnc_password", "ALTER TABLE servers ADD COLUMN vnc_password TEXT")?;
    add_column_if_missing(conn, "servers", "bmc_port", "ALTER TABLE servers ADD COLUMN bmc_port INTEGER DEFAULT 443")?;
    add_column_if_missing(conn, "servers", "bmc_allow_invalid_certs", "ALTER TABLE servers ADD COLUMN bmc_allow_invalid_certs INTEGER DEFAULT 0")?;
    // SSH Agent / OpenSSH 证书认证
    add_column_if_missing(conn, "servers", "agent_identity", "ALTER TABLE servers ADD COLUMN agent_identity TEXT")?;
    add_column_if_missing(conn, "servers", "certificate_path", "ALTER TABLE servers ADD COLUMN certificate_path TEXT")?;
    // 阶段 3：服务器关联 ssh_keys 表的密钥 id（content-based 连接）
    add_column_if_missing(conn, "servers", "ssh_key_id", "ALTER TABLE servers ADD COLUMN ssh_key_id TEXT")?;
    add_column_if_missing(conn, "servers", "forward_agent", "ALTER TABLE servers ADD COLUMN forward_agent INTEGER DEFAULT 0")?;
    add_column_if_missing(conn, "servers", "x11_forwarding", "ALTER TABLE servers ADD COLUMN x11_forwarding INTEGER DEFAULT 0")?;
    // P0-1 重构：跳板机改为独立 proxies 资源。servers 表存储关联的代理 ID 列表（JSON 数组）
    // 与默认使用的代理 ID。旧字段 jump_host_id 保留以兼容老数据读取，但新代码不再写入。
    add_column_if_missing(conn, "servers", "proxy_ids", "ALTER TABLE servers ADD COLUMN proxy_ids TEXT DEFAULT '[]'")?;
    add_column_if_missing(conn, "servers", "default_proxy_id", "ALTER TABLE servers ADD COLUMN default_proxy_id TEXT")?;
    // 隧道（端口转发）作为独立资源，服务器可关联多个隧道，连接后自动启动
    add_column_if_missing(conn, "servers", "tunnel_ids", "ALTER TABLE servers ADD COLUMN tunnel_ids TEXT DEFAULT '[]'")?;
    // 代理/隧道随服务器内联配置（加密/明文 JSON）
    add_column_if_missing(conn, "servers", "proxy_config", "ALTER TABLE servers ADD COLUMN proxy_config TEXT")?;
    add_column_if_missing(conn, "servers", "tunnels_config", "ALTER TABLE servers ADD COLUMN tunnels_config TEXT")?;
    add_column_if_missing(conn, "servers", "keys_config", "ALTER TABLE servers ADD COLUMN keys_config TEXT")?;
    add_column_if_missing(conn, "servers", "serial_config", "ALTER TABLE servers ADD COLUMN serial_config TEXT")?;
    add_column_if_missing(conn, "servers", "file_transfer_config", "ALTER TABLE servers ADD COLUMN file_transfer_config TEXT")?;
    // Phase 0：设备专属凭据配置（JSON，加密存储），供未来 HTTPS / 容器 / 外部启动器设备使用
    add_column_if_missing(conn, "servers", "credentials_config", "ALTER TABLE servers ADD COLUMN credentials_config TEXT")?;
    add_column_if_missing(conn, "servers", "logon_scripts_config", "ALTER TABLE servers ADD COLUMN logon_scripts_config TEXT")?;
    // 自定义会话图标：预设图标 ID、emoji 或 data URL
    add_column_if_missing(conn, "servers", "icon", "ALTER TABLE servers ADD COLUMN icon TEXT")?;
    // 回收站：软删除时间戳（NULL=正常，非 NULL=待删除）
    add_column_if_missing(conn, "servers", "deleted_at", "ALTER TABLE servers ADD COLUMN deleted_at INTEGER")?;

    // 协议与目标类型是枚举值，统一小写，避免导入数据使用 SSH/RDP 等大写时
    // 校验通过但运行时精确字符串分支落入错误传输层。
    let _ = conn.execute(
        "UPDATE servers
         SET target_type = lower(trim(COALESCE(target_type, 'linux'))),
             protocol = lower(trim(COALESCE(protocol, 'ssh')))",
        [],
    );

    // BMC 的工作台从一开始就通过 Redfish HTTPS 访问，旧版本却把协议保存为
    // ssh/telnet/vnc，并同时保留了一个无实际用途的通用 port。启动时统一旧数据，
    // 防止编辑回显、测试连接与双击打开分别走不同协议。
    let _ = conn.execute(
        "UPDATE servers
         SET protocol = 'redfish',
             protocols = '[\"redfish\"]',
             auth_type = 'password',
             bmc_port = CASE WHEN bmc_port IS NULL OR bmc_port <= 0 THEN 443 ELSE bmc_port END,
             port = CASE
                 WHEN bmc_port IS NULL OR bmc_port <= 0 THEN 443
                 ELSE bmc_port
             END
         WHERE lower(COALESCE(target_type, '')) = 'bmc'
           AND (
               lower(COALESCE(protocol, '')) <> 'redfish'
               OR COALESCE(protocols, '') <> '[\"redfish\"]'
               OR COALESCE(auth_type, '') <> 'password'
               OR port <> CASE WHEN bmc_port IS NULL OR bmc_port <= 0 THEN 443 ELSE bmc_port END
           )",
        [],
    );

    // Phase 0：协议白名单与主协议统一来自 connection::TARGET_SPECS。
    // 早期版本曾把尚未实现的 WinRM/VNC 写入服务器记录，启动时迁移到该目标的主协议；
    // 改为遍历能力表后，新增设备/协议不会再被这里的 SQL 洗回旧默认值。
    for spec in crate::connection::TARGET_SPECS {
        let allowed = spec
            .protocols
            .iter()
            .map(|p| format!("'{}'", p.as_str()))
            .collect::<Vec<_>>()
            .join(", ");
        let primary = spec.primary_protocol.as_str();
        let protocols_json = serde_json::to_string(&vec![primary]).unwrap_or_default();
        let auth_clause = if primary == "ssh" { "" } else { ", auth_type = 'password'" };
        let sql = format!(
            "UPDATE servers
             SET protocol = ?1, protocols = ?2{}
             WHERE lower(COALESCE(target_type, 'linux')) = ?3
               AND lower(COALESCE(protocol, '')) NOT IN ({})",
            auth_clause, allowed
        );
        let _ = conn.execute(&sql, params![primary, protocols_json, spec.target.as_str()]);
    }

    // Windows/RDP 端口回填（与协议清洗解耦，仅修数据）
    let _ = conn.execute(
        "UPDATE servers
         SET rdp_port = CASE WHEN rdp_port IS NULL OR rdp_port <= 0 THEN 3389 ELSE rdp_port END,
             port = CASE WHEN rdp_port IS NULL OR rdp_port <= 0 THEN 3389 ELSE rdp_port END
         WHERE lower(COALESCE(target_type, '')) = 'windows'
           AND (rdp_port IS NULL OR rdp_port <= 0 OR port IS NULL OR port <= 0)",
        [],
    );
    // Phase 0：protocols 允许多个合法协议，启动时只清洗非法值并保证包含主协议。
    // 现有数据的 protocols 均为单元素，规范化后保持原值不变。
    // 先把待更新行收集到 Vec，避免 stmt 借用 conn 期间执行 UPDATE。
    let pending: Vec<(String, String)> = {
        let mut pending = Vec::new();
        let query = "SELECT id, COALESCE(target_type, 'linux'), COALESCE(protocol, 'ssh'), COALESCE(protocols, '') FROM servers";
        if let Ok(mut stmt) = conn.prepare(query) {
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            });
            if let Ok(rows) = rows {
                for row in rows.flatten() {
                    let (id, target, protocol, protocols) = row;
                    let target_type = crate::connection::TargetType::from_str_lossy(&target);
                    let primary = crate::connection::ConnectionProtocol::parse(&protocol)
                        .unwrap_or_else(|_| crate::connection::primary_protocol(target_type));
                    let normalized = crate::connection::normalize_protocols(
                        Some(&protocols),
                        target_type,
                        primary,
                    );
                    if normalized != protocols {
                        pending.push((id, normalized));
                    }
                }
            }
        }
        pending
    };
    for (id, normalized) in pending {
        let _ = conn.execute(
            "UPDATE servers SET protocols = ?1 WHERE id = ?2",
            params![normalized, id],
        );
    }

    Ok(())
}

/// 加密含凭据的 JSON 文本列（幂等：已是 v1 密文则原样返回，兼容导出后再次导入）
fn encrypt_sensitive_text(raw: &str) -> Result<String, String> {
    if raw.starts_with("v1:") {
        return Ok(raw.to_string());
    }
    crypto::encrypt_password(raw, master_key())
        .map_err(|e| format!("Keys config encryption failed: {}", e))
}

/// 读取含凭据的 JSON 文本列；兼容升级前直接以明文入库的老数据。
fn decrypt_sensitive_text(raw: Option<String>) -> Option<String> {
    raw.and_then(|value| {
        if value.is_empty() {
            return None;
        }
        if value.starts_with("v1:") {
            crypto::decrypt_password(&value, master_key()).ok().filter(|s| !s.is_empty())
        } else {
            Some(value)
        }
    })
}

fn row_to_server(row: &rusqlite::Row<'_>) -> SqliteResult<Server> {
    Ok(Server {
        id: row.get("id")?,
        name: row.get("name")?,
        host: row.get("host")?,
        port: row.get("port")?,
        username: row.get("username")?,
        auth_type: row.get("auth_type")?,
        password: row.get("password")?,
        private_key_path: row.get("private_key_path")?,
        private_key_passphrase: row.get("private_key_passphrase")?,
        agent_identity: row.get("agent_identity")?,
        certificate_path: row.get("certificate_path")?,
        ssh_key_id: row.get("ssh_key_id")?,
        forward_agent: row.get::<_, Option<i32>>("forward_agent").ok().flatten().unwrap_or(0) != 0,
        x11_forwarding: row.get::<_, Option<i32>>("x11_forwarding").ok().flatten().unwrap_or(0) != 0,
        auth_profile_id: row.get::<_, Option<String>>("auth_profile_id").ok().flatten()
            .filter(|s| !s.trim().is_empty()),
        terminal_type: row.get::<_, Option<String>>("terminal_type").ok().flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        icon: row.get::<_, Option<String>>("icon").ok().flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        // 列缺失时（旧版本数据库 / 回滚场景）安全降级为 None
        credentials_config: decrypt_sensitive_text(
            row.get::<_, Option<String>>("credentials_config").ok().flatten(),
        ),
        tags: row.get("tags")?,
        notes: row.get("notes")?,
        connection_timeout: row.get("connection_timeout")?,
        favorite: row.get::<_, i32>("favorite")? != 0,
        status: row.get("status")?,
        last_accessed_at: row.get("last_accessed_at")?,
        os_type: row.get("os_type")?,
        os_info: row.get("os_info")?,
        last_disconnected_at: row.get("last_disconnected_at")?,
        last_error: row.get("last_error")?,
        target_type: row.get::<_, Option<String>>("target_type")?
            .unwrap_or_else(|| "linux".to_string()),
        protocol: row.get::<_, Option<String>>("protocol")?
            .unwrap_or_else(|| "ssh".to_string()),
        protocols: row.get::<_, Option<String>>("protocols")?
            .unwrap_or_else(|| "[\"ssh\"]".to_string()),
        rdp_port: row.get::<_, Option<i32>>("rdp_port")?
            .unwrap_or(3389),
        vnc_port: row.get::<_, Option<i32>>("vnc_port")?
            .unwrap_or(5900),
        vnc_password: row.get::<_, Option<String>>("vnc_password").ok().flatten()
            .filter(|s| !s.is_empty()),
        bmc_port: row.get::<_, Option<i32>>("bmc_port")?
            .unwrap_or(443),
        bmc_allow_invalid_certs: row.get::<_, Option<i32>>("bmc_allow_invalid_certs")?
            .unwrap_or(0) != 0,
        proxy_ids: row.get::<_, Option<String>>("proxy_ids")?
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "[]".to_string()),
        default_proxy_id: row.get::<_, Option<String>>("default_proxy_id")?
            .filter(|s| !s.is_empty()),
        tunnel_ids: row.get::<_, Option<String>>("tunnel_ids")?
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "[]".to_string()),
        proxy_config: row.get::<_, Option<String>>("proxy_config")?.and_then(|enc| {
            if enc.is_empty() {
                None
            } else {
                // 解密内联代理配置（其中可能含 password/privateKeyPassphrase 明文）
                crypto::decrypt_password(&enc, master_key()).ok()
            }
        }),
        tunnels_config: row.get::<_, Option<String>>("tunnels_config")?
            .filter(|s| !s.is_empty()),
        keys_config: decrypt_sensitive_text(
            row.get::<_, Option<String>>("keys_config").ok().flatten(),
        ),
        serial_config: row.get::<_, Option<String>>("serial_config").ok().flatten()
            .filter(|s| !s.is_empty()),
        file_transfer_config: decrypt_sensitive_text(
            row.get::<_, Option<String>>("file_transfer_config").ok().flatten(),
        ),
        logon_scripts_config: decrypt_sensitive_text(
            row.get::<_, Option<String>>("logon_scripts_config").ok().flatten(),
        ),
        session_logging_config: row.get::<_, Option<String>>("session_logging_config").ok().flatten()
            .filter(|s| !s.trim().is_empty()),
        rdp_config: row.get::<_, Option<String>>("rdp_config").ok().flatten()
            .filter(|s| !s.trim().is_empty()),
        group_id: row.get::<_, Option<String>>("group_id").ok().flatten()
            .filter(|s| !s.is_empty()),
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        deleted_at: row.get("deleted_at")?,
    })
}

/// Replace password and private_key_passphrase fields with placeholder
fn mask_server_passwords(mut server: Server) -> Server {
    if server.password.is_some() {
        server.password = Some(PASSWORD_PLACEHOLDER.to_string());
    }
    if server.vnc_password.is_some() {
        server.vnc_password = Some(PASSWORD_PLACEHOLDER.to_string());
    }
    if server.private_key_passphrase.is_some() {
        server.private_key_passphrase = Some(PASSWORD_PLACEHOLDER.to_string());
    }
    // keys_config 里的私钥密码不回显给前端（表单本来就不预填密码）。
    // 私钥/证书内容保留，避免破坏内联密钥的导入与编辑链路。
    if let Some(ref raw) = server.keys_config {
        if let Ok(mut entries) = serde_json::from_str::<Vec<serde_json::Value>>(raw) {
            let mut changed = false;
            for entry in entries.iter_mut() {
                if let Some(obj) = entry.as_object_mut() {
                    if obj.contains_key("passphrase") {
                        obj.insert(
                            "passphrase".to_string(),
                            serde_json::Value::String(String::new()),
                        );
                        changed = true;
                    }
                }
            }
            if changed {
                server.keys_config = serde_json::to_string(&entries).ok();
            }
        }
    }
    // file_transfer_config 里的独立 FTP 密码脱敏为空字符串并标记 hasPassword=true，
    // 保留其余非敏感配置字段供前端判断当前服务器的文件传输协议（sftp/ftp/ftps）。
    if let Some(ref raw) = server.file_transfer_config {
        if let Ok(mut val) = serde_json::from_str::<serde_json::Value>(raw) {
            if let Some(obj) = val.as_object_mut() {
                let has_pwd = obj
                    .get("password")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| !s.is_empty());
                if has_pwd {
                    obj.insert("hasPassword".to_string(), serde_json::Value::Bool(true));
                    obj.insert("password".to_string(), serde_json::Value::String(String::new()));
                    server.file_transfer_config = serde_json::to_string(&val).ok();
                }
            }
        }
    }
    // local 目标将非敏感启动配置 { profileId, cwd } 存入 credentials_config，编辑回显需保留；
    // 其余设备的 token / kubeconfig 等凭据不随列表回显给前端。
    if server.target_type != "local" {
        server.credentials_config = None;
    }
    server
}

// ============================================================================
// napi-exported functions
// ============================================================================

/// Initialize SQLite database with WAL mode, foreign keys, and create tables.
/// Also stores the db_path in a global for later use by other functions.
///
/// 安全：在 Unix 平台对 DB 文件及 WAL/SHM 侧车文件设置 0600 权限，
/// 限制仅当前用户可读写，作为纵深防御（即使密文列已加密，元数据也不应被同机其他用户读取）。
/// Windows 通过用户级 ACL 由 NTFS 默认保护，无需额外处理。
pub fn init_database(db_path: String) -> Result<(), String> {
    let _ = DB_PATH.set(db_path.clone());
    let conn = get_conn()?;

    // WAL mode is a database-level setting; set once on init.
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| format!("Failed to set WAL mode: {}", e))?;

    create_tables(&conn)
        .map_err(|e| format!("Failed to create tables: {}", e))?;

    // Unix 平台收紧 DB 及其 WAL/SHM 侧车文件权限为 0600
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let db_file = std::path::Path::new(&db_path);
        let set_readonly_owner = |p: &std::path::Path| {
            if let Ok(meta) = std::fs::metadata(p) {
                let mut perms = meta.permissions();
                perms.set_mode(0o600);
                let _ = std::fs::set_permissions(p, perms);
            }
        };
        set_readonly_owner(db_file);
        set_readonly_owner(&db_file.with_extension("db-wal"));
        set_readonly_owner(&db_file.with_extension("db-shm"));
        // 也处理常见的 -wal/-shm 后缀变体
        if let Some(stem) = db_file.file_stem().and_then(|s| s.to_str()) {
            let parent = db_file.parent().unwrap_or(std::path::Path::new("."));
            set_readonly_owner(&parent.join(format!("{}-wal", stem)));
            set_readonly_owner(&parent.join(format!("{}-shm", stem)));
        }
    }

    Ok(())
}

/// List all servers with password placeholder
/// Servers are ordered by favorite DESC, name ASC
pub fn servers_list() -> Result<String, String> {
    let conn = get_conn()?;

    let mut stmt = conn
        .prepare(
            "SELECT * FROM servers WHERE deleted_at IS NULL ORDER BY favorite DESC, name ASC"
        )
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let servers: Vec<Server> = stmt
        .query_map([], row_to_server)
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| r.ok())
        .map(mask_server_passwords)
        .collect();

    serde_json::to_string(&servers)
        .map_err(|e| format!("Serialization failed: {}", e))
}

/// List all servers with raw (unmasked) passwords.
/// Used internally for batch operations that need decrypted passwords.
pub fn servers_list_raw() -> Result<String, String> {
    let conn = get_conn()?;

    let mut stmt = conn
        .prepare("SELECT * FROM servers ORDER BY favorite DESC, name ASC")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let servers: Vec<Server> = stmt
        .query_map([], row_to_server)
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| r.ok())
        .collect(); // No password masking

    serde_json::to_string(&servers)
        .map_err(|e| format!("Serialization failed: {}", e))
}

/// List all active servers with decrypted passwords for zero-knowledge cloud sync.
/// Called exclusively during E2EE packaging where data is immediately encrypted with user's sync master password.
pub fn servers_list_for_sync() -> Result<String, String> {
    let conn = get_conn()?;

    let mut stmt = conn
        .prepare("SELECT * FROM servers WHERE deleted_at IS NULL ORDER BY favorite DESC, name ASC")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let mk = master_key();
    let servers: Vec<Server> = stmt
        .query_map([], row_to_server)
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| r.ok())
        .map(|mut s| {
            if let Some(ref enc) = s.password {
                if !enc.is_empty() && enc != PASSWORD_PLACEHOLDER {
                    s.password = crypto::decrypt_password(enc, mk).ok();
                }
            }
            if let Some(ref enc) = s.vnc_password {
                if !enc.is_empty() && enc != PASSWORD_PLACEHOLDER {
                    s.vnc_password = crypto::decrypt_password(enc, mk).ok();
                }
            }
            if let Some(ref enc) = s.private_key_passphrase {
                if !enc.is_empty() && enc != PASSWORD_PLACEHOLDER {
                    s.private_key_passphrase = crypto::decrypt_password(enc, mk).ok();
                }
            }
            s
        })
        .collect();

    serde_json::to_string(&servers)
        .map_err(|e| format!("Serialization failed: {}", e))
}

/// Add a new server with encrypted password
pub fn servers_add(server: String) -> Result<String, String> {
    let input: ServerInput = serde_json::from_str(&server)
        .map_err(|e| format!("Invalid server input: {}", e))?;

    if input.name.trim().chars().count() > 100 {
        return Err("服务器名称长度不能超过 100 个字符".to_string());
    }
    if input.host.trim().len() > 253 {
        return Err("主机地址长度不能超过 253 个字符".to_string());
    }
    if input.username.trim().chars().count() > 100 {
        return Err("用户名长度不能超过 100 个字符".to_string());
    }
    if let Some(notes) = &input.notes {
        if notes.chars().count() > 2000 {
            return Err("备注长度不能超过 2000 个字符".to_string());
        }
    }

    let conn = get_conn()?;

    let id = input
        .id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let now = Utc::now().timestamp_millis();

    // Encrypt password if provided (skip placeholder)
    let encrypted_password = match &input.password {
        Some(p) if !p.is_empty() && p != PASSWORD_PLACEHOLDER => Some(
            crypto::encrypt_password(p, master_key())
                .map_err(|e| format!("Password encryption failed: {}", e))?
        ),
        _ => None,
    };

    // Encrypt vnc_password if provided (skip placeholder)
    let encrypted_vnc_password = match &input.vnc_password {
        Some(p) if !p.is_empty() && p != PASSWORD_PLACEHOLDER => Some(
            crypto::encrypt_password(p, master_key())
                .map_err(|e| format!("VNC password encryption failed: {}", e))?
        ),
        _ => None,
    };

    // Encrypt private_key_passphrase if provided (skip placeholder)
    let encrypted_passphrase = match &input.private_key_passphrase {
        Some(p) if !p.is_empty() && p != PASSWORD_PLACEHOLDER => Some(
            crypto::encrypt_password(p, master_key())
                .map_err(|e| format!("Passphrase encryption failed: {}", e))?
        ),
        _ => None,
    };

    let mut port = input.port.unwrap_or(22);
    let auth_type = input.auth_type.unwrap_or_else(|| "password".to_string());
    let forward_agent = if input.forward_agent.unwrap_or(false) { 1 } else { 0 };
    let x11_forwarding = if input.x11_forwarding.unwrap_or(false) { 1 } else { 0 };
    let auth_profile_id = input
        .auth_profile_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let terminal_type = input
        .terminal_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let icon = input
        .icon
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let tags = input.tags.unwrap_or_else(|| "[]".to_string());
    let connection_timeout = input.connection_timeout.unwrap_or(15);
    let favorite_int = if input.favorite.unwrap_or(false) { 1 } else { 0 };
    let status = input.status.unwrap_or_else(|| "unknown".to_string());
    let target_type = input
        .target_type
        .unwrap_or_else(|| "linux".to_string())
        .trim()
        .to_ascii_lowercase();
    let mut protocol = input
        .protocol
        .unwrap_or_else(|| "ssh".to_string())
        .trim()
        .to_ascii_lowercase();
    // 兼容旧版本：BMC 曾借用 ssh/telnet/vnc 作为占位协议，但实际工作台始终走 Redfish。
    if target_type.eq_ignore_ascii_case("bmc") && protocol != "redfish" {
        protocol = "redfish".to_string();
    }
    crate::connection::validate_target_protocol(&target_type, &protocol)?;
    let parsed_target = crate::connection::TargetType::from_str_lossy(&target_type);
    let parsed_protocol = crate::connection::ConnectionProtocol::from_str_lossy(&protocol);
    if !crate::connection::is_auth_allowed(parsed_protocol, &auth_type) {
        return Err(format!(
            "协议 {} 不支持认证方式 {}，可选：{}",
            protocol,
            auth_type,
            crate::connection::allowed_auth_types(parsed_protocol).join(", ")
        ));
    }
    // Phase 0：数据层允许多协议；规范化会过滤非法值并保证包含当前主协议。
    // 现有前端仍只传单元素数组，因此行为与重构前一致。
    let protocols = crate::connection::normalize_protocols(
        input.protocols.as_deref(),
        parsed_target,
        parsed_protocol,
    );
    let rdp_port = input.rdp_port.unwrap_or(3389);
    let vnc_port = input.vnc_port.unwrap_or(5900);
    let bmc_port = if target_type.eq_ignore_ascii_case("bmc") {
        input.bmc_port.unwrap_or(if port == 22 { 443 } else { port })
    } else {
        input.bmc_port.unwrap_or(443)
    };
    // 泛化字段优先、历史字段兜底：旧前端与旧导入文件的 BMC 开关仍能生效
    let bmc_allow_invalid_certs = input
        .tls_allow_invalid_certs
        .or(input.bmc_allow_invalid_certs)
        .unwrap_or(false);
    if target_type.eq_ignore_ascii_case("bmc") {
        port = bmc_port;
    }
    let proxy_ids = input.proxy_ids
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "[]".to_string());
    let default_proxy_id = input.default_proxy_id.filter(|s| !s.is_empty());
    let tunnel_ids = input.tunnel_ids
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "[]".to_string());
    // 内联代理配置：加密存储（其中可能含 password/privateKeyPassphrase 明文）
    // 任何走 SSH 协议的资产（含 Windows OpenSSH、网络设备 SSH）都允许代理/跳板/隧道
    let allow_ssh_routing = protocol == "ssh";
    let proxy_config_enc = match &input.proxy_config {
        _ if !allow_ssh_routing => None,
        Some(s) if !s.trim().is_empty() => Some(
            crypto::encrypt_password(s, master_key())
                .map_err(|e| format!("Proxy config encryption failed: {}", e))?
        ),
        _ => None,
    };
    let tunnels_config = if allow_ssh_routing {
        input.tunnels_config.filter(|s| !s.trim().is_empty())
    } else {
        None
    };
    // 内联密钥配置可能含 passphrase / 私钥内容，与 proxy_config 同样加密入库
    let keys_config_enc = match input.keys_config.filter(|s| !s.trim().is_empty()) {
        Some(s) => Some(encrypt_sensitive_text(s.trim())?),
        None => None,
    };
    let serial_config = input.serial_config.filter(|s| !s.trim().is_empty());
    let file_transfer_config_enc = match input.file_transfer_config.filter(|s| !s.trim().is_empty()) {
        Some(s) => Some(encrypt_sensitive_text(s.trim())?),
        None => None,
    };
    // 设备专属凭据（token / kubeconfig / VNC 密码等）与密钥配置一样加密入库
    let credentials_config_enc = match input.credentials_config.filter(|s| !s.trim().is_empty()) {
        Some(s) => Some(encrypt_sensitive_text(s.trim())?),
        None => None,
    };
    let logon_scripts_config_enc = match input.logon_scripts_config.filter(|s| !s.trim().is_empty()) {
        Some(s) => Some(encrypt_sensitive_text(s.trim())?),
        None => None,
    };
    let session_logging_config = input
        .session_logging_config
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let rdp_config = input
        .rdp_config
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let group_id = input
        .group_id
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| HOST_GROUP_ID.to_string());

    conn.execute(
        "INSERT INTO servers (id, name, host, port, username, auth_type, password, private_key_path, private_key_passphrase, agent_identity, certificate_path, ssh_key_id, forward_agent, x11_forwarding, auth_profile_id, tags, notes, connection_timeout, favorite, status, last_accessed_at, os_type, os_info, last_disconnected_at, last_error, target_type, protocol, protocols, rdp_port, vnc_port, vnc_password, bmc_port, bmc_allow_invalid_certs, proxy_ids, default_proxy_id, tunnel_ids, proxy_config, tunnels_config, keys_config, serial_config, group_id, created_at, updated_at, credentials_config, file_transfer_config, logon_scripts_config, terminal_type, icon, session_logging_config, rdp_config)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38, ?39, ?40, ?41, ?42, ?43, ?44, ?45, ?46, ?47, ?48, ?49, ?50)",
        params![
            id,
            input.name,
            input.host,
            port,
            input.username,
            auth_type,
            encrypted_password,
            input.private_key_path,
            encrypted_passphrase,
            input.agent_identity,
            input.certificate_path,
            input.ssh_key_id,
            forward_agent,
            x11_forwarding,
            auth_profile_id,
            tags,
            input.notes,
            connection_timeout,
            favorite_int,
            status,
            Option::<i64>::None, // last_accessed_at
            input.os_type,
            input.os_info,
            Option::<i64>::None, // last_disconnected_at
            Option::<String>::None, // last_error
            target_type,
            protocol,
            protocols,
            rdp_port,
            vnc_port,
            encrypted_vnc_password,
            bmc_port,
            if bmc_allow_invalid_certs { 1 } else { 0 },
            proxy_ids,
            default_proxy_id,
            tunnel_ids,
            proxy_config_enc,
            tunnels_config,
            keys_config_enc,
            serial_config,
            group_id,
            now,
            now,
            credentials_config_enc,
            file_transfer_config_enc,
            logon_scripts_config_enc,
            terminal_type,
            icon,
            session_logging_config,
            rdp_config,
        ],
    )
    .map_err(|e| format!("Failed to insert server: {}", e))?;

    Ok(id)
}

/// Update a server with dynamic fields
/// Skips password if it's the placeholder "•••••"
pub fn servers_update(id: String, updates: String) -> Result<(), String> {
    let mut update: ServerUpdate = serde_json::from_str(&updates)
        .map_err(|e| format!("Invalid update input: {}", e))?;

    if let Some(name) = &update.name {
        if name.trim().chars().count() > 100 {
            return Err("服务器名称长度不能超过 100 个字符".to_string());
        }
    }
    if let Some(host) = &update.host {
        if host.trim().len() > 253 {
            return Err("主机地址长度不能超过 253 个字符".to_string());
        }
    }
    if let Some(username) = &update.username {
        if username.trim().chars().count() > 100 {
            return Err("用户名长度不能超过 100 个字符".to_string());
        }
    }
    if let Some(notes) = &update.notes {
        if notes.chars().count() > 2000 {
            return Err("备注长度不能超过 2000 个字符".to_string());
        }
    }

    update.target_type = update
        .target_type
        .take()
        .map(|value| value.trim().to_ascii_lowercase());
    update.protocol = update
        .protocol
        .take()
        .map(|value| value.trim().to_ascii_lowercase());

    let conn = get_conn()?;

    // 在更新前合并当前值进行协议矩阵校验，避免只更新 protocol/targetType
    // 时绕过校验，或把已有连接错误地保存为“看似支持”的协议。
    let (current_target, current_protocol, current_auth, current_port, current_bmc_port): (String, String, String, i32, i32) = conn
        .query_row(
            "SELECT COALESCE(target_type, 'linux'), COALESCE(protocol, 'ssh'), COALESCE(auth_type, 'password'), COALESCE(port, 22), COALESCE(bmc_port, 443) FROM servers WHERE id = ?1",
            params![id.clone()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )
        .map_err(|e| format!("Server not found: {}", e))?;
    let effective_target_value = update.target_type.clone().unwrap_or(current_target);
    if effective_target_value.eq_ignore_ascii_case("bmc")
        && update.protocol.as_deref().unwrap_or(&current_protocol) != "redfish"
    {
        update.protocol = Some("redfish".to_string());
    }
    let effective_protocol_value = update.protocol.clone().unwrap_or(current_protocol);
    let effective_target = effective_target_value.as_str();
    let effective_protocol = effective_protocol_value.as_str();
    let effective_auth = update.auth_type.as_deref().unwrap_or(&current_auth);
    crate::connection::validate_target_protocol(effective_target, effective_protocol)?;
    let parsed_target = crate::connection::TargetType::from_str_lossy(effective_target);
    let parsed_protocol = crate::connection::ConnectionProtocol::from_str_lossy(effective_protocol);
    if !crate::connection::is_auth_allowed(parsed_protocol, effective_auth) {
        return Err(format!(
            "协议 {} 不支持认证方式 {}，可选：{}",
            effective_protocol,
            effective_auth,
            crate::connection::allowed_auth_types(parsed_protocol).join(", ")
        ));
    }

    // protocols 只在请求显式携带时写入（见下方 set_clauses）。
    // db_update_async 的后台运行时更新不带该字段，不能顺手把多协议数组收敛成单元素。

    if effective_target.eq_ignore_ascii_case("bmc") {
        update.auth_type = Some("password".to_string());
        let bmc_port = update
            .bmc_port
            .or(update.port)
            .unwrap_or(if current_bmc_port > 0 { current_bmc_port } else if current_port > 0 { current_port } else { 443 });
        update.port = Some(bmc_port);
        update.bmc_port = Some(bmc_port);
    }

    // 非 SSH 协议（RDP / Telnet / Redfish / Serial）不应残留代理与隧道配置。
    // SSH 资产不限目标类型：Windows OpenSSH 与网络设备 SSH 同样允许。
    if effective_protocol != "ssh" {
        update.proxy_config = Some(String::new());
        update.tunnels_config = Some(String::new());
    }

    let now = Utc::now().timestamp_millis();

    // Build dynamic UPDATE query
    let mut set_clauses: Vec<String> = Vec::new();
    let mut param_values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(ref name) = update.name {
        set_clauses.push("name = ?".to_string());
        param_values.push(Box::new(name.clone()));
    }
    if let Some(ref host) = update.host {
        set_clauses.push("host = ?".to_string());
        param_values.push(Box::new(host.clone()));
    }
    if let Some(port) = update.port {
        set_clauses.push("port = ?".to_string());
        param_values.push(Box::new(port));
    }
    if let Some(ref username) = update.username {
        set_clauses.push("username = ?".to_string());
        param_values.push(Box::new(username.clone()));
    }
    if let Some(ref auth_type) = update.auth_type {
        set_clauses.push("auth_type = ?".to_string());
        param_values.push(Box::new(auth_type.clone()));
    }
    if let Some(ref password) = update.password {
        // Skip if it's the placeholder
        if password != PASSWORD_PLACEHOLDER {
            let encrypted = crypto::encrypt_password(password, master_key())
                .map_err(|e| format!("Password encryption failed: {}", e))?;
            set_clauses.push("password = ?".to_string());
            param_values.push(Box::new(encrypted));
        }
    }
    if let Some(ref private_key_path) = update.private_key_path {
        set_clauses.push("private_key_path = ?".to_string());
        param_values.push(Box::new(private_key_path.clone()));
    }
    if let Some(ref private_key_passphrase) = update.private_key_passphrase {
        // Skip if it's the placeholder
        if private_key_passphrase != PASSWORD_PLACEHOLDER {
            let encrypted = crypto::encrypt_password(private_key_passphrase, master_key())
                .map_err(|e| format!("Passphrase encryption failed: {}", e))?;
            set_clauses.push("private_key_passphrase = ?".to_string());
            param_values.push(Box::new(encrypted));
        }
    }
    // SSH Agent 指定身份（明文存储，本身已是公钥不敏感）
    if let Some(ref agent_identity) = update.agent_identity {
        let trimmed = agent_identity.trim();
        let value = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("agent_identity = ?".to_string());
        param_values.push(Box::new(value));
    }
    // OpenSSH 证书路径
    if let Some(ref certificate_path) = update.certificate_path {
        let trimmed = certificate_path.trim();
        let value = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("certificate_path = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 关联的 SSH 密钥 ID（空字符串表示解除关联）
    if let Some(ref ssh_key_id) = update.ssh_key_id {
        let trimmed = ssh_key_id.trim();
        let value = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("ssh_key_id = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(forward_agent) = update.forward_agent {
        set_clauses.push("forward_agent = ?".to_string());
        param_values.push(Box::new(if forward_agent { 1 } else { 0 }));
    }
    if let Some(x11_forwarding) = update.x11_forwarding {
        set_clauses.push("x11_forwarding = ?".to_string());
        param_values.push(Box::new(if x11_forwarding { 1 } else { 0 }));
    }
    if let Some(ref auth_profile_id) = update.auth_profile_id {
        let trimmed = auth_profile_id.trim();
        let value = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("auth_profile_id = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref terminal_type) = update.terminal_type {
        let trimmed = terminal_type.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("terminal_type = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref icon) = update.icon {
        let trimmed = icon.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("icon = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref tags) = update.tags {
        set_clauses.push("tags = ?".to_string());
        param_values.push(Box::new(tags.clone()));
    }
    if let Some(ref notes) = update.notes {
        set_clauses.push("notes = ?".to_string());
        param_values.push(Box::new(notes.clone()));
    }
    if let Some(connection_timeout) = update.connection_timeout {
        set_clauses.push("connection_timeout = ?".to_string());
        param_values.push(Box::new(connection_timeout));
    }
    if let Some(favorite) = update.favorite {
        let favorite_int = if favorite { 1 } else { 0 };
        set_clauses.push("favorite = ?".to_string());
        param_values.push(Box::new(favorite_int));
    }
    if let Some(ref status) = update.status {
        set_clauses.push("status = ?".to_string());
        param_values.push(Box::new(status.clone()));
    }
    if let Some(ref os_type) = update.os_type {
        set_clauses.push("os_type = ?".to_string());
        param_values.push(Box::new(os_type.clone()));
    }
    if let Some(ref os_info) = update.os_info {
        set_clauses.push("os_info = ?".to_string());
        param_values.push(Box::new(os_info.clone()));
    }
    if let Some(last_accessed_at) = update.last_accessed_at {
        set_clauses.push("last_accessed_at = ?".to_string());
        param_values.push(Box::new(last_accessed_at));
    }
    if let Some(last_disconnected_at) = update.last_disconnected_at {
        set_clauses.push("last_disconnected_at = ?".to_string());
        param_values.push(Box::new(last_disconnected_at));
    }
    if let Some(ref last_error) = update.last_error {
        set_clauses.push("last_error = ?".to_string());
        param_values.push(Box::new(last_error.clone()));
    }
    if let Some(ref target_type) = update.target_type {
        set_clauses.push("target_type = ?".to_string());
        param_values.push(Box::new(target_type.clone()));
    }
    if let Some(ref protocol) = update.protocol {
        set_clauses.push("protocol = ?".to_string());
        param_values.push(Box::new(protocol.clone()));
    }
    if let Some(ref raw_protocols) = update.protocols {
        // 仅显式提交 protocols 时才规范化并写入；后台运行时更新不碰这一列，
        // 避免把 Phase 1 的多协议数组收敛成单元素。
        let normalized = crate::connection::normalize_protocols(
            Some(raw_protocols),
            parsed_target,
            parsed_protocol,
        );
        set_clauses.push("protocols = ?".to_string());
        param_values.push(Box::new(normalized));
    }
    if let Some(rdp_port) = update.rdp_port {
        set_clauses.push("rdp_port = ?".to_string());
        param_values.push(Box::new(rdp_port));
    }
    if let Some(vnc_port) = update.vnc_port {
        set_clauses.push("vnc_port = ?".to_string());
        param_values.push(Box::new(vnc_port));
    }
    if let Some(ref vnc_password) = update.vnc_password {
        if vnc_password != PASSWORD_PLACEHOLDER {
            let value: Option<String> = if vnc_password.is_empty() {
                None
            } else {
                Some(
                    crypto::encrypt_password(vnc_password, master_key())
                        .map_err(|e| format!("VNC password encryption failed: {}", e))?,
                )
            };
            set_clauses.push("vnc_password = ?".to_string());
            param_values.push(Box::new(value));
        }
    }
    if let Some(bmc_port) = update.bmc_port {
        set_clauses.push("bmc_port = ?".to_string());
        param_values.push(Box::new(bmc_port));
    }
    if let Some(allow_invalid_certs) = update.tls_allow_invalid_certs.or(update.bmc_allow_invalid_certs) {
        set_clauses.push("bmc_allow_invalid_certs = ?".to_string());
        param_values.push(Box::new(if allow_invalid_certs { 1 } else { 0 }));
    }
    // 关联的代理 ID 列表（JSON 数组字符串）
    if let Some(ref proxy_ids) = update.proxy_ids {
        let value = if proxy_ids.trim().is_empty() {
            "[]".to_string()
        } else {
            proxy_ids.trim().to_string()
        };
        set_clauses.push("proxy_ids = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 默认代理 ID（空字符串表示清除）
    if let Some(ref default_proxy_id) = update.default_proxy_id {
        let trimmed = default_proxy_id.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("default_proxy_id = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 关联的隧道 ID 列表（JSON 数组字符串）
    if let Some(ref tunnel_ids) = update.tunnel_ids {
        let value: String = if tunnel_ids.trim().is_empty() {
            "[]".to_string()
        } else {
            tunnel_ids.trim().to_string()
        };
        set_clauses.push("tunnel_ids = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 内联代理配置（JSON 字符串；空字符串表示清除，加密存储）
    if let Some(ref proxy_config) = update.proxy_config {
        let value: Option<String> = if proxy_config.trim().is_empty() {
            None
        } else {
            Some(
                crypto::encrypt_password(proxy_config.trim(), master_key())
                    .map_err(|e| format!("Proxy config encryption failed: {}", e))?,
            )
        };
        set_clauses.push("proxy_config = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 内联隧道配置（JSON 数组字符串；空字符串表示清除）
    if let Some(ref tunnels_config) = update.tunnels_config {
        let value: Option<String> = if tunnels_config.trim().is_empty() {
            None
        } else {
            Some(tunnels_config.trim().to_string())
        };
        set_clauses.push("tunnels_config = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 内联密钥配置（加密存储；空字符串表示清除）
    if let Some(ref keys_config) = update.keys_config {
        let value: Option<String> = if keys_config.trim().is_empty() {
            None
        } else {
            // 表单回显时每个 entry 的 passphrase 会被 mask 成空串。保存时若仍为空，
            // 必须回填库中同一个位置的旧密码，否则内联私钥认证会永久失效。
            let mut merged_json = keys_config.trim().to_string();
            if let Ok(mut incoming) = serde_json::from_str::<Vec<serde_json::Value>>(&merged_json) {
                let existing_enc: Option<String> = conn
                    .query_row(
                        "SELECT keys_config FROM servers WHERE id = ?1",
                        params![&id],
                        |row| row.get(0),
                    )
                    .ok()
                    .flatten();
                if let Some(existing_plain) = decrypt_sensitive_text(existing_enc) {
                    if let Ok(existing) = serde_json::from_str::<Vec<serde_json::Value>>(&existing_plain) {
                        for (idx, entry) in incoming.iter_mut().enumerate() {
                            let needs_restore = entry
                                .get("passphrase")
                                .and_then(|v| v.as_str())
                                .map(|s| s.is_empty() || s == PASSWORD_PLACEHOLDER)
                                .unwrap_or(true);
                            if !needs_restore {
                                continue;
                            }
                            let old_pwd = existing
                                .get(idx)
                                .and_then(|e| e.get("passphrase"))
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.is_empty() && *s != PASSWORD_PLACEHOLDER);
                            if let (Some(obj), Some(old)) = (entry.as_object_mut(), old_pwd) {
                                obj.insert(
                                    "passphrase".to_string(),
                                    serde_json::Value::String(old.to_string()),
                                );
                            }
                        }
                    }
                }
                if let Ok(serialized) = serde_json::to_string(&incoming) {
                    merged_json = serialized;
                }
            }
            Some(encrypt_sensitive_text(&merged_json)?)
        };
        set_clauses.push("keys_config = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 串口配置（JSON 字符串；空字符串表示清除）
    if let Some(ref serial_config) = update.serial_config {
        let value: Option<String> = if serial_config.trim().is_empty() {
            None
        } else {
            Some(serial_config.trim().to_string())
        };
        set_clauses.push("serial_config = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 文件传输配置（JSON，加密存储；编辑时若新提交的 password 为空则保留库中已保存的 FTP 密码）
    if let Some(ref file_transfer_config) = update.file_transfer_config {
        let value: Option<String> = if file_transfer_config.trim().is_empty() {
            None
        } else {
            let mut merged_json = file_transfer_config.trim().to_string();
            if let Ok(mut incoming_val) = serde_json::from_str::<serde_json::Value>(&merged_json) {
                if let Some(incoming_obj) = incoming_val.as_object_mut() {
                    // 读出口径会把已保存密码掩码成 ""，因此「缺字段 / 空串 /
                    // 占位符」都必须回填旧密码：否则任何原样回传该 JSON 的调用方
                    // 都会静默清空 FTP 密码。只有显式传入非字符串值才视为真清空。
                    let should_restore = match incoming_obj.get("password") {
                        None => true,
                        Some(serde_json::Value::String(s)) => {
                            s.is_empty() || s == PASSWORD_PLACEHOLDER
                        }
                        Some(_) => false,
                    };
                    if should_restore {
                        let existing_enc: Option<String> = conn
                            .query_row(
                                "SELECT file_transfer_config FROM servers WHERE id = ?1",
                                params![&id],
                                |row| row.get(0),
                            )
                            .ok()
                            .flatten();
                        if let Some(existing_plain) = decrypt_sensitive_text(existing_enc) {
                            if let Ok(existing_val) = serde_json::from_str::<serde_json::Value>(&existing_plain) {
                                if let Some(old_pwd) = existing_val.get("password").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                                    incoming_obj.insert("password".to_string(), serde_json::Value::String(old_pwd.to_string()));
                                }
                            }
                        }
                    }
                    incoming_obj.remove("hasPassword");
                    if let Ok(serialized) = serde_json::to_string(&incoming_val) {
                        merged_json = serialized;
                    }
                }
            }
            Some(encrypt_sensitive_text(&merged_json)?)
        };
        set_clauses.push("file_transfer_config = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 设备专属凭据配置（JSON，加密存储；空字符串表示清除）
    if let Some(ref credentials_config) = update.credentials_config {
        let value: Option<String> = if credentials_config.trim().is_empty() {
            None
        } else {
            Some(encrypt_sensitive_text(credentials_config.trim())?)
        };
        set_clauses.push("credentials_config = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 登录自动化与交互式会话脚本配置（Send-Expect，JSON，加密存储）
    if let Some(ref logon_scripts_config) = update.logon_scripts_config {
        let value: Option<String> = if logon_scripts_config.trim().is_empty() {
            None
        } else {
            Some(encrypt_sensitive_text(logon_scripts_config.trim())?)
        };
        set_clauses.push("logon_scripts_config = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 自动化会话日志落盘配置（JSON 字符串；空字符串表示清除）
    if let Some(ref session_logging_config) = update.session_logging_config {
        let trimmed = session_logging_config.trim();
        let value: Option<String> = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
        set_clauses.push("session_logging_config = ?".to_string());
        param_values.push(Box::new(value));
    }
    // RDP 高级连接与重定向配置（JSON 字符串；空字符串表示清除）
    if let Some(ref rdp_config) = update.rdp_config {
        let trimmed = rdp_config.trim();
        let value: Option<String> = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
        set_clauses.push("rdp_config = ?".to_string());
        param_values.push(Box::new(value));
    }
    // 所属分组 ID（空字符串表示挂到「主机」根分组）
    if let Some(ref group_id) = update.group_id {
        let trimmed = group_id.trim();
        let value: Option<String> = Some(if trimmed.is_empty() { HOST_GROUP_ID.to_string() } else { trimmed.to_string() });
        set_clauses.push("group_id = ?".to_string());
        param_values.push(Box::new(value));
    }

    // Always update updated_at
    set_clauses.push("updated_at = ?".to_string());
    param_values.push(Box::new(now));

    if set_clauses.is_empty() {
        return Ok(());
    }

    let sql = format!("UPDATE servers SET {} WHERE id = ?", set_clauses.join(", "));
    param_values.push(Box::new(id.clone()));

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = param_values.iter().map(|p| p.as_ref()).collect();

    conn.execute(&sql, param_refs.as_slice())
        .map_err(|e| format!("Failed to update server: {}", e))?;

    Ok(())
}

/// Delete a server by ID with cascade
pub fn servers_delete(id: String) -> Result<(), String> {
    let conn = get_conn()?;
    let now = Utc::now().timestamp_millis();

    // 软删除：标记为待删除（回收站），30 天后由 cleanup_trash 物理清除
    conn.execute(
        "UPDATE servers SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![now, id],
    )
    .map_err(|e| format!("Failed to delete server: {}", e))?;

    Ok(())
}

/// 在单事务内原子合并并更新多台服务器的公共属性（分组 / 标签 / 超时 / Agent 转发 / 全局身份凭证）。
pub fn servers_batch_update(ids: Vec<String>, patch: ServerBatchPatch) -> Result<usize, String> {
    let conn = get_conn()?;
    servers_batch_update_on_conn(&conn, ids, patch)
}

fn servers_batch_update_on_conn(
    conn: &Connection,
    ids: Vec<String>,
    patch: ServerBatchPatch,
) -> Result<usize, String> {
    use std::collections::HashSet;

    let mut unique_ids: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in ids {
        let trimmed = raw.trim().to_string();
        if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
            unique_ids.push(trimmed);
        }
    }
    if unique_ids.is_empty() {
        return Ok(0);
    }

    if let Some(timeout) = patch.connection_timeout {
        if !(1..=300).contains(&timeout) {
            return Err("连接超时需在 1 到 300 秒之间".to_string());
        }
    }

    if let Some(ref mode) = patch.tags_mode {
        if !matches!(mode.as_str(), "add" | "remove" | "replace") {
            return Err(format!("不支持的标签操作模式: {}", mode));
        }
    }

    let resolved_group_id: Option<String> = match patch.group_id {
        Some(ref gid) => {
            let trimmed = gid.trim();
            let target = if trimmed.is_empty() {
                HOST_GROUP_ID.to_string()
            } else {
                trimmed.to_string()
            };
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM server_groups WHERE id = ?1",
                    params![target],
                    |row| row.get(0),
                )
                .map_err(|e| format!("Failed to verify target group: {}", e))?;
            if exists == 0 {
                return Err(format!("目标分组不存在: {}", target));
            }
            Some(target)
        }
        None => None,
    };

    let resolved_auth_profile_id: Option<Option<String>> = match patch.auth_profile_id {
        Some(ref pid) => {
            let trimmed = pid.trim();
            if trimmed.is_empty() {
                Some(None)
            } else {
                let exists: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM auth_profiles WHERE id = ?1",
                        params![trimmed],
                        |row| row.get(0),
                    )
                    .map_err(|e| format!("Failed to verify auth profile: {}", e))?;
                if exists == 0 {
                    return Err(format!("身份凭证不存在: {}", trimmed));
                }
                Some(Some(trimmed.to_string()))
            }
        }
        None => None,
    };

    let patch_tags: Vec<String> = patch
        .tags
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let now = Utc::now().timestamp_millis();
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start batch update transaction: {}", e))?;

    let mut updated_count = 0usize;
    for id in &unique_ids {
        let mut set_clauses: Vec<String> = Vec::new();
        let mut param_values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

        if let Some(ref gid) = resolved_group_id {
            set_clauses.push("group_id = ?".to_string());
            param_values.push(Box::new(gid.clone()));
        }
        if let Some(timeout) = patch.connection_timeout {
            set_clauses.push("connection_timeout = ?".to_string());
            param_values.push(Box::new(timeout));
        }
        if let Some(forward_agent) = patch.forward_agent {
            set_clauses.push("forward_agent = ?".to_string());
            param_values.push(Box::new(if forward_agent { 1 } else { 0 }));
        }
        if let Some(x11_forwarding) = patch.x11_forwarding {
            set_clauses.push("x11_forwarding = ?".to_string());
            param_values.push(Box::new(if x11_forwarding { 1 } else { 0 }));
        }
        if let Some(ref profile_opt) = resolved_auth_profile_id {
            set_clauses.push("auth_profile_id = ?".to_string());
            param_values.push(Box::new(profile_opt.clone()));
        }
        if let Some(ref term_type) = patch.terminal_type {
            let trimmed = term_type.trim();
            let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
            set_clauses.push("terminal_type = ?".to_string());
            param_values.push(Box::new(value));
        }

        if let Some(ref mode) = patch.tags_mode {
            let current_raw: String = tx
                .query_row(
                    "SELECT COALESCE(tags, '[]') FROM servers WHERE id = ?1 AND deleted_at IS NULL",
                    params![id],
                    |row| row.get(0),
                )
                .map_err(|e| format!("批量编辑目标服务器 {} 不存在或已删除: {}", id, e))?;
            let current_tags: Vec<String> = serde_json::from_str(&current_raw).unwrap_or_default();
            let next_tags = merge_batch_tags(current_tags, &patch_tags, mode);
            let encoded = serde_json::to_string(&next_tags)
                .map_err(|e| format!("Failed to encode tags: {}", e))?;
            set_clauses.push("tags = ?".to_string());
            param_values.push(Box::new(encoded));
        }

        if set_clauses.is_empty() {
            continue;
        }

        set_clauses.push("updated_at = ?".to_string());
        param_values.push(Box::new(now));
        param_values.push(Box::new(id.clone()));

        let sql = format!(
            "UPDATE servers SET {} WHERE id = ? AND deleted_at IS NULL",
            set_clauses.join(", ")
        );
        let param_refs: Vec<&dyn rusqlite::types::ToSql> =
            param_values.iter().map(|p| p.as_ref()).collect();
        let affected = tx
            .execute(&sql, param_refs.as_slice())
            .map_err(|e| format!("Failed to update server {} in batch: {}", id, e))?;
        if affected == 0 {
            return Err(format!("批量编辑目标服务器 {} 不存在或已删除", id));
        }
        updated_count += affected;
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit batch update: {}", e))?;
    Ok(updated_count)
}

fn merge_batch_tags(current: Vec<String>, incoming: &[String], mode: &str) -> Vec<String> {
    use std::collections::HashSet;
    match mode {
        "replace" => {
            let mut seen = HashSet::new();
            incoming
                .iter()
                .filter(|t| seen.insert((*t).clone()))
                .cloned()
                .collect()
        }
        "remove" => {
            let remove_set: HashSet<&str> = incoming.iter().map(String::as_str).collect();
            current
                .into_iter()
                .filter(|t| !remove_set.contains(t.as_str()))
                .collect()
        }
        _ => {
            // "add"
            let mut out = Vec::new();
            let mut seen = HashSet::new();
            for t in current.into_iter().chain(incoming.iter().cloned()) {
                if seen.insert(t.clone()) {
                    out.push(t);
                }
            }
            out
        }
    }
}

/// 列出回收站中的服务器（deleted_at IS NOT NULL），按删除时间倒序。密码掩码。
pub fn servers_list_trash() -> Result<String, String> {
    let conn = get_conn()?;
    let mut stmt = conn
        .prepare(
            "SELECT * FROM servers WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC"
        )
        .map_err(|e| format!("Failed to prepare query: {}", e))?;
    let servers: Vec<Server> = stmt
        .query_map([], row_to_server)
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| r.ok())
        .map(mask_server_passwords)
        .collect();
    serde_json::to_string(&servers)
        .map_err(|e| format!("Serialization failed: {}", e))
}

/// 恢复服务器：清除 deleted_at；若原分组已不存在则归入根分组。
pub fn servers_restore(id: String) -> Result<(), String> {
    let conn = get_conn()?;
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "UPDATE servers
         SET deleted_at = NULL,
             updated_at = ?1,
             group_id = CASE
                 WHEN group_id IS NOT NULL AND group_id IN (SELECT id FROM server_groups)
                 THEN group_id
                 ELSE ?2
             END
         WHERE id = ?3",
        params![now, HOST_GROUP_ID, id],
    )
    .map_err(|e| format!("Failed to restore server: {}", e))?;
    Ok(())
}

/// 永久删除服务器（物理 DELETE）。
pub fn servers_purge(id: String) -> Result<(), String> {
    let conn = get_conn()?;
    conn.execute("DELETE FROM servers WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to purge server: {}", e))?;
    Ok(())
}

/// 批量软删除（移入回收站）：单条 UPDATE ... WHERE id IN (...) 完成全部。
pub fn servers_delete_batch(ids: Vec<String>) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let conn = get_conn()?;
    let now = Utc::now().timestamp_millis();
    let placeholders = std::iter::repeat("?").take(ids.len()).collect::<Vec<&str>>().join(",");
    let sql = format!(
        "UPDATE servers SET deleted_at = ?, updated_at = ? WHERE id IN ({})",
        placeholders
    );
    let mut params: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(ids.len() + 2);
    params.push(&now);
    params.push(&now);
    for id in &ids {
        params.push(id);
    }
    conn.execute(&sql, params.as_slice())
        .map_err(|e| format!("Failed to batch delete servers: {}", e))?;
    Ok(())
}

/// 批量恢复回收站中的服务器：单条 UPDATE 完成；原分组已删除则归入根分组。
pub fn servers_restore_batch(ids: Vec<String>) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let conn = get_conn()?;
    let now = Utc::now().timestamp_millis();
    let placeholders = std::iter::repeat("?").take(ids.len()).collect::<Vec<&str>>().join(",");
    let sql = format!(
        "UPDATE servers SET deleted_at = NULL, updated_at = ?, \
         group_id = CASE WHEN group_id IS NOT NULL AND group_id IN (SELECT id FROM server_groups) \
                         THEN group_id ELSE ? END \
         WHERE id IN ({})",
        placeholders
    );
    let mut params: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(ids.len() + 2);
    params.push(&now);
    params.push(&HOST_GROUP_ID);
    for id in &ids {
        params.push(id);
    }
    conn.execute(&sql, params.as_slice())
        .map_err(|e| format!("Failed to batch restore servers: {}", e))?;
    Ok(())
}

/// 批量永久删除（物理清除）回收站中的服务器：单条 DELETE ... WHERE id IN (...) 完成。
pub fn servers_purge_batch(ids: Vec<String>) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let conn = get_conn()?;
    let placeholders = std::iter::repeat("?").take(ids.len()).collect::<Vec<&str>>().join(",");
    let sql = format!("DELETE FROM servers WHERE id IN ({})", placeholders);
    let mut params: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(ids.len());
    for id in &ids {
        params.push(id);
    }
    conn.execute(&sql, params.as_slice())
        .map_err(|e| format!("Failed to batch purge servers: {}", e))?;
    Ok(())
}

/// 清理超过 retention_days 天的回收站项（物理删除），返回清理条数。
pub fn servers_cleanup_trash(retention_days: i64) -> Result<u64, String> {
    let conn = get_conn()?;
    let cutoff = Utc::now().timestamp_millis() - retention_days * 24 * 60 * 60 * 1000;
    let deleted = conn
        .execute(
            "DELETE FROM servers WHERE deleted_at IS NOT NULL AND deleted_at < ?1",
            params![cutoff],
        )
        .map_err(|e| format!("Failed to cleanup trash: {}", e))?;
    Ok(deleted as u64)
}

/// Get a single server by ID with password placeholder
pub fn servers_get(id: String) -> Result<String, String> {
    let conn = get_conn()?;

    let mut stmt = conn
        .prepare("SELECT * FROM servers WHERE id = ?1")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let server = stmt
        .query_row(params![id], row_to_server)
        .map_err(|e| format!("Server not found: {}", e))?;

    let masked = mask_server_passwords(server);

    serde_json::to_string(&masked)
        .map_err(|e| format!("Serialization failed: {}", e))
}

// ============================================================================
// 服务器分组（树形目录）
// ============================================================================

/// 服务器分组（树形目录节点）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerGroup {
    pub id: String,
    pub name: String,
    /// 父分组 ID，NULL 表示根目录
    #[serde(default)]
    pub parent_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 新建分组输入
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerGroupInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub parent_id: Option<String>,
}

/// 更新分组输入
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerGroupUpdate {
    pub name: Option<String>,
    /// 父分组 ID（None 表示不修改；空字符串表示移到根目录）
    #[serde(default)]
    pub parent_id: Option<String>,
}

fn row_to_server_group(row: &rusqlite::Row<'_>) -> SqliteResult<ServerGroup> {
    Ok(ServerGroup {
        id: row.get("id")?,
        name: row.get("name")?,
        parent_id: row.get::<_, Option<String>>("parent_id")?.filter(|s| !s.is_empty()),
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

/// 列出所有分组（按名称排序）
pub fn server_groups_list() -> Result<String, String> {
    let conn = get_conn()?;
    let mut stmt = conn
        .prepare("SELECT * FROM server_groups ORDER BY name ASC")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;
    let groups: Vec<ServerGroup> = stmt
        .query_map([], row_to_server_group)
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| r.ok())
        .collect();
    serde_json::to_string(&groups).map_err(|e| format!("Serialization failed: {}", e))
}

/// 校验 parent_id 存在（空表示根目录）
fn validate_group_parent(conn: &Connection, parent_id: Option<&str>) -> Result<(), String> {
    if let Some(pid) = parent_id {
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) FROM server_groups WHERE id = ?1",
                params![pid],
                |row| row.get::<_, i64>(0),
            )
            .map(|c| c > 0)
            .map_err(|e| format!("Failed to check parent group: {}", e))?;
        if !exists {
            return Err("Parent group not found".to_string());
        }
    }
    Ok(())
}

/// 新建分组，返回新分组 ID
pub fn server_groups_add(group: String) -> Result<String, String> {
    let input: ServerGroupInput = serde_json::from_str(&group)
        .map_err(|e| format!("Invalid group input: {}", e))?;
    let name = input.name.trim();
    if name.is_empty() {
        return Err("Group name cannot be empty".to_string());
    }

    let conn = get_conn()?;
    let id = input
        .id
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    let parent_id = if id == HOST_GROUP_ID {
        None
    } else {
        Some(
            input
                .parent_id
                .as_deref()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| HOST_GROUP_ID.to_string()),
        )
    };

    if let Some(ref pid) = parent_id {
        validate_group_parent(&conn, Some(pid))?;
    }

    let now = Utc::now().timestamp_millis();
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM server_groups WHERE id = ?1",
            params![id],
            |row| row.get::<_, i64>(0),
        )
        .map(|c| c > 0)
        .unwrap_or(false);

    if exists {
        conn.execute(
            "UPDATE server_groups SET name = ?1, parent_id = ?2, updated_at = ?3 WHERE id = ?4",
            params![name, parent_id, now, id],
        )
        .map_err(|e| format!("Failed to update group: {}", e))?;
    } else {
        conn.execute(
            "INSERT INTO server_groups (id, name, parent_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, name, parent_id, now, now],
        )
        .map_err(|e| format!("Failed to insert group: {}", e))?;
    }
    Ok(id)
}

/// 收集分组自身及所有后代分组的 ID（BFS）
fn collect_group_subtree_ids(conn: &Connection, root_id: &str) -> Result<Vec<String>, String> {
    let mut ids = vec![root_id.to_string()];
    let mut queue = std::collections::VecDeque::from([root_id.to_string()]);
    while let Some(cur) = queue.pop_front() {
        let mut stmt = conn
            .prepare("SELECT id FROM server_groups WHERE parent_id = ?1")
            .map_err(|e| format!("Failed to prepare query: {}", e))?;
        let children: Vec<String> = stmt
            .query_map(params![cur], |row| row.get::<_, String>(0))
            .map_err(|e| format!("Query failed: {}", e))?
            .filter_map(|r| r.ok())
            .collect();
        for child in children {
            if !ids.contains(&child) {
                ids.push(child.clone());
                queue.push_back(child);
            }
        }
    }
    Ok(ids)
}

/// 更新分组（重命名 / 移动到新父分组，含环检测）
pub fn server_groups_update(id: String, updates: String) -> Result<(), String> {
    let update: ServerGroupUpdate = serde_json::from_str(&updates)
        .map_err(|e| format!("Invalid group update: {}", e))?;

    let conn = get_conn()?;

    // 目标分组必须存在
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM server_groups WHERE id = ?1",
            params![id],
            |row| row.get::<_, i64>(0),
        )
        .map(|c| c > 0)
        .map_err(|e| format!("Failed to check group: {}", e))?;
    if !exists {
        return Err("Group not found".to_string());
    }

    let now = Utc::now().timestamp_millis();
    let mut set_clauses: Vec<String> = Vec::new();
    let mut param_values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(ref name) = update.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("Group name cannot be empty".to_string());
        }
        set_clauses.push("name = ?".to_string());
        param_values.push(Box::new(trimmed.to_string()));
    }

    if let Some(ref parent_raw) = update.parent_id {
        let trimmed = parent_raw.trim();
        let new_parent: Option<String> = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
        // 不能把自己作为父分组
        if let Some(ref pid) = new_parent {
            if pid == &id {
                return Err("Cannot move a group into itself".to_string());
            }
            validate_group_parent(&conn, Some(pid))?;
            // 环检测：新父分组不能是当前分组的后代
            let subtree = collect_group_subtree_ids(&conn, &id)?;
            if subtree.contains(pid) {
                return Err("Cannot move a group into its own descendant".to_string());
            }
        }
        set_clauses.push("parent_id = ?".to_string());
        param_values.push(Box::new(new_parent));
    }

    if set_clauses.is_empty() {
        return Ok(());
    }
    set_clauses.push("updated_at = ?".to_string());
    param_values.push(Box::new(now));

    let sql = format!("UPDATE server_groups SET {} WHERE id = ?", set_clauses.join(", "));
    param_values.push(Box::new(id.clone()));

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = param_values.iter().map(|p| p.as_ref()).collect();
    conn.execute(&sql, param_refs.as_slice())
        .map_err(|e| format!("Failed to update group: {}", e))?;
    Ok(())
}

/// 删除分组（含全部子孙分组；组内服务器不删除，移出到根目录）
pub fn server_groups_delete(id: String) -> Result<(), String> {
    if id == HOST_GROUP_ID {
        return Err("不能删除主机分组".to_string());
    }
    let conn = get_conn()?;

    // 收集子树所有分组 ID
    let subtree = collect_group_subtree_ids(&conn, &id)?;

    // 组内服务器移到「主机」分组（不删除服务器本身）
    for gid in &subtree {
        conn.execute(
            "UPDATE servers SET group_id = ?2 WHERE group_id = ?1",
            params![gid, HOST_GROUP_ID],
        )
        .map_err(|e| format!("Failed to detach servers from group: {}", e))?;
    }

    // 删除子树分组（先叶子后根，避免临时父子悬挂）
    let placeholders = subtree.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let sql = format!("DELETE FROM server_groups WHERE id IN ({})", placeholders);
    let params_iter: Vec<&dyn rusqlite::types::ToSql> =
        subtree.iter().map(|g| g as &dyn rusqlite::types::ToSql).collect();
    conn.execute(&sql, params_iter.as_slice())
        .map_err(|e| format!("Failed to delete group: {}", e))?;
    Ok(())
}

/// 按名称路径查找或逐级创建分组，返回最终分组 ID（用于导入时还原分组结构）
pub fn server_groups_find_or_create_by_path(path: &[String]) -> Result<String, String> {
    let conn = get_conn()?;
    let mut current_parent: Option<String> = None;

    for segment in path {
        let name = segment.trim();
        if name.is_empty() {
            continue;
        }
        // 在当前父分组下查找同名子分组
        let existing: Option<String> = match &current_parent {
            Some(pid) => conn
                .query_row(
                    "SELECT id FROM server_groups WHERE name = ?1 AND parent_id = ?2",
                    params![name, pid],
                    |row| row.get::<_, String>(0),
                )
                .ok(),
            None => conn
                .query_row(
                    "SELECT id FROM server_groups WHERE name = ?1 AND parent_id IS NULL",
                    params![name],
                    |row| row.get::<_, String>(0),
                )
                .ok(),
        };

        current_parent = Some(match existing {
            Some(id) => id,
            None => {
                let id = Uuid::new_v4().to_string();
                let now = Utc::now().timestamp_millis();
                conn.execute(
                    "INSERT INTO server_groups (id, name, parent_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![id, name, current_parent, now, now],
                )
                .map_err(|e| format!("Failed to insert group: {}", e))?;
                id
            }
        });
    }

    current_parent.ok_or_else(|| "Empty group path".to_string())
}

/// Get a single server by ID with raw (unmasked) passwords.
/// Used internally for SSH connection where passwords need to be decrypted.
pub fn servers_get_raw(id: String) -> Result<String, String> {
    let conn = get_conn()?;

    let mut stmt = conn
        .prepare("SELECT * FROM servers WHERE id = ?1")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let server = stmt
        .query_row(params![id], row_to_server)
        .map_err(|e| format!("Server not found: {}", e))?;

    // Return WITHOUT masking passwords
    serde_json::to_string(&server)
        .map_err(|e| format!("Serialization failed: {}", e))
}

/// 列出全部书签（用于云端同步备份）
pub fn bookmarks_list_all() -> Result<String, String> {
    let conn = get_conn()?;
    let mut stmt = conn
        .prepare("SELECT * FROM log_bookmarks ORDER BY created_at DESC")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let bookmarks: Vec<LogBookmark> = stmt
        .query_map([], |row| {
            Ok(LogBookmark {
                id: row.get("id")?,
                server_id: row.get("server_id")?,
                path: row.get("path")?,
                alias: row.get("alias")?,
                created_at: row.get("created_at")?,
            })
        })
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    serde_json::to_string(&bookmarks)
        .map_err(|e| format!("Serialization failed: {}", e))
}

/// 批量还原书签
pub fn bookmarks_restore(items: Vec<LogBookmark>) -> Result<usize, String> {
    let conn = get_conn()?;
    let mut count = 0;
    for b in items {
        if b.id.trim().is_empty() || b.server_id.trim().is_empty() {
            continue;
        }
        conn.execute(
            "INSERT OR REPLACE INTO log_bookmarks (id, server_id, path, alias, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![b.id, b.server_id, b.path, b.alias, b.created_at],
        ).map_err(|e| format!("Failed to restore bookmark: {}", e))?;
        count += 1;
    }
    Ok(count)
}

#[derive(Debug, PartialEq, Eq)]
pub enum KnownHostVerifyResult {
    Match,
    Mismatch,
    NotFound,
}

/// Check if a host key matches the one recorded in the SQLite database.
///
/// 安全语义（修复多 key_type MITM 漏洞）：
/// - `Match`：存在相同 (host, port, key_type) 且 key_value 一致 → 接受
/// - `Mismatch`：存在相同 (host, port, key_type) 但 key_value 不同（密钥被替换），
///   或者 (host, port) 有记录但没有任何相同 key_type 的行（攻击者用新算法绕过 TOFU）→ 拒绝
/// - `NotFound`：(host, port) 完全无记录 → TOFU 首次信任
pub fn check_known_host(
    host: &str,
    port: i32,
    key_type: &str,
    key_value: &str,
) -> Result<KnownHostVerifyResult, String> {
    let conn = get_conn()?;

    let mut stmt = conn
        .prepare("SELECT key_type, key_value FROM known_hosts WHERE host = ?1 AND port = ?2")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let mut rows = stmt
        .query(params![host, port])
        .map_err(|e| format!("Query failed: {}", e))?;

    let mut matched = false;
    let mut has_any_row = false;

    while let Some(row) = rows.next().map_err(|e| format!("Error reading row: {}", e))? {
        has_any_row = true;
        let stored_type: String = row.get(0).map_err(|e| format!("Error getting key_type: {}", e))?;
        let stored_value: String = row.get(1).map_err(|e| format!("Error getting key_value: {}", e))?;

        if stored_type == key_type {
            if stored_value == key_value {
                matched = true;
            } else {
                // 相同 key_type 但 key_value 不同 → 密钥被替换，可能 MITM
                return Ok(KnownHostVerifyResult::Mismatch);
            }
        }
        // 不同 key_type 的行暂时跳过，循环结束后统一判断
    }

    if matched {
        Ok(KnownHostVerifyResult::Match)
    } else if has_any_row {
        // (host, port) 有历史记录，但没有任何匹配 key_type 的行。
        // 旧实现返回 NotFound 触发 TOFU 自动信任，攻击者可换新算法绕过校验。
        // 现改为 Mismatch，用户需调用 reset_known_host 后重试。
        Ok(KnownHostVerifyResult::Mismatch)
    } else {
        Ok(KnownHostVerifyResult::NotFound)
    }
}

/// Record a server host key in the SQLite database.
pub fn save_known_host(
    host: &str,
    port: i32,
    key_type: &str,
    key_value: &str,
) -> Result<(), String> {
    let conn = get_conn()?;
    let now = Utc::now().timestamp_millis();

    conn.execute(
        "INSERT OR REPLACE INTO known_hosts (host, port, key_type, key_value, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![host, port, key_type, key_value, now],
    )
    .map_err(|e| format!("Failed to insert known host: {}", e))?;

    Ok(())
}

/// 清除指定 (host, port) 的所有已知主机密钥记录。
///
/// 用于服务器密钥轮换/重装后重置指纹，使下次连接重新走 TOFU 流程。
/// 若不存在记录则静默成功（幂等）。
pub fn reset_known_host(host: &str, port: i32) -> Result<usize, String> {
    let conn = get_conn()?;
    let affected = conn
        .execute(
            "DELETE FROM known_hosts WHERE host = ?1 AND port = ?2",
            params![host, port],
        )
        .map_err(|e| format!("Failed to reset known host: {}", e))?;
    Ok(affected)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownHostRecord {
    pub host: String,
    pub port: i32,
    pub key_type: String,
    pub key_value: String,
    pub fingerprint: String,
    pub created_at: i64,
}

/// 计算 Base64 编码的 SSH 公钥的 SHA256 指纹
pub fn compute_ssh_fingerprint(key_value_base64: &str) -> String {
    use base64::Engine;
    use sha2::{Digest, Sha256};
    if let Ok(blob) = base64::engine::general_purpose::STANDARD.decode(key_value_base64.trim()) {
        let hash = Sha256::digest(&blob);
        let b64 = base64::engine::general_purpose::STANDARD.encode(hash);
        format!("SHA256:{}", b64)
    } else {
        String::new()
    }
}

/// 列出所有已知主机
pub fn list_known_hosts() -> Result<Vec<KnownHostRecord>, String> {
    let conn = get_conn()?;
    let mut stmt = conn
        .prepare("SELECT host, port, key_type, key_value, created_at FROM known_hosts ORDER BY created_at DESC")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let rows = stmt
        .query_map([], |row| {
            let key_value: String = row.get(3)?;
            let fingerprint = compute_ssh_fingerprint(&key_value);
            Ok(KnownHostRecord {
                host: row.get(0)?,
                port: row.get(1)?,
                key_type: row.get(2)?,
                key_value,
                fingerprint,
                created_at: row.get(4)?,
            })
        })
        .map_err(|e| format!("Query failed: {}", e))?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("Failed to read known host row: {}", e))?);
    }
    Ok(out)
}

/// 删除指定 (host, port, optional key_type) 的主机指纹记录
pub fn delete_known_host(host: &str, port: i32, key_type: Option<&str>) -> Result<usize, String> {
    let conn = get_conn()?;
    let affected = if let Some(kt) = key_type {
        conn.execute(
            "DELETE FROM known_hosts WHERE host = ?1 AND port = ?2 AND key_type = ?3",
            params![host, port, kt],
        )
    } else {
        conn.execute(
            "DELETE FROM known_hosts WHERE host = ?1 AND port = ?2",
            params![host, port],
        )
    }
    .map_err(|e| format!("Failed to delete known host: {}", e))?;
    Ok(affected)
}

/// 清空全部已记录的主机指纹
pub fn clear_all_known_hosts() -> Result<usize, String> {
    let conn = get_conn()?;
    let affected = conn
        .execute("DELETE FROM known_hosts", [])
        .map_err(|e| format!("Failed to clear known hosts: {}", e))?;
    Ok(affected)
}

/// 批量导入/恢复已知主机指纹（用于云同步恢复）
pub fn restore_known_hosts(records: Vec<KnownHostRecord>) -> Result<usize, String> {
    let conn = get_conn()?;
    let mut count = 0;
    for rec in records {
        conn.execute(
            "INSERT OR REPLACE INTO known_hosts (host, port, key_type, key_value, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![rec.host, rec.port, rec.key_type, rec.key_value, rec.created_at],
        )
        .map_err(|e| format!("Failed to restore known host: {}", e))?;
        count += 1;
    }
    Ok(count)
}


#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditLog {
    pub id: String,
    pub timestamp: i64,
    pub log_type: String,
    pub server_name: Option<String>,
    pub event: String,
    pub status: String,
    pub details: Option<String>,
}

pub fn add_audit_log(
    log_type: &str,
    server_name: Option<&str>,
    event: &str,
    status: &str,
    details: Option<&str>,
) -> Result<(), String> {
    let conn = get_conn()?;
    let id = Uuid::new_v4().to_string();
    let timestamp = Utc::now().timestamp_millis();

    conn.execute(
        "INSERT INTO audit_logs (id, timestamp, log_type, server_name, event, status, details) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![id, timestamp, log_type, server_name, event, status, details],
    )
    .map_err(|e| format!("Failed to insert audit log: {}", e))?;

    // 为了防止日志无限增长影响查询性能，我们限制只保留最新的 2000 条日志
    let _ = conn.execute(
        "DELETE FROM audit_logs WHERE id NOT IN (
            SELECT id FROM audit_logs ORDER BY timestamp DESC LIMIT 2000
        )",
        [],
    );

    Ok(())
}

pub fn list_audit_logs(
    log_type: Option<String>,
    search_query: Option<String>,
    limit: i64,
    offset: i64,
) -> Result<Vec<AuditLog>, String> {
    let conn = get_conn()?;
    let log_type_str = log_type.unwrap_or_default();
    let search_str = search_query.unwrap_or_default();
    let has_type = !log_type_str.is_empty();
    let has_search = !search_str.is_empty();

    let mut sql = "SELECT id, timestamp, log_type, server_name, event, status, details FROM audit_logs WHERE 1=1".to_string();
    if has_type {
        sql.push_str(" AND log_type = :log_type");
    }
    if has_search {
        sql.push_str(" AND (event LIKE :search OR server_name LIKE :search OR details LIKE :search)");
    }
    sql.push_str(" ORDER BY timestamp DESC LIMIT :limit OFFSET :offset");

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;

    let like_str = format!("%{}%", search_str);
    let mut params_list = vec![
        (":limit", &limit as &dyn rusqlite::ToSql),
        (":offset", &offset as &dyn rusqlite::ToSql),
    ];
    if has_type {
        params_list.push((":log_type", &log_type_str as &dyn rusqlite::ToSql));
    }
    if has_search {
        params_list.push((":search", &like_str as &dyn rusqlite::ToSql));
    }

    let rows = stmt.query_map(&params_list[..], |row| {
        Ok(AuditLog {
            id: row.get(0)?,
            timestamp: row.get(1)?,
            log_type: row.get(2)?,
            server_name: row.get(3)?,
            event: row.get(4)?,
            status: row.get(5)?,
            details: row.get(6)?,
        })
    }).map_err(|e| e.to_string())?;

    let mut logs = Vec::new();
    for log in rows.flatten() {
        logs.push(log);
    }

    Ok(logs)
}

pub fn count_audit_logs(
    log_type: Option<String>,
    search_query: Option<String>,
) -> Result<i64, String> {
    let conn = get_conn()?;
    let log_type_str = log_type.unwrap_or_default();
    let search_str = search_query.unwrap_or_default();
    let has_type = !log_type_str.is_empty();
    let has_search = !search_str.is_empty();

    let mut sql = "SELECT COUNT(*) FROM audit_logs WHERE 1=1".to_string();
    if has_type {
        sql.push_str(" AND log_type = :log_type");
    }
    if has_search {
        sql.push_str(" AND (event LIKE :search OR server_name LIKE :search OR details LIKE :search)");
    }

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;

    let like_str = format!("%{}%", search_str);
    let mut params_list = Vec::new();
    if has_type {
        params_list.push((":log_type", &log_type_str as &dyn rusqlite::ToSql));
    }
    if has_search {
        params_list.push((":search", &like_str as &dyn rusqlite::ToSql));
    }

    let count: i64 = stmt.query_row(&params_list[..], |row| row.get(0)).map_err(|e| e.to_string())?;
    Ok(count)
}

pub fn clear_audit_logs() -> Result<(), String> {
    let conn = get_conn()?;
    conn.execute("DELETE FROM audit_logs", [])
        .map_err(|e| format!("Failed to clear audit logs: {}", e))?;
    Ok(())
}

#[allow(dead_code)]
pub fn servers_get_name_sync(id: String) -> Result<String, String> {
    let raw = servers_get_raw(id)?;
    let val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    Ok(val["name"].as_str().unwrap_or("Unknown").to_string())
}

// ============================================================================
// SSH Keys (ssh_keys 表)
// ============================================================================

/// serde 默认值：密钥类型，缺省时回退为 private（兼容旧数据/旧前端）。
fn default_key_type() -> String {
    "private".to_string()
}

/// 返回给前端的 SshKey 结构。
/// - `private_key_content` / `certificate_content` 通过 `skip_serializing` 不返回前端
///   （前端无需查看密钥内容，只显示路径或文件名）。
/// - `private_key_passphrase` 返回占位符 `•••••`（如有），由 `mask_ssh_key_secrets` 处理。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKey {
    pub id: String,
    pub name: String,
    /// 密钥类型：'private'（私钥型）| 'certificate'（证书型）
    #[serde(default = "default_key_type")]
    pub key_type: String,
    pub private_key_path: Option<String>,
    /// 私钥内容（加密存储；不返回前端）
    #[serde(skip_serializing)]
    pub private_key_content: Option<String>,
    pub private_key_passphrase: Option<String>,
    pub public_key: Option<String>,
    pub certificate_path: Option<String>,
    /// 证书内容（加密存储；不返回前端）
    #[serde(skip_serializing)]
    pub certificate_content: Option<String>,
    pub notes: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 前端传入的新建 SshKey 输入。
/// `private_key_content` / `certificate_content` / `private_key_passphrase` 为明文，
/// 由 `ssh_keys_add` 加密后入库。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKeyInput {
    pub id: String,
    pub name: String,
    #[serde(default = "default_key_type")]
    pub key_type: String,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub private_key_content: Option<String>,
    #[serde(default)]
    pub private_key_passphrase: Option<String>,
    #[serde(default)]
    pub public_key: Option<String>,
    #[serde(default)]
    pub certificate_path: Option<String>,
    #[serde(default)]
    pub certificate_content: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
}

/// 前端传入的更新 SshKey 输入（部分字段）。
/// - `private_key_passphrase` / `private_key_content` / `certificate_content`
///   如为 `PASSWORD_PLACEHOLDER` 则跳过更新（表示"不修改"）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKeyUpdate {
    pub name: Option<String>,
    pub key_type: Option<String>,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub private_key_content: Option<String>,
    #[serde(default)]
    pub private_key_passphrase: Option<String>,
    #[serde(default)]
    pub public_key: Option<String>,
    #[serde(default)]
    pub certificate_path: Option<String>,
    #[serde(default)]
    pub certificate_content: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
}

/// 内部使用：从 DB 读取的完整行（含加密的 content 字段）。
/// SSH 连接时由 `ssh_keys_get_raw` 解密后返回。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKeyRaw {
    pub id: String,
    pub name: String,
    pub key_type: String,
    pub private_key_path: Option<String>,
    pub private_key_content: Option<String>,
    pub private_key_passphrase: Option<String>,
    pub public_key: Option<String>,
    pub certificate_path: Option<String>,
    pub certificate_content: Option<String>,
    pub notes: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

// ============================================================================
// 代理（Proxy）—— 遗留的独立资源数据结构。
// 新连接流程仅使用 Server.proxy_config 内联配置；这些 CRUD 保留用于旧数据库兼容。
// ============================================================================

/// 返回给前端的 Proxy 结构。
/// - `password` / `private_key_passphrase` 返回占位符 `•••••`（如有），由 `mask_proxy_secrets` 处理。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Proxy {
    pub id: String,
    pub name: String,
    /// 代理类型：'ssh_jump'（SSH 跳板机，默认）| 'socks5'（预留）| 'http'（预留）
    #[serde(default = "default_proxy_type")]
    pub proxy_type: String,
    /// 代理服务器地址
    pub host: String,
    /// 代理服务器端口
    pub port: i32,
    /// SSH Jump 认证：用户名（仅 proxy_type=ssh_jump 时使用）
    #[serde(default)]
    pub username: Option<String>,
    /// SSH Jump 认证方式：password / privateKey / sshAgent / certificate
    #[serde(default = "default_auth_type")]
    pub auth_type: Option<String>,
    /// SSH Jump 认证：密码（加密存储；返回前端时替换为占位符）
    #[serde(default)]
    pub password: Option<String>,
    /// SSH Jump 认证：私钥路径
    #[serde(default)]
    pub private_key_path: Option<String>,
    /// SSH Jump 认证：私钥 passphrase（加密存储；返回前端时替换为占位符）
    #[serde(default)]
    pub private_key_passphrase: Option<String>,
    /// SSH Jump 认证：SSH Agent 身份（OpenSSH 公钥字符串）
    #[serde(default)]
    pub agent_identity: Option<String>,
    /// SSH Jump 认证：证书文件路径
    #[serde(default)]
    pub certificate_path: Option<String>,
    /// SSH Jump 认证：关联的 ssh_keys 表 id（content-based 连接）
    #[serde(default)]
    pub ssh_key_id: Option<String>,
    /// SOCKS5/HTTP 代理认证：用户名（仅 proxy_type=socks5/http 时使用）
    #[serde(default)]
    pub proxy_username: Option<String>,
    /// SOCKS5/HTTP 代理认证：密码（加密存储；返回前端时替换为占位符）
    #[serde(default)]
    pub proxy_password: Option<String>,
    /// 备注
    #[serde(default)]
    pub notes: Option<String>,
    /// 连接超时（秒）
    #[serde(default = "default_proxy_timeout")]
    pub connection_timeout: i32,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 前端传入的新建 Proxy 输入。
/// `password` / `private_key_passphrase` / `proxy_password` 为明文，由 `proxies_add` 加密后入库。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyInput {
    pub id: String,
    pub name: String,
    #[serde(default = "default_proxy_type")]
    pub proxy_type: String,
    pub host: String,
    pub port: Option<i32>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default = "default_auth_type")]
    pub auth_type: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub private_key_passphrase: Option<String>,
    #[serde(default)]
    pub agent_identity: Option<String>,
    #[serde(default)]
    pub certificate_path: Option<String>,
    #[serde(default)]
    pub ssh_key_id: Option<String>,
    #[serde(default)]
    pub proxy_username: Option<String>,
    #[serde(default)]
    pub proxy_password: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub connection_timeout: Option<i32>,
}

/// 前端传入的更新 Proxy 输入（部分字段）。
/// - `password` / `private_key_passphrase` / `proxy_password`
///   如为 `PASSWORD_PLACEHOLDER` 则跳过更新（表示"不修改"）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyUpdate {
    pub name: Option<String>,
    pub proxy_type: Option<String>,
    pub host: Option<String>,
    pub port: Option<i32>,
    pub username: Option<String>,
    pub auth_type: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub private_key_passphrase: Option<String>,
    #[serde(default)]
    pub agent_identity: Option<String>,
    #[serde(default)]
    pub certificate_path: Option<String>,
    #[serde(default)]
    pub ssh_key_id: Option<String>,
    pub proxy_username: Option<String>,
    #[serde(default)]
    pub proxy_password: Option<String>,
    pub notes: Option<String>,
    pub connection_timeout: Option<i32>,
}

/// 内部使用：从 DB 读取的完整行（含加密字段）。
/// SSH 连接时由 `proxies_get_raw` 解密后返回，供构造 JumpConfig 使用。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyRaw {
    pub id: String,
    pub name: String,
    pub proxy_type: String,
    pub host: String,
    pub port: i32,
    pub username: Option<String>,
    pub auth_type: Option<String>,
    pub password: Option<String>,
    pub private_key_path: Option<String>,
    pub private_key_passphrase: Option<String>,
    pub agent_identity: Option<String>,
    pub certificate_path: Option<String>,
    pub ssh_key_id: Option<String>,
    pub proxy_username: Option<String>,
    pub proxy_password: Option<String>,
    pub notes: Option<String>,
    pub connection_timeout: i32,
    pub created_at: i64,
    pub updated_at: i64,
}

fn default_proxy_type() -> String {
    "ssh_jump".to_string()
}

fn default_proxy_timeout() -> i32 {
    30
}

fn row_to_ssh_key(row: &rusqlite::Row<'_>) -> SqliteResult<SshKey> {
    Ok(SshKey {
        id: row.get("id")?,
        name: row.get("name")?,
        key_type: row.get::<_, Option<String>>("key_type")?
            .unwrap_or_else(|| "private".to_string()),
        private_key_path: row.get("private_key_path")?,
        private_key_content: row.get("private_key_content")?,
        private_key_passphrase: row.get("private_key_passphrase")?,
        public_key: row.get("public_key")?,
        certificate_path: row.get("certificate_path")?,
        certificate_content: row.get("certificate_content")?,
        notes: row.get("notes")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

/// 用 `•••••` 占位符替换 passphrase，避免明文返回前端。
fn mask_ssh_key_secrets(mut key: SshKey) -> SshKey {
    if key.private_key_passphrase.is_some() {
        key.private_key_passphrase = Some(PASSWORD_PLACEHOLDER.to_string());
    }
    key
}

/// 列出所有 SSH 密钥（passphrase 占位符替换，content 不返回）。
pub fn ssh_keys_list() -> Result<String, String> {
    let conn = get_conn()?;

    let mut stmt = conn
        .prepare("SELECT * FROM ssh_keys ORDER BY name ASC")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let keys: Vec<SshKey> = stmt
        .query_map([], row_to_ssh_key)
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| r.ok())
        .map(mask_ssh_key_secrets)
        .collect();

    serde_json::to_string(&keys)
        .map_err(|e| format!("Serialization failed: {}", e))
}

/// List all SSH keys with decrypted content and passphrase for zero-knowledge cloud sync.
pub fn ssh_keys_list_for_sync() -> Result<String, String> {
    let conn = get_conn()?;

    let mut stmt = conn
        .prepare("SELECT * FROM ssh_keys ORDER BY name ASC")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let mk = master_key();
    let keys: Vec<SshKeyInput> = stmt
        .query_map([], row_to_ssh_key)
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| r.ok())
        .map(|k| {
            let decrypt = |field: &Option<String>| -> Option<String> {
                match field {
                    Some(s) if !s.is_empty() && s != PASSWORD_PLACEHOLDER => {
                        crypto::decrypt_password(s, mk).ok()
                    }
                    _ => None,
                }
            };
            SshKeyInput {
                id: k.id,
                name: k.name,
                key_type: k.key_type,
                private_key_path: k.private_key_path,
                private_key_content: decrypt(&k.private_key_content),
                private_key_passphrase: decrypt(&k.private_key_passphrase),
                public_key: k.public_key,
                certificate_path: k.certificate_path,
                certificate_content: decrypt(&k.certificate_content),
                notes: k.notes,
            }
        })
        .collect();

    serde_json::to_string(&keys)
        .map_err(|e| format!("Serialization failed: {}", e))
}

/// 获取单个 SSH 密钥的完整内容（解密后），仅供 SSH 连接内部使用。
/// 不返回前端。
pub fn ssh_keys_get_raw(id: &str) -> Result<SshKeyRaw, String> {
    let conn = get_conn()?;

    let mut stmt = conn
        .prepare("SELECT * FROM ssh_keys WHERE id = ?1")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let key = stmt
        .query_row(params![id], row_to_ssh_key)
        .map_err(|e| format!("SSH key not found: {}", e))?;

    // 解密 content 与 passphrase
    let mk = master_key();
    let decrypt = |field: &Option<String>| -> Result<Option<String>, String> {
        match field {
            Some(s) if !s.is_empty() => {
                crypto::decrypt_password(s, mk).map(Some).map_err(|e| e.to_string())
            }
            _ => Ok(None),
        }
    };

    let raw = SshKeyRaw {
        id: key.id,
        name: key.name,
        key_type: key.key_type,
        private_key_path: key.private_key_path,
        private_key_content: decrypt(&key.private_key_content)?,
        private_key_passphrase: decrypt(&key.private_key_passphrase)?,
        public_key: key.public_key,
        certificate_path: key.certificate_path,
        certificate_content: decrypt(&key.certificate_content)?,
        notes: key.notes,
        created_at: key.created_at,
        updated_at: key.updated_at,
    };

    Ok(raw)
}

/// 新增 SSH 密钥。content / passphrase 加密后入库。
pub fn ssh_keys_add(input: SshKeyInput) -> Result<String, String> {
    let conn = get_conn()?;
    let now = Utc::now().timestamp_millis();

    let encrypt = |plain: &Option<String>| -> Result<Option<String>, String> {
        match plain {
            Some(s) if !s.is_empty() => crypto::encrypt_password(s, master_key())
                .map(Some)
                .map_err(|e| e.to_string()),
            _ => Ok(None),
        }
    };

    let encrypted_passphrase = encrypt(&input.private_key_passphrase)?;
    let encrypted_priv_content = encrypt(&input.private_key_content)?;
    let encrypted_cert_content = encrypt(&input.certificate_content)?;

    let key_type = if input.key_type.is_empty() {
        "private".to_string()
    } else {
        input.key_type
    };

    conn.execute(
        "INSERT INTO ssh_keys (id, name, key_type, private_key_path, private_key_content, private_key_passphrase, public_key, certificate_path, certificate_content, notes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            input.id,
            input.name,
            key_type,
            input.private_key_path,
            encrypted_priv_content,
            encrypted_passphrase,
            input.public_key,
            input.certificate_path,
            encrypted_cert_content,
            input.notes,
            now,
            now,
        ],
    )
    .map_err(|e| format!("Failed to insert ssh key: {}", e))?;

    Ok(input.id)
}

/// 更新 SSH 密钥（部分字段）。
/// - `private_key_passphrase` / `private_key_content` / `certificate_content`
///   为 `PASSWORD_PLACEHOLDER` 时跳过（表示"不修改"）。
/// - 这些字段的空字符串视为"清空"。
pub fn ssh_keys_update(id: &str, update: SshKeyUpdate) -> Result<(), String> {
    let conn = get_conn()?;
    let now = Utc::now().timestamp_millis();

    let mk = master_key();
    let mut set_clauses: Vec<String> = Vec::new();
    let mut param_values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(ref name) = update.name {
        set_clauses.push("name = ?".to_string());
        param_values.push(Box::new(name.clone()));
    }
    if let Some(ref key_type) = update.key_type {
        set_clauses.push("key_type = ?".to_string());
        param_values.push(Box::new(key_type.clone()));
    }
    if let Some(ref private_key_path) = update.private_key_path {
        let trimmed = private_key_path.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("private_key_path = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref public_key) = update.public_key {
        let trimmed = public_key.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("public_key = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref certificate_path) = update.certificate_path {
        let trimmed = certificate_path.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("certificate_path = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref notes) = update.notes {
        let trimmed = notes.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("notes = ?".to_string());
        param_values.push(Box::new(value));
    }

    // 加密字段：passphrase / private_key_content / certificate_content
    // PASSWORD_PLACEHOLDER 表示"不修改"，空字符串表示"清空"
    let encrypt_or_skip = |field: &Option<String>, mk: &crate::crypto::MasterKey|
        -> Result<Option<Option<String>>, String> {
        match field {
            None => Ok(None), // 未提供该字段
            Some(s) if s == PASSWORD_PLACEHOLDER => Ok(None), // 不修改
            Some(s) if s.is_empty() => Ok(Some(None)), // 清空
            Some(s) => crypto::encrypt_password(s, mk)
                .map(|c| Some(Some(c)))
                .map_err(|e| e.to_string()),
        }
    };

    if let Some(v) = encrypt_or_skip(&update.private_key_passphrase, mk)? {
        set_clauses.push("private_key_passphrase = ?".to_string());
        param_values.push(Box::new(v));
    }
    if let Some(v) = encrypt_or_skip(&update.private_key_content, mk)? {
        set_clauses.push("private_key_content = ?".to_string());
        param_values.push(Box::new(v));
    }
    if let Some(v) = encrypt_or_skip(&update.certificate_content, mk)? {
        set_clauses.push("certificate_content = ?".to_string());
        param_values.push(Box::new(v));
    }

    // Always update updated_at
    set_clauses.push("updated_at = ?".to_string());
    param_values.push(Box::new(now));

    if set_clauses.is_empty() {
        return Ok(());
    }

    let sql = format!("UPDATE ssh_keys SET {} WHERE id = ?", set_clauses.join(", "));
    param_values.push(Box::new(id.to_string()));

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = param_values.iter().map(|p| p.as_ref()).collect();

    conn.execute(&sql, param_refs.as_slice())
        .map_err(|e| format!("Failed to update ssh key: {}", e))?;

    Ok(())
}

/// 删除 SSH 密钥。
pub fn ssh_keys_delete(id: &str) -> Result<(), String> {
    let conn = get_conn()?;
    conn.execute("DELETE FROM ssh_keys WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete ssh key: {}", e))?;
    Ok(())
}

// ============================================================================
// 全局身份凭证（Auth Profiles）—— 跨主机复用认证配置（P1-11）
// ============================================================================

fn default_auth_profile_type() -> String {
    "password".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub username: String,
    #[serde(default = "default_auth_profile_type")]
    pub auth_type: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub ssh_key_id: Option<String>,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub private_key_passphrase: Option<String>,
    #[serde(default)]
    pub agent_identity: Option<String>,
    #[serde(default)]
    pub certificate_path: Option<String>,
    #[serde(default)]
    pub forward_agent: bool,
    #[serde(default)]
    pub notes: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthProfileInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub auth_type: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub ssh_key_id: Option<String>,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub private_key_passphrase: Option<String>,
    #[serde(default)]
    pub agent_identity: Option<String>,
    #[serde(default)]
    pub certificate_path: Option<String>,
    #[serde(default)]
    pub forward_agent: Option<bool>,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthProfileUpdate {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub auth_type: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub ssh_key_id: Option<String>,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub private_key_passphrase: Option<String>,
    #[serde(default)]
    pub agent_identity: Option<String>,
    #[serde(default)]
    pub certificate_path: Option<String>,
    #[serde(default)]
    pub forward_agent: Option<bool>,
    #[serde(default)]
    pub notes: Option<String>,
}

fn encrypt_opt_secret(plain: &Option<String>) -> Result<Option<String>, String> {
    match plain {
        Some(s) if !s.is_empty() && s != PASSWORD_PLACEHOLDER => crypto::encrypt_password(s, master_key())
            .map(Some)
            .map_err(|e| e.to_string()),
        _ => Ok(None),
    }
}

fn encrypt_opt_secret_for_update(field: &Option<String>) -> Result<Option<Option<String>>, String> {
    match field {
        None => Ok(None),
        Some(s) if s == PASSWORD_PLACEHOLDER => Ok(None),
        Some(s) if s.is_empty() => Ok(Some(None)),
        Some(s) => crypto::encrypt_password(s, master_key())
            .map(|c| Some(Some(c)))
            .map_err(|e| e.to_string()),
    }
}

fn decrypt_opt_secret(cipher: &Option<String>) -> Result<Option<String>, String> {
    match cipher {
        Some(s) if !s.is_empty() => crypto::decrypt_password(s, master_key())
            .map(Some)
            .map_err(|e| e.to_string()),
        _ => Ok(None),
    }
}

fn mask_secret_opt(field: Option<String>) -> Option<String> {
    field.filter(|s| !s.is_empty()).map(|_| PASSWORD_PLACEHOLDER.to_string())
}

fn row_to_auth_profile(row: &rusqlite::Row<'_>) -> SqliteResult<AuthProfile> {
    Ok(AuthProfile {
        id: row.get("id")?,
        name: row.get("name")?,
        username: row.get::<_, Option<String>>("username")?.unwrap_or_default(),
        auth_type: row
            .get::<_, Option<String>>("auth_type")?
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "password".to_string()),
        password: row.get("password")?,
        ssh_key_id: row.get::<_, Option<String>>("ssh_key_id")?.filter(|s| !s.trim().is_empty()),
        private_key_path: row.get::<_, Option<String>>("private_key_path")?.filter(|s| !s.trim().is_empty()),
        private_key_passphrase: row.get("private_key_passphrase")?,
        agent_identity: row.get::<_, Option<String>>("agent_identity")?.filter(|s| !s.trim().is_empty()),
        certificate_path: row.get::<_, Option<String>>("certificate_path")?.filter(|s| !s.trim().is_empty()),
        forward_agent: row.get::<_, Option<i32>>("forward_agent")?.unwrap_or(0) != 0,
        notes: row.get::<_, Option<String>>("notes")?.filter(|s| !s.trim().is_empty()),
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn mask_auth_profile_secrets(mut p: AuthProfile) -> AuthProfile {
    p.password = mask_secret_opt(p.password);
    p.private_key_passphrase = mask_secret_opt(p.private_key_passphrase);
    p
}

/// 列出所有全局身份凭证（密码 / Passphrase 掩码为 `•••••`）。
pub fn auth_profiles_list() -> Result<String, String> {
    let conn = get_conn()?;
    auth_profiles_list_on_conn(&conn)
}

/// 列出所有全局身份凭证（包含解密后的密码 / Passphrase，仅用于端到端加密云同步）。
pub fn auth_profiles_list_for_sync() -> Result<String, String> {
    let conn = get_conn()?;
    auth_profiles_list_for_sync_on_conn(&conn)
}

fn auth_profiles_list_for_sync_on_conn(conn: &Connection) -> Result<String, String> {
    let mut stmt = conn
        .prepare("SELECT * FROM auth_profiles ORDER BY name ASC")
        .map_err(|e| format!("Failed to prepare auth_profiles sync query: {}", e))?;
    let mut list: Vec<AuthProfile> = Vec::new();
    let rows = stmt
        .query_map([], row_to_auth_profile)
        .map_err(|e| format!("Query auth_profiles for sync failed: {}", e))?;
    for row in rows {
        let mut p = row.map_err(|e| format!("Read auth_profile row failed: {}", e))?;
        p.password = decrypt_opt_secret(&p.password)?;
        p.private_key_passphrase = decrypt_opt_secret(&p.private_key_passphrase)?;
        list.push(p);
    }
    serde_json::to_string(&list).map_err(|e| format!("Serialization failed: {}", e))
}

/// 检查指定 ID 的全局身份凭证是否存在。
pub fn auth_profiles_exists(id: &str) -> Result<bool, String> {
    let conn = get_conn()?;
    auth_profiles_exists_on_conn(&conn, id)
}

fn auth_profiles_exists_on_conn(conn: &Connection, id: &str) -> Result<bool, String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM auth_profiles WHERE id = ?1)",
            params![id],
            |r| r.get(0),
        )
        .map_err(|e| format!("Failed to check auth_profile existence: {}", e))?;
    Ok(exists)
}

/// 查询引用指定全局身份凭证的活跃服务器 ID 列表（用于凭证变更/删除后联动断开旧连接）。
pub fn servers_ids_by_auth_profile(profile_id: &str) -> Result<Vec<String>, String> {
    let conn = get_conn()?;
    servers_ids_by_auth_profile_on_conn(&conn, profile_id)
}

fn servers_ids_by_auth_profile_on_conn(
    conn: &Connection,
    profile_id: &str,
) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT id FROM servers WHERE auth_profile_id = ?1 AND deleted_at IS NULL")
        .map_err(|e| format!("Failed to query servers by auth_profile_id: {}", e))?;
    let ids = stmt
        .query_map(params![profile_id], |r| r.get::<_, String>(0))
        .map_err(|e| format!("Query servers by auth_profile_id failed: {}", e))?
        .filter_map(|r| r.ok())
        .collect();
    Ok(ids)
}

fn auth_profiles_list_on_conn(conn: &Connection) -> Result<String, String> {
    let mut stmt = conn
        .prepare("SELECT * FROM auth_profiles ORDER BY name ASC")
        .map_err(|e| format!("Failed to prepare auth_profiles query: {}", e))?;
    let list: Vec<AuthProfile> = stmt
        .query_map([], row_to_auth_profile)
        .map_err(|e| format!("Query auth_profiles failed: {}", e))?
        .filter_map(|r| r.ok())
        .map(mask_auth_profile_secrets)
        .collect();
    serde_json::to_string(&list).map_err(|e| format!("Serialization failed: {}", e))
}

/// 获取单个全局身份凭证（密码 / Passphrase 解密后），仅供后端连接内部使用。
pub fn auth_profiles_get_raw(id: &str) -> Result<AuthProfile, String> {
    let conn = get_conn()?;
    auth_profiles_get_raw_on_conn(&conn, id)
}

fn auth_profiles_get_raw_on_conn(conn: &Connection, id: &str) -> Result<AuthProfile, String> {
    let mut stmt = conn
        .prepare("SELECT * FROM auth_profiles WHERE id = ?1")
        .map_err(|e| format!("Failed to prepare auth_profile query: {}", e))?;
    let mut profile = stmt
        .query_row(params![id], row_to_auth_profile)
        .map_err(|e| format!("Auth profile not found: {}", e))?;
    profile.password = decrypt_opt_secret(&profile.password)?;
    profile.private_key_passphrase = decrypt_opt_secret(&profile.private_key_passphrase)?;
    Ok(profile)
}

/// 新增全局身份凭证。
pub fn auth_profiles_add(input: AuthProfileInput) -> Result<String, String> {
    let conn = get_conn()?;
    auth_profiles_add_on_conn(&conn, input)
}

fn auth_profiles_add_on_conn(conn: &Connection, input: AuthProfileInput) -> Result<String, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("身份凭证名称不能为空".to_string());
    }
    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("auth-{}", uuid::Uuid::new_v4()));
    let now = Utc::now().timestamp_millis();
    let username = input.username.as_deref().map(str::trim).unwrap_or("").to_string();
    let auth_type = input
        .auth_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("password")
        .to_string();
    let encrypted_password = encrypt_opt_secret(&input.password)?;
    let encrypted_passphrase = encrypt_opt_secret(&input.private_key_passphrase)?;
    let trim_opt = |opt: &Option<String>| -> Option<String> {
        opt.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
    };

    conn.execute(
        "INSERT INTO auth_profiles (id, name, username, auth_type, password, ssh_key_id, private_key_path, private_key_passphrase, agent_identity, certificate_path, forward_agent, notes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![
            id,
            name,
            username,
            auth_type,
            encrypted_password,
            trim_opt(&input.ssh_key_id),
            trim_opt(&input.private_key_path),
            encrypted_passphrase,
            trim_opt(&input.agent_identity),
            trim_opt(&input.certificate_path),
            if input.forward_agent.unwrap_or(false) { 1 } else { 0 },
            trim_opt(&input.notes),
            now,
            now,
        ],
    )
    .map_err(|e| format!("Failed to insert auth profile: {}", e))?;

    Ok(id)
}

/// 更新全局身份凭证。
pub fn auth_profiles_update(id: &str, update: AuthProfileUpdate) -> Result<(), String> {
    let conn = get_conn()?;
    auth_profiles_update_on_conn(&conn, id, update)
}

fn auth_profiles_update_on_conn(
    conn: &Connection,
    id: &str,
    update: AuthProfileUpdate,
) -> Result<(), String> {
    let now = Utc::now().timestamp_millis();
    let mut set_clauses: Vec<String> = Vec::new();
    let mut param_values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(ref name) = update.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("身份凭证名称不能为空".to_string());
        }
        set_clauses.push("name = ?".to_string());
        param_values.push(Box::new(trimmed.to_string()));
    }
    if let Some(ref username) = update.username {
        set_clauses.push("username = ?".to_string());
        param_values.push(Box::new(username.trim().to_string()));
    }
    if let Some(ref auth_type) = update.auth_type {
        let trimmed = auth_type.trim();
        if !trimmed.is_empty() {
            set_clauses.push("auth_type = ?".to_string());
            param_values.push(Box::new(trimmed.to_string()));
        }
    }
    if let Some(v) = encrypt_opt_secret_for_update(&update.password)? {
        set_clauses.push("password = ?".to_string());
        param_values.push(Box::new(v));
    }
    if let Some(v) = encrypt_opt_secret_for_update(&update.private_key_passphrase)? {
        set_clauses.push("private_key_passphrase = ?".to_string());
        param_values.push(Box::new(v));
    }

    let push_trimmed_opt = |col: &str,
                            field: &Option<String>,
                            clauses: &mut Vec<String>,
                            values: &mut Vec<Box<dyn rusqlite::types::ToSql>>| {
        if let Some(raw) = field {
            let trimmed = raw.trim();
            let val: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
            clauses.push(format!("{} = ?", col));
            values.push(Box::new(val));
        }
    };

    push_trimmed_opt("ssh_key_id", &update.ssh_key_id, &mut set_clauses, &mut param_values);
    push_trimmed_opt("private_key_path", &update.private_key_path, &mut set_clauses, &mut param_values);
    push_trimmed_opt("agent_identity", &update.agent_identity, &mut set_clauses, &mut param_values);
    push_trimmed_opt("certificate_path", &update.certificate_path, &mut set_clauses, &mut param_values);
    push_trimmed_opt("notes", &update.notes, &mut set_clauses, &mut param_values);

    if let Some(forward_agent) = update.forward_agent {
        set_clauses.push("forward_agent = ?".to_string());
        param_values.push(Box::new(if forward_agent { 1 } else { 0 }));
    }

    set_clauses.push("updated_at = ?".to_string());
    param_values.push(Box::new(now));
    param_values.push(Box::new(id.to_string()));

    let sql = format!("UPDATE auth_profiles SET {} WHERE id = ?", set_clauses.join(", "));
    let param_refs: Vec<&dyn rusqlite::types::ToSql> =
        param_values.iter().map(|p| p.as_ref()).collect();
    let affected = conn
        .execute(&sql, param_refs.as_slice())
        .map_err(|e| format!("Failed to update auth profile: {}", e))?;
    if affected == 0 {
        return Err(format!("Auth profile not found: {}", id));
    }
    Ok(())
}

/// 删除全局身份凭证，并在单事务内清空引用该凭证的服务器关联列 `servers.auth_profile_id`。
pub fn auth_profiles_delete(id: &str) -> Result<(), String> {
    let conn = get_conn()?;
    auth_profiles_delete_on_conn(&conn, id)
}

fn auth_profiles_delete_on_conn(conn: &Connection, id: &str) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start auth_profile delete transaction: {}", e))?;
    tx.execute(
        "UPDATE servers SET auth_profile_id = NULL WHERE auth_profile_id = ?1",
        params![id],
    )
    .map_err(|e| format!("Failed to detach auth profile from servers: {}", e))?;
    tx.execute("DELETE FROM auth_profiles WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete auth profile: {}", e))?;
    tx.commit()
        .map_err(|e| format!("Failed to commit auth_profile delete: {}", e))?;
    Ok(())
}

// ============================================================================
// 代理（Proxy）CRUD —— P0-1 重构
// ============================================================================

fn row_to_proxy(row: &rusqlite::Row<'_>) -> SqliteResult<Proxy> {
    Ok(Proxy {
        id: row.get("id")?,
        name: row.get("name")?,
        proxy_type: row.get::<_, Option<String>>("proxy_type")?
            .unwrap_or_else(|| "ssh_jump".to_string()),
        host: row.get("host")?,
        port: row.get::<_, Option<i32>>("port")?.unwrap_or(22),
        username: row.get("username")?,
        auth_type: row.get::<_, Option<String>>("auth_type")?
            .filter(|s| !s.is_empty()),
        password: row.get("password")?,
        private_key_path: row.get("private_key_path")?,
        private_key_passphrase: row.get("private_key_passphrase")?,
        agent_identity: row.get("agent_identity")?,
        certificate_path: row.get("certificate_path")?,
        ssh_key_id: row.get("ssh_key_id")?,
        proxy_username: row.get("proxy_username")?,
        proxy_password: row.get("proxy_password")?,
        notes: row.get("notes")?,
        connection_timeout: row.get::<_, Option<i32>>("connection_timeout")?
            .unwrap_or(30),
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

/// 用 `•••••` 占位符替换 password / private_key_passphrase / proxy_password，
/// 避免明文返回前端。
fn mask_proxy_secrets(mut p: Proxy) -> Proxy {
    if p.password.is_some() {
        p.password = Some(PASSWORD_PLACEHOLDER.to_string());
    }
    if p.private_key_passphrase.is_some() {
        p.private_key_passphrase = Some(PASSWORD_PLACEHOLDER.to_string());
    }
    if p.proxy_password.is_some() {
        p.proxy_password = Some(PASSWORD_PLACEHOLDER.to_string());
    }
    p
}

/// 列出所有代理（敏感字段替换为占位符）。
pub fn proxies_list() -> Result<String, String> {
    let conn = get_conn()?;
    let mut stmt = conn
        .prepare("SELECT * FROM proxies ORDER BY name ASC")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;
    let items: Vec<Proxy> = stmt
        .query_map([], row_to_proxy)
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| r.ok())
        .map(mask_proxy_secrets)
        .collect();
    serde_json::to_string(&items)
        .map_err(|e| format!("Serialization failed: {}", e))
}

/// 获取单个代理的完整内容（解密后），仅供 SSH 连接内部使用，不返回前端。
pub fn proxies_get_raw(id: &str) -> Result<ProxyRaw, String> {
    let conn = get_conn()?;
    let mut stmt = conn
        .prepare("SELECT * FROM proxies WHERE id = ?1")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;
    let p = stmt
        .query_row(params![id], row_to_proxy)
        .map_err(|e| format!("Proxy not found: {}", e))?;

    let mk = master_key();
    let decrypt = |field: &Option<String>| -> Result<Option<String>, String> {
        match field {
            Some(s) if !s.is_empty() => {
                crypto::decrypt_password(s, mk).map(Some).map_err(|e| e.to_string())
            }
            _ => Ok(None),
        }
    };

    Ok(ProxyRaw {
        id: p.id,
        name: p.name,
        proxy_type: p.proxy_type,
        host: p.host,
        port: p.port,
        username: p.username,
        auth_type: p.auth_type,
        password: decrypt(&p.password)?,
        private_key_path: p.private_key_path,
        private_key_passphrase: decrypt(&p.private_key_passphrase)?,
        agent_identity: p.agent_identity,
        certificate_path: p.certificate_path,
        ssh_key_id: p.ssh_key_id,
        proxy_username: p.proxy_username,
        proxy_password: decrypt(&p.proxy_password)?,
        notes: p.notes,
        connection_timeout: p.connection_timeout,
        created_at: p.created_at,
        updated_at: p.updated_at,
    })
}

/// 新增代理。password / private_key_passphrase / proxy_password 加密后入库。
pub fn proxies_add(input: ProxyInput) -> Result<String, String> {
    let conn = get_conn()?;
    let now = Utc::now().timestamp_millis();

    let encrypt = |plain: &Option<String>| -> Result<Option<String>, String> {
        match plain {
            Some(s) if !s.is_empty() => crypto::encrypt_password(s, master_key())
                .map(Some)
                .map_err(|e| e.to_string()),
            _ => Ok(None),
        }
    };
    let encrypted_password = encrypt(&input.password)?;
    let encrypted_passphrase = encrypt(&input.private_key_passphrase)?;
    let encrypted_proxy_password = encrypt(&input.proxy_password)?;

    let proxy_type = if input.proxy_type.is_empty() {
        "ssh_jump".to_string()
    } else {
        input.proxy_type
    };
    let port = input.port.unwrap_or(22);
    let connection_timeout = input.connection_timeout.unwrap_or(30);

    conn.execute(
        "INSERT INTO proxies (id, name, proxy_type, host, port, username, auth_type, password, private_key_path, private_key_passphrase, agent_identity, certificate_path, ssh_key_id, proxy_username, proxy_password, notes, connection_timeout, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
        params![
            input.id,
            input.name,
            proxy_type,
            input.host,
            port,
            input.username,
            input.auth_type.unwrap_or_else(|| "password".to_string()),
            encrypted_password,
            input.private_key_path,
            encrypted_passphrase,
            input.agent_identity,
            input.certificate_path,
            input.ssh_key_id,
            input.proxy_username,
            encrypted_proxy_password,
            input.notes,
            connection_timeout,
            now,
            now,
        ],
    )
    .map_err(|e| format!("Failed to insert proxy: {}", e))?;

    Ok(input.id)
}

/// 更新代理（部分字段）。
/// password / private_key_passphrase / proxy_password
/// 为 `PASSWORD_PLACEHOLDER` 时跳过（表示"不修改"）。
pub fn proxies_update(id: &str, update: ProxyUpdate) -> Result<(), String> {
    let conn = get_conn()?;
    let now = Utc::now().timestamp_millis();
    let mk = master_key();

    let mut set_clauses: Vec<String> = Vec::new();
    let mut param_values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(ref name) = update.name {
        set_clauses.push("name = ?".to_string());
        param_values.push(Box::new(name.clone()));
    }
    if let Some(ref proxy_type) = update.proxy_type {
        set_clauses.push("proxy_type = ?".to_string());
        param_values.push(Box::new(proxy_type.clone()));
    }
    if let Some(ref host) = update.host {
        set_clauses.push("host = ?".to_string());
        param_values.push(Box::new(host.clone()));
    }
    if let Some(port) = update.port {
        set_clauses.push("port = ?".to_string());
        param_values.push(Box::new(port));
    }
    if let Some(ref username) = update.username {
        let trimmed = username.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("username = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref auth_type) = update.auth_type {
        set_clauses.push("auth_type = ?".to_string());
        param_values.push(Box::new(auth_type.clone()));
    }
    if let Some(ref private_key_path) = update.private_key_path {
        let trimmed = private_key_path.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("private_key_path = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref agent_identity) = update.agent_identity {
        let trimmed = agent_identity.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("agent_identity = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref certificate_path) = update.certificate_path {
        let trimmed = certificate_path.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("certificate_path = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref ssh_key_id) = update.ssh_key_id {
        let trimmed = ssh_key_id.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("ssh_key_id = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref proxy_username) = update.proxy_username {
        let trimmed = proxy_username.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("proxy_username = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(ref notes) = update.notes {
        let trimmed = notes.trim();
        let value: Option<String> = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
        set_clauses.push("notes = ?".to_string());
        param_values.push(Box::new(value));
    }
    if let Some(connection_timeout) = update.connection_timeout {
        set_clauses.push("connection_timeout = ?".to_string());
        param_values.push(Box::new(connection_timeout));
    }

    // 加密字段：password / private_key_passphrase / proxy_password
    // PASSWORD_PLACEHOLDER 表示"不修改"，空字符串表示"清空"
    let encrypt_or_skip = |field: &Option<String>, mk: &crate::crypto::MasterKey|
        -> Result<Option<Option<String>>, String> {
        match field {
            None => Ok(None),
            Some(s) if s == PASSWORD_PLACEHOLDER => Ok(None),
            Some(s) if s.is_empty() => Ok(Some(None)),
            Some(s) => crypto::encrypt_password(s, mk)
                .map(|c| Some(Some(c)))
                .map_err(|e| e.to_string()),
        }
    };

    if let Some(v) = encrypt_or_skip(&update.password, mk)? {
        set_clauses.push("password = ?".to_string());
        param_values.push(Box::new(v));
    }
    if let Some(v) = encrypt_or_skip(&update.private_key_passphrase, mk)? {
        set_clauses.push("private_key_passphrase = ?".to_string());
        param_values.push(Box::new(v));
    }
    if let Some(v) = encrypt_or_skip(&update.proxy_password, mk)? {
        set_clauses.push("proxy_password = ?".to_string());
        param_values.push(Box::new(v));
    }

    set_clauses.push("updated_at = ?".to_string());
    param_values.push(Box::new(now));

    if set_clauses.is_empty() {
        return Ok(());
    }

    let sql = format!("UPDATE proxies SET {} WHERE id = ?", set_clauses.join(", "));
    param_values.push(Box::new(id.to_string()));

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = param_values.iter().map(|p| p.as_ref()).collect();
    conn.execute(&sql, param_refs.as_slice())
        .map_err(|e| format!("Failed to update proxy: {}", e))?;
    Ok(())
}

/// 删除代理。
pub fn proxies_delete(id: &str) -> Result<(), String> {
    let conn = get_conn()?;
    conn.execute("DELETE FROM proxies WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete proxy: {}", e))?;
    Ok(())
}

// ============== 隧道（Tunnel）遗留资源 CRUD ==============
// 新连接流程仅使用 Server.tunnels_config 内联配置；这些结构保留用于旧数据库兼容。

fn default_tunnel_type() -> String {
    "local".to_string()
}

fn default_bind_address() -> String {
    "127.0.0.1".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tunnel {
    pub id: String,
    pub name: String,
    /// 隧道类型：'local'（本地端口转发 -L）| 'remote'（远程端口转发 -R）| 'dynamic'（动态 SOCKS -D）
    #[serde(default = "default_tunnel_type")]
    pub tunnel_type: String,
    /// 本地监听地址（如 '127.0.0.1' 或 '0.0.0.0'）
    #[serde(default = "default_bind_address")]
    pub bind_address: String,
    /// 本地监听端口
    pub local_port: i32,
    /// 远程目标主机（dynamic 类型为空）
    #[serde(default)]
    pub remote_host: Option<String>,
    /// 远程目标端口（dynamic 类型为空）
    #[serde(default)]
    pub remote_port: Option<i32>,
    /// 备注
    #[serde(default)]
    pub notes: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelInput {
    pub id: String,
    pub name: String,
    #[serde(default = "default_tunnel_type")]
    pub tunnel_type: String,
    #[serde(default = "default_bind_address")]
    pub bind_address: String,
    pub local_port: i32,
    #[serde(default)]
    pub remote_host: Option<String>,
    #[serde(default)]
    pub remote_port: Option<i32>,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TunnelUpdate {
    pub name: Option<String>,
    pub tunnel_type: Option<String>,
    pub bind_address: Option<String>,
    pub local_port: Option<i32>,
    pub remote_host: Option<String>,
    pub remote_port: Option<i32>,
    pub notes: Option<String>,
}

fn row_to_tunnel(row: &rusqlite::Row<'_>) -> SqliteResult<Tunnel> {
    Ok(Tunnel {
        id: row.get("id")?,
        name: row.get("name")?,
        tunnel_type: row.get::<_, Option<String>>("tunnel_type")?
            .unwrap_or_else(|| "local".to_string()),
        bind_address: row.get::<_, Option<String>>("bind_address")?
            .unwrap_or_else(|| "127.0.0.1".to_string()),
        local_port: row.get("local_port")?,
        remote_host: row.get("remote_host")?,
        remote_port: row.get("remote_port")?,
        notes: row.get("notes")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

/// 列出所有隧道（JSON 字符串）
pub fn tunnels_list() -> Result<String, String> {
    let conn = get_conn()?;
    let mut stmt = conn
        .prepare("SELECT * FROM tunnels ORDER BY created_at DESC")
        .map_err(|e| format!("Failed to prepare tunnels list: {}", e))?;
    let tunnels: Result<Vec<Tunnel>, _> = stmt
        .query_map([], row_to_tunnel)
        .map_err(|e| format!("Failed to query tunnels: {}", e))?
        .collect();
    let tunnels = tunnels.map_err(|e| format!("Failed to collect tunnels: {}", e))?;
    serde_json::to_string(&tunnels).map_err(|e| format!("Failed to serialize tunnels: {}", e))
}

/// 获取隧道原始数据（未脱敏，仅后端使用）
pub fn tunnels_get_raw(id: &str) -> Result<Tunnel, String> {
    let conn = get_conn()?;
    conn.query_row("SELECT * FROM tunnels WHERE id = ?1", params![id], row_to_tunnel)
        .map_err(|e| format!("Failed to get tunnel {}: {}", id, e))
}

/// 新增隧道
pub fn tunnels_add(input: TunnelInput) -> Result<String, String> {
    let conn = get_conn()?;
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO tunnels (id, name, tunnel_type, bind_address, local_port, remote_host, remote_port, notes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            input.id,
            input.name,
            input.tunnel_type,
            input.bind_address,
            input.local_port,
            input.remote_host,
            input.remote_port,
            input.notes,
            now,
            now,
        ],
    )
    .map_err(|e| format!("Failed to insert tunnel: {}", e))?;
    Ok(input.id)
}

/// 更新隧道
pub fn tunnels_update(id: &str, update: TunnelUpdate) -> Result<(), String> {
    let conn = get_conn()?;
    let now = Utc::now().timestamp_millis();
    let mut set_clauses: Vec<String> = Vec::new();
    let mut param_values: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(v) = update.name {
        set_clauses.push("name = ?".to_string());
        param_values.push(Box::new(v));
    }
    if let Some(v) = update.tunnel_type {
        set_clauses.push("tunnel_type = ?".to_string());
        param_values.push(Box::new(v));
    }
    if let Some(v) = update.bind_address {
        set_clauses.push("bind_address = ?".to_string());
        param_values.push(Box::new(v));
    }
    if let Some(v) = update.local_port {
        set_clauses.push("local_port = ?".to_string());
        param_values.push(Box::new(v));
    }
    if let Some(v) = update.remote_host {
        set_clauses.push("remote_host = ?".to_string());
        param_values.push(Box::new(v));
    }
    if let Some(v) = update.remote_port {
        set_clauses.push("remote_port = ?".to_string());
        param_values.push(Box::new(v));
    }
    if let Some(v) = update.notes {
        set_clauses.push("notes = ?".to_string());
        param_values.push(Box::new(v));
    }
    set_clauses.push("updated_at = ?".to_string());
    param_values.push(Box::new(now));

    if set_clauses.is_empty() {
        return Ok(());
    }

    let sql = format!("UPDATE tunnels SET {} WHERE id = ?", set_clauses.join(", "));
    param_values.push(Box::new(id.to_string()));

    let params_ref: Vec<&dyn rusqlite::ToSql> = param_values.iter().map(|p| p.as_ref()).collect();
    conn.execute(&sql, params_ref.as_slice())
        .map_err(|e| format!("Failed to update tunnel: {}", e))?;
    Ok(())
}

/// 删除隧道
pub fn tunnels_delete(id: &str) -> Result<(), String> {
    let conn = get_conn()?;
    conn.execute("DELETE FROM tunnels WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete tunnel: {}", e))?;
    Ok(())
}

/// 批量获取隧道（用于连接时加载关联的隧道列表）
pub fn tunnels_get_by_ids(ids: &[String]) -> Result<Vec<Tunnel>, String> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let conn = get_conn()?;
    let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let sql = format!("SELECT * FROM tunnels WHERE id IN ({})", placeholders);
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("Failed to prepare tunnels: {}", e))?;
    let params_ref: Vec<&dyn rusqlite::ToSql> = ids.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
    let tunnels: Result<Vec<Tunnel>, _> = stmt
        .query_map(params_ref.as_slice(), row_to_tunnel)
        .map_err(|e| format!("Failed to query tunnels: {}", e))?
        .collect();
    tunnels.map_err(|e| format!("Failed to collect tunnels: {}", e))
}

// ============================================================================
// Encrypted Secret Vault（AES-256-GCM + OS Keychain master_key 通用键值密库）
// ============================================================================

fn validate_vault_key(key: &str) -> Result<&str, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() || trimmed.len() > 256 {
        return Err("Vault key must be between 1 and 256 characters".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("Vault key contains invalid control characters".to_string());
    }
    Ok(trimmed)
}

/// 读取并解密密库中的全部键值对（启动水合用）
pub fn vault_get_all() -> Result<std::collections::HashMap<String, String>, String> {
    let conn = get_conn()?;
    let mk = master_key();
    let mut stmt = conn
        .prepare("SELECT key, encrypted_value FROM secret_vault")
        .map_err(|e| format!("Failed to prepare vault query: {}", e))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| format!("Failed to query secret_vault: {}", e))?;

    let mut out = std::collections::HashMap::new();
    for row in rows {
        let (key, enc) = row.map_err(|e| format!("Failed to read vault row: {}", e))?;
        match crypto::decrypt_password(&enc, mk) {
            Ok(val) if !val.is_empty() => {
                out.insert(key, val);
            }
            Ok(_) => {}
            Err(e) => {
                tracing::warn!("Failed to decrypt vault entry '{}': {}", key, e);
            }
        }
    }
    Ok(out)
}

/// 写入或删除密库中的单个条目（空值等价于删除）
pub fn vault_set(key: &str, value: &str) -> Result<(), String> {
    let valid_key = validate_vault_key(key)?;
    let conn = get_conn()?;
    if value.is_empty() {
        conn.execute("DELETE FROM secret_vault WHERE key = ?1", params![valid_key])
            .map_err(|e| format!("Failed to delete vault key: {}", e))?;
        return Ok(());
    }
    let encrypted = crypto::encrypt_password(value, master_key())
        .map_err(|e| format!("Failed to encrypt vault entry: {}", e))?;
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO secret_vault (key, encrypted_value, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
             encrypted_value = excluded.encrypted_value,
             updated_at = excluded.updated_at",
        params![valid_key, encrypted, now],
    )
    .map_err(|e| format!("Failed to save vault entry: {}", e))?;
    Ok(())
}

/// 原子批量写入密库条目（用于首次升级从 legacy localStorage 一次性安全迁移）
pub fn vault_set_many(entries: std::collections::HashMap<String, String>) -> Result<(), String> {
    if entries.is_empty() {
        return Ok(());
    }
    let conn = get_conn()?;
    let mk = master_key();
    let now = Utc::now().timestamp_millis();
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to begin vault transaction: {}", e))?;
    for (key, value) in entries {
        let valid_key = validate_vault_key(&key)?;
        if value.is_empty() {
            tx.execute("DELETE FROM secret_vault WHERE key = ?1", params![valid_key])
                .map_err(|e| format!("Failed to delete vault key in batch: {}", e))?;
        } else {
            let encrypted = crypto::encrypt_password(&value, mk)
                .map_err(|e| format!("Failed to encrypt vault entry in batch: {}", e))?;
            tx.execute(
                "INSERT INTO secret_vault (key, encrypted_value, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET
                     encrypted_value = excluded.encrypted_value,
                     updated_at = excluded.updated_at",
                params![valid_key, encrypted, now],
            )
            .map_err(|e| format!("Failed to save vault entry in batch: {}", e))?;
        }
    }
    tx.commit()
        .map_err(|e| format!("Failed to commit vault transaction: {}", e))?;
    Ok(())
}

/// 从密库删除指定键
pub fn vault_delete(key: &str) -> Result<(), String> {
    let valid_key = validate_vault_key(key)?;
    let conn = get_conn()?;
    conn.execute("DELETE FROM secret_vault WHERE key = ?1", params![valid_key])
        .map_err(|e| format!("Failed to delete vault key: {}", e))?;
    Ok(())
}

/// known_hosts 校验（TOFU / MITM 判定）的回归测试。
///
/// 这里固化的是真实出现过的一次安全回归：旧实现里「(host, port) 有记录但
/// key_type 不匹配」会返回 NotFound，触发 TOFU 自动信任，攻击者可换用新算法绕过校验。
/// 现在必须返回 Mismatch。
#[cfg(test)]
mod known_host_tests {
    use super::*;
    use std::sync::Once;

    static INIT: Once = Once::new();

    /// 全局 DB 只能初始化一次；所有用例共享同一个临时库。
    fn setup() {
        INIT.call_once(|| {
            let dir = std::env::temp_dir().join("qshell-db-known-host-test");
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("create temp db dir");
            let db_path = dir.join("qshell.db");
            set_master_key([7u8; 32]);
            init_database(db_path.to_string_lossy().to_string()).expect("init test db");
        });
    }

    #[test]
    fn first_contact_returns_not_found() {
        setup();
        let r = check_known_host("kh-first-contact", 22, "ssh-ed25519", "AAAA").unwrap();
        assert_eq!(r, KnownHostVerifyResult::NotFound);
    }

    #[test]
    fn same_key_returns_match() {
        setup();
        let host = "kh-match";
        save_known_host(host, 22, "ssh-ed25519", "AAAA").unwrap();
        let r = check_known_host(host, 22, "ssh-ed25519", "AAAA").unwrap();
        assert_eq!(r, KnownHostVerifyResult::Match);
    }

    #[test]
    fn changed_key_value_returns_mismatch() {
        setup();
        let host = "kh-changed-value";
        save_known_host(host, 22, "ssh-ed25519", "AAAA").unwrap();
        let r = check_known_host(host, 22, "ssh-ed25519", "BBBB").unwrap();
        assert_eq!(r, KnownHostVerifyResult::Mismatch);
    }

    /// 安全回归：已知 host 只记录过 ed25519，攻击者改用 rsa 算法连入。
    /// 必须判 Mismatch（而不是 NotFound 自动信任）。
    #[test]
    fn unknown_key_type_for_known_host_returns_mismatch() {
        setup();
        let host = "kh-unknown-type";
        save_known_host(host, 22, "ssh-ed25519", "AAAA").unwrap();
        let r = check_known_host(host, 22, "ssh-rsa", "CCCC").unwrap();
        assert_eq!(r, KnownHostVerifyResult::Mismatch);
    }

    #[test]
    fn different_port_is_an_independent_record() {
        setup();
        let host = "kh-port-isolation";
        save_known_host(host, 22, "ssh-ed25519", "AAAA").unwrap();
        // 同 host 不同端口：属于独立记录，仍是 TOFU 首次信任
        let r = check_known_host(host, 2200, "ssh-ed25519", "ZZZZ").unwrap();
        assert_eq!(r, KnownHostVerifyResult::NotFound);
    }

    fn protocols_of(id: &str) -> String {
        let guard = DB_CONN.lock().unwrap();
        let conn = &guard.as_ref().expect("db initialized").1;
        conn.query_row(
            "SELECT protocols FROM servers WHERE id = ?1",
            params![id],
            |row| row.get::<_, String>(0),
        )
        .expect("query protocols")
    }

    /// Phase 1 验收：多协议数组不能被后台运行时字段更新收敛成单元素。
    #[test]
    fn multi_protocol_survives_background_updates() {
        setup();
        let id = servers_add(
            serde_json::json!({
                "id": "phase1-multi-proto",
                "name": "multi-proto",
                "host": "127.0.0.1",
                "port": 22,
                "username": "root",
                "authType": "password",
                "targetType": "windows",
                "protocol": "ssh",
                "protocols": ["rdp", "ssh"],
                "rdpPort": 3389,
            })
            .to_string(),
        )
        .expect("add multi-protocol server");
        assert_eq!(protocols_of(&id), r#"["rdp","ssh"]"#, "新建时保留多协议");

        // 模拟 db_update_async：只带运行时字段，不带 protocols
        servers_update(
            id.clone(),
            serde_json::json!({ "lastAccessedAt": 1_700_000_000_000i64 }).to_string(),
        )
        .expect("background update");
        assert_eq!(protocols_of(&id), r#"["rdp","ssh"]"#, "后台更新不得改写");

        servers_update(
            id.clone(),
            serde_json::json!({ "osType": "windows", "osInfo": "Windows Server" }).to_string(),
        )
        .expect("os probe update");
        assert_eq!(protocols_of(&id), r#"["rdp","ssh"]"#, "OS 探测不得改写");

        // 只有显式提交 protocols 时才按能力表规范化 / 去重 / 过滤未实现协议
        // 注意：vnc 现已在 Windows / Linux 目标上正式支持并实现，因此 ["ssh", "ssh", "vnc"] 经去重与规范化后应为 ["ssh", "vnc"]
        servers_update(
            id.clone(),
            serde_json::json!({ "protocols": ["ssh", "ssh", "vnc"] }).to_string(),
        )
        .expect("explicit protocols update");
        assert_eq!(protocols_of(&id), r#"["ssh","vnc"]"#, "显式提交才规范化去重");
    }
}

#[cfg(test)]
mod schema_migration_tests {
    use super::*;

    #[test]
    fn fresh_database_sets_current_schema_version_and_is_idempotent() {
        let conn = Connection::open_in_memory().expect("open memory db");
        assert_eq!(read_schema_version(&conn).unwrap(), 0);

        create_tables(&conn).expect("first create_tables");
        assert_eq!(read_schema_version(&conn).unwrap(), CURRENT_SCHEMA_VERSION);

        create_tables(&conn).expect("idempotent second create_tables");
        assert_eq!(read_schema_version(&conn).unwrap(), CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn legacy_unversioned_database_migrates_to_current_version() {
        let conn = Connection::open_in_memory().expect("open memory db");
        // 模拟老版本最小 servers 表（user_version = 0，缺少后续新增列）
        conn.execute_batch(
            "
            CREATE TABLE servers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                host TEXT NOT NULL,
                port INTEGER DEFAULT 22,
                username TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            ",
        )
        .expect("create legacy servers table");

        create_tables(&conn).expect("migrate legacy db");
        assert_eq!(read_schema_version(&conn).unwrap(), CURRENT_SCHEMA_VERSION);

        // 验证新列 group_id 与索引均已补齐
        let has_group_id: bool = conn
            .prepare("SELECT group_id FROM servers LIMIT 1")
            .is_ok();
        assert!(has_group_id, "legacy servers table should gain group_id column");
        let has_auth_profile_id: bool = conn
            .prepare("SELECT auth_profile_id FROM servers LIMIT 1")
            .is_ok();
        assert!(has_auth_profile_id, "legacy servers table should gain auth_profile_id column");
    }

    #[test]
    fn v1_database_migrates_atomically_to_v2() {
        let conn = Connection::open_in_memory().expect("open memory db");
        create_tables(&conn).expect("bootstrap");
        // 回退模拟 v1 结构：移除 servers.auth_profile_id 较难，改为直接构造最小 v1 表并设 user_version = 1
        drop(conn);
        let conn = Connection::open_in_memory().expect("open v1 memory db");
        conn.execute_batch(
            "
            CREATE TABLE servers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                host TEXT NOT NULL,
                port INTEGER DEFAULT 22,
                username TEXT NOT NULL,
                group_id TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE ssh_keys (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            CREATE TABLE proxies (id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            CREATE TABLE server_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, parent_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            PRAGMA user_version = 1;
            ",
        )
        .expect("setup v1 schema");

        create_tables(&conn).expect("migrate v1 -> v4");
        assert_eq!(read_schema_version(&conn).unwrap(), CURRENT_SCHEMA_VERSION);
        assert!(column_exists(&conn, "servers", "auth_profile_id").unwrap());
        assert!(column_exists(&conn, "servers", "forward_agent").unwrap());
        assert!(column_exists(&conn, "servers", "terminal_type").unwrap());
        assert!(conn.prepare("SELECT id, forward_agent FROM auth_profiles LIMIT 1").is_ok());
    }

    #[test]
    fn v2_and_v3_databases_migrate_to_v4_and_backfill_forward_agent() {
        for start_version in [2, 3] {
            let conn = Connection::open_in_memory().expect("open legacy versioned memory db");
            conn.execute_batch(&format!(
                "
                CREATE TABLE servers (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    host TEXT NOT NULL,
                    port INTEGER DEFAULT 22,
                    username TEXT NOT NULL,
                    group_id TEXT,
                    auth_profile_id TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE ssh_keys (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                CREATE TABLE proxies (id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                CREATE TABLE server_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, parent_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                CREATE TABLE auth_profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL DEFAULT '', auth_type TEXT NOT NULL DEFAULT 'password', password TEXT, ssh_key_id TEXT, private_key_path TEXT, private_key_passphrase TEXT, agent_identity TEXT, certificate_path TEXT, forward_agent INTEGER DEFAULT 0, notes TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                PRAGMA user_version = {};
                ",
                start_version
            ))
            .expect("setup legacy schema");

            create_tables(&conn).expect("migrate legacy -> v4");
            assert_eq!(read_schema_version(&conn).unwrap(), CURRENT_SCHEMA_VERSION);
            assert!(column_exists(&conn, "servers", "forward_agent").unwrap());
            assert!(column_exists(&conn, "servers", "terminal_type").unwrap());
        }
    }

    #[test]
    fn auth_profiles_crud_encrypts_masks_and_detaches_on_delete() {
        set_master_key([7u8; 32]);
        let conn = Connection::open_in_memory().expect("open memory db");
        create_tables(&conn).expect("create_tables");

        let id = auth_profiles_add_on_conn(
            &conn,
            AuthProfileInput {
                id: Some("prof-1".into()),
                name: "Prod Bastion".into(),
                username: Some("deploy".into()),
                auth_type: Some("password".into()),
                password: Some("s3cr3t-pwd".into()),
                ssh_key_id: None,
                private_key_path: None,
                private_key_passphrase: Some("key-pass".into()),
                agent_identity: None,
                certificate_path: None,
                forward_agent: Some(true),
                notes: Some("shared prod".into()),
            },
        )
        .expect("add auth profile");

        // DB 存储必须为 v1 密文
        let stored_pwd: String = conn
            .query_row("SELECT password FROM auth_profiles WHERE id = ?1", params![&id], |r| r.get(0))
            .unwrap();
        assert!(stored_pwd.starts_with("v1:"), "password must be encrypted at rest");

        // list 返回占位符掩码
        let list_json = auth_profiles_list_on_conn(&conn).expect("list");
        let list: Vec<AuthProfile> = serde_json::from_str(&list_json).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].password.as_deref(), Some(PASSWORD_PLACEHOLDER));
        assert_eq!(list[0].private_key_passphrase.as_deref(), Some(PASSWORD_PLACEHOLDER));
        assert!(list[0].forward_agent);

        // get_raw 返回解密后明文
        let raw = auth_profiles_get_raw_on_conn(&conn, &id).expect("get_raw");
        assert_eq!(raw.password.as_deref(), Some("s3cr3t-pwd"));
        assert_eq!(raw.private_key_passphrase.as_deref(), Some("key-pass"));

        // 更新传入占位符时保留原密码
        auth_profiles_update_on_conn(
            &conn,
            &id,
            AuthProfileUpdate {
                name: Some("Prod Updated".into()),
                username: Some("ops".into()),
                auth_type: None,
                password: Some(PASSWORD_PLACEHOLDER.into()),
                ssh_key_id: None,
                private_key_path: None,
                private_key_passphrase: None,
                agent_identity: None,
                certificate_path: None,
                forward_agent: None,
                notes: None,
            },
        )
        .expect("update profile");
        let raw_after = auth_profiles_get_raw_on_conn(&conn, &id).expect("get_raw after update");
        assert_eq!(raw_after.name, "Prod Updated");
        assert_eq!(raw_after.username, "ops");
        assert_eq!(raw_after.password.as_deref(), Some("s3cr3t-pwd"));

        // 插入绑定此 profile 的服务器后删除 profile，应原子解除绑定
        let now = Utc::now().timestamp_millis();
        conn.execute(
            "INSERT INTO servers (id, name, host, port, username, auth_type, auth_profile_id, group_id, created_at, updated_at)
             VALUES ('srv-a', 'A', '10.0.0.1', 22, 'root', 'password', ?1, ?2, ?3, ?3)",
            params![&id, HOST_GROUP_ID, now],
        )
        .unwrap();
        assert!(auth_profiles_exists_on_conn(&conn, &id).unwrap());
        assert_eq!(
            servers_ids_by_auth_profile_on_conn(&conn, &id).unwrap(),
            vec!["srv-a".to_string()]
        );
        let sync_json = auth_profiles_list_for_sync_on_conn(&conn).unwrap();
        let sync_profiles: Vec<AuthProfile> = serde_json::from_str(&sync_json).unwrap();
        assert_eq!(sync_profiles[0].password.as_deref(), Some("s3cr3t-pwd"));
        auth_profiles_delete_on_conn(&conn, &id).expect("delete profile");
        assert!(!auth_profiles_exists_on_conn(&conn, &id).unwrap());

        let bound: Option<String> = conn
            .query_row("SELECT auth_profile_id FROM servers WHERE id = 'srv-a'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(bound, None, "deleting auth profile must detach bound servers");
    }

    #[test]
    fn servers_batch_update_is_atomic_and_updates_fields() {
        let conn = Connection::open_in_memory().expect("open memory db");
        create_tables(&conn).expect("create_tables");
        let now = Utc::now().timestamp_millis();

        conn.execute(
            "INSERT INTO server_groups (id, name, parent_id, created_at, updated_at) VALUES ('grp-prod', 'Prod', ?1, ?2, ?2)",
            params![HOST_GROUP_ID, now],
        )
        .unwrap();
        auth_profiles_add_on_conn(
            &conn,
            AuthProfileInput {
                id: Some("prof-batch".into()),
                name: "Batch Cred".into(),
                username: Some("deploy".into()),
                auth_type: Some("password".into()),
                password: Some("pwd".into()),
                ssh_key_id: None,
                private_key_path: None,
                private_key_passphrase: None,
                agent_identity: None,
                certificate_path: None,
                forward_agent: Some(false),
                notes: None,
            },
        )
        .unwrap();

        for (id, tags) in [("s1", r#"["web","blue"]"#), ("s2", r#"["db"]"#)] {
            conn.execute(
                "INSERT INTO servers (id, name, host, port, username, auth_type, tags, connection_timeout, forward_agent, group_id, created_at, updated_at)
                 VALUES (?1, ?1, '10.0.0.1', 22, 'root', 'password', ?2, 15, 0, ?3, ?4, ?4)",
                params![id, tags, HOST_GROUP_ID, now],
            )
            .unwrap();
        }

        // 事务回滚校验：包含一个不存在的 ID，s1 与 s2 都不能被部分写入
        let err = servers_batch_update_on_conn(
            &conn,
            vec!["s1".into(), "missing-id".into()],
            ServerBatchPatch {
                group_id: Some("grp-prod".into()),
                tags_mode: Some("add".into()),
                tags: Some(vec!["canary".into()]),
                connection_timeout: Some(45),
                forward_agent: Some(true),
                x11_forwarding: None,
                auth_profile_id: Some("prof-batch".into()),
                terminal_type: Some("xterm".into()),
            },
        )
        .unwrap_err();
        assert!(err.contains("missing-id"));

        let s1_group: String = conn
            .query_row("SELECT group_id FROM servers WHERE id = 's1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(s1_group, HOST_GROUP_ID, "rolled back on missing target");

        // 正常批量更新
        let count = servers_batch_update_on_conn(
            &conn,
            vec!["s1".into(), "s2".into()],
            ServerBatchPatch {
                group_id: Some("grp-prod".into()),
                tags_mode: Some("add".into()),
                tags: Some(vec!["prod".into(), "web".into()]),
                connection_timeout: Some(45),
                forward_agent: Some(true),
                x11_forwarding: None,
                auth_profile_id: Some("prof-batch".into()),
                terminal_type: Some("vt100".into()),
            },
        )
        .expect("batch update succeeds");
        assert_eq!(count, 2);

        let (g2, t2, to2, fa2, ap2, tt2): (String, String, i32, i32, Option<String>, Option<String>) = conn
            .query_row(
                "SELECT group_id, tags, connection_timeout, forward_agent, auth_profile_id, terminal_type FROM servers WHERE id = 's2'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .unwrap();
        assert_eq!(g2, "grp-prod");
        assert_eq!(t2, r#"["db","prod","web"]"#);
        assert_eq!(to2, 45);
        assert_eq!(fa2, 1);
        assert_eq!(ap2.as_deref(), Some("prof-batch"));
        assert_eq!(tt2.as_deref(), Some("vt100"));
    }

    #[test]
    fn v4_database_migrates_to_v5_and_heals_missing_server_columns() {
        let conn = Connection::open_in_memory().expect("open v4 memory db");
        conn.execute_batch(
            "
            CREATE TABLE servers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                host TEXT NOT NULL,
                port INTEGER DEFAULT 22,
                username TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE ssh_keys (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            CREATE TABLE proxies (id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            CREATE TABLE server_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, parent_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            CREATE TABLE auth_profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL DEFAULT '', auth_type TEXT NOT NULL DEFAULT 'password', password TEXT, ssh_key_id TEXT, private_key_path TEXT, private_key_passphrase TEXT, agent_identity TEXT, certificate_path TEXT, forward_agent INTEGER DEFAULT 0, notes TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
            PRAGMA user_version = 4;
            ",
        )
        .expect("setup incomplete v4 schema");

        create_tables(&conn).expect("migrate v4 -> v5");
        assert_eq!(read_schema_version(&conn).unwrap(), CURRENT_SCHEMA_VERSION);
        for col in [
            "ssh_key_id",
            "tunnel_ids",
            "forward_agent",
            "x11_forwarding",
            "auth_profile_id",
            "terminal_type",
            "session_logging_config",
            "rdp_config",
            "group_id",
        ] {
            assert!(
                column_exists(&conn, "servers", col).unwrap(),
                "expected column servers.{} to exist after v7 migration",
                col
            );
        }

        // Verify SELECT + row_to_server round-trips session_logging_config, rdp_config and x11_forwarding after migration
        let sample_log = r#"{"enabled":true,"format":"plain"}"#;
        let sample_rdp = r#"{"useMultimon":true,"redirectClipboard":true,"redirectDrives":true,"enableCredssp":true,"audioMode":0}"#;
        conn.execute(
            "INSERT INTO servers (id, name, host, port, username, session_logging_config, rdp_config, x11_forwarding, created_at, updated_at)
             VALUES ('s-log', 'LogSrv', '10.0.0.10', 22, 'root', ?1, ?2, 1, 1, 1)",
            params![sample_log, sample_rdp],
        )
        .expect("insert server with session_logging_config, rdp_config and x11_forwarding");

        let server: Server = conn
            .query_row("SELECT * FROM servers WHERE id = 's-log'", [], row_to_server)
            .expect("row_to_server");
        assert_eq!(server.session_logging_config.as_deref(), Some(sample_log));
        assert_eq!(server.rdp_config.as_deref(), Some(sample_rdp));
        assert!(server.x11_forwarding);
    }

    #[test]
    fn secret_vault_encrypts_at_rest_and_roundtrips() {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        create_tables(&conn).expect("create tables");
        let mk = [9u8; 32];

        let encrypted = crypto::encrypt_password("super-secret-pat-123", &mk).expect("encrypt");
        assert!(encrypted.starts_with("v1:"));
        assert!(!encrypted.contains("super-secret-pat-123"));

        conn.execute(
            "INSERT INTO secret_vault (key, encrypted_value, updated_at) VALUES (?1, ?2, ?3)",
            params!["sync_github_token", encrypted, 1000i64],
        )
        .expect("insert encrypted vault row");

        let stored_raw: String = conn
            .query_row(
                "SELECT encrypted_value FROM secret_vault WHERE key = 'sync_github_token'",
                [],
                |row| row.get(0),
            )
            .expect("query raw ciphertext");
        assert!(stored_raw.starts_with("v1:"));
        let decrypted = crypto::decrypt_password(&stored_raw, &mk).expect("decrypt");
        assert_eq!(decrypted, "super-secret-pat-123");
    }
}

