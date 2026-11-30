export interface Server {
  id: string
  name: string
  host: string
  port: number
  username: string
  /**
   * 认证方式：
   * - password: 密码认证
   * - privateKey: 私钥文件认证（OpenSSH / PEM / PPK 格式均支持）
   * - sshAgent: SSH Agent 认证（Unix ssh-agent / Windows Pageant）
   * - certificate: OpenSSH 证书认证（私钥 + CA 签名的 *-cert.pub）
   */
  authType: 'password' | 'privateKey' | 'sshAgent' | 'certificate' | 'keyboardInteractive' | 'pkcs11' | 'gssapi'
  password?: string
  privateKeyPath?: string
  privateKeyPassphrase?: string
  /** SSH Agent 认证：指定 agent 中的具体身份（OpenSSH 公钥字符串 `ssh-ed25519 AAAA...`），缺省使用第一个 */
  agentIdentity?: string
  /** OpenSSH 证书文件路径（*-cert.pub），配合 privateKeyPath 使用 */
  certificatePath?: string
  /**
   * 关联的 SSH 密钥 ID（指向 ssh_keys 表 id）。
   * 阶段 3 content-based 连接：设置后，ssh_connect 优先通过此 id 加载解密后的
   * 私钥/证书内容 + passphrase 进行连接，不再依赖 privateKeyPath 等路径字段。
   * 为空/undefined 时回退到路径模式（兼容旧数据）。
   */
  sshKeyId?: string
  /** 关联的全局身份凭证 ID（指向 auth_profiles 表 id；为空时使用独立认证配置） */
  authProfileId?: string | null
  /** 是否启用 SSH Agent 转发（默认关闭） */
  forwardAgent?: boolean
  /** 是否启用 SSH X11 图形转发（默认关闭） */
  x11Forwarding?: boolean
  tags: string[]
  notes?: string
  connectionTimeout?: number
  favorite: boolean
  status: 'online' | 'offline' | 'unknown'
  osType?: string
  osInfo?: string
  lastAccessedAt?: number
  /** 连接目标类型（linux/windows/network/unix/bmc/xinchuang/serial/esxi/kubernetes），旧数据缺省为 linux */
  targetType?: string
  /** 连接协议（ssh/rdp/telnet/serial/redfish/https/k8s；winrm/vnc 仅兼容旧数据），旧数据缺省为 ssh */
  protocol?: string
  /** 用户启用的协议列表（如 ['ssh','rdp']），旧数据缺省为 ['ssh'] */
  protocols?: string[]
  /** Windows RDP 协议连接端口，默认 3389 */
  rdpPort?: number
  /** VNC 远程桌面连接端口，默认 5900 */
  vncPort?: number
  /** VNC 远程桌面独立密码（为空时回退复用主登录密码） */
  vncPassword?: string
  /** BMC Redfish HTTPS 管理端口，默认 443 */
  bmcPort?: number
  /** 是否允许 BMC 使用自签名/无效 TLS 证书，默认关闭（历史字段名） */
  bmcAllowInvalidCerts?: boolean
  /** 泛化后的 TLS 证书开关，适用于所有 HTTPS 设备；缺省时回退读取 bmcAllowInvalidCerts */
  tlsAllowInvalidCerts?: boolean
  /** 终端类型（TERM，如 xterm-256color / vt100），为空时继承全局设置 */
  terminalType?: string | null
  /** 自定义会话图标：预设 ID / emoji / data:image URL；空表示按 OS 默认图标渲染 */
  icon?: string | null
  /**
   * FinalShell 模式：代理随服务器内联配置。
   * 后端以加密 JSON 字符串存储；前端以 JSON 字符串在数据中传递。
   * `type=none` 或空字符串表示直连。
   */
  proxyConfig?: string | null
  /**
   * FinalShell 模式：隧道（端口转发）随服务器内联配置（JSON 数组字符串）。
   * 连接成功后自动启动。空字符串 / null 表示不启动任何隧道。
   */
  tunnelsConfig?: string | null
  /**
   * Xshell / FinalShell 模式：服务器内联密钥/证书库（JSON 数组字符串）。
   * 每个服务器可独立维护多个密钥或证书，并在连接时选择一个关联使用。
   */
  keysConfig?: string | null
  authKeys?: ServerKeyEntry[]
  /**
   * 串口连接参数（JSON 字符串存储于 Server.serialConfig 或独立字段）。
   */
  serialConfig?: string | null
  /** 设备专属凭据配置（JSON 字符串，后端加密存储）：token / kubeconfig / VNC 密码等，预留给未来设备类型 */
  credentialsConfig?: string | null
  /**
   * 服务器文件传输配置（JSON 字符串，后端加密存储）：
   * 支持 SFTP（默认复用 SSH）、FTP（明文）、FTPS（显式/隐式 TLS）及凭据复用/独立账号/匿名登录。
   */
  fileTransferConfig?: string | null
  /**
   * 登录自动化与交互式会话脚本配置（Send-Expect，JSON 字符串，加密存储）：
   * 包含匹配规则列表（期望输出 -> 自动响应内容，支持密码脱敏与超时控制）。
   */
  logonScriptsConfig?: string | null
  /**
   * 自动化会话日志落盘配置（JSON 字符串存储于 Server.sessionLoggingConfig）：
   * 连接成功后自动开启会话记录，落盘为纯文本/时间戳审计日志。
   */
  sessionLoggingConfig?: string | null
  /**
   * RDP 高级启动与重定向配置（JSON 字符串存储于 Server.rdpConfig）
   */
  rdpConfig?: string | null
  /** 所属服务器分组 ID（指向 server_groups 表 id），null/空表示未分组 */
  groupId?: string | null
  /** 回收站删除时间（毫秒时间戳）；为空表示正常，非 NULL 表示待删除 */
  deletedAt?: number | null
  createdAt: number
  updatedAt: number
}

/**
 * 服务器内联文件传输配置（解析自 Server.fileTransferConfig JSON）
 */

/**
 * 登录与交互自动化脚本单条规则 (Send-Expect)
 */
export interface SendExpectRule {
  id: string
  // 期望匹配的文本或正则模式，如 "password:", "[Pp]assword:", "/pattern/i"
  expect: string
  /** 响应发送的文本（支持 \p 延时、转义字符及 %u, %h, %p 等宏变量） */
  send: string
  /** 是否敏感内容（如密码），在日志与通知中脱敏显示为 ****** */
  isSecret?: boolean
  /** 发送时是否追加回车（默认 true） */
  sendEnter?: boolean
  /** 单步超时时间（秒，默认 30） */
  timeoutSec?: number
  /** 是否仅响应一次（默认 true） */
  once?: boolean
  /** 匹配后延时发送毫秒数（防远端输入缓冲未就绪丢字，默认 0） */
  delayMs?: number
  /** 超时未匹配时的处置策略：'ignore' 忽略并继续 | 'warn' 提示警告 | 'disconnect' 强制断开会话 */
  onTimeoutAction?: 'ignore' | 'warn' | 'disconnect'
}

/** 登录脚本显式声明参数（用于 %P{name} 宏替换与 session.params 注入） */
export interface ScriptParam {
  name: string
  label?: string
  defaultValue?: string
  secret?: boolean
  required?: boolean
}

/** 登录脚本运行上下文（提供宏变量插值与脚本上下文） */
export interface LogonScriptContext {
  username?: string
  host?: string
  port?: number | string
  serverName?: string
  params?: Record<string, string>
}

export type LogonScriptMode = 'rules' | 'script'

/**
 * 登录自动化会话脚本配置（存储于 Server.logonScriptsConfig JSON）
 */
export interface LogonScriptsConfig {
  enabled: boolean
  /** 模式：'rules' 声明式规则表格 (默认) | 'script' JavaScript 可编程脚本 */
  mode?: LogonScriptMode
  /** 是否继承全局/分组默认登录脚本 */
  inheritGlobal?: boolean
  /** 全局默认超时处置策略 */
  timeoutPolicy?: 'ignore' | 'warn' | 'disconnect'
  /** 显式参数清单（运行前/入参插值：%P{name}） */
  parameters?: ScriptParam[]
  /** 声明式规则列表 */
  rules: SendExpectRule[]
  /** JavaScript 可编程脚本源码（当 mode === 'script' 时生效） */
  customScript?: string
}

/** RDP 高级启动与重定向配置（与 Rust RdpAdvancedOptions / Server.rdpConfig 对齐） */
export interface RdpAdvancedOptions {
  rdpPort?: number
  width?: number
  height?: number
  fullscreen?: boolean
  colorDepth?: number
  useMultimon?: boolean
  redirectClipboard?: boolean
  redirectDrives?: boolean
  redirectPrinters?: boolean
  smartSizing?: boolean
  enableCredssp?: boolean
  /** 音频模式：0=本地播放，1=远程播放，2=禁用 */
  audioMode?: 0 | 1 | 2
}

/** 会话日志落盘格式：纯文本（无 ANSI 格式码）、带时间戳纯文本、原始终端控制流 */
export type SessionLogFormat = 'plain' | 'timestamped' | 'raw'

/**
 * 自动化会话日志记录配置（存储于 Server.sessionLoggingConfig JSON）
 */
export interface SessionLoggingConfig {
  enabled: boolean
  /** 日志格式：'plain' 纯文本无 ANSI (默认) | 'timestamped' 逐行时间戳 | 'raw' 原始含 ANSI */
  format?: SessionLogFormat
  /** 自定义日志保存目录（为空时使用全局默认目录） */
  directory?: string
  /** 自定义文件名模版（支持宏: %n 服务器名, %h 主机, %p 端口, %u 用户名, %d 日期, %t 时间） */
  fileNamePattern?: string
}

export type FileTransferEncoding = 'utf-8' | 'gbk' | 'gb18030' | 'auto'

export interface FileTransferConfig {
  /** 文件传输协议：'auto' (SFTP 自动降级 SCP) | 'sftp' (默认复用 SSH) | 'scp' | 'ftp' | 'ftps' */
  protocol: 'auto' | 'sftp' | 'scp' | 'ftp' | 'ftps'
  /** FTP/FTPS 端口：FTP/显式 FTPS 默认 21，隐式 FTPS 默认 990 */
  port?: number
  /** FTPS 加密模式：'explicit' (AUTH TLS, 21) | 'implicit' (990) */
  tlsMode?: 'explicit' | 'implicit'
  /** 是否默认复用当前服务器的主用户名与密码（默认 true） */
  useServerCredentials?: boolean
  /** 是否使用 anonymous 匿名登录 */
  anonymous?: boolean
  /** 独立 FTP 账号（useServerCredentials=false 且 anonymous=false 时生效） */
  username?: string
  /** 独立 FTP 密码（前端读取列表时掩码为空串，由 hasPassword 标记已保存密码） */
  password?: string
  /** 后端标记：数据库中是否已保存非空独立 FTP 密码 */
  hasPassword?: boolean
  /** 数据连接模式：'passive' (PASV/EPSV，默认) | 'active' (PORT) */
  transferMode?: 'passive' | 'active'
  /** 文件名字符编码：'utf-8' (默认) | 'gbk' | 'gb18030' | 'auto' */
  encoding?: FileTransferEncoding
  /** FTPS 是否信任自签名证书（默认 false，需用户显式勾选） */
  allowInvalidCerts?: boolean
}

/** 后端 RemoteFs 当前生效的文件传输后端能力 */
export interface RemoteFsCapabilities {
  backend: 'sftp' | 'scp' | 'ftp' | 'ftps' | string
  fallbackFromSftp: boolean
  supportsSftp: boolean
  supportsChmod: boolean
  supportsSymlink: boolean
  supportsResume: boolean
}

// ============================================================================
// 服务器分组（树形目录）
// ============================================================================

/** 服务器分组节点（parent_id 为 null 表示根目录） */
export interface ServerGroup {
  id: string
  name: string
  parentId: string | null
  createdAt: number
  updatedAt: number
}

// ============================================================================
// 串口 (Serial / COM) 配置（Xshell 级功能）
// ============================================================================

/** 串口设备元信息 */
export interface SerialPortInfo {
  portName: string
  portType: string
  description?: string
  manufacturer?: string
  product?: string
  vid?: number
  pid?: number
  serialNumber?: string
}

/** 串口线路信号状态 (CTS, DSR, RI, CD) */
export interface SerialSignals {
  cts: boolean
  dsr: boolean
  ri: boolean
  cd: boolean
}

export interface SerialStats {
  rxBytes: number
  txBytes: number
}

/** 串口连接配置 */
export interface SerialConfig {
  /** 串口名称，如 "COM1" / "COM3" / "/dev/ttyUSB0" */
  portName: string
  /** 波特率，默认 115200 */
  baudRate: number
  /** 数据位：5 | 6 | 7 | 8，默认 8 */
  dataBits?: 5 | 6 | 7 | 8
  /** 停止位：1 | 2，默认 1 */
  stopBits?: 1 | 1.5 | 2
  /** 奇偶校验：none | odd | even，默认 'none' */
  parity?: 'none' | 'odd' | 'even' | 'mark' | 'space'
  /** 流控制：none | software (XON/XOFF) | hardware (RTS/CTS)，默认 'none' */
  flowControl?: 'none' | 'software' | 'hardware'
  /** 初始 DTR 电平，默认 true */
  dtr?: boolean
  /** 初始 RTS 电平，默认 true */
  rts?: boolean
  /** USB 设备稳定身份；端口号变化时优先按序列号安全重匹配。 */
  deviceVid?: number
  devicePid?: number
  deviceSerialNumber?: string
  /** 字符集编码，默认 'utf-8'，支持 'gbk' / 'gb2312' / 'ascii' */
  encoding?: string
  /** 行发送延时 (ms)，防止刷长脚本时下位机缓冲区溢出 */
  lineDelayMs?: number
  /** 字符发送延时 (ms) */
  charDelayMs?: number
  /** 换行符模式：'auto' | 'crlf' | 'lf' | 'cr' | 'raw' */
  newlineMode?: 'auto' | 'crlf' | 'lf' | 'cr' | 'raw'
  /** 默认 Break 信号时长 (ms)，默认 250 */
  breakDurationMs?: number
  /** 本地回显默认状态 */
  localEcho?: boolean
}

// ============================================================================
// 内联代理配置（FinalShell 模式：代理随服务器保存，不再依赖独立 proxies 资源）
// ============================================================================

/** 跳板机节点定义：支持引用已保存服务器资产或自定义独立输入 */
export interface JumpHostNode {
  id: string
  /** 模式：reference=引用已有服务器，inline=手动填写 */
  mode: 'reference' | 'inline'
  /** 模式为 reference 时指向目标服务器的 ID */
  targetServerId?: string
  /** 节点名称（展示用） */
  name?: string
  /** 跳板机 host */
  host?: string
  /** 跳板机端口 */
  port?: number
  /** SSH Jump 认证用户名 */
  username?: string
  /** SSH Jump 认证方式 */
  authType?: ProxyAuthType
  /** 密码（明文，保存时随 proxyConfig 一同加密入库） */
  password?: string
  /** 私钥文件路径 */
  privateKeyPath?: string
  /** 私钥 passphrase */
  privateKeyPassphrase?: string
  /** SSH Agent 身份（OpenSSH 公钥字符串） */
  agentIdentity?: string
  /** 证书文件路径（*-cert.pub） */
  certificatePath?: string
  /** 关联的 ssh_keys 表 id（content-based 连接） */
  sshKeyId?: string
  /** 关联密钥的展示名（仅前端编辑态使用，保存时不参与连接） */
  keyName?: string
  /** 连接超时（秒） */
  connectionTimeout?: number
}

/** 内联代理配置（前端编辑态使用，保存时序列化为 JSON 字符串存入 Server.proxyConfig） */
export interface ProxyConfig {
  /** 代理类型：none=直连，ssh_jump=单级跳板(旧兼容)，chain=多级链式跳板，socks5/HTTP 代理 */
  type: 'none' | 'ssh_jump' | 'chain' | 'socks5' | 'http'
  /** 多级链式跳板节点列表（按从左到右/第一跳到最后一跳跳转顺序排列） */
  hops?: JumpHostNode[]
  /** 代理名称（仅展示用） */
  name?: string
  /** 代理服务器地址（单跳兼容或 SOCKS5/HTTP 代理） */
  host?: string
  /** 代理服务器端口 */
  port?: number
  /** SSH Jump 认证用户名 */
  username?: string
  /** SSH Jump 认证方式 */
  authType?: ProxyAuthType
  /** 密码（明文，保存时随 proxyConfig 一同加密入库） */
  password?: string
  /** 私钥文件路径 */
  privateKeyPath?: string
  /** 私钥 passphrase */
  privateKeyPassphrase?: string
  /** SSH Agent 身份（OpenSSH 公钥字符串） */
  agentIdentity?: string
  /** 证书文件路径（*-cert.pub） */
  certificatePath?: string
  /** 关联的 ssh_keys 表 id（content-based 连接） */
  sshKeyId?: string
  /** 引用的私钥条目名称（展示用） */
  keyName?: string
  /** SOCKS5/HTTP 代理认证用户名 */
  proxyUsername?: string
  /** SOCKS5/HTTP 代理认证密码 */
  proxyPassword?: string
  /** 连接超时（秒） */
  connectionTimeout?: number
}

// ============================================================================
// 内联隧道配置（FinalShell 模式：端口转发随服务器保存）
// ============================================================================

/** 内联隧道配置（前端编辑态使用，保存时序列化为 JSON 字符串数组存入 Server.tunnelsConfig） */
export interface TunnelConfig {
  /** 隧道类型：local（-L）| remote（-R）| dynamic（-D，SOCKS 代理） */
  type: TunnelType
  /** 隧道名称（仅展示用） */
  name?: string
  /** 本地监听地址（如 127.0.0.1 / 0.0.0.0） */
  bindAddress: string
  /** 本地监听端口 */
  bindPort: number
  /** 目标主机（local/remote 类型；dynamic 为空） */
  targetHost?: string
  /** 目标端口（local/remote 类型；dynamic 为空） */
  targetPort?: number
}

// ============================================================================
// 代理（Proxy）—— FinalShell 式内联配置（随服务器保存，无独立资源）
// ============================================================================

/** 代理认证方式（仅 SSH Jump 类型使用） */
export type ProxyAuthType = 'password' | 'privateKey' | 'sshAgent' | 'certificate'

// ============================================================================
// 隧道（Tunnel）—— FinalShell 式内联配置（随服务器保存，无独立资源）
// ============================================================================

/** 隧道类型 */
export type TunnelType = 'local' | 'remote' | 'dynamic'

export interface SshKey {
  id: string
  name: string
  /**
   * 密钥类型：'private'（私钥型）| 'certificate'（证书型）。
   * 缺省为 'private'（兼容旧数据/旧前端）。
   */
  keyType?: 'private' | 'certificate'
  /** 私钥文件路径（阶段 2 兼容旧路径模式；阶段 3 后可为空，仅用于显示） */
  privateKeyPath?: string
  /**
   * 私钥解密密码。
   * - 后端返回时为占位符 "•••••"（如有），明文不返回前端
   * - 前端编辑时若为占位符则视为"不修改"
   */
  privateKeyPassphrase?: string
  publicKey?: string
  /**
   * OpenSSH 证书文件路径（*-cert.pub）。
   * 仅 keyType === 'certificate' 时有意义。
   */
  certificatePath?: string
  notes?: string
  createdAt: number
  updatedAt: number
}

/**
 * 新建 SSH 密钥时的输入结构（与后端 SshKeyInput 对应）。
 * 阶段 2：仅传路径，content 留空（后端加密存储空字符串）
 * 阶段 3：选完文件后读取内容并填充 privateKeyContent / certificateContent
 */
export interface SshKeyInput {
  id: string
  name: string
  keyType?: 'private' | 'certificate'
  privateKeyPath?: string
  /** 阶段 3：私钥文件内容（明文，后端加密入库） */
  privateKeyContent?: string
  privateKeyPassphrase?: string
  publicKey?: string
  certificatePath?: string
  /** 阶段 3：证书文件内容（明文，后端加密入库） */
  certificateContent?: string
  notes?: string
}

/**
 * 更新 SSH 密钥时的部分字段（与后端 SshKeyUpdate 对应）。
 * 敏感字段（passphrase / privateKeyContent / certificateContent）：
 * - undefined：不修改
 * - "•••••" 占位符：不修改
 * - 空字符串：清空
 * - 其他：用明文加密入库
 */
export type SshKeyUpdate = Partial<Omit<SshKeyInput, 'id' | 'createdAt' | 'updatedAt'>>

export interface ServerStatus {
  serverId: string
  connected: boolean
  osInfo?: string
  cpuCores?: number
  totalMemory?: number
}

export interface SystemMetrics {
  // CPU 差分指标（百分比 0~100）
  cpuUsage: number           // 总使用率 (usr+sys+iowait+steal)
  cpuUsr: number             // 用户态 + nice
  cpuSys: number             // 系统态 + irq + softirq
  cpuIowait: number          // IO 等待
  cpuSteal: number           // 虚拟化偷取
  cpuIdle: number            // 空闲
  cpuLoad: number[]
  // 内存指标
  memoryUsed: number
  memoryTotal: number
  memPressure: number        // 内存压力 (0~1): 1 - MemAvailable/MemTotal
  memAvailableBytes: number  // 可用内存 (字节)
  // 细分内存（单位 GB）：5 个互斥分类，总和 = memoryTotal
  memBreakdown: {
    used: number           // 应用层占用（AnonPages，匿名页；Shmem 已计入 cache 避免重复）
    systemReserved: number // 内核自身占用 = total - free - buffers - cache - used
    buffers: number        // 块设备缓冲
    cache: number          // 页面缓存 + 可回收 slab + tmpfs（含 SReclaimable/Shmem）
    free: number           // 完全空闲
  }
  // 原始数据 (KB)，供前端自定义展示
  memRawKb: {
    total: number; free: number; buffers: number
    cached: number; available: number; sreclaimable: number; shared: number
  }
  swapUsed: number
  swapTotal: number
  // 磁盘使用
  disks: DiskInfo[]
  // 磁盘 I/O 差分指标
  diskIo: DiskIoInfo[]
  // 网络
  network: NetworkInfo[]
  // TCP 重传率（系统级，0~1，来自 /proc/net/snmp RetransSegs/OutSegs 差分）
  tcpRetransRate: number
  tcpEstablished?: number
  tcpListen?: number
  tcpTimeWait?: number
  // 系统
  uptime: number
  osName: string
  kernelVersion: string
  totalProcesses: number
  zombieProcesses: number
  /** 采集是否成功：false 表示脚本解析失败/主机不支持，UI 应隐藏监控而非展示全 0 */
  metricsAvailable?: boolean
  /** 指标来源平台：windows 下 loadavg、进程 CPU% 等 POSIX 概念不适用 */
  platform?: string
}

export interface DiskInfo {
  filesystem: string
  mountPoint: string
  total: number
  used: number
  available: number
  usePercent: number
  /** 挂载点分类: disk=物理分区, tmpfs=内存文件系统, virtual=虚拟文件系统, hide=容器/快照 */
  category: 'disk' | 'tmpfs' | 'virtual' | 'hide'
}

export interface DiskIoInfo {
  device: string
  readIops: number
  writeIops: number
  readMbps: number          // 读吞吐 MB/s
  writeMbps: number         // 写吞吐 MB/s
  util: number              // 利用率 0~1
  await: number
  iowait: number
  // 保留旧字段兼容
  readKbps: number
  writeKbps: number
}

export interface NetworkInfo {
  interface: string
  rxKbps: number
  txKbps: number
  rxPackets: number
  txPackets: number
  rxErrors: number
  txErrors: number
  rxDrop: number
  txDrop: number
  /** 丢包率（0~1，Δdrop/Δpackets 差分计算） */
  dropRate: number
}

export interface ServiceInfo {
  name: string
  description: string
  active: boolean
  subState: string
  /** 开机自启（真实 UnitFileState=enabled，不再用 active 冒充） */
  enabled: boolean
  cpuUsage?: number
  memoryUsage?: number
  // === 服务模块精细化扩展（P0）===
  /** LoadState: loaded / not-found / masked / error / bad-setting */
  loadState?: string
  /** ActiveState: active / inactive / failed / activating / deactivating / reloading */
  activeState?: string
  /** UnitFileState: enabled / disabled / static / masked / indirect / generated / unknown */
  enabledState?: string
  /** 主进程 PID（0 表示无主进程） */
  mainPid?: number | null
  /** 运行时长（秒） */
  uptimeSeconds?: number | null
  /** Unit 文件路径 */
  fragmentPath?: string | null
  /** 运行用户 */
  user?: string | null
  /** Restart 策略 */
  restartPolicy?: string | null
  /** 失败结果：exit-code / signal / timeout / start-limit-hit */
  result?: string | null
  /** 主进程退出码 */
  execMainStatus?: number | null
  /** 最近重启次数 */
  nRestarts?: number | null
  /** CPU 使用率（按需采集） */
  cpuPercent?: number | null
  /** 内存字节（按需采集） */
  memoryBytes?: number | null
}

/** 服务管理能力探测结果（驱动前端能力降级） */
export interface ServiceCapabilities {
  /** 存在 systemctl */
  systemd: boolean
  /** 存在 journalctl（无则日志 Tab 降级） */
  journal: boolean
  /** systemd 正在运行（非 degraded / 容器内未启动） */
  systemRunning: boolean
  /** sudo 免密可用（否则操作可能失败并提示授权） */
  sudoNoPass: boolean
  /** 存在 SysV service 命令 */
  sysv: boolean
}

/** systemctl show 属性表（Key -> Value） */
export type ServiceProps = Record<string, string>

/** 服务日志查询参数 */
export interface ServiceLogQuery {
  /** 最近 N 行，默认 200 */
  lines?: number
  /** 时间范围，如 '30 min ago' */
  since?: string
  /** 级别：emerg/alert/crit/err/warning/notice/info/debug */
  priority?: string
}

/** 后端返回的原始资源快照（cpuNs 为 CPU 累计纳秒，需两次采样求差算百分比） */
export interface ServiceResourceRaw {
  memoryBytes: number
  tasks: number
  cpuNs: number
}

/** unit -> 原始资源快照 */
export type ServiceResourceRawMap = Record<string, ServiceResourceRaw>

/** 前端计算后的服务资源（列表展示用） */
export interface ServiceResource {
  memoryBytes: number
  tasks: number
  cpuPercent: number
}

/** 依赖单元的运行时状态（用于依赖节点着色） */
export interface ServiceDependencyState {
  activeState: string
  subState: string
  loadState: string
}

/** 服务依赖关系（P1） */
export interface ServiceDependencies {
  requires: string[]
  wants: string[]
  requisite: string[]
  bindsTo: string[]
  partOf: string[]
  conflicts: string[]
  after: string[]
  before: string[]
  requiredBy: string[]
  wantedBy: string[]
  /** unit -> 状态快照（后端一次批量查询返回） */
  states?: Record<string, ServiceDependencyState>
}

export interface ProcessInfo {
  pid: number
  /** 父进程 PID，用于构建进程树 */
  ppid: number
  user: string
  cpu: number
  memory: number
  vsz: number
  rss: number
  stat: string
  /** 调度优先级（nice 值） */
  nice: number
  /** 进程启动时长（秒，来自 ps etimes），与 PID 组成稳定标识 ProcessKey 防止 PID 复用误杀 */
  startTimeTicks: number
  start: string
  /** 进程所属 cgroup 路径，用于跨模块关联（systemd 服务 / Docker 容器）；Windows 为空 */
  cgroup: string
  command: string
}

export interface PortInfo {
  protocol: string
  localAddress: string
  port: number
  state: string
  processName: string
  pid: number
}

export interface DockerContainer {
  id: string
  name: string
  image: string
  status: string
  state: string
  ports: string
  createdAt: string
}

export interface NetworkDiagnosisResult {
  target: string
  checks: DiagnosisCheck[]
}

export interface DiagnosisCheck {
  type: 'dns' | 'ping' | 'tcp' | 'http'
  label: string
  status: 'pending' | 'running' | 'success' | 'failed' | 'timeout'
  output?: string
  summary?: string
  duration?: number
}

export interface LogBookmark {
  id: string
  serverId: string
  path: string
  alias: string
  createdAt?: number
}

export interface FileEntry {
  name: string
  path: string
  isDirectory: boolean
  size: number
  modifiedTime: string
  permissions: string
  owner?: string
  group?: string
  uid?: number
  gid?: number
}

export type WorkspaceModule = 'overview' | 'terminal' | 'services' | 'processes' | 'network' | 'ports' | 'files' | 'docker' | 'rdp' | 'vnc' | 'bmc' | 'forward'

export interface NavigationContext {
  searchQuery?: string
  view?: 'overview' | 'containers' | 'images' | 'networks' | 'volumes' | 'compose'
  subTab?: 'listening' | 'forward'
}

export interface WorkspaceTab {
  id: string
  serverId: string
  serverName: string
  module: WorkspaceModule
  title: string
  /** Optional command to execute when a terminal tab first connects (e.g. docker exec) */
  initialCommand?: string
  /** 临时重命名（仅作用于当前会话，不持久化） */
  tempTitle?: string
  /** 锁定状态：锁定后不能被关闭 */
  locked?: boolean
  /** Tab 颜色：当前会话内使用；其来源是 store 中按 serverId 持久化的
   *  tabColors 映射，打开同一服务器工作台时自动套用（详见 store.setTabColor）。 */
  color?: string
  /** 所属分屏分组 ID */
  groupId?: string
  /** 所属分屏 Workspace ID（null 表示独立顶层标签） */
  workspaceId?: string | null
  /** 本地终端指定 Shell Profile ID（仅 __local__: / targetType=local 使用） */
  localProfileId?: string
  /** 本地终端初始工作目录（仅 __local__: / targetType=local 使用） */
  localCwd?: string
  /** 瞬态串口工作台配置 JSON（仅 __serial__: 使用，不写入持久化服务器列表） */
  serialConfig?: string
}

/** 本地 Shell Profile 描述 */
export interface LocalShellProfile {
  id: string
  label: string
  shellPath: string
  args: string[]
  isDefault: boolean
  platform: string
}

/** 本地终端保存配置（存储于 Server.credentialsConfig JSON 中） */
export interface LocalShellConfig {
  profileId?: string
  cwd?: string
}

/** SFTP 文件管理器视图模式：'list' 列表 | 'large' 大图标 | 'medium' 中图标 | 'small' 小图标 */
export type SftpViewMode = 'list' | 'large' | 'medium' | 'small'

/** 分屏 Workspace 定义 */
export interface WorkspaceDef {
  id: string
  name: string
  layout: SplitLayoutNode
  locked?: boolean
  color?: string
}

// ── 分屏布局（T 字型二叉树分屏） ──────────────────────────────────────────

/** 分屏方向：row = 左右排列，column = 上下排列 */
export type SplitDirection = 'row' | 'column'

/** 拖拽落点区域：四边缘 = 分屏，center = 移入该分组 */
export type DropZone = 'left' | 'right' | 'top' | 'bottom' | 'center'

/** 布局树叶子节点：一个 tab 分组 */
export interface GroupLeafNode {
  type: 'group'
  groupId: string
}

/**
 * 布局树内部节点：二分分割。
 * 每次分割只把一个窗格拆成两个，分割线交点呈 T 字形（T 字型分屏）。
 */
export interface SplitContainerNode {
  type: 'split'
  id: string
  direction: SplitDirection
  /** 第一个子节点占比 (0-1)。存比例而非像素，容器尺寸变化时按比例自适应分配 */
  ratio: number
  children: [SplitLayoutNode, SplitLayoutNode]
}

export type SplitLayoutNode = GroupLeafNode | SplitContainerNode

/** tab 分组：分屏后每个分组拥有独立的标签栏与组内活跃 tab */
export interface TabGroup {
  id: string
  /** 组内当前显示的标签 */
  activeTabId: string | null
}

/** 拖拽分屏的实时落点（瞬态，不持久化） */
export interface SplitDropTarget {
  groupId: string
  zone: DropZone
}


/**
 * 服务器内联密钥条目（Xshell / FinalShell 模式：每个服务器可独立维护多个私钥或证书）
 */
export interface ServerKeyEntry {
  id: string
  name: string
  /** 来自全局密钥库（ssh_keys 表）的条目，其 id 可直接作为 sshKeyId 传给后端 */
  isGlobal?: boolean
  keyType: 'private' | 'certificate'
  privateKeyPath?: string
  privateKeyContent?: string
  passphrase?: string
  certificatePath?: string
  certificateContent?: string
  createdAt?: number
}

export interface X11EnvironmentProbe {
  available: boolean
  reachabilityOk: boolean
  display?: string | null
  detectedServer?: string | null
  executablePath?: string | null
  addonDir: string
  addonInstalled: boolean
  message: string
}

export * from './network'

