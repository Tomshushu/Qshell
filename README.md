<div align="center">

<p align="center">
  <img src="./public/logo.png" alt="Qshell Logo" width="108" height="108" />
</p>

# Qshell

### 🚀 Modern High-Performance Desktop Terminal & Multi-Protocol Operations Workbench

<p align="center">
  <a href="./README.md"><b>English</b></a> |
  <a href="./docs/README_zh-CN.md"><b>简体中文</b></a> |
  <a href="./docs/README_zh-TW.md"><b>繁體中文</b></a> |
  <a href="./docs/README_ja.md"><b>日本語</b></a> |
  <a href="./docs/README_ko.md"><b>한국어</b></a>
</p>

[![Official Website](https://img.shields.io/badge/Website-Qshell-0ea5e9.svg?style=flat-square&logo=googlechrome&logoColor=white)](https://tomshushu.github.io/Qshell/)
[![GitHub Release](https://img.shields.io/badge/GitHub-v1.0.27-blue.svg?style=flat-square&logo=github)](https://github.com/Tomshushu/Qshell/releases)
[![Gitee Release](https://img.shields.io/badge/Gitee-v1.0.27-red.svg?style=flat-square&logo=gitee)](https://gitee.com/Tom-shushu/qshell/releases)
[![License](https://img.shields.io/badge/License-Apache%202.0-green.svg?style=flat-square)](./LICENSE)
![Platform: Windows | macOS | Linux](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg?style=flat-square)

**Lightweight & Blazing Fast · Local Markov Command Prediction · Modern Aesthetics · Zero-Knowledge E2EE Cloud Sync · Full-Stack Protocol Hub · SSH-Based Monitoring**

[🌐 Official Website](https://tomshushu.github.io/Qshell/) · [📸 Product Showcase](#-product-showcase) · [✨ Highlights](#-why-qshell-highlights) · [📖 Key Features](#-key-features) · [📦 Download](#-download--installation) · [💬 Feedback](#-feedback--support)

</div>

---

## ✨ Why Qshell? (Highlights)

Qshell is engineered to deliver a **lightweight, agile, secure, and all-in-one** next-generation server management workbench, seamlessly bridging terminal workflows with daily DevOps scenarios:

- ⚡ **Ultra Lightweight · Native Performance**  
  Built on a lightweight native desktop core, idling at only **~60MB RAM** with sub-second cold starts. Hardware-accelerated terminal rendering handles 100,000+ lines of high-frequency streaming logs smoothly without frame drops.

- 🧠 **Local Markov Chain Command Prediction & OSC-7 CWD Context**  
  Driven by a first-order Markov transition probability model combined with terminal OSC-7 protocol: **0ms local inference, 0 Token cost, and 100% offline data confidentiality**. Preloaded with 7 major engineering workflows (Git, Docker, Systemd, etc.) and dynamic slot extraction/propagation (e.g., `mkdir` intelligently suggests `cd <dir>`), adapting in real-time to your keystroke muscle memory.

- 🎨 **Top-Tier Geek Design Engineering (Linear, Raycast & Cursor Standards)**  
  Full-stack visual refactoring: tactile Raycast `<Kbd>` keycap pills, Linear-inspired soft badges with `status-dot-pulse` breathing dots, hairline glassmorphic depth, and anti-jitter tabular figures (`tabular-nums`) across transfer rates and monitoring metrics.

- 📁 **Modern SFTP Directory Refactoring & Instant Document Preview**  
  Dual-pane capsule pill breadcrumb navigation, hairline table without vertical grid noise, dedicated `FolderUp` parent navigation row, and high-concurrency recursive transfer pool. Native in-app preview for Word (`.docx`), Excel (`.xlsx`), PPT (`.pptx`), PDF, code syntax highlighting, and archives without external software.

- 🖥️ **All-in-One Multi-Protocol Asset Hub**  
  Native support for **SSH, Local Shell, Telnet, Industrial Serial (COM), VNC, FTP / FTPS, Windows Native RDP, and Out-of-Band BMC Redfish** over HTTPS. Includes multi-hop ProxyJump, SSH tunneling, custom hierarchical grouping, and localized OS support.

- 📊 **SSH-Based Deep System Perception & Monitoring**
  Live CPU, memory breakdown, disk I/O, and network throughput telemetry over standard SSH; integrated **Systemd service manager** (with `journalctl` stream), process tree, and **Docker container lifecycle**.

- 🔐 **Zero-Knowledge E2EE End-to-End Cloud Roaming**  
  Cross-device seamless sync via private GitHub / Gitee repositories. Armed with `PBKDF2-HMAC-SHA256 + AES-256-GCM` military-grade encryption: master passwords and credentials **never leave your device in plaintext**.

- 🛡️ **Unlimited Multi-Pane Tiling & Frictionless Interaction**  
  Recursive binary tree split panes with zero layout limits, independent workspaces, tab locking/coloring, dynamic video wallpapers, and instant selection copy dismiss.

- 🤖 **AI Ops Assistant with Extensible MCP Plugins**  
  Five zero-config diagnostic plugins (Docker, JVM, Kubernetes, Nginx, Linux kernel) ship out of the box, reusing your saved server connections. You can also connect custom MCP servers (local or remote HTTP / SSE) from **AI Settings → MCP Plugin Hub** with read/write authorization, encrypted credentials, and sensitive-data sanitization.

---

## 📸 Product Showcase

<p align="center">
  <img src="./website/assets/screens/dashboard.png" alt="Qshell Server Dashboard" width="96%" />
  <br />
  <sub><b>Grouped Server Dashboard</b> — Tag filters, environment badges, and one-click connection across SSH, Desktop, Serial, and BMC assets</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./website/assets/screens/ai-assistant.png" alt="AI Ops Assistant" width="100%" />
      <br />
      <sub><b>AI Ops Assistant</b> — Tab-isolated Agent diagnostics with read-only probe approval &amp; structured evidence tables</sub>
    </td>
    <td width="50%" align="center">
      <img src="./website/assets/screens/split-panes.png" alt="Recursive Split Panes" width="100%" />
      <br />
      <sub><b>Recursive Split Panes</b> — Drag-and-drop unlimited split layouts with independent sessions</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./website/assets/screens/command-broadcast.png" alt="Command Broadcast" width="100%" />
      <br />
      <sub><b>Multi-Pane Command Broadcast</b> — Execute operational commands across multiple hosts simultaneously</sub>
    </td>
    <td width="50%" align="center">
      <img src="./website/assets/screens/terminal-themes.png" alt="Terminal Themes and Wallpapers" width="100%" />
      <br />
      <sub><b>Terminal Themes &amp; Custom Wallpapers</b> — 50 built-in presets with adjustable background opacity</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./website/assets/screens/monitoring.png" alt="SSH System Telemetry" width="100%" />
      <br />
      <sub><b>Real-Time SSH Telemetry</b> — Live CPU, memory, disk I/O, and network monitoring without installing remote agents</sub>
    </td>
    <td width="50%" align="center">
      <img src="./website/assets/screens/new-connection.png" alt="Multi-Protocol Connections" width="100%" />
      <br />
      <sub><b>All-in-One Connection Hub</b> — SSH, Windows RDP/VNC, network devices, BMC Redfish, serial ports, and local shells</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./website/assets/screens/cloud-backup.png" alt="Zero-Knowledge E2EE Cloud Sync" width="100%" />
      <br />
      <sub><b>Zero-Knowledge E2EE Cloud Sync</b> — Client-side AES-256-GCM encryption before syncing to private repositories</sub>
    </td>
    <td width="50%" align="center">
      <img src="./website/assets/screens/app-lock.png" alt="Gesture Pattern App Lock" width="100%" />
      <br />
      <sub><b>Passcode &amp; Pattern App Lock</b> — Idle auto-lock &amp; instant screen lock to protect saved credentials when away</sub>
    </td>
  </tr>
</table>

---

## 📖 Introduction

**Qshell** is a modern, high-performance desktop server operations workbench crafted for system administrators, SREs, and operations engineers.

Designed for speed, security, and everyday practicality, Qshell unifies multi-protocol terminals and remote desktops (SSH / Local Shell / Telnet / Serial / VNC / RDP / FTP & FTPS / BMC Redfish), enterprise authentication (PKCS#11 Smart Card / YubiKey PIV, Kerberos / GSSAPI SSO, 2FA / OTP, OpenSSH CA Certificates), concurrent SFTP with instant document preview, session recording & playback, SSH-based telemetry, Systemd management, Docker container control, SSH tunneling, and zero-knowledge end-to-end encrypted sync into one cohesive desktop experience.

---

## 🌟 Key Features

### 1. ⚡ Native Performance & Modern Workspace
- **Ultra-Low Footprint**: Over **70% memory reduction** compared to conventional terminal clients, with sub-second cold starts.
- **Hardware-Accelerated Rendering**: Smoothly handles 100,000+ lines of scrolling terminal output with GPU rendering.
- **Unlimited Multi-Pane Split (Binary Tree)**:
  - Drag and drop tabs to any viewport edge (top/bottom/left/right) for recursive nested tiling without pane count limits;
  - Resizable split proportions with minimum viewport safety constraints.
- **Multi-Workspace & Tab Protection**: Isolated workspaces, session cloning, tab renaming, accidental-close protection (locking), and custom color coding. Terminal instances and history persist seamlessly across layout transitions.

### 2. 🧠 Local Markov Command Intelligence & CWD Context
- **0ms Local Inference · Zero Token Cost**:
  - Operates 100% on-device without cloud LLM round-trip latency or quota limits;
  - Completely offline and confidential—no API keys required, ideal for air-gapped data centers.
- **Built-in Engineering Workflow Priors**:
  - **Git**: `git add .` $\xrightarrow{96\%}$ `git commit -m ""` $\xrightarrow{94\%}$ `git push`; `git pull` $\rightarrow$ `npm/pnpm install`;
  - **Docker**: `docker-compose down` $\xrightarrow{94\%}$ `docker-compose up -d` $\rightarrow$ `docker-compose logs -f`;
  - **Systemd**: `systemctl restart <svc>` $\xrightarrow{96\%}$ `systemctl status <svc>` $\rightarrow$ `journalctl -u <svc> -f`;
  - **Archive & Directories**: `tar -zxvf <pkg>` $\rightarrow$ `cd <extracted_dir>`; `df -h` $\rightarrow$ `du -sh * | sort -hr | head -n 10`.
- **Dynamic Slot Extraction & Propagation**:
  - Intelligently extracts arguments from preceding commands (paths, service names, container IDs, git branches);
  - E.g., executing `mkdir -p /data/app_v2`, typing `c` automatically fills `cd /data/app_v2`. Press <kbd>Tab</kbd> to accept.
- **OSC-7 Driven Real-Time Working Directory (CWD) Awareness**:
  - Hooks into terminal OSC-7 escape sequences to track remote shell working directories in real time;
  - Isolates and weights commands by directory context (e.g., prioritizing log viewing in `/var/log` and build commands in source repos).
- **Online Self-Learning & Recency Decay**:
  - Automatically learns and weights command transitions upon pressing Enter;
  - Adapts to proprietary scripts and habits within 1-2 executions with half-life recency decay.

### 3. 🎨 Modern Design System & Tactile Engineering
- **Tactile Keycap Components (Raycast-Style `<Kbd>`)**: Physical desktop keycap styling with hairline bevels, subtle top specular highlights, and explicit `xs`, `sm`, and `md` size standards.
- **Linear-Grade Soft Badges & Pulse Dots**: Low-saturation soft badges (`soft`, `soft-success`, `soft-warning`, `soft-destructive`, `soft-info`) combined with `status-dot-pulse` live breathing dots for connection, listening, and transfer states.
- **Hairline Glassmorphism & Floating HUDs**: Global command palette (⌘K), terminal search bar, and context menus feature `inset 0 1px 0` top inner glow with layered anti-aliased floating drop shadows.
- **Cursor-Inspired Aurora Glow**: Ambient deep aurora glow in the AI Assistant header and primary panels for an elegant, non-fatiguing visual hierarchy.
- **Tabular Figures Anti-Jitter**: Applied `font-mono tabular-nums` across SFTP transfer rates, process metrics (PID, CPU, MEM, VSZ, RSS), serial baud rates, and search match counters to prevent numeric wobble.

### 4. 📁 Modern SFTP & Out-of-the-Box Document Preview
- **Capsule Pill Breadcrumbs**: Rounded pill hierarchy navigation with `FolderOpen` active indicator and root/drive quick-switching.
- **Hairline Pure Table & Dedicated Parent Row**: Clean horizontal hairlines with zero vertical grid noise, paired with a dedicated `FolderUp` parent row to prevent accidental renaming.
- **High-Concurrency Recursive Transfer Pool**: Optimized worker pool for directory traversal and file uploads/downloads with smoothed throughput metrics.
- **Zero-Dependency Native Document Preview**:
  - 📄 **Office & Docs**: Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`), PDF, Markdown;
  - 🖼️ **Images**: PNG, JPG, WEBP, GIF, SVG, BMP, TIFF, PSD;
  - 📦 **Archives**: Interactive tree preview for Zip / Jar / Apk, inline preview for Tar, Gz, 7z, Rar, and multi-format extraction (including Xz & Bz2);
  - 📝 **Code & Logs**: Syntax highlighting for major programming languages with in-place lightweight editing.

### 5. 🔐 Zero-Knowledge End-to-End Encrypted Sync (E2EE)
- **Full Configuration Roaming**: Encrypted sync of servers, credentials, hierarchical groups, SSH keys, tags, known host fingerprints, quick commands, and log bookmarks.
- **Multimedia Wallpaper Roaming**: Synchronize custom terminal background images and looping video wallpapers across operating systems using the virtual `media://` protocol.
- **Cryptographic Specifications**:
  - **NIST SP 800-132**: `PBKDF2-HMAC-SHA256` (100,000 iterations + 16-byte cryptographically secure salt);
  - **NIST SP 800-38D**: Authenticated encryption via `AES-256-GCM` with 16-byte integrity tags;
  - **Zero-Knowledge Architecture**: Master passwords and private keys are never transmitted in plaintext.

### 6. 🖥️ Multi-Protocol Asset Management & Enterprise Authentication
- **Broad Protocol Support**:
  - **Linux / Unix / Arm**: SSH shell, SFTP / SCP / FTP / FTPS file transfer, VNC remote desktop, Local Shell (ConPTY / Unix PTY), custom terminal themes, and localization;
  - **Serial & Hardware (COM)**: Industrial-grade serial terminal (baud rates, parity, data bits, stop bits, flow control, HEX/ASCII, CRC checksums, DTR/RTS signals, YModem/XModem/ZMODEM, auto-reconnect) and Telnet;
  - **Windows Targets**: Native RDP client invocation & VNC desktop access;
  - **BMC Out-of-Band Management**: Redfish over HTTPS with remote power control and hardware health telemetry.
- **SSH Tunneling (Port Forwarding)**: Local (`-L`), Remote (`-R`), and Dynamic SOCKS5 (`-D`) proxy forwarding, plus X11 forwarding.
- **Enterprise-Grade Authentication**: Passwords, passphrase-protected private keys, SSH Agent forwarding, **OpenSSH CA Certificates**, **2FA / OTP (`keyboard-interactive`)**, **PKCS#11 Hardware Keys (YubiKey PIV / Smart Card)**, **Kerberos / GSSAPI (`gssapi-with-mic`) SSO**, reusable Global Auth Profiles, and multi-hop ProxyJump.
- **Session Recording & Desktop Integration**: Terminal session recording and variable-speed playback (`.jsonl` / asciinema `.cast`), system tray quick connect, and desktop shortcuts.
- **Server Recycle Bin**: Soft deletion with one-click recovery.

### 7. 📊 SSH-Based System Monitoring & Ops Toolbox
- **SSH-Channel Telemetry**: Real-time CPU, detailed memory allocation, disk I/O, network bandwidth, and TCP retransmission rates collected over standard SSH channels.
- **Systemd Management**: GUI start/stop/restart/reload for Linux services, boot enablement management, and live streaming `journalctl` logs.
- **Process & Port Inspection**: Real-time process tree resource sorting, PID safety verification, and network listening port visual mapping.
- **Docker Management**: Inspect container states, stream live container logs, and execute start/stop/restart commands.
- **Network Diagnostics**: One-click DNS lookup, Ping latency jitter, TCP port probing, and HTTP status verification.

### 8. 🛡️ Enterprise Security & Privacy Control
- **Application Lock**: Dual-mode protection (passcode or 9-dot pattern lock) with idle auto-lock and sensitive session teardown (<kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>L</kbd>).
- **Dangerous Command Guard**: Multi-line script and large text paste confirmation dialog to safeguard against hidden reverse shell injections.
- **Host Key Verification**: Strict SSH host key fingerprint management and MITM defense.
- **Frictionless Copy**: Terminal selection copy dismisses immediately without delays or intrusive toast popups.

---

## 📦 Download & Installation

> 🌐 **Recommended**: Visit the [**Qshell Official Website**](https://tomshushu.github.io/Qshell/) to auto-detect your system and start direct in-page downloads at optimal speed.

Qshell provides official installers and portable packages across Windows, macOS, and Linux:

| Operating System | Architecture | Package Format | Fast Mirror (Gitee) | Global Release (GitHub) |
| :--- | :--- | :--- | :--- | :--- |
| **Windows** | x86_64 / x64 (ARM64 compatible) | `.exe` Installer | [⚡ Download exe](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.27/Qshell_1.0.27_x64-setup.exe) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.27) |
| **Windows** | x86_64 / x64 | `-portable.zip` | [⚡ Download zip](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.27/Qshell_1.0.27_x64-portable.zip) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.27) |
| **macOS** | Universal (Apple Silicon + Intel) | `.dmg` | [⚡ Download Universal dmg](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.27/Qshell_1.0.27_universal.dmg) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.27) |
| **macOS** | Apple Silicon (M1-M4) / Intel | `.dmg` | [⚡ aarch64](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.27/Qshell_1.0.27_aarch64.dmg) · [⚡ x64](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.27/Qshell_1.0.27_x64.dmg) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.27) |
| **Linux** | x86_64 / amd64 | `.AppImage` / `.deb` / `.rpm` | [⚡ AppImage](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.27/Qshell_1.0.27_amd64.AppImage) · [⚡ deb](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.27/Qshell_1.0.27_amd64.deb) · [⚡ rpm](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.27/Qshell-1.0.27-1.x86_64.rpm) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.27) |

> 🔄 **Seamless OTA Updates**: Existing Qshell users can go to **Settings → Check for Updates** to upgrade automatically with built-in fastest-mirror selection and signature verification.

---

## ⌨️ Productivity Tips & Shortcuts

| Shortcut (Windows/Linux) | Shortcut (macOS) | Action & Description |
| :--- | :--- | :--- |
| <kbd>Ctrl</kbd> + <kbd>K</kbd> | <kbd>Cmd</kbd> + <kbd>K</kbd> | **Global Command Palette** (Search servers, execute actions, switch themes) |
| <kbd>Ctrl</kbd> + <kbd>T</kbd> | <kbd>Cmd</kbd> + <kbd>T</kbd> | **New Terminal Tab** for current server |
| <kbd>Ctrl</kbd> + <kbd>W</kbd> | <kbd>Cmd</kbd> + <kbd>W</kbd> | **Close Active Tab** (Protected with confirmation prompt) |
| <kbd>Ctrl</kbd> + <kbd>Tab</kbd> | <kbd>Ctrl</kbd> + <kbd>Tab</kbd> | Cycle to **Next Tab** |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Tab</kbd> | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Tab</kbd> | Cycle to **Previous Tab** |
| <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>L</kbd> | <kbd>Cmd</kbd> + <kbd>Option</kbd> + <kbd>L</kbd> | **Lock Application** (Lock screen / setup security) |
| <kbd>Ctrl</kbd> + <kbd>F</kbd> | <kbd>Cmd</kbd> + <kbd>F</kbd> | Toggle **Terminal Search Bar** (Tabular figure anti-jitter) |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>U</kbd> | <kbd>Cmd</kbd> + <kbd>Shift</kbd> + <kbd>U</kbd> | Toggle **Multi-Line Command Compose Bar** |
| <kbd>Alt</kbd> + <kbd>C</kbd> | <kbd>Alt</kbd> + <kbd>C</kbd> | Open **Quick Commands** Drawer |
| <kbd>Ctrl</kbd> + <kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd> | <kbd>Cmd</kbd> + <kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd> | **Zoom Terminal Font** (In / Out / Reset) |
| <kbd>F11</kbd> | <kbd>F11</kbd> | Toggle **Terminal Fullscreen** |
| <kbd>F5</kbd> / <kbd>F2</kbd> / <kbd>Delete</kbd> | <kbd>F5</kbd> / <kbd>F2</kbd> / <kbd>Delete</kbd> | **SFTP File Actions** (Refresh / Rename / Delete) |
| <kbd>Esc</kbd> | <kbd>Esc</kbd> | Close search bar / dialog, restoring focus to active terminal |
| **Drag Tab to Pane Edge** | **Drag Tab to Pane Edge** | **Unlimited Multi-Pane Split**: Drag to top/bottom/left/right highlights |
| **Tab Context Menu** | **Tab Context Menu** | Session clone, rename, lock protection, and color classification |

---

## 💬 Feedback & Support

We welcome product suggestions and bug reports from all users:
- **Official Website**: [https://tomshushu.github.io/Qshell/](https://tomshushu.github.io/Qshell/)
- **Issue Feedback**: Submit bug reports or feature requests via [GitHub Issues](https://github.com/Tomshushu/Qshell/issues) or [Gitee Issues](https://gitee.com/Tom-shushu/qshell/issues).
- **Security Reporting**: Please report security vulnerabilities privately via [**SECURITY.md**](./SECURITY.md).

---

## 📄 License

Licensed under [Apache License 2.0](./LICENSE). Free for commercial and non-commercial use with patent protection. Copyright © Qshell Community.
