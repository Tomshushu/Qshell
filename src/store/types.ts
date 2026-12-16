import type {
  Server,
  ServerGroup,
  SshKey,
  WorkspaceTab,
  WorkspaceModule,
  SplitDirection,
  SplitDropTarget,
  SplitLayoutNode,
  TabGroup,
  WorkspaceDef,
  SftpViewMode,
  LogonScriptsConfig,
  SessionLogFormat,
} from "@/types";
import type { TerminalTheme, TerminalThemeOverride } from "@/utils/terminal-themes";
import type { HighlightRule } from "@/utils/terminal-highlighter";
import type {
  ConnectionState,
  SshErrorKind,
} from "@/services/ssh-connection-state";
import type { UiStyleId } from "@/styles/themes/registry";

export type { UiStyleId } from "@/styles/themes/registry";

/** 单个服务器的状态机快照（持久化保存在内存中，不写入 localStorage） */
export interface ServerStateEntry {
  state: ConnectionState;
  error?: string;
  errorKind?: SshErrorKind;
  /**
   * 状态版本号：与后端 generation 一致，单调递增。
   * 收到事件时若 generation <= 当前值，则丢弃，避免事件乱序导致状态回退。
   */
  generation: number;
}

export interface WorkspaceSessionData {
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  workspaces: Record<string, WorkspaceDef>;
  groups: Record<string, TabGroup>;
  layout: SplitLayoutNode | null;
  lastActiveGroupId: string | null;
}

export type AppLockType = "password" | "pattern";

export interface UiSlice {
  // Theme
  theme: "dark" | "light" | "system";
  toggleTheme: () => void;
  setTheme: (theme: "dark" | "light" | "system") => void;
  /** 界面设计语言：可在 registry 中自由扩展（apple、ubuntu、cyberpunk、anime 等） */
  uiStyle: UiStyleId;
  setUiStyle: (style: UiStyleId) => void;
  /** 是否启用主题专属个性化鼠标指针（喵~猫爪、赛博朋克准星等） */
  customCursorEnabled: boolean;
  /** 关闭主窗口时最小化到系统托盘（默认关闭，避免无托盘环境窗口丢失） */
  closeToTray: boolean;
  setCloseToTray: (enabled: boolean) => void;
  /** 后台时通过系统原生通知提示传输完成/异常断线（默认开启） */
  systemNotificationsEnabled: boolean;
  setSystemNotificationsEnabled: (enabled: boolean) => void;
  setCustomCursorEnabled: (enabled: boolean) => void;

  // Language (i18n)
  language: string;
  setLanguage: (lang: string) => void;

  // 通用（全局）音效设置
  /**
   * 全局界面音效总开关：控制所有 playSound()（toast 提示、按钮反馈、面板开合、
   * 文件传输完成、BMC 操作等全部界面音效）。
   * 注意：与终端 BEL 铃声 terminalBellSound 解耦，二者互不影响。
   */
  uiSoundEnabled: boolean;
  setUiSoundEnabled: (enabled: boolean) => void;

  // Dashboard UI
  /**
   * 首页左侧栏宽度（px），由用户拖拽分隔线调整，持久化到 localStorage。
   * 写入时 clamp 到 [SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX]。
   */
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;

  // Application Lock (应用级离席安全锁)
  /** 是否启用全局应用锁 */
  appLockEnabled: boolean;
  /** 应用锁类型：密码/PIN ("password") 或九点图案锁 ("pattern") */
  appLockType: AppLockType;
  /** 应用锁密码加盐哈希（SHA-256） */
  appLockPasswordHash: string | null;
  /** 空闲自动锁定分钟数（0 为从不，如 1, 5, 10, 15, 30, 60） */
  appLockIdleMinutes: number;
  /** 应用冷启动时是否强制要求解锁 */
  appLockOnStartup: boolean;
  /** 当前运行时是否处于锁定状态 */
  isAppLocked: boolean;
  setAppLock: (
    enabled: boolean,
    passwordHash: string | null,
    lockType?: AppLockType,
  ) => void;
  setAppLockType: (lockType: AppLockType) => void;
  setAppLockIdleMinutes: (minutes: number) => void;
  setAppLockOnStartup: (enabled: boolean) => void;
  lockApp: () => void;
  unlockApp: () => void;
}

export interface ServerSlice {
  // Servers
  servers: Server[];
  trashCount: number;
  setTrashCount: (count: number) => void;
  addServer: (server: Server) => void;
  updateServer: (id: string, updates: Partial<Server>) => void;
  deleteServer: (id: string) => void;
  /** 批量删除服务器：单次状态更新，避免逐台触发重渲染与重复 pruneWorkspaces */
  deleteServers: (ids: string[]) => void;
  setServers: (servers: Server[]) => void;
  /** 从 SQLite 重新加载服务器列表 + 回收站计数（恢复/永久清除等变更后调用） */
  loadServers: () => Promise<void>;

  // 服务器分组（树形目录）。注意：与分屏 TabGroup 的 groups 无关
  serverGroups: ServerGroup[];
  serverGroupsLoaded: boolean;
  setServerGroups: (groups: ServerGroup[]) => void;
  addServerGroup: (group: ServerGroup) => void;
  /** 重命名或移动分组（parentId 变更时后端负责环检测） */
  updateServerGroup: (id: string, updates: Partial<Pick<ServerGroup, "name" | "parentId">>) => void;
  /** 删除分组：同时从 servers 中移除对该子树分组的引用（服务器移出到根目录） */
  deleteServerGroup: (id: string) => void;

  // 标签目录（独立存储，不依赖服务器）
  tags: string[];
  setTags: (tags: string[]) => void;
  /** 从后端加载标签目录 */
  loadTags: () => Promise<void>;
  /** 新增一个标签到目录（本地，已确认后端成功） */
  addTag: (name: string) => void;
  /** 重命名标签：同步更新目录与所有服务器上的该标签 */
  renameTag: (oldName: string, newName: string) => void;
  /** 删除标签：同步从目录与所有服务器上移除 */
  deleteTag: (name: string) => void;

  // SSH Keys
  keys: SshKey[];
  addKey: (key: SshKey) => void;
  updateKey: (id: string, updates: Partial<SshKey>) => void;
  deleteKey: (id: string) => void;
  setKeys: (keys: SshKey[]) => void;

  // Server connection status
  connectedServers: Record<string, boolean>;
  setServerConnected: (serverId: string, connected: boolean) => void;
  syncConnectionState: (connectedIds: string[]) => void;

  // Server connection state machine（权威状态来源）
  serverStates: Record<string, ServerStateEntry>;
  /**
   * 更新服务器状态。
   * 携带 generation：若 <= 当前已知 generation，则丢弃（避免事件乱序）。
   * generation 为可选：未提供时（如前端本地推测的状态）不做过期检查，直接覆盖。
   */
  setServerState: (
    serverId: string,
    state: ConnectionState,
    error?: string,
    errorKind?: SshErrorKind,
    generation?: number,
  ) => void;
  clearServerState: (serverId: string) => void;
  /** 用后端状态同步覆盖前端缓存 */
  syncServerStates: (entries: Record<string, ServerStateEntry>) => void;

  /**
   * 手动断开标志（per-serverId）。
   * handleDisconnect 设置为 true，阻止终端自动重连撤销用户的断开操作。
   * handleConnect / onStateChanged(Ready) 时清除。
   */
  manualDisconnect: Record<string, boolean>;
  setManualDisconnect: (serverId: string, value: boolean) => void;

  // Auto refresh
  autoRefresh: boolean;
  refreshInterval: number; // seconds
  setAutoRefresh: (enabled: boolean) => void;
  setRefreshInterval: (seconds: number) => void;
}

export type ComposeTarget = 'active' | 'split' | 'all' | `color:${string}`;
export type ComposeSendMode = 'enter' | 'ctrl_enter';

export interface TerminalSlice {
  // Terminal Font Size
  terminalFontSize: number;
  setTerminalFontSize: (size: number | ((prev: number) => number)) => void;

  // Terminal Font Family
  terminalFontFamily: string;
  setTerminalFontFamily: (font: string) => void;
  /**
   * CJK / 非 ASCII 字体（双重字体第二段）。
   * 为空表示跟随主字体；非空时拼接为「ASCII 字体, CJK 字体, monospace」字体链，
   * 让中文/全角符号用独立字体渲染，缓解与 ASCII 混排时的跳格。
   */
  terminalCjkFontFamily: string;
  setTerminalCjkFontFamily: (font: string) => void;

  // Terminal Theme
  terminalThemeId: string;
  setTerminalThemeId: (id: string) => void;
  customTerminalThemes: TerminalTheme[];
  addCustomTerminalTheme: (theme: TerminalTheme) => void;
  deleteCustomTerminalTheme: (id: string) => void;
  updateCustomTerminalTheme: (
    id: string,
    updates: Partial<TerminalTheme>,
  ) => void;
  /** 批量导入自定义主题（导入 JSON 用），返回导入成功的数量 */
  importCustomTerminalThemes: (themes: TerminalTheme[]) => TerminalTheme[];
  /**
   * 系统预设主题的背景图配置覆盖层（不修改只读 PRESET_TERMINAL_THEMES）。
   * key=主题 id，value=背景配置（type/image/videoPath/opacity/blur/size 全部支持）。
   * 运行时由 getTerminalTheme 合并到主题对象；getTerminalTheme 读取 store 最新值。
   * 自定义主题直接写 theme.background，不经过此覆盖层。
   * 持久化到 localStorage，重启后仍生效；clearTerminalThemeOverride 一键恢复默认（含图片/视频清除）。 */
  terminalThemeOverrides: Record<string, TerminalThemeOverride>;
  /** 更新某主题的配置覆盖（浅合并） */
  setTerminalThemeOverride: (
    themeId: string,
    override: TerminalThemeOverride,
  ) => void;
  /** 清除某主题的背景配置覆盖（恢复默认，含图片/视频） */
  clearTerminalThemeOverride: (themeId: string) => void;

  // Terminal Keyword Highlighting
  terminalHighlightEnabled: boolean;
  setTerminalHighlightEnabled: (enabled: boolean) => void;
  terminalHighlightRules: HighlightRule[];
  setTerminalHighlightRules: (rules: HighlightRule[]) => void;
  addHighlightRule: (rule: HighlightRule) => void;
  deleteHighlightRule: (id: string) => void;
  updateHighlightRule: (id: string, updates: Partial<HighlightRule>) => void;

  // Terminal Settings
  terminalAutoReconnect: boolean;
  setTerminalAutoReconnect: (enabled: boolean) => void;
  terminalAntiIdleEnabled: boolean;
  setTerminalAntiIdleEnabled: (enabled: boolean) => void;
  terminalAntiIdleInterval: number;
  setTerminalAntiIdleInterval: (interval: number) => void;
  terminalAntiIdleMode: "enter" | "space_backspace" | "null" | "custom";
  setTerminalAntiIdleMode: (
    mode: "enter" | "space_backspace" | "null" | "custom",
  ) => void;
  terminalAntiIdleCustomString: string;
  setTerminalAntiIdleCustomString: (str: string) => void;
  terminalCopyPaste: boolean;
  setTerminalCopyPaste: (enabled: boolean) => void;
  /**
   * 是否允许远端程序通过 OSC 52 查询读取本机剪贴板（默认关闭）。
   * 与 terminalCopyPaste 解耦：写入剪贴板由 terminalCopyPaste 控制，
   * 读取本机剪贴板属敏感操作，需显式开启，防止远端静默窃取。
   */
  terminalOsc52Read: boolean;
  setTerminalOsc52Read: (enabled: boolean) => void;
  /** 超大文本粘贴前是否二次确认（默认 true，大文本 > 10000 字符时提示，可在弹窗中勾选不再提示） */
  terminalPasteWarnEnabled: boolean;
  setTerminalPasteWarnEnabled: (enabled: boolean) => void;
  /** 终端划词快捷工具条开关（选中日志时弹出复制/粘贴/搜索浮动条） */
  terminalSelectionToolbar: boolean;
  setTerminalSelectionToolbar: (enabled: boolean) => void;
  terminalBellSound: boolean;
  setTerminalBellSound: (enabled: boolean) => void;
  /** 双击选词的分隔符集合（对应 xterm wordSeparator，控制双击选中词边界） */
  terminalWordSeparator: string;
  setTerminalWordSeparator: (separator: string) => void;
  terminalDrawBoldInBrightColors: boolean;
  setTerminalDrawBoldInBrightColors: (enabled: boolean) => void;
  /** 终端指令提示开关（命令/参数/路径/动态补全总开关） */
  terminalHintEnabled: boolean;
  setTerminalHintEnabled: (enabled: boolean) => void;
  /** 每个终端的 xterm scrollback 行数，影响可回看日志量和内存占用 */
  terminalScrollbackLines: number;
  setTerminalScrollbackLines: (lines: number) => void;
  /**
   * 终端 SSH 接收窗口大小（KB），范围 256~16384。
   * 越小 Ctrl+C 中断越快（在途数据少），越大高 RTT 下吞吐越好；修改后需重连生效。
   */
  terminalWindowSizeKb: number;
  setTerminalWindowSizeKb: (kb: number) => void;
  /** 终端录制文件的默认保存目录；为空时首次录制会要求选择目录 */
  terminalRecordingDirectory: string;
  setTerminalRecordingDirectory: (path: string) => void;
  terminalEncoding: string;
  setTerminalEncoding: (encoding: string) => void;
  /** 全局默认终端类型 (TERM)，如 xterm-256color / vt100 / xterm */
  terminalType: string;
  setTerminalType: (termType: string) => void;
  /** 全局括号粘贴模式开关（默认 false，防 Bash 5.1 Readline 反显选中问题） */
  terminalBracketedPaste: boolean;
  setTerminalBracketedPaste: (enabled: boolean) => void;
  /** 单个终端录制分卷的最大文件大小（MB），范围 50-2048 */
  terminalRecordingMaxSizeMb: number;
  setTerminalRecordingMaxSizeMb: (size: number) => void;
  /** 终端常驻快捷命令栏是否开启（默认 true） */
  terminalQuickCommandBarVisible: boolean;
  setTerminalQuickCommandBarVisible: (visible: boolean) => void;
  /** 终端快捷命令栏折叠状态（默认 false） */
  terminalQuickCommandBarCollapsed: boolean;
  setTerminalQuickCommandBarCollapsed: (collapsed: boolean) => void;
  /** 全局默认登录与交互脚本配置 (Send-Expect) */
  globalLogonScriptsConfig: LogonScriptsConfig;
  setGlobalLogonScriptsConfig: (config: LogonScriptsConfig) => void;
  /** 全局终端默认是否显示每行时间戳前缀 */
  terminalShowTimestamps: boolean;
  setTerminalShowTimestamps: (show: boolean) => void;
  /** 全局是否默认所有会话自动落盘记录日志 */
  terminalAutoLogSession: boolean;
  setTerminalAutoLogSession: (auto: boolean) => void;
  /** 全局会话日志默认落盘格式 */
  terminalSessionLogFormat: SessionLogFormat;
  setTerminalSessionLogFormat: (format: SessionLogFormat) => void;
  /** 终端命令撰写栏/窗口是否可见（默认 false） */
  terminalComposeBarVisible: boolean;
  setTerminalComposeBarVisible: (visible: boolean | ((prev: boolean) => boolean)) => void;
  /** 撰写栏是否展开为多行脚本编辑窗口（默认 false） */
  terminalComposeBarExpanded: boolean;
  setTerminalComposeBarExpanded: (expanded: boolean | ((prev: boolean) => boolean)) => void;
  /** 撰写窗口多行展开时的高度（px），默认 160 */
  terminalComposeBarHeight: number;
  setTerminalComposeBarHeight: (height: number) => void;
  /** 撰写分发目标：'active' 当前会话 | 'split' 当前可见窗口 | 'all' 全部已连接会话 */
  terminalComposeTarget: ComposeTarget;
  setTerminalComposeTarget: (target: ComposeTarget) => void;
  /** 撰写发送键模式：'enter' Enter 发送 | 'ctrl_enter' Ctrl+Enter 发送 */
  terminalComposeSendMode: ComposeSendMode;
  setTerminalComposeSendMode: (mode: ComposeSendMode) => void;
  /** 撰写是否逐行延时发送（带 15ms 节流） */
  terminalComposeLineByLine: boolean;
  setTerminalComposeLineByLine: (enabled: boolean) => void;
  /** 撰写是否自动转义反斜杠（\n, \t） */
  terminalComposeConvertEscapes: boolean;
  setTerminalComposeConvertEscapes: (enabled: boolean) => void;
  /** 撰写历史记录列表（最近 50 条） */
  terminalComposeHistory: string[];
  addTerminalComposeHistory: (text: string) => void;
  removeTerminalComposeHistory: (indexOrText: number | string) => void;
  clearTerminalComposeHistory: () => void;
}

export interface SftpSlice {
  // SFTP Settings
  /** SFTP 本地面板默认视图模式：'list' 列表 | 'large' 大图标 | 'medium' 中图标 | 'small' 小图标 */
  sftpLocalViewMode: SftpViewMode;
  setSftpLocalViewMode: (mode: SftpViewMode) => void;
  /** SFTP 远程面板默认视图模式：'list' 列表 | 'large' 大图标 | 'medium' 中图标 | 'small' 小图标 */
  sftpRemoteViewMode: SftpViewMode;
  setSftpRemoteViewMode: (mode: SftpViewMode) => void;
  /** 统一文件浏览隐藏文件显示开关（覆盖 SFTP 双栏与工作台文件模块，默认 true） */
  sftpShowHidden: boolean;
  setSftpShowHidden: (show: boolean) => void;
  sftpThumbnailsLocal: boolean;
  setSftpThumbnailsLocal: (enabled: boolean) => void;
  sftpThumbnailsRemote: boolean;
  setSftpThumbnailsRemote: (enabled: boolean) => void;
  /** SFTP 本地面板默认是否显示隐藏文件（保留向后兼容字段，写入时自动全局同步） */
  sftpLocalShowHidden: boolean;
  setSftpLocalShowHidden: (show: boolean) => void;
  /** SFTP 远程面板默认是否显示隐藏文件（保留向后兼容字段，写入时自动全局同步） */
  sftpRemoteShowHidden: boolean;
  setSftpRemoteShowHidden: (show: boolean) => void;
  /** SFTP 本地面板默认排序字段：'name' | 'size' | 'modified' */
  sftpLocalSortField: 'name' | 'size' | 'modified';
  setSftpLocalSortField: (field: 'name' | 'size' | 'modified') => void;
  /** SFTP 本地面板默认排序方向：'asc' | 'desc' */
  sftpLocalSortOrder: 'asc' | 'desc';
  setSftpLocalSortOrder: (order: 'asc' | 'desc') => void;
  /** SFTP 远程面板默认排序字段：'name' | 'size' | 'modified' */
  sftpRemoteSortField: 'name' | 'size' | 'modified';
  setSftpRemoteSortField: (field: 'name' | 'size' | 'modified') => void;
  /** SFTP 远程面板默认排序方向：'asc' | 'desc' */
  sftpRemoteSortOrder: 'asc' | 'desc';
  setSftpRemoteSortOrder: (order: 'asc' | 'desc') => void;
  /** SFTP 默认视图模式（向后兼容）：'list' 列表 | 'large' 大图标 | 'medium' 中图标 | 'small' 小图标 */
  sftpDefaultViewMode: SftpViewMode;
  setSftpDefaultViewMode: (mode: SftpViewMode) => void;
  /** SFTP 文件图标主题：'precision' 现代几何 | 'yaru' Ubuntu 官方经典暖橙 | 'developer' 开发者代码 | 'minimal' 极简纯线条 */
  sftpFileIconTheme: "precision" | "yaru" | "developer" | "minimal";
  setSftpFileIconTheme: (theme: "precision" | "yaru" | "developer" | "minimal") => void;
  /** SFTP 传输并发量（1-8），控制同时进行上传/下载的文件数 */
  sftpTransferConcurrency: number;
  setSftpTransferConcurrency: (n: number) => void;
  /** SFTP 传输限速（KB/s），0=不限速；后端用 AtomicU64 存储，应用启动时同步一次 */
  transferRateLimit: number;
  setTransferRateLimit: (kbps: number) => void;
  /** SFTP 传输排除与忽略规则开关 */
  sftpExclusionEnabled: boolean;
  setSftpExclusionEnabled: (enabled: boolean) => void;
  /** SFTP 传输排除与忽略规则列表（支持模式如 .git, *.log, node_modules） */
  sftpExclusionPatterns: string[];
  setSftpExclusionPatterns: (patterns: string[]) => void;
  /** SFTP 上传时是否自动遵循项目根及子目录下的 .gitignore 规则 */
  sftpRespectGitignore: boolean;
  setSftpRespectGitignore: (respect: boolean) => void;
  /** SFTP 符号链接（软链接）处理策略：skip | follow */
  sftpSymlinkPolicy: 'skip' | 'follow';
  setSftpSymlinkPolicy: (policy: 'skip' | 'follow') => void;
  /** SFTP 双栏布局模式：'dual' 双栏 | 'left' 仅本地 | 'right' 仅远程（P1-15） */
  sftpPaneMode: 'dual' | 'left' | 'right';
  setSftpPaneMode: (mode: 'dual' | 'left' | 'right') => void;
  /** SFTP 是否展示侧边目录树（P1-15） */
  sftpShowDirectoryTree: boolean;
  setSftpShowDirectoryTree: (show: boolean) => void;
  /** 外部编辑器打开远程文件的大小上限（MB），0 表示不限（受后端安全上限约束）（P2-18） */
  externalEditMaxSizeMb: number;
  setExternalEditMaxSizeMb: (mb: number) => void;
  /** SFTP 传输包含规则列表（白名单 glob，留空表示不过滤）（P2-19） */
  sftpIncludePatterns: string[];
  setSftpIncludePatterns: (patterns: string[]) => void;
  /** SFTP 传输最小文件大小过滤（KB），null 表示不限（P2-19） */
  sftpMinSizeKb: number | null;
  setSftpMinSizeKb: (kb: number | null) => void;
  /** SFTP 传输最大文件大小过滤（KB），null 表示不限（P2-19） */
  sftpMaxSizeKb: number | null;
  setSftpMaxSizeKb: (kb: number | null) => void;

  // 路径收藏与工作台文件偏好（统一管理）
  pathBookmarks: Record<string, string[]>;
  setPathBookmarks: (scopeKey: string, bookmarks: string[]) => void;
  setAllPathBookmarks: (all: Record<string, string[]>) => void;
  addPathBookmark: (scopeKey: string, path: string) => boolean;
  removePathBookmark: (scopeKey: string, path: string) => void;

  // 工作台文件模块偏好
  workspaceFileSortField: 'name' | 'size' | 'modifiedTime';
  setWorkspaceFileSortField: (field: 'name' | 'size' | 'modifiedTime') => void;
  workspaceFileSortDirection: 'asc' | 'desc';
  setWorkspaceFileSortDirection: (dir: 'asc' | 'desc') => void;
  workspaceFileShowHidden: boolean;
  setWorkspaceFileShowHidden: (show: boolean) => void;
}

export interface WorkspaceSlice {
  // Workspace tabs
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  /** Tab 颜色持久化映射：key=serverId，value=颜色（hex）。tab 本身不持久化（重启后
   *  重新打开工作台），但用户设置的颜色要记住 —— 以 serverId 为键存这里，打开同一
   *  服务器的新 tab 时自动套用。仅存 serverId→颜色，不存 tabId（tab 是临时的）。 */
  tabColors: Record<string, string>;
  /** SFTP 批量打开联动：待在 SFTP 传输面板中批量连接打开的服务器 ID 列表与目标初始目录 */
  sftpPendingOpenServerIds: string[];
  sftpPendingOpenTargetDirs: Record<string, string>;
  openSftpWithServers: (serverIds: string[], targetDirs?: Record<string, string>) => void;
  clearSftpPendingOpenServers: () => void;
  openTab: (
    serverId: string,
    serverName: string,
    module: WorkspaceModule,
    initialCommand?: string,
  ) => void;
  /** 打开本地 Shell 瞬态终端标签页（不写入持久化服务器列表） */
  openLocalTab: (
    profileId?: string,
    profileLabel?: string,
    cwd?: string,
  ) => string;
  /** 打开免建档的瞬态串口调试工作台（支持无限多开与分屏） */
  openSerialTab: (initialConfig?: {
    portName?: string;
    baudRate?: number;
    dataBits?: number;
    stopBits?: number;
    parity?: string;
    flowControl?: string;
  }) => string;
  /** 更新瞬态串口标签页的串口参数与标题 */
  updateTabSerialConfig: (tabId: string, serialConfig: string, title?: string) => void;
  /** 切换本地终端标签页所使用的 Shell Profile（进去后切换解释器） */
  updateTabLocalProfile: (tabId: string, localProfileId: string, title?: string) => void;
  /**
   * 批量打开多个服务器到同一个分屏工作台。
   * - 1 个：等价于 openTab
   * - 2 个：左右分屏（row）
   * - 3 个：T 字型（左侧 1 + 右侧上下 2）
   * - 4 个：田字型（左右各一组上下分屏）
   * - 5 个：左列 2 + 右列 3
   * - 6 个：左列 3 + 右列 3
   * - >6 个：退化为分别打开独立顶层标签页（不分屏）
   */
  openServersInSplit: (
    entries: {
      serverId: string;
      serverName: string;
      module: WorkspaceModule;
    }[],
  ) => void;
  closeTab: (tabId: string) => void;
  setActiveTab: (tabId: string | null) => void;
  switchModule: (tabId: string, module: WorkspaceModule) => void;
  closeOtherTabs: (tabId: string) => void;
  closeOtherTabsInWorkspace: (tabId: string) => void;
  closeAllTabs: (force?: boolean) => void;
  /** 拖拽排序：将 fromId 移动到 toId 之前/之后 */
  reorderTabs: (
    fromId: string,
    toId: string,
    position: "before" | "after",
  ) => void;
  /** 复制会话：基于现有 tab 创建一个新 tab，打开相同模块 */
  duplicateTab: (tabId: string) => void;
  /** 临时重命名（仅当前会话） */
  renameTab: (tabId: string, tempTitle: string) => void;
  /** 切换锁定状态 */
  toggleTabLock: (tabId: string) => void;
  /** 设置 Tab 颜色：同时写入当前 tab 与持久化映射（tabColors[serverId]），
   *  下次打开同一服务器的 tab 时仍生效。color 为 undefined 表示清除。 */
  setTabColor: (tabId: string, color: string | undefined) => void;
  /** 终端广播：开关打开的 tab 之间互相转发键盘输入 */
  broadcastTabIds: string[];
  toggleBroadcastTab: (tabId: string) => void;
  /** 一键开启所有可广播终端（terminal 模块、非串口、非 RDP）的广播 */
  broadcastAllTabs: () => void;
  /** 一键广播到指定 tab 所在工作台的全部终端（即当前所有分屏；terminal 模块、非串口、非 RDP） */
  broadcastToSplit: (tabId: string) => void;
  /** 一键开启指定标签颜色的全部终端广播（terminal 模块、非串口、非 RDP） */
  broadcastToColor: (color: string) => void;
  /** 关闭全部广播 */
  clearBroadcast: () => void;
  /** 从 URL 参数恢复窗口状态（拖拽创建新窗口时使用） */
  restoreWindowState: (
    tabs: WorkspaceTab[],
    activeTabId: string | null,
  ) => void;
  /** 合并来自其他窗口的标签页 */
  mergeTab: (tab: WorkspaceTab) => void;

  // ── 分屏布局（T 字型二叉树分屏，不持久化） ─────────────────────────────
  /** 所有 tab 分组（分组内有自己的活跃 tab） */
  groups: Record<string, TabGroup>;
  /** 布局树根节点：split 节点递归二分，叶子为分组；无标签时为 null */
  layout: SplitLayoutNode | null;
  /** 最近交互的分组（决定新 tab / 合并 tab 进入哪个分组） */
  lastActiveGroupId: string | null;
  /** 多窗口分屏工作区集合（按 workspaceId 索引，每个 workspace 含独立的 layout 和 group 集合） */
  workspaces: Record<string, WorkspaceDef>;
  /** 拖拽分屏的实时落点（瞬态 UI 状态） */
  splitDropTarget: SplitDropTarget | null;
  /** 是否正在拖拽 tab / 窗格 */
  dragging: boolean;
  /** 被拖拽的 tab ID */
  dragTabId: string | null;
  setDragState: (dragging: boolean, dragTabId: string | null) => void;
  /** 全屏放大的分组 ID */
  maximizedGroupId: string | null;
  setMaximizedGroupId: (gid: string | null) => void;
  /** 把 tab 拆分到新分组，并在 targetGroupId 的 place 侧按 direction 分屏 */
  splitTab: (
    tabId: string,
    targetGroupId: string,
    direction: SplitDirection,
    place: "before" | "after",
  ) => void;
  /** 把 tab 移动到已有分组 */
  moveTabToGroup: (tabId: string, targetGroupId: string) => void;
  /** 将 tab 从 Workspace 分屏中脱离，放回顶部独立标签 */
  detachTabToTopLevel: (tabId: string) => void;
  /** 关闭整个 Workspace 分屏工作区 */
  closeWorkspace: (workspaceId: string) => void;
  /** 重命名 Workspace 分屏工作区 */
  renameWorkspace: (workspaceId: string, name: string) => void;
  /** 设置 Workspace 分屏工作区标签颜色 */
  setWorkspaceColor: (workspaceId: string, color: string | undefined) => void;
  /** 锁定 / 解锁 Workspace 分屏工作区 */
  toggleWorkspaceLock: (workspaceId: string) => void;
  /** 关闭其它工作区和未锁定的标签 */
  closeOtherWorkspaces: (workspaceId: string) => void;
  /** 点击分组区域时聚焦该分组（新 tab 将打开到此分组） */
  focusGroup: (groupId: string) => void;
  /** 调整某个 split 节点的分割比例 */
  resizeSplit: (splitId: string, ratio: number) => void;
  /** 设置拖拽分屏落点（相同值不会触发重复渲染） */
  setSplitDropTarget: (target: SplitDropTarget | null) => void;
}

export type AppState = UiSlice &
  ServerSlice &
  TerminalSlice &
  SftpSlice &
  WorkspaceSlice;
