const DEFAULT_VERSION = '1.0.27'
const LANG_STORAGE_KEY = 'qshell_site_lang'
const ROUTE_STORAGE_KEY = 'qshell_site_route'
const PROBE_CACHE_KEY = 'qshell_site_probe_v2'
const PROBE_TTL_MS = 5 * 60 * 1000

let currentVersion = DEFAULT_VERSION
let githubReleaseInfo = { version: null, assets: {} }
let giteeReleaseInfo = { version: null, assets: {} }
let currentLang = 'en'
let routePreference = 'auto'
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
    page_title: 'Qshell — Rust 桌面终端与全栈运维工作台',
    nav_screens: '界面预览',
    nav_demo: '交互体验',
    nav_features: '核心特性',
    nav_download: '下载安装',
    hero_badge: 'Tauri 2 + Rust · 闲置 ~60MB · Apache-2.0',
    hero_title_1: '轻如命令行，',
    hero_title_2: '全栈运维工作台。',
    hero_subtitle:
      '集成多协议终端、0ms 本地命令预测、SFTP 原生文档预览、AI 诊断与零知识加密同步，专注高速与稳定。',
    hero_cta_default: '下载桌面端',
    hero_cta_win: '下载 Windows 版',
    hero_cta_mac: '下载 macOS 版',
    hero_cta_linux: '下载 Linux 版',
    hero_cta_all: '全部平台',
    screens_title: '面向真实日常运维的设计',
    screen_dashboard: '仪表盘',
    screen_ai: 'AI 运维',
    screen_terminal_theme: '终端主题',
    screen_split: '多路分屏',
    screen_broadcast: '命令广播',
    screen_monitor: '系统监控',
    screen_connection: '新建连接',
    screen_backup: '云端同步',
    screen_lock: '应用锁',
    screen_dashboard_caption: '分组服务器卡片、标签筛选与一键连接。',
    screen_ai_caption: 'AI 运维助手 · 支持 Agent 探测、证据链表格与标签页隔离。',
    screen_terminal_theme_caption: '50 套内置终端配色与自定义背景透明度。',
    screen_split_caption: '递归自由分屏，每个窗格保持独立会话与主题。',
    screen_broadcast_caption: '多窗格一键命令广播，跨主机同步执行运维命令。',
    screen_monitor_caption: '基于 SSH 的 CPU、内存、磁盘 I/O 与网络监控。',
    screen_connection_caption: 'SSH、Windows、网络设备、BMC、串口与本地 Shell 统一入口。',
    screen_backup_caption: 'AES-256-GCM 端到端加密同步至 Gitee / GitHub 私有仓库。',
    screen_lock_caption: '手势密码锁屏，离开工位即时保护所有已保存凭据。',
    wb_title: '在线体验核心工作流',
    tab_markov: '0ms 命令预测',
    tab_split: '分屏与监控',
    tab_sftp: 'SFTP 与预览',
    tab_e2ee: '端到端加密',
    markov_try: '输入 docker、git、sys 或点击预设：',
    e2ee_n1_t: '本地 Rust 密库',
    e2ee_n1_d: '由系统钥匙串保护的加密 SQLite',
    e2ee_n2_t: '端侧局部密封',
    e2ee_n2_d: '密码与密钥永不离开本地设备',
    e2ee_n3_t: '零知识云同步',
    e2ee_n3_d: '通过你自己的私有仓库漫游配置',
    e2ee_placeholder: '输入测试口令…',
    feat_title: '轻量，且可靠',
    f1_title: 'Rust 原生性能',
    f1_desc: '闲置内存约 60MB，毫秒级冷启动，大流量日志刷屏依然保持 60fps 流畅。',
    f2_title: '0ms 离线命令预测',
    f2_desc: '结合工作目录感知的本地马尔可夫模型，零网络延迟、离线内网照常可用。',
    f3_title: '全协议统一工作台',
    f3_desc: '在一个窗口内收齐 SSH、SFTP、本地 Shell、串口、RDP、VNC、Telnet 与 BMC Redfish。',
    f4_title: '现代 SFTP 与原生预览',
    f4_desc: '双栏管理、独立传输队列与断点续传，直接预览 Office、PDF 与代码文件。',
    f5_title: '标签页隔离 AI 助手',
    f5_desc: '自然语言故障排查、只读命令审批与可插拔 MCP 插件，互不干扰。',
    f6_title: '本地密库与 E2EE 同步',
    f6_desc: '凭据留存加密 SQLite 密库，支持 AES-256-GCM 客户端加密漫游至私有仓库。',
    dl_title: '下载 Qshell',
    route_auto_probing: '检测线路中…',
    route_auto_gitee: '自动：Gitee ({ms})',
    route_auto_github: '自动：GitHub ({ms})',
    route_auto_gitee_plain: '自动：Gitee',
    route_auto_github_plain: '自动：GitHub',
    route_manual_gitee: '线路：Gitee',
    route_manual_github: '线路：GitHub',
    route_auto: '自动',
    route_gitee: 'Gitee 镜像',
    dl_recommended: '推荐',
    dl_win_arch: 'x64（兼容 ARM64）',
    dl_win_primary: '下载安装程序 (.exe)',
    dl_win_zip: '便携免安装 (.zip)',
    dl_mac_arch: 'Apple Silicon + Intel 通用',
    dl_mac_universal: '下载通用版 (.dmg)',
    dl_linux_primary: '下载 .AppImage',
    faq_q2: 'macOS 首次打开提示无法验证开发者怎么办？',
    faq_a2: '可在「系统设置 → 隐私与安全性」点击仍要打开，或执行：<code>xattr -cr /Applications/Qshell.app</code>。',
    faq_q3: 'Linux 下如何运行 AppImage？',
    faq_a3: '运行前赋予执行权限即可：<code>chmod +x Qshell_*.AppImage</code>。',
    faq_q4: 'SSH 密钥和 API Token 会上传到第三方服务器吗？',
    faq_a4: '不会。所有凭据仅保留在本地系统钥匙串与加密 SQLite 密库中；开启同步时也仅加密上传至你自己的私有 Git 仓库。',
    footer_security: '安全策略',
    footer_contrib: '参与贡献',
    palette_placeholder: '搜索操作或直接下载…',
    toast_downloading: '正在本页下载：{file}',
    toast_via_gitee: '线路：Gitee 镜像{ms}',
    toast_via_github: '线路：GitHub 直连{ms}',
    toast_switch_github: '切换 GitHub',
    toast_switch_gitee: '切换 Gitee',
  },
  en: {
    page_title: 'Qshell — Rust Desktop Terminal & Ops Workbench',
    nav_screens: 'Interface',
    nav_demo: 'Playground',
    nav_features: 'Features',
    nav_download: 'Download',
    hero_badge: 'Tauri 2 + Rust · ~60MB Idle · Apache-2.0',
    hero_title_1: 'Light like a CLI.',
    hero_title_2: 'Built like an ops workbench.',
    hero_subtitle:
      'Multi-protocol desktop workspace with 0ms offline prediction, native SFTP preview, AI diagnostics, and E2EE sync.',
    hero_cta_default: 'Download Desktop',
    hero_cta_win: 'Download for Windows',
    hero_cta_mac: 'Download for macOS',
    hero_cta_linux: 'Download for Linux',
    hero_cta_all: 'All Platforms',
    screens_title: 'Designed for everyday operations',
    screen_dashboard: 'Dashboard',
    screen_ai: 'AI Ops',
    screen_terminal_theme: 'Themes',
    screen_split: 'Split Panes',
    screen_broadcast: 'Broadcast',
    screen_monitor: 'Telemetry',
    screen_connection: 'Connections',
    screen_backup: 'Cloud Sync',
    screen_lock: 'App Lock',
    screen_dashboard_caption: 'Grouped server cards, tags, and one-click connect.',
    screen_ai_caption: 'Tab-isolated AI ops assistant with Agent probes and evidence tables.',
    screen_terminal_theme_caption: '50 built-in terminal presets with custom backgrounds and opacity.',
    screen_split_caption: 'Recursive split panes with independent sessions and themes.',
    screen_broadcast_caption: 'Broadcast commands across multiple split panes simultaneously.',
    screen_monitor_caption: 'CPU, memory, disk I/O, and network telemetry over SSH.',
    screen_connection_caption: 'SSH, Windows, network devices, BMC, serial, and local shell in one place.',
    screen_backup_caption: 'AES-256-GCM encrypted backup to private Gitee / GitHub repositories.',
    screen_lock_caption: 'Gesture pattern lock protecting saved credentials when away.',
    wb_title: 'Try key workflows live',
    tab_markov: '0ms Prediction',
    tab_split: 'Split & Telemetry',
    tab_sftp: 'SFTP Preview',
    tab_e2ee: 'E2EE Vault',
    markov_try: 'Type `docker`, `git`, `sys` or click:',
    e2ee_n1_t: 'Local Rust Vault',
    e2ee_n1_d: 'Keychain-backed encrypted SQLite',
    e2ee_n2_t: 'Device-Only Sealing',
    e2ee_n2_d: 'Passwords never leave your device',
    e2ee_n3_t: 'Zero-Knowledge Sync',
    e2ee_n3_d: 'Sync via your own private repository',
    e2ee_placeholder: 'Type any test secret…',
    feat_title: 'Fast, focused, and hardened',
    f1_title: 'Rust Native Core',
    f1_desc: '~60MB idle RAM, instant cold start, and smooth 60fps rendering even under rapid log output.',
    f2_title: '0ms Offline Prediction',
    f2_desc: 'Local Markov command prediction with working-directory context — zero latency, air-gap ready.',
    f3_title: 'All Protocols in One Window',
    f3_desc: 'SSH, SFTP, Local Shell, Serial/COM, RDP, VNC, Telnet, and BMC Redfish with Kerberos & PKCS#11.',
    f4_title: 'Modern SFTP & Preview',
    f4_desc: 'Dual-pane file manager, isolated transfer queues, and instant previews for Office, PDF, and code.',
    f5_title: 'Per-Tab AI Assistant',
    f5_desc: 'Context-isolated troubleshooting with read-only probes, execution approval, and MCP plugins.',
    f6_title: 'Encrypted Vault & E2EE Sync',
    f6_desc: 'OS keychain + SQLite vault encryption, plus zero-knowledge roaming via your private repository.',
    dl_title: 'Download Qshell',
    route_auto_probing: 'Detecting route…',
    route_auto_gitee: 'Auto: Gitee ({ms})',
    route_auto_github: 'Auto: GitHub ({ms})',
    route_auto_gitee_plain: 'Auto: Gitee',
    route_auto_github_plain: 'Auto: GitHub',
    route_manual_gitee: 'Route: Gitee',
    route_manual_github: 'Route: GitHub',
    route_auto: 'Auto',
    route_gitee: 'Gitee',
    dl_recommended: 'Your OS',
    dl_win_arch: 'x64 (ARM64 compatible)',
    dl_win_primary: 'Download Installer (.exe)',
    dl_win_zip: 'Portable (.zip)',
    dl_mac_arch: 'Apple Silicon + Intel',
    dl_mac_universal: 'Download Universal (.dmg)',
    dl_linux_primary: 'Download .AppImage',
    faq_q2: 'macOS says the app cannot be verified on first launch?',
    faq_a2: 'Allow Qshell in System Settings → Privacy & Security, or run: <code>xattr -cr /Applications/Qshell.app</code>.',
    faq_q3: 'How do I run the Linux AppImage?',
    faq_a3: 'Grant execute permission via <code>chmod +x Qshell_*.AppImage</code> before launching.',
    faq_q4: 'Are SSH keys and API tokens sent to any Qshell server?',
    faq_a4: 'No. Credentials stay encrypted locally inside your OS keychain and SQLite vault; optional sync pushes AES-256-GCM snapshots only to your private repository.',
    footer_security: 'Security',
    footer_contrib: 'Contributing',
    palette_placeholder: 'Search actions or download...',
    toast_downloading: 'Downloading {file}',
    toast_via_gitee: 'Route: Gitee{ms}',
    toast_via_github: 'Route: GitHub{ms}',
    toast_switch_github: 'Try GitHub',
    toast_switch_gitee: 'Try Gitee',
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
    meta: 'architecture.docx · Word Preview',
    transfer: '↑ architecture.docx → /opt/docs/',
    speed: '52.1 MB/s',
    html: `<span class="c-fn"># Qshell Security Architecture</span>\n\n1. OS Keychain stores 32-byte master_key\n2. SQLite vault encrypts tokens via AES-256-GCM\n3. Outbound MCP tools pass DLP sanitizer`,
  },
  'metrics-q4.xlsx': {
    meta: 'metrics-q4.xlsx · Sheet1',
    transfer: '↓ metrics-q4.xlsx ← /var/reports/',
    speed: '38.4 MB/s',
    html: `| Node          | CPU   | RAM      | Latency |\n|---------------+-------+----------+---------|\n| prod-edge-01  | 14.2% | 62.1 MB  | 11 ms   |\n| prod-edge-02  | 18.7% | 59.4 MB  | 14 ms   |`,
  },
  'app-bundle.tar.gz': {
    meta: 'app-bundle.tar.gz · Archive',
    transfer: '↑ app-bundle.tar.gz → /opt/srv/',
    speed: '64.0 MB/s',
    html: `<span class="c-fn">Archive Entries:</span>\n├── bin/qshell-server        (11.4 MB)\n├── conf/routes.yaml           (4.8 KB)\n└── manifest.sha256            (512 B)`,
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

function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0)
  }
  return 0
}

function parseReleasePayload(data) {
  if (!data || typeof data.tag_name !== 'string' || !data.tag_name.trim()) return null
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

  if (ghRes.ok && ghRes.data) githubReleaseInfo = ghRes.data
  if (gtRes.ok && gtRes.data) giteeReleaseInfo = gtRes.data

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
  }, 6000)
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
}

/* Gallery & Lightbox */
const SCREEN_META = [
  { id: 'dashboard', img: './assets/screens/dashboard.png', titleKey: 'screen_dashboard', captionKey: 'screen_dashboard_caption' },
  { id: 'ai', img: './assets/screens/ai-assistant.png', titleKey: 'screen_ai', captionKey: 'screen_ai_caption' },
  { id: 'terminal-theme', img: './assets/screens/terminal-themes.png', titleKey: 'screen_terminal_theme', captionKey: 'screen_terminal_theme_caption' },
  { id: 'split', img: './assets/screens/split-panes.png', titleKey: 'screen_split', captionKey: 'screen_split_caption' },
  { id: 'broadcast', img: './assets/screens/command-broadcast.png', titleKey: 'screen_broadcast', captionKey: 'screen_broadcast_caption' },
  { id: 'monitor', img: './assets/screens/monitoring.png', titleKey: 'screen_monitor', captionKey: 'screen_monitor_caption' },
  { id: 'connection', img: './assets/screens/new-connection.png', titleKey: 'screen_connection', captionKey: 'screen_connection_caption' },
  { id: 'backup', img: './assets/screens/cloud-backup.png', titleKey: 'screen_backup', captionKey: 'screen_backup_caption' },
  { id: 'lock', img: './assets/screens/app-lock.png', titleKey: 'screen_lock', captionKey: 'screen_lock_caption' },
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

/* Workbench Scenes */
const SCENE_ORDER = ['markov', 'split', 'sftp', 'e2ee']

function setActiveScene(scene, lockAuto = false) {
  if (!SCENE_ORDER.includes(scene)) return
  activeScene = scene
  if (lockAuto) {
    autoCycleLocked = true
    document.querySelector('.scene-tabs')?.classList.add('is-paused')
    if (autoCycleTimer) clearInterval(autoCycleTimer)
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

/* Interactive Terminal */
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
  appendTermLine('term-line--cmd', `ops@prod-01:~$ ${clean}`)

  const matchedPreset = MARKOV_PRESETS.find((p) => `${p.typed}${p.ghost}` === clean)
  if (matchedPreset) {
    matchedPreset.out.forEach((item) => appendTermLine(item.cls, item.text))
  } else if (clean.startsWith('cd ')) {
    const dir = clean.slice(3).trim() || '~'
    const cwdEl = document.getElementById('markov-cwd-text')
    if (cwdEl) cwdEl.textContent = dir.startsWith('/') || dir.startsWith('~') ? dir : `~/deploy/qshell-prod/${dir}`
    appendTermLine('term-line--ok', `[OSC-7] cwd -> ${cwdEl?.textContent || dir}`)
  } else if (clean.startsWith('git')) {
    appendTermLine('term-line--ok', '## develop...origin/develop (clean)')
  } else if (clean.startsWith('kubectl')) {
    appendTermLine('term-line--ok', 'kube-system   qshell-agent-7d9f   1/1   Running   0   14d')
  } else if (clean.startsWith('cargo')) {
    appendTermLine('term-line--ok', 'test result: ok. 357 passed; 0 failed')
  } else {
    appendTermLine('term-line--out', `Executed: "${clean}" (0ms overhead)`)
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
  ['ok', 'ssh-transport: multiplexer channel #4 ready (11ms)'],
  ['info', 'sftp-pool: concurrent transfer active (4 workers)'],
  ['ok', 'metrics-probe: SSH telemetry sampled'],
  ['ok', 'webgl-guard: 3/8 GPU slots active, background tabs on DOM'],
]
let logCounter = 0

function renderSparkline() {
  const lineEl = document.getElementById('hud-spark-line')
  const areaEl = document.getElementById('hud-spark-area')
  if (!lineEl || !areaEl) return
  const w = 220
  const h = 38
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
  const stream = document.getElementById('split-log-stream')

  const cpu = (14 + Math.random() * 14).toFixed(1)
  const net = (10 + Math.random() * 16).toFixed(1)

  if (cpuEl) cpuEl.textContent = `${cpu}%`
  if (cpuBar) cpuBar.style.width = `${Math.min(90, Number(cpu))}%`
  if (netEl) netEl.textContent = `${net} MB/s`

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
    while (stream.children.length > 10) {
      stream.removeChild(stream.firstChild)
    }
  }
}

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
    /* fallback */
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
      label: zh ? `下载当前系统安装包 (${os})` : `Download for ${os}`,
      hint: 'Enter',
      run: () => document.getElementById('hero-primary-download')?.click(),
    },
    {
      label: zh ? '界面预览' : 'Interface gallery',
      hint: '#screens',
      run: () => document.getElementById('screens')?.scrollIntoView({ behavior: 'smooth' }),
    },
    {
      label: zh ? '在线交互体验' : 'Interactive playground',
      hint: '#workbench',
      run: () => document.getElementById('workbench')?.scrollIntoView({ behavior: 'smooth' }),
    },
    {
      label: zh ? '下载与安装说明' : 'Download & setup',
      hint: '#download',
      run: () => document.getElementById('download')?.scrollIntoView({ behavior: 'smooth' }),
    },
    {
      label: zh ? '切换语言 (中文 / EN)' : 'Switch Language (EN / 中文)',
      hint: 'i18n',
      run: () => {
        currentLang = currentLang === 'zh' ? 'en' : 'zh'
        try { localStorage.setItem(LANG_STORAGE_KEY, currentLang) } catch {}
        applyTranslations()
      },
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

function updateScrollHud() {
  const bar = document.getElementById('scroll-progress')
  const docHeight = document.documentElement.scrollHeight - window.innerHeight
  if (bar && docHeight > 0) {
    const pct = Math.min(100, Math.max(0, (window.scrollY / docHeight) * 100))
    bar.style.width = `${pct.toFixed(1)}%`
  }

  const sections = ['screens', 'workbench', 'architecture', 'download']
  let current = ''
  const marker = window.scrollY + 130
  sections.forEach((id) => {
    const el = document.getElementById(id)
    if (el && el.offsetTop <= marker) current = id
  })

  document.querySelectorAll('.nav-links a[data-nav-target]').forEach((link) => {
    link.classList.toggle('is-active', link.getAttribute('data-nav-target') === current)
  })
}

document.addEventListener('DOMContentLoaded', () => {
  const urlLang = new URLSearchParams(window.location.search).get('lang')
  let savedLang = null
  let savedRoute = null
  try {
    savedLang = localStorage.getItem(LANG_STORAGE_KEY)
    savedRoute = sessionStorage.getItem(ROUTE_STORAGE_KEY)
  } catch {
    /* ignore */
  }
  if (urlLang === 'zh' || urlLang === 'en') currentLang = urlLang
  else if (savedLang === 'zh' || savedLang === 'en') currentLang = savedLang
  if (savedRoute === 'auto' || savedRoute === 'github' || savedRoute === 'gitee') routePreference = savedRoute

  const modKeyEl = document.getElementById('mod-key')
  if (modKeyEl && detectUserOS() === 'macos') modKeyEl.textContent = 'Cmd'

  applyTranslations()
  initNetworkAndRelease()
  updateScrollHud()

  appendTermLine('term-line--out', 'Connected to prod-01 (OpenSSH 9.6 · 11ms)')
  appendTermLine('term-line--ok', 'Local Markov model ready (0ms inference)')
  loadMarkovPreset(0)

  renderSparkline()
  for (let i = 0; i < 6; i += 1) tickTelemetry()
  setInterval(tickTelemetry, 2200)

  const e2eeInput = document.getElementById('e2ee-demo-input')
  if (e2eeInput) {
    updateE2eeDigest(e2eeInput.value)
    e2eeInput.addEventListener('input', (e) => updateE2eeDigest(e.target.value))
  }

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

  document.querySelectorAll('.route-pill[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-route')
      if (!next) return
      routePreference = next
      try { sessionStorage.setItem(ROUTE_STORAGE_KEY, routePreference) } catch {}
      updateAllDownloadLinks()
    })
  })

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

  document.querySelectorAll('.screen-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const screen = tab.getAttribute('data-screen')
      if (screen) setActiveScreen(screen)
    })
  })
  document.getElementById('screen-prev-btn')?.addEventListener('click', () => {
    const idx = SCREEN_META.findIndex((s) => s.id === activeScreen)
    setActiveScreen(SCREEN_META[(idx - 1 + SCREEN_META.length) % SCREEN_META.length].id)
  })
  document.getElementById('screen-next-btn')?.addEventListener('click', () => {
    const idx = SCREEN_META.findIndex((s) => s.id === activeScreen)
    setActiveScreen(SCREEN_META[(idx + 1) % SCREEN_META.length].id)
  })

  document.getElementById('hero-showcase-trigger')?.addEventListener('click', () => openLightboxByScreen('dashboard'))
  document.getElementById('screen-zoom-btn')?.addEventListener('click', () => openLightboxByScreen(activeScreen))
  document.querySelectorAll('.zoomable-screen').forEach((img) => {
    img.addEventListener('click', () => {
      const panel = img.closest('.screen-panel')
      openLightboxByScreen(panel?.getAttribute('data-screen-panel') || activeScreen)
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
  })
  appWindow?.addEventListener('mouseleave', () => {
    hoverPaused = false
    if (!autoCycleLocked) document.querySelector('.scene-tabs')?.classList.remove('is-paused')
  })
  appWindow?.addEventListener('focusin', () => {
    hoverPaused = true
    document.querySelector('.scene-tabs')?.classList.add('is-paused')
  })
  startSceneAutoCycle()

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

  document.querySelectorAll('#webgl-slots .webgl-slot').forEach((btn, idx) => {
    btn.addEventListener('click', () => focusWebglSlot(idx))
  })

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

  document.getElementById('lang-toggle-btn')?.addEventListener('click', () => {
    currentLang = currentLang === 'zh' ? 'en' : 'zh'
    try { localStorage.setItem(LANG_STORAGE_KEY, currentLang) } catch {}
    applyTranslations()
  })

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
