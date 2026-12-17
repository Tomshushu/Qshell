const DEFAULT_VERSION = '1.0.27'
const LANG_STORAGE_KEY = 'qshell_site_lang'
const ROUTE_STORAGE_KEY = 'qshell_site_route'
const PROBE_CACHE_KEY = 'qshell_site_probe_v2'
const PROBE_TTL_MS = 5 * 60 * 1000

let currentVersion = DEFAULT_VERSION
let githubReleaseInfo = { version: null, assets: {} }
let giteeReleaseInfo = { version: null, assets: {} }
let currentLang = 'en'
let routePreference = 'auto' // 'auto' | 'github' | 'gitee'
let probeResult = {
  github: { ok: null, latencyMs: null },
  gitee: { ok: null, latencyMs: null },
}

let activeScreen = 'dashboard'
let activeScene = 'markov'
let autoCycleLocked = false
let hoverPaused = false
let autoCycleTimer = null

const I18N = {
  zh: {
    page_title: 'Qshell — 极致轻量的 Rust 桌面终端与全栈运维工作台',
    nav_screens: '真实界面',
    nav_demo: '交互体验',
    nav_features: '工程内核',
    nav_download: '直接下载',
    nav_faq: '常见问题',
    nav_cmd: '命令面板',
    hero_badge_prefix: 'Tauri 2 + Rust 原生内核 · Apache-2.0 开源',
    hero_badge_mem: '闲置 ~60MB 内存',
    hero_title_1: '轻到像命令行，',
    hero_title_2: '强到全栈运维工作台。',
    hero_subtitle:
      'AI 运维助手按标签页独立隔离，50 套终端主题与 9 种界面风格随时切换。多协议终端、0ms 本地命令预测、SFTP 原生文档预览与零知识 E2EE 同步，全部装进一个毫秒级 Rust 桌面引擎。',
    hero_cta_default: '立即下载桌面端',
    hero_cta_win: '下载 Windows 安装包',
    hero_cta_mac: '下载 macOS 安装包',
    hero_cta_linux: '下载 Linux 安装包',
    hero_cta_demo: '浏览器在线试玩',
    hero_cta_all: '全部平台',
    mirror_probing: '正在检测最适合当前网络的直连下载节点…',
    mirror_manage: '切换线路',
    mirror_ready_gitee: '已自动匹配极速节点：Gitee 镜像直链（{ms}ms）· 本页直接下载',
    mirror_ready_github: '已自动匹配节点：GitHub 直链（{ms}ms）· 本页直接下载',
    mirror_fallback_gitee: '当前网络直连 GitHub 受限，已自动切换至 Gitee 极速直链（本页直接下载）',
    mirror_fallback_github: '已自动选用 GitHub Releases 直链（本页直接下载）',
    mirror_manual_gitee: '当前手动锁定下载线路：Gitee 镜像直链',
    mirror_manual_github: '当前手动锁定下载线路：GitHub 直链',
    zoom_hint: '点击放大查看',
    zoom_btn: '全屏预览',
    stat_ram: '闲置内存占用',
    stat_markov: '本地马尔可夫推断',
    stat_protocols: '原生运维协议',
    stat_crypto: '密库与云漫游加密',
    screens_eyebrow: 'REAL PRODUCT INTERFACE',
    screens_title: '每一个高频运维模块，都是真实桌面截图',
    screens_desc: '点击任意截图即可放大查看高分辨率细节，支持键盘左右切换与 Esc 关闭。',
    screen_dashboard: '首页仪表盘',
    screen_terminal_theme: '终端主题',
    screen_split: '多路分屏',
    screen_monitor: '系统监控',
    screen_connection: '新建连接',
    screen_ai: 'AI 运维',
    screen_dashboard_caption: '首页仪表盘 · 分组服务器卡片、一键连接、标签筛选与搜索。',
    screen_terminal_theme_caption: '终端主题弹窗 · 50 套内置预设、自定义配色、背景媒体与透明度。',
    screen_split_caption: '递归分屏 · 每个窗格保留独立终端会话与主题。',
    screen_monitor_caption: 'SSH 通道监控 · 通过 SSH 采集 CPU、内存、磁盘 IO、网络与进程排行。',
    screen_connection_caption: '连接对话框 · SSH、Windows、网络设备、BMC、串口与本地 Shell 统一入口。',
    screen_ai_caption: 'AI 运维助手 · 按标签页独立会话、只读探测审批与 DLP 脱敏保护。',
    ai_replica_title: 'AI 运维助手',
    ai_replica_scope: 'PROD-GATEWAY-01',
    ai_replica_mode: 'Agent',
    ai_replica_q: 'CPU 一直 100%，帮我看看是哪个进程。',
    ai_replica_tool: '只读探测 · ps aux --sort=-%cpu',
    ai_replica_tool_note: 'DLP 脱敏 · 当前标签页作用域',
    ai_replica_a: '定位到 java 进程占用 96.4% CPU。建议先确认是否异常批处理任务，再决定是否重启服务。',
    ai_replica_chip1: '按标签页独立',
    ai_replica_chip2: 'MCP 插件',
    ai_replica_chip3: '执行审批',
    ai_replica_input: '继续排查这个 java 进程…',
    style_lab_eyebrow: 'LOOK & FEEL ENGINE',
    style_lab_title: '9 种界面风格 · 50 套终端主题，实时切换',
    style_lab_desc: '点击下方任意风格，右侧实时预览 Qshell 主题引擎注册的真实强调色、表面对比与按钮质感。',
    style_connect: '立即连接',
    wb_eyebrow: 'INTERACTIVE PLAYGROUND',
    wb_title: '把核心工作流搬进浏览器里真操作',
    wb_desc: '直接在下方模拟终端敲命令（支持 Tab 补全与回车执行）、点击窗口标签切换场景，或输入测试口令实时生成端侧密文。',
    tab_markov: '0ms 马尔可夫预测',
    tab_split: '多路分屏 & WebGL 调度',
    tab_sftp: 'SFTP & 原生文档预览',
    tab_e2ee: '零知识 E2EE & 密库',
    hud_auto: '自动轮播',
    hud_paused: '已暂停',
    markov_try: '可直接在上方输入（如 docker / git / sys），或点击预设按 Tab / 回车：',
    webgl_caption: '点击任意标签槽位体验 WebGL 配额调度：超出 3 路 GPU 上下文时自动 LRU 降级后台标签为 DOM 渲染，防止浏览器上下文崩溃。',
    sftp_preview_badge: '免外部软件原生预览',
    e2ee_n1_t: 'OS Keychain + Rust Vault',
    e2ee_n1_d: '密钥与 Token 全程留存在受保护 SQLite 密库，绝不以明文落入 localStorage。',
    e2ee_n2_t: '端侧 WebCrypto 实时密封',
    e2ee_n2_d: '修改左侧测试口令，完全在你的浏览器本地实时生成加密摘要，密码绝不离开设备。',
    e2ee_n3_t: 'GitHub / Gitee 私有漫游',
    e2ee_n3_d: '借助你自己的私有仓库跨设备恢复，无第三方中心云端存储。',
    e2ee_placeholder: '输入任意测试口令…',
    feat_eyebrow: 'CRAFTED FOR REAL OPS',
    feat_title: '不止界面克制，工程细节也经得起推敲',
    f1_title: 'Tauri 2 + Rust 原生引擎',
    f1_desc: '闲置仅 ~60MB 内存，毫秒级冷启动；高频终端会话录制下沉至 Rust 后台 64KB BufWriter 线程，万行日志刷屏界面依旧保持流畅。',
    f2_title: '0ms 本地马尔可夫预测',
    f2_desc: '结合 OSC-7 工作目录感知与一阶转移模型，完全离线推断、零 Token 费用，涉密内网照常可用。',
    f3_title: 'WebGL 熔断与资源防泄漏',
    f3_desc: '严格限制并发 WebGL 上下文并按 LRU 回收后台标签；退出或崩溃兜底回收临时证书、子进程树与 Blob URL。',
    f4_title: '现代 SFTP 与原生文档预览',
    f4_desc: '双栏工作区、独立传输队列与断点续传，免安装 Office 即可直览 docx/xlsx/pptx/pdf 与源码。',
    f5_title: 'SSH 通道实时系统监控',
    f5_desc: '通过已有 SSH 通道采集 CPU、内存、磁盘 IO 与网络，内置 Systemd、进程树与 Docker 编排控制。',
    f6_title: '可扩展 MCP 运维插件中枢',
    f6_desc: '内置 Docker / JVM / K8s / Nginx / Linux 排障工具，支持任意 Stdio / HTTP MCP Server 与 DLP 脱敏。',
    f7_title: 'AI 运维助手 · 按标签页隔离',
    f7_desc: '用自然语言发起诊断、审阅建议的只读命令，让每个仪表盘或终端标签页拥有互不干扰的上下文。',
    f8_title: '50 套终端主题 · 9 种界面风格',
    f8_desc: '终端配色、背景媒体与应用级设计语言实时热切换，覆盖 Apple、Nord、Cyberpunk 与 Retro CRT。',
    proto_eyebrow: 'FULL-STACK PROTOCOL HUB',
    proto_title: '从云主机到机房带外口，一个工作台收齐',
    proto_ssh: 'SSH / ProxyJump / 隧道',
    proto_serial: 'Serial / COM 工业串口',
    proto_bmc: 'BMC Redfish 带外管理',
    proto_auth: 'PKCS#11 智能卡 · Kerberos SSO · CA 证书',
    dl_eyebrow: 'DIRECT DOWNLOAD',
    dl_title: '选择系统，点击即在本页直接下载',
    dl_desc: '无需跳转外部发布页，页面已根据当前网络环境自动择优选择极速直连地址；全部二进制产物均经过 Minisign 签名验证。',
    route_auto_probing: '自动路线：正在检测网络…',
    route_auto_gitee: '智能优选：Gitee 镜像（{ms}）',
    route_auto_github: '智能优选：GitHub 直连（{ms}）',
    route_auto_gitee_plain: '智能优选：Gitee 镜像',
    route_auto_github_plain: '智能优选：GitHub 直连',
    route_manual_gitee: '当前路线：Gitee 镜像',
    route_manual_github: '当前路线：GitHub 直连',
    route_auto: '智能自动',
    route_gitee: 'Gitee 镜像',
    dl_recommended: '当前系统',
    dl_win_arch: 'x64（兼容 ARM64）· 安装包 / 便携版',
    dl_win_primary: '直接下载安装程序 (.exe)',
    dl_win_zip: '便携免安装 (.zip)',
    dl_mac_arch: 'Universal 通用版 (Apple Silicon + Intel)',
    dl_mac_universal: '直接下载 Universal (.dmg)',
    dl_mac_arm: 'Apple Silicon',
    dl_mac_intel: 'Intel (x86_64)',
    dl_linux_arch: 'x86_64 / amd64',
    dl_linux_primary: '直接下载 .AppImage',
    dl_deb_pkg: '.deb 安装包',
    dl_rpm_pkg: '.rpm 安装包',
    copy_btn: '复制',
    copied_btn: '已复制',
    faq_eyebrow: 'INSTALLATION & VERIFICATION',
    faq_title: '安装与校验说明',
    faq_q1: '点击下载后为什么不会跳去 GitHub/Gitee 页面？如何决定走哪个地址？',
    faq_a1: '页面打开时会在后台并发探测 GitHub 与 Gitee 节点连通性和延迟，并直接将按钮绑定到最优线路的安装包文件直链（Content-Disposition: attachment），点击后直接在当前页拉起浏览器原生下载，同时右下角提供备用线路一键切换。',
    faq_q2: 'macOS 首次打开提示“无法验证开发者”或“文件已损坏”怎么办？',
    faq_a2: '这是开源软件未经苹果公证的常见提示。可在「系统设置 → 隐私与安全性」点击仍要打开，或在终端执行：<code>xattr -cr /Applications/Qshell.app</code> 后即可正常启动。',
    faq_q3: 'Linux 下如何运行 AppImage，以及如何校验安装包完整性？',
    faq_a3: '运行 AppImage 前请先赋权 <code>chmod +x Qshell_*.AppImage</code>；如需校验哈希，可下载 <code>SHA256SUMS.txt</code> 并执行 <code>sha256sum -c SHA256SUMS.txt</code>。',
    faq_q4: '我的 SSH 私钥、密码和 AI Key 会上传到任何服务器吗？',
    faq_a4: '不会。所有凭据均保存在本地系统钥匙串保护的加密 SQLite 密库中；若开启云端漫游，数据会在本机经过 PBKDF2 + AES-256-GCM 加密后直接同步至你自己的私有 Git 仓库。',
    footer_security: '安全策略',
    footer_contrib: '参与贡献',
    palette_placeholder: '搜索操作、切换演示或直接下载…',
    toast_downloading: '正在本页开始下载：{file}',
    toast_via_gitee: '当前通道：Gitee 镜像直链{ms}',
    toast_via_github: '当前通道：GitHub Releases 直链{ms}',
    toast_switch_github: '改用 GitHub 下载',
    toast_switch_gitee: '改用 Gitee 下载',
  },
  en: {
    page_title: 'Qshell — Lightweight Rust Desktop Terminal & Full-Stack Ops Workbench',
    nav_screens: 'Interface',
    nav_demo: 'Playground',
    nav_features: 'Engineering',
    nav_download: 'Download',
    nav_faq: 'FAQ',
    nav_cmd: 'Command',
    hero_badge_prefix: 'Tauri 2 + Rust Core · Apache-2.0 Open Source',
    hero_badge_mem: '~60MB Idle RAM',
    hero_title_1: 'Light like a CLI.',
    hero_title_2: 'Built like an ops command center.',
    hero_subtitle:
      'AI ops assistant isolated per tab, 50 terminal themes, and 9 switchable UI styles — inside a Rust-native multi-protocol workbench with 0ms offline prediction, native SFTP preview, and zero-knowledge E2EE sync.',
    hero_cta_default: 'Download Desktop',
    hero_cta_win: 'Download for Windows',
    hero_cta_mac: 'Download for macOS',
    hero_cta_linux: 'Download for Linux',
    hero_cta_demo: 'Try Live Playground',
    hero_cta_all: 'All Platforms',
    mirror_probing: 'Detecting fastest direct download route for your network…',
    mirror_manage: 'Change route',
    mirror_ready_gitee: 'Auto-selected fastest route: Gitee Mirror ({ms}ms) · Direct download',
    mirror_ready_github: 'Auto-selected fastest route: GitHub Direct ({ms}ms) · Direct download',
    mirror_fallback_gitee: 'GitHub unreachable on current network — switched to Gitee Mirror direct download',
    mirror_fallback_github: 'Auto-selected GitHub Releases direct download',
    mirror_manual_gitee: 'Route locked to Gitee Mirror direct download',
    mirror_manual_github: 'Route locked to GitHub Releases direct download',
    zoom_hint: 'Click to zoom',
    zoom_btn: 'Fullscreen',
    stat_ram: 'Idle Memory',
    stat_markov: 'Offline Prediction',
    stat_protocols: 'Native Protocols',
    stat_crypto: 'Vault & E2EE Sync',
    screens_eyebrow: 'REAL PRODUCT INTERFACE',
    screens_title: 'Every module built for daily production ops',
    screens_desc: 'Browse real captures from the desktop app — click any screenshot to inspect full details in lightbox mode.',
    screen_dashboard: 'Dashboard',
    screen_terminal_theme: 'Terminal Themes',
    screen_split: 'Split Panes',
    screen_monitor: 'Monitoring',
    screen_connection: 'New Connection',
    screen_ai: 'AI Ops',
    screen_dashboard_caption: 'Home dashboard · grouped server cards, one-click connect, tags and search.',
    screen_terminal_theme_caption: 'Terminal theme dialog · 50 built-in presets, custom colors, background media and opacity.',
    screen_split_caption: 'Recursive split panes · independent terminals keep their own sessions and themes.',
    screen_monitor_caption: 'SSH telemetry · CPU, memory, disk I/O, network and process ranking over SSH.',
    screen_connection_caption: 'Connection dialog · SSH, Windows, network devices, BMC, serial and local shell in one flow.',
    screen_ai_caption: 'AI ops assistant · per-tab isolated conversations, read-only probes, and DLP sanitization.',
    ai_replica_title: 'AI Ops Assistant',
    ai_replica_scope: 'PROD-GATEWAY-01',
    ai_replica_mode: 'Agent',
    ai_replica_q: 'CPU has been at 100%. Which process is responsible?',
    ai_replica_tool: 'Read-only probe · ps aux --sort=-%cpu',
    ai_replica_tool_note: 'DLP sanitized · current tab scope',
    ai_replica_a: 'A java process is using 96.4% CPU. Check whether it is an unexpected batch job before restarting the service.',
    ai_replica_chip1: 'Per-tab isolation',
    ai_replica_chip2: 'MCP plugins',
    ai_replica_chip3: 'Execution approval',
    ai_replica_input: 'Keep investigating this java process…',
    style_lab_eyebrow: 'LOOK & FEEL ENGINE',
    style_lab_title: '9 interface styles. 50 terminal themes. Live switchable.',
    style_lab_desc: "Click any style below — the live mini workbench previews Qshell's real accent palette, button treatment, and surface contrast in real time.",
    style_connect: 'Connect',
    wb_eyebrow: 'INTERACTIVE PLAYGROUND',
    wb_title: 'Test core workflows directly in your browser',
    wb_desc: 'Type in the live terminal below to test 0ms Markov predictions, click window tabs to switch scenes, or try client-side E2EE key derivation.',
    tab_markov: '0ms Markov Prediction',
    tab_split: 'Split Panes & WebGL Guard',
    tab_sftp: 'SFTP & Doc Preview',
    tab_e2ee: 'Zero-Knowledge E2EE',
    hud_auto: 'Auto',
    hud_paused: 'Paused',
    markov_try: 'Try typing (`docker`, `git`, `sys`), click a preset, or press Tab / Enter:',
    webgl_caption: 'Click any tab slot to simulate LRU GPU/DOM handoff — hidden background WebGL contexts step down gracefully to prevent crashes.',
    sftp_preview_badge: 'Zero-Dependency Native Preview',
    e2ee_n1_t: 'OS Keychain + Rust Vault',
    e2ee_n1_d: 'Secrets live in an AES-encrypted SQLite vault—never plaintext localStorage.',
    e2ee_n2_t: 'Client-Side WebCrypto Seal',
    e2ee_n2_d: 'Edit the test secret on the left — real SHA-256 / AES-GCM output updates on your device.',
    e2ee_n3_t: 'Private GitHub / Gitee Sync',
    e2ee_n3_d: 'Roam hosts and keys via your own private repo with zero central servers.',
    e2ee_placeholder: 'Type any test secret…',
    feat_eyebrow: 'CRAFTED FOR REAL OPS',
    feat_title: 'Restrained on the surface. Hardened underneath.',
    f1_title: 'Tauri 2 + Rust Native Core',
    f1_desc: 'Runs at ~60MB idle RAM with sub-second startup; high-volume session recording writes on a dedicated 64KB Rust BufWriter thread so rapid log bursts stay at steady 60fps.',
    f2_title: '0ms Offline Markov Prediction',
    f2_desc: 'Combines OSC-7 working directory tracking with a local transition model — zero network RTT, zero token cost, air-gap friendly.',
    f3_title: 'WebGL Circuit Breaker & Leak Guard',
    f3_desc: 'Enforces active WebGL context quotas with LRU fallback to DOM and cleans up child processes, Blob URLs, and temp certs on exit.',
    f4_title: 'Modern SFTP & Native Doc Viewer',
    f4_desc: 'Dual-pane workspace, isolated transfer queues, and instant built-in previews for docx, xlsx, pptx, pdf, and source files.',
    f5_title: 'SSH Telemetry & Control',
    f5_desc: 'Streams CPU, memory, disk I/O, and network over standard SSH alongside integrated Systemd, process tree, and Docker controls.',
    f6_title: 'Extensible MCP Plugin Hub',
    f6_desc: 'Ships with Docker, JVM, K8s, Nginx, and Linux diagnostics plus standard Stdio/HTTP MCP servers gated by DLP sanitization.',
    f7_title: 'AI Ops Assistant, Isolated Per Tab',
    f7_desc: 'Ask diagnostics in natural language, inspect suggested read-only commands, and keep each dashboard or terminal tab window independent.',
    f8_title: '50 Terminal Themes · 9 UI Styles',
    f8_desc: 'Switch terminal palettes, background media, and app-wide design languages on the fly — from Apple and Nord to Cyberpunk and Retro CRT.',
    proto_eyebrow: 'FULL-STACK PROTOCOL HUB',
    proto_title: 'From cloud VMs to out-of-band racks in one window',
    proto_ssh: 'SSH / ProxyJump / Tunnels',
    proto_serial: 'Serial / COM Industrial Port',
    proto_bmc: 'BMC Redfish Out-of-Band',
    proto_auth: 'PKCS#11 Smart Card · Kerberos SSO · CA Certs',
    dl_eyebrow: 'DIRECT DOWNLOAD',
    dl_title: 'Pick your platform and start downloading immediately',
    dl_desc: 'Downloads start directly on this page using the fastest reachable route detected for your network. All binaries are Minisign-verified.',
    route_auto_probing: 'Auto route: probing network…',
    route_auto_gitee: 'Auto route: Gitee Mirror ({ms})',
    route_auto_github: 'Auto route: GitHub Direct ({ms})',
    route_auto_gitee_plain: 'Auto route: Gitee Mirror',
    route_auto_github_plain: 'Auto route: GitHub Direct',
    route_manual_gitee: 'Route: Gitee Mirror',
    route_manual_github: 'Route: GitHub Direct',
    route_auto: 'Auto',
    route_gitee: 'Gitee Mirror',
    dl_recommended: 'Your OS',
    dl_win_arch: 'x64 (ARM64 compatible)',
    dl_win_primary: 'Download Installer (.exe)',
    dl_win_zip: 'Portable (.zip)',
    dl_mac_arch: 'Universal (Apple Silicon + Intel)',
    dl_mac_universal: 'Download Universal (.dmg)',
    dl_mac_arm: 'Apple Silicon',
    dl_mac_intel: 'Intel (x86_64)',
    dl_linux_arch: 'x86_64 / amd64',
    dl_linux_primary: 'Download .AppImage',
    dl_deb_pkg: '.deb Package',
    dl_rpm_pkg: '.rpm Package',
    copy_btn: 'Copy',
    copied_btn: 'Copied',
    faq_eyebrow: 'INSTALLATION & VERIFICATION',
    faq_title: 'Quick setup notes',
    faq_q1: 'How does Qshell choose between GitHub and the mirror for downloads?',
    faq_a1: 'When you open this page, lightweight background latency probes check reachability to both GitHub Releases and the Gitee Mirror and automatically bind every button to the direct installer URL on the faster route — starting native download on this page without navigating away.',
    faq_q2: 'macOS says the app cannot be verified on first launch?',
    faq_a2: 'Because Qshell is community-maintained open-source software, you can allow it in System Settings → Privacy & Security or run: <code>xattr -cr /Applications/Qshell.app</code>.',
    faq_q3: 'How do I run the Linux AppImage or verify package checksums?',
    faq_a3: 'Grant execute permission with <code>chmod +x Qshell_*.AppImage</code> before launching. To verify integrity, download <code>SHA256SUMS.txt</code> and run <code>sha256sum -c SHA256SUMS.txt</code>.',
    faq_q4: 'Are my SSH keys, passwords, and AI API tokens sent to any Qshell server?',
    faq_a4: 'No. Credentials stay inside an encrypted local SQLite vault protected by your OS keychain, and optional cloud roaming encrypts snapshots client-side with PBKDF2 + AES-256-GCM to your own private Git repository.',
    footer_security: 'Security',
    footer_contrib: 'Contributing',
    palette_placeholder: 'Search actions, jump to demo, or download...',
    toast_downloading: 'Downloading {file}',
    toast_via_gitee: 'Route: Gitee Mirror direct{ms}',
    toast_via_github: 'Route: GitHub direct{ms}',
    toast_switch_github: 'Try GitHub instead',
    toast_switch_gitee: 'Try Gitee Mirror',
  },
}

const MARKOV_PRESETS = [
  {
    typed: 'mkdir v1.0.27 && ',
    ghost: 'cd v1.0.27',
    confidence: 'P=0.94',
    out: [
      { cls: 'term-line--ok', text: '[OSC-7] directory changed -> ~/deploy/qshell-prod/v1.0.27' },
      { cls: 'term-line--out', text: 'Next predicted: cargo build --release (P=0.71)' },
    ],
  },
  {
    typed: 'docker compose ',
    ghost: 'ps --format table',
    confidence: 'P=0.89',
    out: [
      { cls: 'term-line--out', text: 'NAME              STATUS           PORTS' },
      { cls: 'term-line--ok', text: 'qshell-gateway    Up 4 days        0.0.0.0:443->8443/tcp' },
      { cls: 'term-line--ok', text: 'redis-telemetry   Up 4 days        6379/tcp' },
    ],
  },
  {
    typed: 'systemctl restart nginx && ',
    ghost: 'systemctl status nginx --no-pager',
    confidence: 'P=0.92',
    out: [
      { cls: 'term-line--ok', text: '● nginx.service - A high performance web server (active: running)' },
      { cls: 'term-line--out', text: '  Main PID: 21480 (nginx) · Memory: 12.4M' },
    ],
  },
]

const MARKOV_LIVE_RULES = [
  { match: 'mk', full: 'mkdir v1.0.27 && cd v1.0.27', conf: 'P=0.94' },
  { match: 'doc', full: 'docker compose ps --format table', conf: 'P=0.89' },
  { match: 'sys', full: 'systemctl restart nginx && systemctl status nginx --no-pager', conf: 'P=0.92' },
  { match: 'git', full: 'git status --short --branch', conf: 'P=0.91' },
  { match: 'kub', full: 'kubectl get pods -A -o wide', conf: 'P=0.88' },
  { match: 'car', full: 'cargo test --workspace', conf: 'P=0.86' },
  { match: 'ls', full: 'ls -lah --color=auto', conf: 'P=0.95' },
]

const SFTP_PREVIEWS = {
  'nginx-prod.conf': {
    meta: 'nginx-prod.conf · UTF-8',
    transfer: '↑ nginx-prod.conf → /etc/nginx/conf.d/',
    speed: '46.8 MB/s',
    html: `<span class="c-kw">upstream</span> <span class="c-fn">qshell_edge</span> {\n  <span class="c-kw">server</span> 10.24.0.18:8443 max_fails=2;\n  <span class="c-kw">keepalive</span> 64;\n}\n\n<span class="c-kw">server</span> {\n  <span class="c-kw">listen</span> 443 ssl http2;\n  <span class="c-kw">proxy_pass</span> https://qshell_edge;\n}`,
  },
  'architecture.docx': {
    meta: 'architecture.docx · Word Preview (Native)',
    transfer: '↑ architecture.docx → /opt/docs/',
    speed: '52.1 MB/s',
    html: `<span class="c-fn"># Qshell Native Security Architecture</span>\n\n1. OS Keychain stores 32-byte master_key\n2. SQLite vault encrypts tokens via AES-256-GCM\n3. Frontend capabilities strip fs:* wildcards\n4. Outbound MCP tools pass DLP sanitizer`,
  },
  'metrics-q4.xlsx': {
    meta: 'metrics-q4.xlsx · Sheet1 Preview',
    transfer: '↓ metrics-q4.xlsx ← /var/reports/',
    speed: '38.4 MB/s',
    html: `| Node          | CPU   | RAM      | Latency |\n|---------------+-------+----------+---------|\n| prod-edge-01  | 14.2% | 62.1 MB  | 11 ms   |\n| prod-edge-02  | 18.7% | 59.4 MB  | 14 ms   |\n| hk-relay-03   |  9.1% | 58.0 MB  | 26 ms   |`,
  },
  'app-bundle.tar.gz': {
    meta: 'app-bundle.tar.gz · Archive Inspector',
    transfer: '↑ app-bundle.tar.gz → /opt/srv/',
    speed: '64.0 MB/s',
    html: `<span class="c-fn">Archive Entries (Verified Zip-Slip Safe):</span>\n├── bin/qshell-server        (11.4 MB)\n├── conf/routes.yaml           (4.8 KB)\n├── certs/ca-bundle.pem        (3.1 KB)\n└── manifest.sha256            (512 B)`,
  },
}

function detectUserOS() {
  const platform = (navigator.userAgentData?.platform || navigator.platform || '').toLowerCase()
  const ua = navigator.userAgent.toLowerCase()
  if (platform.includes('mac') || ua.includes('mac os')) return 'macos'
  if (platform.includes('linux') || ua.includes('x11') || ua.includes('linux')) return 'linux'
  return 'windows'
}

function isChinaNetworkHint() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''
    if (/Shanghai|Chongqing|Harbin|Urumqi|Asia\/Macau|Asia\/Hong_Kong/i.test(tz)) return true
  } catch {
    /* ignore */
  }
  return /^zh(-CN)?/i.test(navigator.language || '')
}

function resolveEffectiveHost() {
  if (routePreference === 'github' || routePreference === 'gitee') return routePreference
  const gh = probeResult.github
  const gt = probeResult.gitee
  if (gh.ok === false && gt.ok === true) return 'gitee'
  if (gt.ok === false && gh.ok === true) return 'github'
  if (gh.ok === true && gt.ok === true && typeof gh.latencyMs === 'number' && typeof gt.latencyMs === 'number') {
    if (isChinaNetworkHint()) {
      return gt.latencyMs <= gh.latencyMs * 1.4 ? 'gitee' : 'github'
    }
    return gt.latencyMs < gh.latencyMs * 0.75 ? 'gitee' : 'github'
  }
  return isChinaNetworkHint() ? 'gitee' : 'github'
}

function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0)
  }
  return 0
}

function parseReleasePayload(data) {
  if (!data || typeof data.tag_name !== 'string' || !data.tag_name.trim()) {
    return null
  }
  const version = data.tag_name.trim().replace(/^v/i, '')
  const assets = {}
  if (Array.isArray(data.assets)) {
    data.assets.forEach((asset) => {
      if (asset?.name && asset?.browser_download_url) {
        assets[asset.name] = asset.browser_download_url
      }
    })
  }
  return { version, assets }
}

function buildDirectDownloadUrl(host, assetName, ver = currentVersion) {
  if (host === 'gitee') {
    if (giteeReleaseInfo.version === ver && giteeReleaseInfo.assets[assetName]) {
      return giteeReleaseInfo.assets[assetName]
    }
    return `https://gitee.com/Tom-shushu/qshell/releases/download/v${ver}/${assetName}`
  }
  if (githubReleaseInfo.version === ver && githubReleaseInfo.assets[assetName]) {
    return githubReleaseInfo.assets[assetName]
  }
  return `https://github.com/Tomshushu/Qshell/releases/download/v${ver}/${assetName}`
}

function resolveBestDownloadUrl(host, assetName) {
  const hasGithub = githubReleaseInfo.version === currentVersion && Boolean(githubReleaseInfo.assets[assetName])
  const hasGitee = giteeReleaseInfo.version === currentVersion && Boolean(giteeReleaseInfo.assets[assetName])
  if (host === 'gitee') {
    if (hasGitee || !hasGithub) return buildDirectDownloadUrl('gitee', assetName, currentVersion)
    return buildDirectDownloadUrl('github', assetName, currentVersion)
  }
  if (hasGithub || !hasGitee) return buildDirectDownloadUrl('github', assetName, currentVersion)
  return buildDirectDownloadUrl('gitee', assetName, currentVersion)
}

function updateRouteStatusUI() {
  const dict = I18N[currentLang]
  const host = resolveEffectiveHost()
  const heroStatus = document.getElementById('hero-mirror-status')
  const dlSummary = document.getElementById('dl-route-summary')

  document.querySelectorAll('.route-pill').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-route') === routePreference)
  })

  const ghDone = probeResult.github.ok !== null
  const gtDone = probeResult.gitee.ok !== null
  const msText =
    host === 'gitee' && typeof probeResult.gitee.latencyMs === 'number'
      ? `${probeResult.gitee.latencyMs}`
      : host === 'github' && typeof probeResult.github.latencyMs === 'number'
        ? `${probeResult.github.latencyMs}`
        : ''

  if (heroStatus) {
    if (routePreference !== 'auto') {
      heroStatus.textContent = routePreference === 'gitee' ? dict.mirror_manual_gitee : dict.mirror_manual_github
    } else if (!ghDone && !gtDone) {
      heroStatus.textContent = dict.mirror_probing
    } else if (host === 'gitee' && probeResult.github.ok === false) {
      heroStatus.textContent = dict.mirror_fallback_gitee
    } else if (host === 'gitee') {
      heroStatus.textContent = msText
        ? dict.mirror_ready_gitee.replace('{ms}', msText)
        : dict.mirror_manual_gitee
    } else if (msText) {
      heroStatus.textContent = dict.mirror_ready_github.replace('{ms}', msText)
    } else {
      heroStatus.textContent = dict.mirror_fallback_github
    }
  }

  if (dlSummary) {
    if (routePreference !== 'auto') {
      dlSummary.textContent = routePreference === 'gitee' ? dict.route_manual_gitee : dict.route_manual_github
    } else if (!ghDone && !gtDone) {
      dlSummary.textContent = dict.route_auto_probing
    } else if (msText) {
      dlSummary.textContent = (host === 'gitee' ? dict.route_auto_gitee : dict.route_auto_github).replace(
        '{ms}',
        `${msText}ms`,
      )
    } else {
      dlSummary.textContent = host === 'gitee' ? dict.route_auto_gitee_plain : dict.route_auto_github_plain
    }
  }
}

function updateOSRecommendation() {
  const os = detectUserOS()
  const dict = I18N[currentLang]
  const labelEl = document.getElementById('hero-os-label')
  const heroBtn = document.getElementById('hero-primary-download')
  const host = resolveEffectiveHost()

  const osMap = {
    windows: { label: dict.hero_cta_win, file: `Qshell_${currentVersion}_x64-setup.exe` },
    macos: { label: dict.hero_cta_mac, file: `Qshell_${currentVersion}_universal.dmg` },
    linux: { label: dict.hero_cta_linux, file: `Qshell_${currentVersion}_amd64.AppImage` },
  }

  if (labelEl) labelEl.textContent = osMap[os].label
  if (heroBtn) {
    const assetName = osMap[os].file
    heroBtn.setAttribute('data-current-asset', assetName)
    heroBtn.setAttribute('href', resolveBestDownloadUrl(host, assetName))
    heroBtn.setAttribute('download', assetName)
  }

  document.querySelectorAll('.download-card').forEach((card) => {
    card.classList.toggle('is-recommended', card.getAttribute('data-os') === os)
  })
}

function updateAllDownloadLinks() {
  const host = resolveEffectiveHost()
  document.querySelectorAll('[data-version-text]').forEach((el) => {
    el.textContent = `v${currentVersion}`
  })

  document.querySelectorAll('[data-asset-template]').forEach((link) => {
    const tmpl = link.getAttribute('data-asset-template')
    if (!tmpl) return
    const assetName = tmpl.replace('{ver}', currentVersion)
    link.setAttribute('data-current-asset', assetName)
    link.setAttribute('href', resolveBestDownloadUrl(host, assetName))
    link.setAttribute('download', assetName)
  })

  updateOSRecommendation()
  updateRouteStatusUI()
}

async function probeEndpoint(fn) {
  const start = performance.now()
  try {
    const res = await fn()
    return { ok: true, latencyMs: Math.max(1, Math.round(performance.now() - start)), data: res }
  } catch {
    return { ok: false, latencyMs: null, data: null }
  }
}

async function initNetworkAndRelease() {
  try {
    const cachedRaw = sessionStorage.getItem(PROBE_CACHE_KEY)
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw)
      if (cached && Date.now() - cached.ts < PROBE_TTL_MS) {
        if (cached.version) currentVersion = cached.version
        if (cached.githubReleaseInfo) githubReleaseInfo = cached.githubReleaseInfo
        if (cached.giteeReleaseInfo) giteeReleaseInfo = cached.giteeReleaseInfo
        if (cached.probeResult) probeResult = cached.probeResult
        updateAllDownloadLinks()
        return
      }
    }
  } catch {
    /* ignore cache parse error */
  }

  const ghTask = probeEndpoint(async () => {
    const controller = new AbortController()
    const t = setTimeout(() => controller.abort(), 2400)
    try {
      const res = await fetch('https://api.github.com/repos/Tomshushu/Qshell/releases/latest', {
        signal: controller.signal,
        headers: { Accept: 'application/vnd.github+json' },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return parseReleasePayload(await res.json())
    } finally {
      clearTimeout(t)
    }
  })

  const giteeTask = probeEndpoint(async () => {
    const controller = new AbortController()
    const t = setTimeout(() => controller.abort(), 2400)
    try {
      const res = await fetch('https://gitee.com/api/v5/repos/Tom-shushu/qshell/releases/latest', {
        signal: controller.signal,
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return parseReleasePayload(await res.json())
    } finally {
      clearTimeout(t)
    }
  })

  const [ghRes, gtRes] = await Promise.all([ghTask, giteeTask])
  probeResult = {
    github: { ok: ghRes.ok, latencyMs: ghRes.latencyMs },
    gitee: { ok: gtRes.ok, latencyMs: gtRes.latencyMs },
  }

  if (ghRes.ok && ghRes.data) {
    githubReleaseInfo = ghRes.data
  }
  if (gtRes.ok && gtRes.data) {
    giteeReleaseInfo = gtRes.data
  }

  let resolvedVersion = DEFAULT_VERSION
  if (githubReleaseInfo.version && compareSemver(githubReleaseInfo.version, resolvedVersion) >= 0) {
    resolvedVersion = githubReleaseInfo.version
  }
  if (giteeReleaseInfo.version && compareSemver(giteeReleaseInfo.version, resolvedVersion) > 0) {
    resolvedVersion = giteeReleaseInfo.version
  }
  currentVersion = resolvedVersion

  try {
    sessionStorage.setItem(
      PROBE_CACHE_KEY,
      JSON.stringify({
        ts: Date.now(),
        version: currentVersion,
        githubReleaseInfo,
        giteeReleaseInfo,
        probeResult,
      }),
    )
  } catch {
    /* ignore storage error */
  }

  updateAllDownloadLinks()
}

let toastTimer = null
function showDownloadToast(assetName) {
  const toast = document.getElementById('download-toast')
  const titleEl = document.getElementById('download-toast-title')
  const subEl = document.getElementById('download-toast-sub')
  const altEl = document.getElementById('download-toast-alt')
  if (!toast || !titleEl || !subEl || !altEl) return

  const dict = I18N[currentLang]
  const host = resolveEffectiveHost()
  const altHost = host === 'gitee' ? 'github' : 'gitee'
  const ms = host === 'gitee' ? probeResult.gitee.latencyMs : probeResult.github.latencyMs
  const msText = typeof ms === 'number' ? ` · ${ms}ms` : ''

  titleEl.textContent = dict.toast_downloading.replace('{file}', assetName)
  subEl.textContent = (host === 'gitee' ? dict.toast_via_gitee : dict.toast_via_github).replace('{ms}', msText)
  altEl.textContent = altHost === 'github' ? dict.toast_switch_github : dict.toast_switch_gitee
  altEl.setAttribute('href', buildDirectDownloadUrl(altHost, assetName))
  altEl.setAttribute('download', assetName)

  toast.hidden = false
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toast.hidden = true
  }, 6500)
}

function applyTranslations() {
  const dict = I18N[currentLang]
  document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : 'en'
  document.title = dict.page_title

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n')
    if (!key || !dict[key]) return
    if (key === 'faq_a2' || key === 'faq_a3') {
      el.innerHTML = dict[key]
    } else {
      el.textContent = dict[key]
    }
  })

  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder')
    if (key && dict[key]) el.setAttribute('placeholder', dict[key])
  })

  const langBtn = document.getElementById('lang-toggle-btn')
  if (langBtn) langBtn.textContent = currentLang === 'zh' ? 'EN' : '中文'

  setActiveScreen(activeScreen)
  updateAllDownloadLinks()
  updateCycleHud()
}

/* Gallery & Lightbox */
const SCREEN_META = [
  { id: 'dashboard', img: './assets/screens/dashboard.png', titleKey: 'screen_dashboard', captionKey: 'screen_dashboard_caption' },
  { id: 'terminal-theme', img: './assets/screens/terminal-themes.png', titleKey: 'screen_terminal_theme', captionKey: 'screen_terminal_theme_caption' },
  { id: 'split', img: './assets/screens/split-panes.png', titleKey: 'screen_split', captionKey: 'screen_split_caption' },
  { id: 'monitor', img: './assets/screens/monitoring.png', titleKey: 'screen_monitor', captionKey: 'screen_monitor_caption' },
  { id: 'connection', img: './assets/screens/new-connection.png', titleKey: 'screen_connection', captionKey: 'screen_connection_caption' },
  { id: 'ai', img: null, titleKey: 'screen_ai', captionKey: 'screen_ai_caption' },
]

function setActiveScreen(screen) {
  const item = SCREEN_META.find((s) => s.id === screen)
  if (!item) return
  activeScreen = screen

  document.querySelectorAll('.screen-tab').forEach((tab) => {
    const active = tab.getAttribute('data-screen') === screen
    tab.classList.toggle('is-active', active)
    tab.setAttribute('aria-selected', active ? 'true' : 'false')
  })

  document.querySelectorAll('.screen-panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.getAttribute('data-screen-panel') === screen)
  })

  const captionEl = document.getElementById('active-screen-caption')
  if (captionEl) captionEl.textContent = I18N[currentLang][item.captionKey] || ''

  const zoomBtn = document.getElementById('screen-zoom-btn')
  if (zoomBtn) zoomBtn.hidden = !item.img
}

let lightboxIdx = 0
function openLightboxByScreen(screenId) {
  const zoomable = SCREEN_META.filter((s) => s.img)
  const found = zoomable.findIndex((s) => s.id === screenId)
  lightboxIdx = found >= 0 ? found : 0
  renderLightbox()
  const backdrop = document.getElementById('lightbox-backdrop')
  if (backdrop) backdrop.hidden = false
}

function renderLightbox() {
  const zoomable = SCREEN_META.filter((s) => s.img)
  const item = zoomable[lightboxIdx % zoomable.length]
  if (!item) return
  const dict = I18N[currentLang]
  const img = document.getElementById('lightbox-img')
  const title = document.getElementById('lightbox-title')
  const caption = document.getElementById('lightbox-caption')
  if (img) img.setAttribute('src', item.img)
  if (title) title.textContent = dict[item.titleKey] || item.id
  if (caption) caption.textContent = dict[item.captionKey] || ''
}

function closeLightbox() {
  const backdrop = document.getElementById('lightbox-backdrop')
  if (backdrop) backdrop.hidden = true
}

function setActiveStyle(button) {
  if (!button) return
  const color = button.getAttribute('data-color') || '#e95420'
  const surface = button.getAttribute('data-surface') || '#2c1623'
  const name = button.getAttribute('data-name') || 'Ubuntu'
  const mode = button.getAttribute('data-mode') || 'Dark'
  document.querySelectorAll('.style-swatch').forEach((swatch) => {
    swatch.classList.toggle('is-active', swatch === button)
    swatch.setAttribute('aria-pressed', swatch === button ? 'true' : 'false')
  })
  const preview = document.getElementById('style-preview')
  const previewName = document.getElementById('style-preview-name')
  const previewMode = document.getElementById('style-preview-mode')
  if (preview) {
    preview.style.setProperty('--style-accent', color)
    preview.style.setProperty('--style-surface', surface)
  }
  if (previewName) previewName.textContent = name
  if (previewMode) previewMode.textContent = mode
}

/* Workbench Scenes */
const SCENE_ORDER = ['markov', 'split', 'sftp', 'e2ee']

function updateCycleHud() {
  const chip = document.getElementById('cycle-state-chip')
  if (!chip) return
  const dict = I18N[currentLang]
  chip.textContent = autoCycleLocked || hoverPaused ? dict.hud_paused : dict.hud_auto
}

function setActiveScene(scene, lockAuto = false) {
  if (!SCENE_ORDER.includes(scene)) return
  activeScene = scene
  if (lockAuto) {
    autoCycleLocked = true
    document.querySelector('.scene-tabs')?.classList.add('is-paused')
    if (autoCycleTimer) clearInterval(autoCycleTimer)
    updateCycleHud()
  }

  document.querySelectorAll('.scene-tab').forEach((tab) => {
    const active = tab.getAttribute('data-scene') === scene
    tab.classList.toggle('is-active', active)
    tab.setAttribute('aria-selected', active ? 'true' : 'false')
  })

  document.querySelectorAll('.win-tab[data-win-scene]').forEach((tab) => {
    tab.classList.toggle('win-tab--active', tab.getAttribute('data-win-scene') === scene)
  })

  document.querySelectorAll('.scene-panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.getAttribute('data-scene-panel') === scene)
  })
}

function startSceneAutoCycle() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  if (autoCycleTimer) clearInterval(autoCycleTimer)
  autoCycleTimer = setInterval(() => {
    if (autoCycleLocked || hoverPaused) return
    const nextIdx = (SCENE_ORDER.indexOf(activeScene) + 1) % SCENE_ORDER.length
    setActiveScene(SCENE_ORDER[nextIdx], false)
  }, 7000)
}

/* Interactive Terminal & Live Markov Predictor */
let currentPresetIdx = 0
let currentFullPrediction = ''
const termHistory = []
let termHistoryCursor = -1

function appendTermLine(cls, text) {
  const out = document.getElementById('markov-term-output')
  if (!out) return
  const line = document.createElement('div')
  line.className = cls
  line.textContent = text
  out.appendChild(line)
  while (out.children.length > 9) {
    out.removeChild(out.firstChild)
  }
  out.scrollTop = out.scrollHeight
}

function syncTerminalPrediction(value) {
  const typedEl = document.getElementById('markov-typed')
  const ghostEl = document.getElementById('markov-ghost')
  const confEl = document.getElementById('markov-confidence')
  if (!typedEl || !ghostEl || !confEl) return

  typedEl.textContent = value
  const lower = value.toLowerCase()
  const rule = lower
    ? MARKOV_LIVE_RULES.find((r) => r.full.startsWith(lower) || (lower.startsWith(r.match) && r.full.startsWith(lower)))
    : null

  if (rule && rule.full.length > value.length) {
    currentFullPrediction = rule.full
    ghostEl.textContent = rule.full.slice(value.length)
    confEl.textContent = rule.conf
  } else if (!value) {
    const preset = MARKOV_PRESETS[currentPresetIdx]
    currentFullPrediction = `${preset.typed}${preset.ghost}`
    ghostEl.textContent = currentFullPrediction
    confEl.textContent = preset.confidence
  } else {
    currentFullPrediction = ''
    ghostEl.textContent = ''
    confEl.textContent = '0ms'
  }
}

function loadMarkovPreset(idx) {
  currentPresetIdx = idx
  const preset = MARKOV_PRESETS[idx]
  const input = document.getElementById('markov-live-input')
  const typedEl = document.getElementById('markov-typed')
  const ghostEl = document.getElementById('markov-ghost')
  const confEl = document.getElementById('markov-confidence')
  if (!input || !typedEl || !ghostEl || !confEl) return

  document.querySelectorAll('.preset-chip').forEach((chip) => {
    chip.classList.toggle('is-selected', Number(chip.getAttribute('data-preset')) === idx)
  })

  input.value = preset.typed
  typedEl.textContent = preset.typed
  ghostEl.textContent = preset.ghost
  confEl.textContent = preset.confidence
  currentFullPrediction = `${preset.typed}${preset.ghost}`
}

function executeTerminalCommand(cmd) {
  const clean = cmd.trim()
  if (!clean) return
  termHistory.unshift(clean)
  termHistoryCursor = -1
  appendTermLine('term-line--cmd', `ops@prod-01:~/deploy$ ${clean}`)

  const matchedPreset = MARKOV_PRESETS.find((p) => `${p.typed}${p.ghost}` === clean)
  if (matchedPreset) {
    matchedPreset.out.forEach((item) => appendTermLine(item.cls, item.text))
  } else if (clean.startsWith('cd ')) {
    const dir = clean.slice(3).trim() || '~'
    const cwdEl = document.getElementById('markov-cwd-text')
    if (cwdEl) cwdEl.textContent = dir.startsWith('/') || dir.startsWith('~') ? dir : `~/deploy/qshell-prod/${dir}`
    appendTermLine('term-line--ok', `[OSC-7] working directory updated -> ${cwdEl?.textContent || dir}`)
  } else if (clean.startsWith('git')) {
    appendTermLine('term-line--ok', '## develop...origin/develop (clean working tree)')
  } else if (clean.startsWith('kubectl')) {
    appendTermLine('term-line--ok', 'kube-system   qshell-agent-7d9f   1/1   Running   0   14d')
  } else if (clean.startsWith('cargo')) {
    appendTermLine('term-line--ok', 'test result: ok. 357 passed; 0 failed (finished in 0.41s)')
  } else {
    appendTermLine('term-line--out', `Executed locally in simulated shell: "${clean}" (0ms overhead)`)
  }
}

function acceptMarkovCompletion() {
  const input = document.getElementById('markov-live-input')
  if (!input) return
  if (currentFullPrediction && input.value !== currentFullPrediction) {
    input.value = currentFullPrediction
    syncTerminalPrediction(input.value)
    return
  }
  const cmd = input.value.trim() || currentFullPrediction
  executeTerminalCommand(cmd)
  currentPresetIdx = (currentPresetIdx + 1) % MARKOV_PRESETS.length
  loadMarkovPreset(currentPresetIdx)
}

/* Telemetry & WebGL Guard */
const sparkValues = [22, 26, 21, 30, 35, 29, 38, 44, 39, 46, 41, 50, 44, 38, 45, 52, 47, 43]
const LOG_POOL = [
  ['info', 'systemd[1]: Started qshell-edge-gateway.service'],
  ['ok', 'ssh-transport: multiplexer channel #4 ready (11.2ms)'],
  ['info', 'sftp-pool: concurrent chunk transfer active (4 workers)'],
  ['ok', 'metrics-probe: SSH telemetry sampled cleanly'],
  ['info', 'osc7-tracker: cwd updated -> /var/log/nginx'],
  ['ok', 'webgl-guard: 3/8 GPU slots active, background tabs on DOM'],
]
let logCounter = 0

function renderSparkline() {
  const lineEl = document.getElementById('hud-spark-line')
  const areaEl = document.getElementById('hud-spark-area')
  if (!lineEl || !areaEl) return
  const w = 220
  const h = 42
  const max = 65
  const pts = sparkValues.map((v, i) => {
    const x = (i / (sparkValues.length - 1)) * w
    const y = h - Math.max(4, (v / max) * (h - 6))
    return [x.toFixed(1), y.toFixed(1)]
  })
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0]},${p[1]}`).join(' ')
  lineEl.setAttribute('d', d)
  areaEl.setAttribute('d', `${d} L${w},${h} L0,${h} Z`)
}

function tickTelemetry() {
  const cpuEl = document.getElementById('hud-cpu')
  const cpuBar = document.getElementById('hud-cpu-bar')
  const netEl = document.getElementById('hud-net')
  const ramHud = document.getElementById('ram-hud-chip')
  const stream = document.getElementById('split-log-stream')

  const cpu = (14 + Math.random() * 14).toFixed(1)
  const net = (10 + Math.random() * 16).toFixed(1)
  const ram = (57.6 + Math.random() * 2.4).toFixed(1)

  if (cpuEl) cpuEl.textContent = `${cpu}%`
  if (cpuBar) cpuBar.style.width = `${Math.min(90, Number(cpu))}%`
  if (netEl) netEl.textContent = `${net} MB/s`
  if (ramHud) ramHud.textContent = `RAM ${ram} MB`

  sparkValues.shift()
  sparkValues.push(18 + Math.random() * 38)
  renderSparkline()

  if (stream) {
    const [kind, msg] = LOG_POOL[logCounter % LOG_POOL.length]
    logCounter += 1
    const ts = new Date().toTimeString().slice(0, 8)
    const row = document.createElement('div')
    row.className = 'log-line'
    row.innerHTML = `<span class="ts">${ts}</span> <span class="${kind}">${msg}</span>`
    stream.appendChild(row)
    while (stream.children.length > 12) {
      stream.removeChild(stream.firstChild)
    }
  }
}

/* Interactive WebGL LRU Slot Simulator (max 3 GPU contexts) */
let gpuSlots = [true, true, true, false]
let lruQueue = [0, 1, 2]
function focusWebglSlot(slotIdx) {
  setActiveScene('split', true)
  if (!gpuSlots[slotIdx]) {
    const evicted = lruQueue.shift()
    if (typeof evicted === 'number') gpuSlots[evicted] = false
    gpuSlots[slotIdx] = true
    lruQueue.push(slotIdx)
  } else {
    lruQueue = lruQueue.filter((id) => id !== slotIdx)
    lruQueue.push(slotIdx)
  }
  document.querySelectorAll('#webgl-slots .webgl-slot').forEach((btn, idx) => {
    const isGpu = gpuSlots[idx]
    btn.classList.toggle('is-gpu', isGpu)
    btn.classList.toggle('is-dom', !isGpu)
    const codeEl = btn.querySelector('code')
    if (codeEl) codeEl.textContent = isGpu ? 'GPU' : 'DOM LRU'
  })
}

/* Real Browser WebCrypto E2EE Cipher */
async function updateE2eeDigest(secret) {
  const outEl = document.getElementById('cipher-stream')
  if (!outEl) return
  const text = secret || 'Qshell-Empty'
  try {
    if (window.crypto?.subtle) {
      const buf = new TextEncoder().encode(text)
      const digest = await window.crypto.subtle.digest('SHA-256', buf)
      const hex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
      outEl.textContent = `v1:${hex.slice(0, 6)}:${hex.slice(6, 18)}…`
      return
    }
  } catch {
    /* fallback below */
  }
  const pseudo = Array.from(text)
    .reduce((acc, ch) => ((acc * 33) ^ ch.charCodeAt(0)) >>> 0, 5381)
    .toString(16)
    .padStart(8, '0')
  outEl.textContent = `v1:${pseudo.slice(0, 6)}:e41b09…`
}

/* Command Palette */
function getPaletteActions() {
  const os = detectUserOS()
  const zh = currentLang === 'zh'
  return [
    {
      label: zh ? `直接下载当前系统安装包 (${os})` : `Direct download for ${os}`,
      hint: 'Enter',
      run: () => document.getElementById('hero-primary-download')?.click(),
    },
    {
      label: zh ? '查看真实应用截图与风格引擎' : 'Open UI gallery & Style Lab',
      hint: '#screens',
      run: () => document.getElementById('screens')?.scrollIntoView({ behavior: 'smooth' }),
    },
    {
      label: zh ? '演示 1：0ms 本地马尔可夫预测' : 'Demo: 0ms Markov Prediction',
      hint: '#workbench',
      run: () => {
        setActiveScene('markov', true)
        document.getElementById('workbench')?.scrollIntoView({ behavior: 'smooth' })
      },
    },
    {
      label: zh ? '演示 2：多路分屏 & WebGL 调度' : 'Demo: Split Panes & WebGL Guard',
      hint: '#workbench',
      run: () => {
        setActiveScene('split', true)
        document.getElementById('workbench')?.scrollIntoView({ behavior: 'smooth' })
      },
    },
    {
      label: zh ? '演示 3：SFTP & 原生文档直览' : 'Demo: SFTP & Doc Preview',
      hint: '#workbench',
      run: () => {
        setActiveScene('sftp', true)
        document.getElementById('workbench')?.scrollIntoView({ behavior: 'smooth' })
      },
    },
    {
      label: zh ? '演示 4：零知识 E2EE 实时加密' : 'Demo: Zero-Knowledge E2EE',
      hint: '#workbench',
      run: () => {
        setActiveScene('e2ee', true)
        document.getElementById('workbench')?.scrollIntoView({ behavior: 'smooth' })
      },
    },
    {
      label: zh ? '切换下载路线：智能自动 / GitHub / Gitee' : 'Jump to Download Route Selector',
      hint: '#download',
      run: () => document.getElementById('download')?.scrollIntoView({ behavior: 'smooth' }),
    },
    {
      label: zh ? '切换界面语言 (中文 / EN)' : 'Switch Language (EN / 中文)',
      hint: 'i18n',
      run: () => {
        currentLang = currentLang === 'zh' ? 'en' : 'zh'
        try { localStorage.setItem(LANG_STORAGE_KEY, currentLang) } catch {}
        applyTranslations()
      },
    },
    {
      label: zh ? '复制 git clone 命令' : 'Copy git clone command',
      hint: 'Clipboard',
      run: () => document.getElementById('copy-clone-btn')?.click(),
    },
  ]
}

let paletteIndex = 0
let filteredPalette = []

function renderPaletteList(query = '') {
  const listEl = document.getElementById('palette-list')
  if (!listEl) return
  const q = query.trim().toLowerCase()
  const actions = getPaletteActions()
  filteredPalette = q
    ? actions.filter((a) => a.label.toLowerCase().includes(q) || a.hint.toLowerCase().includes(q))
    : actions
  paletteIndex = Math.min(paletteIndex, Math.max(0, filteredPalette.length - 1))

  listEl.innerHTML = ''
  filteredPalette.forEach((action, idx) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `palette__item${idx === paletteIndex ? ' is-active' : ''}`
    btn.innerHTML = `<span>${action.label}</span><span class="palette__hint">${action.hint}</span>`
    btn.addEventListener('click', () => {
      closePalette()
      action.run()
    })
    listEl.appendChild(btn)
  })
}

function openPalette() {
  const backdrop = document.getElementById('palette-backdrop')
  const input = document.getElementById('palette-input')
  if (!backdrop || !input) return
  paletteIndex = 0
  backdrop.hidden = false
  input.value = ''
  renderPaletteList('')
  requestAnimationFrame(() => input.focus())
}

function closePalette() {
  const backdrop = document.getElementById('palette-backdrop')
  if (backdrop) backdrop.hidden = true
}

/* Scroll Progress + ScrollSpy */
function updateScrollHud() {
  const bar = document.getElementById('scroll-progress')
  const docHeight = document.documentElement.scrollHeight - window.innerHeight
  if (bar && docHeight > 0) {
    const pct = Math.min(100, Math.max(0, (window.scrollY / docHeight) * 100))
    bar.style.width = `${pct.toFixed(1)}%`
  }

  const sections = ['screens', 'workbench', 'architecture', 'download', 'faq']
  let current = ''
  const marker = window.scrollY + 140
  sections.forEach((id) => {
    const el = document.getElementById(id)
    if (el && el.offsetTop <= marker) current = id
  })

  document.querySelectorAll('.nav-links a[data-nav-target]').forEach((link) => {
    link.classList.toggle('is-active', link.getAttribute('data-nav-target') === current)
  })
}

/* Init */
document.addEventListener('DOMContentLoaded', () => {
  const urlLang = new URLSearchParams(window.location.search).get('lang')
  let savedLang = null
  let savedRoute = null
  try {
    savedLang = localStorage.getItem(LANG_STORAGE_KEY)
    savedRoute = sessionStorage.getItem(ROUTE_STORAGE_KEY)
  } catch {
    /* ignore storage error */
  }
  if (urlLang === 'zh' || urlLang === 'en') {
    currentLang = urlLang
  } else if (savedLang === 'zh' || savedLang === 'en') {
    currentLang = savedLang
  }
  if (savedRoute === 'auto' || savedRoute === 'github' || savedRoute === 'gitee') {
    routePreference = savedRoute
  }

  const modKeyEl = document.getElementById('mod-key')
  if (modKeyEl && detectUserOS() === 'macos') {
    modKeyEl.textContent = 'Cmd'
  }

  applyTranslations()
  initNetworkAndRelease()
  updateScrollHud()

  // Initial Terminal
  appendTermLine('term-line--out', 'Connected to prod-01 (SSH-2.0 · OpenSSH 9.6 · RTT 11ms)')
  appendTermLine('term-line--ok', 'Local Markov graph hydrated (7 workflow priors, 0ms inference)')
  loadMarkovPreset(0)

  // Initial Telemetry & Sparkline
  renderSparkline()
  for (let i = 0; i < 6; i += 1) tickTelemetry()
  setInterval(tickTelemetry, 2200)

  // Initial E2EE digest
  const e2eeInput = document.getElementById('e2ee-demo-input')
  if (e2eeInput) {
    updateE2eeDigest(e2eeInput.value)
    e2eeInput.addEventListener('input', (e) => {
      updateE2eeDigest(e.target.value)
    })
  }

  // Direct download feedback toast
  document.querySelectorAll('[data-direct-download]').forEach((link) => {
    link.addEventListener('click', () => {
      const asset = link.getAttribute('data-current-asset')
      if (asset) showDownloadToast(asset)
    })
  })
  document.getElementById('download-toast-close')?.addEventListener('click', () => {
    const toast = document.getElementById('download-toast')
    if (toast) toast.hidden = true
  })

  // Route selector pills
  document.querySelectorAll('.route-pill[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-route')
      if (!next) return
      routePreference = next
      try { sessionStorage.setItem(ROUTE_STORAGE_KEY, routePreference) } catch {}
      updateAllDownloadLinks()
    })
  })

  // Mobile nav drawer
  const mobileBtn = document.getElementById('mobile-menu-btn')
  const mobileNav = document.getElementById('mobile-nav')
  mobileBtn?.addEventListener('click', () => {
    if (!mobileNav) return
    const nextHidden = !mobileNav.hidden
    mobileNav.hidden = nextHidden
    mobileBtn.setAttribute('aria-expanded', nextHidden ? 'false' : 'true')
  })
  mobileNav?.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      mobileNav.hidden = true
      mobileBtn?.setAttribute('aria-expanded', 'false')
    })
  })

  // Gallery screen switching & prev/next
  document.querySelectorAll('.screen-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const screen = tab.getAttribute('data-screen')
      if (screen) setActiveScreen(screen)
    })
  })
  document.getElementById('screen-prev-btn')?.addEventListener('click', () => {
    const idx = SCREEN_META.findIndex((s) => s.id === activeScreen)
    const prev = (idx - 1 + SCREEN_META.length) % SCREEN_META.length
    setActiveScreen(SCREEN_META[prev].id)
  })
  document.getElementById('screen-next-btn')?.addEventListener('click', () => {
    const idx = SCREEN_META.findIndex((s) => s.id === activeScreen)
    const next = (idx + 1) % SCREEN_META.length
    setActiveScreen(SCREEN_META[next].id)
  })

  // Lightbox handlers
  document.getElementById('hero-showcase-trigger')?.addEventListener('click', () => openLightboxByScreen('dashboard'))
  document.getElementById('screen-zoom-btn')?.addEventListener('click', () => openLightboxByScreen(activeScreen))
  document.querySelectorAll('.zoomable-screen').forEach((img) => {
    img.addEventListener('click', () => {
      const panel = img.closest('.screen-panel')
      const screenId = panel?.getAttribute('data-screen-panel') || activeScreen
      openLightboxByScreen(screenId)
    })
  })
  const lbBackdrop = document.getElementById('lightbox-backdrop')
  lbBackdrop?.addEventListener('click', (e) => {
    if (e.target === lbBackdrop) closeLightbox()
  })
  document.getElementById('lightbox-close')?.addEventListener('click', closeLightbox)
  document.getElementById('lightbox-prev')?.addEventListener('click', () => {
    const zoomable = SCREEN_META.filter((s) => s.img)
    lightboxIdx = (lightboxIdx - 1 + zoomable.length) % zoomable.length
    renderLightbox()
  })
  document.getElementById('lightbox-next')?.addEventListener('click', () => {
    const zoomable = SCREEN_META.filter((s) => s.img)
    lightboxIdx = (lightboxIdx + 1) % zoomable.length
    renderLightbox()
  })

  // UI style palette
  document.querySelectorAll('.style-swatch').forEach((swatch) => {
    swatch.addEventListener('click', () => setActiveStyle(swatch))
  })
  const initialStyle = document.querySelector('.style-swatch.is-active')
  if (initialStyle) setActiveStyle(initialStyle)

  // Workbench scene tabs & titlebar window tabs
  document.querySelectorAll('.scene-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const scene = tab.getAttribute('data-scene')
      if (scene) setActiveScene(scene, true)
    })
  })
  document.querySelectorAll('.win-tab[data-win-scene]').forEach((tab) => {
    tab.addEventListener('click', () => {
      const scene = tab.getAttribute('data-win-scene')
      if (scene) setActiveScene(scene, true)
    })
  })

  const appWindow = document.getElementById('app-window')
  appWindow?.addEventListener('mouseenter', () => {
    hoverPaused = true
    document.querySelector('.scene-tabs')?.classList.add('is-paused')
    updateCycleHud()
  })
  appWindow?.addEventListener('mouseleave', () => {
    hoverPaused = false
    if (!autoCycleLocked) {
      document.querySelector('.scene-tabs')?.classList.remove('is-paused')
    }
    updateCycleHud()
  })
  appWindow?.addEventListener('focusin', () => {
    hoverPaused = true
    document.querySelector('.scene-tabs')?.classList.add('is-paused')
    updateCycleHud()
  })
  startSceneAutoCycle()

  // Live terminal input & Markov completion
  const liveInput = document.getElementById('markov-live-input')
  liveInput?.addEventListener('input', (e) => {
    setActiveScene('markov', true)
    syncTerminalPrediction(e.target.value)
  })
  liveInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault()
      setActiveScene('markov', true)
      acceptMarkovCompletion()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      setActiveScene('markov', true)
      executeTerminalCommand(liveInput.value)
      liveInput.value = ''
      syncTerminalPrediction('')
    } else if (e.key === 'ArrowUp' && termHistory.length > 0) {
      e.preventDefault()
      termHistoryCursor = Math.min(termHistory.length - 1, termHistoryCursor + 1)
      liveInput.value = termHistory[termHistoryCursor]
      syncTerminalPrediction(liveInput.value)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      termHistoryCursor = Math.max(-1, termHistoryCursor - 1)
      liveInput.value = termHistoryCursor >= 0 ? termHistory[termHistoryCursor] : ''
      syncTerminalPrediction(liveInput.value)
    }
  })

  document.querySelectorAll('.preset-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      setActiveScene('markov', true)
      loadMarkovPreset(Number(chip.getAttribute('data-preset') || 0))
      liveInput?.focus()
    })
  })
  document.getElementById('markov-accept-btn')?.addEventListener('click', () => {
    setActiveScene('markov', true)
    acceptMarkovCompletion()
  })

  // WebGL LRU interactive slots
  document.querySelectorAll('#webgl-slots .webgl-slot').forEach((btn, idx) => {
    btn.addEventListener('click', () => focusWebglSlot(idx))
  })

  // SFTP clickable file rows
  document.querySelectorAll('.sftp-row').forEach((row) => {
    row.addEventListener('click', () => {
      const key = row.getAttribute('data-file')
      if (!key || !SFTP_PREVIEWS[key]) return
      setActiveScene('sftp', true)
      document.querySelectorAll('.sftp-row').forEach((r) => r.classList.remove('is-selected'))
      row.classList.add('is-selected')
      const previewCode = document.getElementById('sftp-preview-code')
      const previewMeta = document.getElementById('sftp-preview-meta')
      const transferLabel = document.getElementById('sftp-transfer-label')
      const speedEl = document.getElementById('sftp-speed')
      if (previewCode) previewCode.innerHTML = SFTP_PREVIEWS[key].html
      if (previewMeta) previewMeta.textContent = SFTP_PREVIEWS[key].meta
      if (transferLabel) transferLabel.textContent = SFTP_PREVIEWS[key].transfer
      if (speedEl) speedEl.textContent = SFTP_PREVIEWS[key].speed
    })
  })

  // Language switcher
  document.getElementById('lang-toggle-btn')?.addEventListener('click', () => {
    currentLang = currentLang === 'zh' ? 'en' : 'zh'
    try { localStorage.setItem(LANG_STORAGE_KEY, currentLang) } catch {}
    applyTranslations()
  })

  // Copy clone button
  document.getElementById('copy-clone-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('copy-clone-btn')
    const cmd = document.getElementById('clone-command-text')?.textContent || ''
    try {
      await navigator.clipboard.writeText(cmd)
      if (btn) {
        btn.textContent = I18N[currentLang].copied_btn
        setTimeout(() => {
          btn.textContent = I18N[currentLang].copy_btn
        }, 1800)
      }
    } catch {
      /* ignore clipboard error */
    }
  })

  // Bento Card Spotlight
  document.getElementById('bento-grid')?.addEventListener('pointermove', (e) => {
    const card = e.target.closest('.bento-card')
    if (!card) return
    const rect = card.getBoundingClientRect()
    card.style.setProperty('--mx', `${e.clientX - rect.left}px`)
    card.style.setProperty('--my', `${e.clientY - rect.top}px`)
  })

  // Command Palette
  document.getElementById('open-palette-btn')?.addEventListener('click', openPalette)
  const backdrop = document.getElementById('palette-backdrop')
  const input = document.getElementById('palette-input')
  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) closePalette()
  })
  input?.addEventListener('input', (e) => {
    paletteIndex = 0
    renderPaletteList(e.target.value)
  })

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      if (backdrop?.hidden) openPalette()
      else closePalette()
      return
    }
    if (!lbBackdrop?.hidden) {
      if (e.key === 'Escape') closeLightbox()
      else if (e.key === 'ArrowLeft') document.getElementById('lightbox-prev')?.click()
      else if (e.key === 'ArrowRight') document.getElementById('lightbox-next')?.click()
      return
    }
    if (!backdrop?.hidden) {
      if (e.key === 'Escape') {
        closePalette()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        paletteIndex = (paletteIndex + 1) % Math.max(1, filteredPalette.length)
        renderPaletteList(input?.value || '')
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        paletteIndex =
          (paletteIndex - 1 + Math.max(1, filteredPalette.length)) %
          Math.max(1, filteredPalette.length)
        renderPaletteList(input?.value || '')
      } else if (e.key === 'Enter' && filteredPalette[paletteIndex]) {
        e.preventDefault()
        const target = filteredPalette[paletteIndex]
        closePalette()
        target.run()
      }
      return
    }
  })

  // Scroll listener (RAF throttled)
  let scrollTicking = false
  window.addEventListener(
    'scroll',
    () => {
      if (scrollTicking) return
      scrollTicking = true
      requestAnimationFrame(() => {
        scrollTicking = false
        updateScrollHud()
      })
    },
    { passive: true },
  )

  // Scroll Reveal Observer
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible')
          io.unobserve(entry.target)
        }
      })
    },
    { threshold: 0.08, rootMargin: '0px 0px -30px 0px' },
  )
  document.querySelectorAll('.reveal').forEach((el) => io.observe(el))
})
