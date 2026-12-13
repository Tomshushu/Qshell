const DEFAULT_VERSION = '1.0.26'
let currentVersion = DEFAULT_VERSION
let latestReleaseAssetNames = null
let currentLang = 'en'
let activeScene = 'markov'
let autoCyclePaused = false
let autoCycleTimer = null

const I18N = {
  zh: {
    page_title: 'Qshell — 极致轻量的 Rust 桌面终端与全栈运维工作台',
    nav_screens: '真实界面',
    nav_demo: '交互演示',
    nav_features: '核心工程',
    nav_protocols: '协议矩阵',
    nav_download: '下载安装',
    nav_cmd: '命令面板',
    hero_badge_prefix: 'Tauri 2 + Rust 原生内核 · Apache-2.0 开源',
    hero_badge_mem: '闲置 ~60MB 内存',
    hero_title_1: '轻到像命令行，',
    hero_title_2: '强到全栈运维工作台。',
    hero_subtitle:
      'AI 运维助手按标签页独立工作，50 套终端主题与 9 种界面风格随时切换。多协议终端、0ms 本地命令预测、SFTP 原生预览与零知识 E2EE 同步，全部装进一个毫秒级 Rust 桌面引擎。',
    hero_cta_default: '下载桌面端',
    hero_cta_win: '下载 Windows 安装包',
    hero_cta_mac: '下载 macOS (.dmg)',
    hero_cta_linux: '下载 Linux (.AppImage)',
    hero_cta_gitee: 'Gitee 镜像下载',
    hero_cta_github: 'GitHub 源码',
    stat_ram: '闲置内存占用',
    stat_markov: '本地马尔可夫推断',
    stat_protocols: '原生支持运维协议',
    stat_themes: '预设终端主题',
    stat_styles: '可切换界面风格',
    stat_crypto: 'Vault 与云漫游加密',
    screens_eyebrow: 'REAL PRODUCT INTERFACE',
    screens_title: '这就是 Qshell 的真实界面，不是想象出来的效果图',
    screens_desc: '直接打开真实工作台：首页仪表盘、终端主题、无限分屏、SSH 通道监控、连接对话框，以及 AI 运维助手。',
    screen_dashboard: '首页仪表盘',
    screen_terminal_theme: '终端主题',
    screen_split: '多路分屏',
    screen_monitor: '系统监控',
    screen_connection: '新建连接',
    screen_ai: 'AI 运维',
    screen_window_title: 'Qshell · 真实工作台',
    screen_window_hint: '来自桌面客户端的真实截图',
    screen_dashboard_caption: '首页仪表盘 · 分组服务器卡片、一键连接、标签筛选与搜索。',
    screen_terminal_theme_caption: '终端主题弹窗 · 50 套内置预设、自定义配色、背景媒体与透明度。',
    screen_split_caption: '递归分屏 · 每个窗格保留独立终端会话与主题。',
    screen_monitor_caption: 'SSH 通道监控 · 通过 SSH 采集 CPU、内存、磁盘 IO、网络与进程排行。',
    screen_connection_caption: '连接对话框 · SSH、Windows、网络设备、BMC、串口与本地 Shell 统一入口。',
    screen_ai_caption: 'AI 助手场景：基于真实终端截图还原，面板样式与当前应用保持一致。',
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
    style_lab_title: '9 种界面风格 · 50 套终端主题，随时切换',
    style_lab_desc: '点击下方色板体验 Qshell 界面风格引擎注册的真实主色；终端主题支持按窗格独立切换。',
    style_lab_preview: '当前风格',
    wb_eyebrow: 'INTERACTIVE WORKBENCH',
    wb_title: '把真实工作流搬进浏览器里试玩',
    wb_desc:
      '点击下方四个场景切换，或直接在模拟终端里点按推荐命令 / Tab 键体验本地预测与动态调度。',
    tab_markov: '0ms 马尔可夫预测',
    tab_split: '多路分屏 & WebGL 调度',
    tab_sftp: 'SFTP & 原生文档预览',
    tab_e2ee: '零知识 E2EE & 密库',
    markov_try: '试试点一下或按 Tab 补全：',
    webgl_caption: '超出并发配额自动 LRU 剥离后台上下文并无缝降级 DOM，杜绝浏览器互相驱逐死循环。',
    sftp_preview_badge: '免外部软件原生预览',
    e2ee_n1_t: 'OS Keychain + Rust Vault',
    e2ee_n1_d: '密钥与 Token 全程留存在受保护 SQLite 密库，绝不以明文落入 localStorage。',
    e2ee_n2_t: '端侧零知识封装',
    e2ee_n2_d: '加密完全在本地设备完成，同步主密码永远不离开你的电脑。',
    e2ee_n3_t: 'GitHub / Gitee 私有漫游',
    e2ee_n3_d: '借助你自己的私有仓库跨设备恢复，无第三方中心云端存储。',
    feat_eyebrow: 'CRAFTED FOR REAL OPS',
    feat_title: '不止界面克制，工程细节也经得起推敲',
    f1_title: 'Tauri 2 + Rust 原生引擎',
    f1_desc: '闲置仅 ~60MB 内存，毫秒级冷启动；高频终端会话录制下沉至 Rust 后台 64KB BufWriter 线程，万行刷屏界面不掉帧。',
    f2_title: '0ms 本地马尔可夫命令预测',
    f2_desc: '结合 OSC-7 工作目录感知与一阶状态转移模型，完全离线推断（0 Token 费用），涉密内网与断网机房照常可用。',
    f3_title: 'WebGL 熔断调度与资源防泄漏',
    f3_desc: '严格限制并发 WebGL 上下文配额并按 LRU 回收后台标签；应用退出与崩溃兜底回收临时证书、子进程树与 Blob URL。',
    f4_title: '现代 SFTP 与原生文档直览',
    f4_desc: '双栏胶囊面包屑导航、高并发目录树传输与断点续传，无需本地安装 Office 或阅读器即可直接预览 docx/xlsx/pptx/pdf。',
    f5_title: '基于 SSH 通道的深度系统监控',
    f5_desc: '通过已有 SSH 通道采集 CPU、内存、磁盘 IO 与网络吞吐；内置 Systemd 服务管理、进程树与 Docker 容器编排。',
    f6_title: '可扩展 MCP 运维插件中枢',
    f6_desc: '开箱内置 Docker / JVM / K8s / Nginx / Linux 排障能力，并支持接入任意标准 Stdio / HTTP MCP Server，配合 DLP 出向脱敏。',
    f7_title: 'AI 运维助手 · 按标签页隔离',
    f7_desc: '用自然语言发起诊断、查看建议的只读命令，并让首页与每个终端标签页的助手窗口互不干扰。',
    f8_title: '50 套终端主题 · 9 种界面风格',
    f8_desc: '终端配色、背景媒体与应用级设计语言均可实时切换，从 Apple、Nord 到 Cyberpunk 与 Retro CRT。',
    proto_eyebrow: 'FULL-STACK PROTOCOL HUB',
    proto_title: '从云主机到机房带外口，一个工作台收齐',
    proto_ssh: 'SSH / ProxyJump / 隧道',
    proto_serial: 'Serial / COM 工业串口',
    proto_bmc: 'BMC Redfish 带外管理',
    proto_auth: 'PKCS#11 智能卡 · Kerberos SSO · CA 证书',
    dl_eyebrow: 'DOWNLOAD & INSTALL',
    dl_title: '选择你的操作系统，立即起飞',
    dl_desc: '已为你自动高亮当前系统安装包，支持 GitHub 与 Gitee 镜像双通道分发，以及客户端内 Minisign 验签无感 OTA 升级。',
    dl_recommended: '推荐当前系统',
    dl_win_arch: 'x64（兼容 ARM64）· 安装包 / 便携版',
    dl_gh_exe: 'GitHub Releases (.exe)',
    dl_win_zip: '便携免安装 (.zip)',
    dl_gitee_zip: '⚡ Gitee (.zip)',
    dl_gitee_exe: '⚡ Gitee 镜像下载 (.exe)',
    dl_mac_arch: 'Universal 通用版 (Intel + M系列) · .dmg',
    dl_mac_universal: '通用版 Universal .dmg（推荐）',
    dl_mac_arm: 'Apple Silicon',
    dl_mac_intel: 'Intel (x86_64)',
    dl_gitee_dmg: '⚡ Gitee 镜像 · 通用版 (.dmg)',
    dl_linux_arch: 'x86_64 · .AppImage / .deb / .rpm',
    dl_gh_appimage: 'GitHub Releases (.AppImage)',
    dl_deb_pkg: '.deb 包',
    dl_rpm_pkg: '.rpm 包',
    dl_gitee_appimage: '⚡ Gitee 镜像 (.AppImage)',
    copy_btn: '复制',
    copied_btn: '已复制',
    footer_security: '安全策略',
    footer_contrib: '参与贡献',
    palette_placeholder: '搜索操作、切换演示或直达下载...',
  },
  en: {
    page_title: 'Qshell — Lightweight Rust Desktop Terminal & Full-Stack Ops Workbench',
    nav_screens: 'Real UI',
    nav_demo: 'Demo',
    nav_features: 'Engineering',
    nav_protocols: 'Protocols',
    nav_download: 'Download',
    nav_cmd: 'Command',
    hero_badge_prefix: 'Tauri 2 + Rust Core · Apache-2.0 Open Source',
    hero_badge_mem: '~60MB Idle RAM',
    hero_title_1: 'Light like a CLI.',
    hero_title_2: 'Built like an ops command center.',
    hero_subtitle:
      'AI ops assistant with per-tab isolation, 50 terminal themes, and 9 switchable UI styles — inside a Rust-native multi-protocol workbench with 0ms offline prediction, native SFTP preview, and zero-knowledge E2EE sync.',
    hero_cta_default: 'Download Desktop',
    hero_cta_win: 'Download for Windows',
    hero_cta_mac: 'Download for macOS',
    hero_cta_linux: 'Download for Linux',
    hero_cta_gitee: 'Gitee Mirror',
    hero_cta_github: 'GitHub Source',
    stat_ram: 'Idle Memory',
    stat_markov: 'Local Markov Predict',
    stat_protocols: 'Native Protocols',
    stat_themes: 'Terminal Themes',
    stat_styles: 'UI Styles',
    stat_crypto: 'Encrypted Vault & Sync',
    screens_eyebrow: 'REAL PRODUCT INTERFACE',
    screens_title: 'This is Qshell — not an imagined mockup',
    screens_desc: 'Open the real workbench: dashboard, terminal themes, unlimited split panes, SSH-based monitoring, connection dialog, and the AI ops assistant.',
    screen_dashboard: 'Dashboard',
    screen_terminal_theme: 'Terminal Themes',
    screen_split: 'Split Panes',
    screen_monitor: 'Monitoring',
    screen_connection: 'New Connection',
    screen_ai: 'AI Ops',
    screen_window_title: 'Qshell · Real Workbench',
    screen_window_hint: 'Screenshot from the desktop app',
    screen_dashboard_caption: 'Home dashboard · grouped server cards, one-click connect, tags and search.',
    screen_terminal_theme_caption: 'Terminal theme dialog · 50 built-in presets, custom colors, background media and opacity.',
    screen_split_caption: 'Recursive split panes · independent terminals keep their own sessions and themes.',
    screen_monitor_caption: 'SSH telemetry · CPU, memory, disk I/O, network and process ranking over SSH.',
    screen_connection_caption: 'Connection dialog · SSH, Windows, network devices, BMC, serial and local shell in one flow.',
    screen_ai_caption: 'AI assistant scene rebuilt on a real terminal screenshot; the assistant panel follows the current app UI.',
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
    style_lab_desc: "Click a palette token below — these are the real accent colors registered in Qshell's UI style engine. Terminal themes are switchable per pane.",
    style_lab_preview: 'Selected style',
    wb_eyebrow: 'INTERACTIVE WORKBENCH',
    wb_title: 'Try the workflow right in your browser',
    wb_desc:
      'Switch between the four live scenes below, or click presets / press Tab inside the simulated terminal to test 0ms slot-aware completion.',
    tab_markov: '0ms Markov Prediction',
    tab_split: 'Split Panes & WebGL Guard',
    tab_sftp: 'SFTP & Doc Preview',
    tab_e2ee: 'Zero-Knowledge E2EE',
    markov_try: 'Click a preset or press Tab:',
    webgl_caption:
      'Automatically evicts hidden background WebGL contexts via LRU and drops cleanly to DOM rendering, preventing GPU thrashing loops.',
    sftp_preview_badge: 'Zero-Dependency Native Preview',
    e2ee_n1_t: 'OS Keychain + Rust Vault',
    e2ee_n1_d: 'Tokens and master secrets stay inside an encrypted SQLite vault—never plaintext localStorage.',
    e2ee_n2_t: 'Client-Side E2EE Packing',
    e2ee_n2_d: 'Key derivation & AES-GCM encryption happen strictly on your device. Master passwords never leave.',
    e2ee_n3_t: 'Private GitHub / Gitee Sync',
    e2ee_n3_d: 'Roam hosts, keys, and settings through your own private repo with zero central servers.',
    feat_eyebrow: 'CRAFTED FOR REAL OPS',
    feat_title: 'Restrained on the surface. Hardened underneath.',
    f1_title: 'Tauri 2 + Rust Native Core',
    f1_desc: 'Runs at ~60MB idle RAM with sub-second startup; high-volume session recording writes on a dedicated 64KB Rust BufWriter thread.',
    f2_title: '0ms Offline Markov Prediction',
    f2_desc: 'Combines OSC-7 working directory tracking with a first-order transition model—zero network RTT, zero LLM token cost, air-gap friendly.',
    f3_title: 'WebGL Circuit Breaker & Leak Guard',
    f3_desc: 'Enforces active WebGL context quotas with LRU fallback to DOM; cleans up child process trees, Blob URLs, and temp certs on exit/crash.',
    f4_title: 'Modern SFTP & Native Doc Viewer',
    f4_desc: 'Capsule breadcrumbs, high-concurrency directory transfers, and instant built-in previews for docx, xlsx, pptx, pdf, and source files.',
    f5_title: 'SSH Telemetry & Control',
    f5_desc: 'Streams CPU, memory, disk I/O, and network over standard SSH alongside integrated Systemd, process tree, and Docker controls.',
    f6_title: 'Extensible MCP Plugin Hub',
    f6_desc: 'Ships with Docker, JVM, K8s, Nginx, and Linux diagnostics plus standard Stdio/HTTP MCP servers gated by DLP sanitization.',
    f7_title: 'AI Ops Assistant, Isolated Per Tab',
    f7_desc: 'Ask diagnostics in natural language, inspect suggested read-only commands, and keep each dashboard or terminal tab’s assistant window independent.',
    f8_title: '50 Terminal Themes · 9 UI Styles',
    f8_desc: 'Switch terminal palettes, background media and app-wide design languages on the fly — from Apple and Nord to Cyberpunk and Retro CRT.',
    proto_eyebrow: 'FULL-STACK PROTOCOL HUB',
    proto_title: 'From cloud VMs to out-of-band racks in one window',
    proto_ssh: 'SSH / ProxyJump / Tunnels',
    proto_serial: 'Serial / COM Industrial Port',
    proto_bmc: 'BMC Redfish Out-of-Band',
    proto_auth: 'PKCS#11 Smart Card · Kerberos SSO · CA Certs',
    dl_eyebrow: 'DOWNLOAD & INSTALL',
    dl_title: 'Pick your platform and ship faster',
    dl_desc: 'Your current OS is highlighted automatically. Dual distribution via GitHub & Gitee mirrors with Minisign-verified in-app OTA updates.',
    dl_recommended: 'Recommended',
    dl_win_arch: 'x64 (ARM64 compatible) · Installer / Portable',
    dl_gh_exe: 'GitHub Releases (.exe)',
    dl_win_zip: 'Portable (.zip)',
    dl_gitee_zip: '⚡ Gitee (.zip)',
    dl_gitee_exe: '⚡ Gitee Mirror (.exe)',
    dl_mac_arch: 'Universal (Intel + Apple Silicon) · .dmg',
    dl_mac_universal: 'Universal .dmg (Recommended)',
    dl_mac_arm: 'Apple Silicon',
    dl_mac_intel: 'Intel (x86_64)',
    dl_gitee_dmg: '⚡ Gitee Mirror · Universal (.dmg)',
    dl_linux_arch: 'x86_64 · .AppImage / .deb / .rpm',
    dl_gh_appimage: 'GitHub Releases (.AppImage)',
    dl_deb_pkg: '.deb Package',
    dl_rpm_pkg: '.rpm Package',
    dl_gitee_appimage: '⚡ Gitee Mirror (.AppImage)',
    copy_btn: 'Copy',
    copied_btn: 'Copied',
    footer_security: 'Security',
    footer_contrib: 'Contributing',
    palette_placeholder: 'Search actions, jump to demo, or download...',
  },
}

const MARKOV_PRESETS = [
  {
    typed: 'mkdir v1.0.25 && ',
    ghost: 'cd v1.0.25',
    confidence: 'P=0.94',
    out: [
      { cls: 'term-line--ok', text: '[OSC-7] directory changed -> ~/deploy/qshell-prod/v1.0.25' },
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

const SFTP_PREVIEWS = {
  'nginx-prod.conf': {
    meta: 'nginx-prod.conf · UTF-8',
    html: `<span class="c-kw">upstream</span> <span class="c-fn">qshell_edge</span> {\n  <span class="c-kw">server</span> 10.24.0.18:8443 max_fails=2;\n  <span class="c-kw">keepalive</span> 64;\n}\n\n<span class="c-kw">server</span> {\n  <span class="c-kw">listen</span> 443 ssl http2;\n  <span class="c-kw">proxy_pass</span> https://qshell_edge;\n}`,
  },
  'architecture.docx': {
    meta: 'architecture.docx · Word Preview (Native)',
    html: `<span class="c-fn"># Qshell Native Security Architecture</span>\n\n1. OS Keychain stores 32-byte master_key\n2. SQLite vault encrypts tokens via AES-256-GCM\n3. Frontend capabilities strip fs:* wildcards\n4. Outbound MCP tools pass DLP sanitizer`,
  },
  'metrics-q4.xlsx': {
    meta: 'metrics-q4.xlsx · Sheet1 Preview',
    html: `| Node          | CPU   | RAM      | Latency |\n|---------------+-------+----------+---------|\n| prod-edge-01  | 14.2% | 62.1 MB  | 11 ms   |\n| prod-edge-02  | 18.7% | 59.4 MB  | 14 ms   |\n| hk-relay-03   |  9.1% | 58.0 MB  | 26 ms   |`,
  },
  'app-bundle.tar.gz': {
    meta: 'app-bundle.tar.gz · Archive Inspector',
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

function applyTranslations() {
  const dict = I18N[currentLang]
  document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : 'en'
  document.title = dict.page_title

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n')
    if (key && dict[key]) el.textContent = dict[key]
  })

  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder')
    if (key && dict[key]) el.setAttribute('placeholder', dict[key])
  })

  const langBtn = document.getElementById('lang-toggle-btn')
  if (langBtn) langBtn.textContent = currentLang === 'zh' ? 'EN' : '中文'

  updateOSRecommendation()
}

function updateOSRecommendation() {
  const os = detectUserOS()
  const dict = I18N[currentLang]
  const labelEl = document.getElementById('hero-os-label')
  const heroBtn = document.getElementById('hero-primary-download')

  const universalMacFile = `Qshell_${currentVersion}_universal.dmg`
  const armMacFile = `Qshell_${currentVersion}_aarch64.dmg`
  const macFile =
    (latestReleaseAssetNames &&
      !latestReleaseAssetNames.has(universalMacFile) &&
      latestReleaseAssetNames.has(armMacFile)) ||
    (!latestReleaseAssetNames && currentVersion === '1.0.24')
      ? armMacFile
      : universalMacFile

  const osMap = {
    windows: { label: dict.hero_cta_win, file: `Qshell_${currentVersion}_x64-setup.exe` },
    macos: { label: dict.hero_cta_mac, file: macFile },
    linux: { label: dict.hero_cta_linux, file: `Qshell_${currentVersion}_amd64.AppImage` },
  }

  if (labelEl) labelEl.textContent = osMap[os].label
  if (heroBtn) {
    const heroHref =
      latestReleaseAssetNames && !latestReleaseAssetNames.has(osMap[os].file)
        ? 'https://github.com/Tomshushu/Qshell/releases/latest'
        : `https://github.com/Tomshushu/Qshell/releases/download/v${currentVersion}/${osMap[os].file}`
    heroBtn.setAttribute('href', heroHref)
    heroBtn.setAttribute('target', '_blank')
    heroBtn.setAttribute('rel', 'noopener noreferrer')
  }

  document.querySelectorAll('.download-card').forEach((card) => {
    card.classList.toggle('is-recommended', card.getAttribute('data-os') === os)
  })
}

function updateReleaseLinks(version, assetNames = null) {
  currentVersion = version.replace(/^v/i, '')
  if (Array.isArray(assetNames)) {
    latestReleaseAssetNames = new Set(assetNames)
  }

  document.querySelectorAll('[data-version-text]').forEach((el) => {
    el.textContent = `v${currentVersion}`
  })

  document.querySelectorAll('[data-asset-template]').forEach((link) => {
    const tmpl = link.getAttribute('data-asset-template')
    const host = link.getAttribute('data-host')
    if (!tmpl) return
    const assetName = tmpl.replace('{ver}', currentVersion)
    const missingFromRelease =
      latestReleaseAssetNames && !latestReleaseAssetNames.has(assetName)

    if (host === 'gitee') {
      link.setAttribute(
        'href',
        missingFromRelease
          ? `https://gitee.com/Tom-shushu/qshell/releases/tag/v${currentVersion}`
          : `https://gitee.com/Tom-shushu/qshell/releases/download/v${currentVersion}/${assetName}`,
      )
    } else {
      link.setAttribute(
        'href',
        missingFromRelease
          ? 'https://github.com/Tomshushu/Qshell/releases/latest'
          : `https://github.com/Tomshushu/Qshell/releases/download/v${currentVersion}/${assetName}`,
      )
    }
  })

  updateOSRecommendation()
}

async function fetchLatestReleaseVersion() {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 2200)
  try {
    const res = await fetch('https://api.github.com/repos/Tomshushu/Qshell/releases/latest', {
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json' },
    })
    if (!res.ok) return
    const data = await res.json()
    if (data && typeof data.tag_name === 'string' && data.tag_name.trim()) {
      const assets = Array.isArray(data.assets)
        ? data.assets.map((a) => a?.name).filter(Boolean)
        : null
      updateReleaseLinks(data.tag_name.trim(), assets)
    }
  } catch {
    /* keep fallback version silently */
  } finally {
    clearTimeout(timeout)
  }
}

/* Real UI Screens */
const SCREEN_ORDER = ['dashboard', 'terminal-theme', 'split', 'monitor', 'connection', 'ai']
let activeScreen = 'dashboard'

function setActiveScreen(screen) {
  if (!SCREEN_ORDER.includes(screen)) return
  activeScreen = screen

  document.querySelectorAll('.screen-tab').forEach((tab) => {
    const active = tab.getAttribute('data-screen') === screen
    tab.classList.toggle('is-active', active)
    tab.setAttribute('aria-selected', active ? 'true' : 'false')
  })

  document.querySelectorAll('.screen-panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.getAttribute('data-screen-panel') === screen)
  })
}

function setActiveStyle(button) {
  if (!button) return
  const color = button.getAttribute('data-color') || '#38bdf8'
  const name = button.getAttribute('data-name') || 'Ubuntu'
  document.querySelectorAll('.style-swatch').forEach((swatch) => {
    swatch.classList.toggle('is-active', swatch === button)
    swatch.setAttribute('aria-pressed', swatch === button ? 'true' : 'false')
  })
  const preview = document.getElementById('style-preview')
  const previewName = document.getElementById('style-preview-name')
  const previewDot = document.getElementById('style-preview-dot')
  if (preview) preview.style.setProperty('--style-accent', color)
  if (previewName) previewName.textContent = name
  if (previewDot) previewDot.style.background = color
}

/* Scene Switching */
const SCENE_ORDER = ['markov', 'split', 'sftp', 'e2ee']

function setActiveScene(scene, pauseAuto = false) {
  activeScene = scene
  if (pauseAuto) {
    autoCyclePaused = true
    document.querySelector('.scene-tabs')?.classList.add('is-paused')
    if (autoCycleTimer) clearInterval(autoCycleTimer)
  }

  document.querySelectorAll('.scene-tab').forEach((tab) => {
    const active = tab.getAttribute('data-scene') === scene
    tab.classList.toggle('is-active', active)
    tab.setAttribute('aria-selected', active ? 'true' : 'false')
  })

  document.querySelectorAll('.scene-panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.getAttribute('data-scene-panel') === scene)
  })
}

function startSceneAutoCycle() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  if (autoCycleTimer) clearInterval(autoCycleTimer)
  autoCycleTimer = setInterval(() => {
    if (autoCyclePaused) return
    const nextIdx = (SCENE_ORDER.indexOf(activeScene) + 1) % SCENE_ORDER.length
    setActiveScene(SCENE_ORDER[nextIdx], false)
  }, 7000)
}

/* Scene 1: Markov Typing & Interactive Tab Completion */
let currentPresetIdx = 0
let typingTimer = null

function appendTermLine(cls, text) {
  const out = document.getElementById('markov-term-output')
  if (!out) return
  const line = document.createElement('div')
  line.className = cls
  line.textContent = text
  out.appendChild(line)
  while (out.children.length > 8) {
    out.removeChild(out.firstChild)
  }
  out.scrollTop = out.scrollHeight
}

function loadMarkovPreset(idx) {
  currentPresetIdx = idx
  const preset = MARKOV_PRESETS[idx]
  const typedEl = document.getElementById('markov-typed')
  const ghostEl = document.getElementById('markov-ghost')
  const confEl = document.getElementById('markov-confidence')
  if (!typedEl || !ghostEl || !confEl) return

  document.querySelectorAll('.preset-chip').forEach((chip) => {
    chip.classList.toggle('is-selected', Number(chip.getAttribute('data-preset')) === idx)
  })

  if (typingTimer) clearInterval(typingTimer)
  typedEl.textContent = ''
  ghostEl.textContent = ''
  confEl.textContent = preset.confidence

  let i = 0
  typingTimer = setInterval(() => {
    i += 1
    typedEl.textContent = preset.typed.slice(0, i)
    if (i >= preset.typed.length) {
      clearInterval(typingTimer)
      typingTimer = null
      ghostEl.textContent = preset.ghost
    }
  }, 24)
}

function acceptMarkovCompletion() {
  const preset = MARKOV_PRESETS[currentPresetIdx]
  const typedEl = document.getElementById('markov-typed')
  const ghostEl = document.getElementById('markov-ghost')
  if (!typedEl || !ghostEl) return

  appendTermLine('term-line--cmd', `ops@prod-01:~/deploy$ ${preset.typed}${preset.ghost}`)
  preset.out.forEach((item) => appendTermLine(item.cls, item.text))
  const nextIdx = (currentPresetIdx + 1) % MARKOV_PRESETS.length
  loadMarkovPreset(nextIdx)
}

/* Scene 2: Split Panes Telemetry & Sparkline */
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
    const now = new Date()
    const ts = now.toTimeString().slice(0, 8)
    const row = document.createElement('div')
    row.className = 'log-line'
    row.innerHTML = `<span class="ts">${ts}</span> <span class="${kind}">${msg}</span>`
    stream.appendChild(row)
    while (stream.children.length > 12) {
      stream.removeChild(stream.firstChild)
    }
  }
}

/* Scene 4: Cipher Stream Ticker */
function tickCipherSample() {
  const el = document.getElementById('cipher-stream')
  if (!el) return
  const hex = () => Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')
  el.textContent = `v1:${hex()}:${hex()}...`
}

/* Command Palette */
function getPaletteActions() {
  const os = detectUserOS()
  const zh = currentLang === 'zh'
  return [
    {
      label: zh ? '查看真实应用界面（首页 / 主题 / 分屏）' : 'Open real UI gallery (dashboard / themes / split)',
      hint: '#screens',
      run: () => {
        setActiveScreen('dashboard')
        document.getElementById('screens')?.scrollIntoView({ behavior: 'smooth' })
      },
    },
    {
      label: zh ? '查看 AI 运维助手场景' : 'Open AI ops assistant scene',
      hint: 'AI',
      run: () => {
        setActiveScreen('ai')
        document.getElementById('screens')?.scrollIntoView({ behavior: 'smooth' })
      },
    },
    {
      label: zh ? '查看终端主题与界面风格' : 'Open terminal themes & UI styles',
      hint: 'look & feel',
      run: () => {
        setActiveScreen('terminal-theme')
        document.getElementById('screens')?.scrollIntoView({ behavior: 'smooth' })
      },
    },
    {
      label: zh ? `下载当前系统安装包 (${os})` : `Download installer (${os})`,
      hint: 'Enter',
      run: () => document.getElementById('hero-primary-download')?.click(),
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
      label: zh ? '演示 3：SFTP 与原生文档直览' : 'Demo: SFTP & Doc Preview',
      hint: '#workbench',
      run: () => {
        setActiveScene('sftp', true)
        document.getElementById('workbench')?.scrollIntoView({ behavior: 'smooth' })
      },
    },
    {
      label: zh ? '演示 4：零知识 E2EE & Rust 密库' : 'Demo: Zero-Knowledge E2EE',
      hint: '#workbench',
      run: () => {
        setActiveScene('e2ee', true)
        document.getElementById('workbench')?.scrollIntoView({ behavior: 'smooth' })
      },
    },
    {
      label: zh ? '切换界面语言 (中文 / EN)' : 'Switch Language (EN / 中文)',
      hint: 'i18n',
      run: () => {
        currentLang = currentLang === 'zh' ? 'en' : 'zh'
        applyTranslations()
      },
    },
    {
      label: zh ? '复制 git clone 命令' : 'Copy git clone command',
      hint: 'Clipboard',
      run: () => document.getElementById('copy-clone-btn')?.click(),
    },
    {
      label: zh ? '打开 GitHub 开源仓库' : 'Open GitHub Repository',
      hint: 'github.com',
      run: () => window.open('https://github.com/Tomshushu/Qshell', '_blank', 'noopener,noreferrer'),
    },
    {
      label: zh ? '打开 Gitee 镜像仓库' : 'Open Gitee Mirror',
      hint: 'gitee.com',
      run: () => window.open('https://gitee.com/Tom-shushu/qshell', '_blank', 'noopener,noreferrer'),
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

/* Init */
document.addEventListener('DOMContentLoaded', () => {
  const modKeyEl = document.getElementById('mod-key')
  if (modKeyEl && detectUserOS() === 'macos') {
    modKeyEl.textContent = 'Cmd'
  }

  applyTranslations()
  fetchLatestReleaseVersion()

  // Initial Markov terminal content
  appendTermLine('term-line--out', 'Connected to prod-01 (SSH-2.0 · OpenSSH 9.6 · RTT 11ms)')
  appendTermLine('term-line--ok', 'Local Markov graph hydrated (7 workflow priors, 0ms inference)')
  loadMarkovPreset(0)

  // Initial Telemetry & Sparkline
  renderSparkline()
  for (let i = 0; i < 6; i += 1) tickTelemetry()
  setInterval(tickTelemetry, 2200)
  setInterval(tickCipherSample, 1800)

  // Real UI screen tabs
  document.querySelectorAll('.screen-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const screen = tab.getAttribute('data-screen')
      if (screen) setActiveScreen(screen)
    })
  })

  // UI style palette
  document.querySelectorAll('.style-swatch').forEach((swatch) => {
    swatch.addEventListener('click', () => setActiveStyle(swatch))
  })
  const initialStyle = document.querySelector('.style-swatch.is-active')
  if (initialStyle) setActiveStyle(initialStyle)

  // Scene tabs
  document.querySelectorAll('.scene-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const scene = tab.getAttribute('data-scene')
      if (scene) setActiveScene(scene, true)
    })
  })
  startSceneAutoCycle()

  // Markov presets & Tab completion
  document.querySelectorAll('.preset-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      setActiveScene('markov', true)
      loadMarkovPreset(Number(chip.getAttribute('data-preset') || 0))
    })
  })
  document.getElementById('markov-accept-btn')?.addEventListener('click', () => {
    setActiveScene('markov', true)
    acceptMarkovCompletion()
  })

  // SFTP clickable file preview rows
  document.querySelectorAll('.sftp-row').forEach((row) => {
    row.addEventListener('click', () => {
      const label = row.querySelector('span')?.textContent || ''
      const key = Object.keys(SFTP_PREVIEWS).find((k) => label.includes(k))
      if (!key) return
      document.querySelectorAll('.sftp-row').forEach((r) => r.classList.remove('is-selected'))
      row.classList.add('is-selected')
      const previewCode = document.querySelector('.sftp-preview .code-preview code')
      const previewMeta = document.querySelector('.sftp-preview__bar code')
      if (previewCode) previewCode.innerHTML = SFTP_PREVIEWS[key].html
      if (previewMeta) previewMeta.textContent = SFTP_PREVIEWS[key].meta
    })
  })

  // Language switcher
  document.getElementById('lang-toggle-btn')?.addEventListener('click', () => {
    currentLang = currentLang === 'zh' ? 'en' : 'zh'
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

  // Bento Card Spotlight Mouse Glow
  document.getElementById('bento-grid')?.addEventListener('pointermove', (e) => {
    const card = e.target.closest('.bento-card')
    if (!card) return
    const rect = card.getBoundingClientRect()
    card.style.setProperty('--mx', `${e.clientX - rect.left}px`)
    card.style.setProperty('--my', `${e.clientY - rect.top}px`)
  })

  // Subtle 3D Tilt on Workbench Window
  const stage = document.getElementById('app-stage')
  const win = document.getElementById('app-window')
  if (stage && win && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    stage.addEventListener('pointermove', (e) => {
      const rect = stage.getBoundingClientRect()
      const rx = ((e.clientY - rect.top) / rect.height - 0.5) * -3.2
      const ry = ((e.clientX - rect.left) / rect.width - 0.5) * 3.8
      win.style.transform = `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`
    })
    stage.addEventListener('pointerleave', () => {
      win.style.transform = 'rotateX(0deg) rotateY(0deg)'
    })
  }

  // Command Palette Bindings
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

    if (e.key === 'Tab' && activeScene === 'markov' && e.target === document.body) {
      e.preventDefault()
      setActiveScene('markov', true)
      acceptMarkovCompletion()
    }
  })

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
