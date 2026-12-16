# Qshell 后续规划与移动端演进路线图 (Roadmap)

> 本文档用于记录 Qshell 中长期跨端与工程演进计划，供后续排期与架构重构参考。

---

## 一、移动端规划（Android / iOS）

### 1. 产品定位与能力边界（精简聚焦服务器运维）
移动端聚焦 **“随身服务器远程运维与应急排障”**，保留远程核心能力，**主动裁剪非服务器及强桌面依赖模块**：

- **保留能力**：
  - 远程会话：SSH 终端、Telnet、跳板机（ProxyJump）与端口转发
  - 文件管理：SFTP / FTP / FTPS 浏览与基础上传下载、在线文本查看与编辑
  - 轻量运维：Docker / Systemd / 进程 / 基础监控、BMC Redfish 带外电源与传感器管理
  - 安全与漫游：SQLite Vault 密库、零知识端到端加密（E2EE）云漫游同步（GitHub / Gitee / Supabase）
- **明确裁剪能力（移动端不支持）**：
  - 本地终端（`portable-pty`：受 iOS/Android 沙盒限制）
  - 工业串口（`serialport` / COM）
  - Windows RDP 桌面、PKCS#11 智能卡驱动（`cryptoki`）、Kerberos/GSSAPI 与 X11 转发（`libloading`）
  - 系统托盘（`tray-icon`）、桌面单实例（`tauri-plugin-single-instance`）、桌面 OTA 自更新（`tauri-plugin-updater`，移动端走应用商店或系统安装器）、跨窗口拖拽分屏

### 2. 仓库组织与兼容性原则
- **优先级推荐（二选一）**：
  - **方案 A（同仓共核）**：复用 `src-tauri` 核心 crate 与前端 `store/`、`services/`、`secret-vault.ts`、`i18n/`，Rust 侧通过 `#[cfg(desktop)]` 隔离桌面模块，前端入口按运行平台分流加载桌面壳与 `src/mobile/` 移动端壳。
  - **方案 B（独立移动端仓库）**：新建独立移动端仓库并基于现有代码裁剪，**必须严格锁定并同步 `qshell.db` Schema 与 E2EE 云漫游加密协议版本**，避免手机与桌面端互通同步出现解密失败或字段丢失。

### 3. 后端改造重点（Rust / Tauri 2）
1. **桌面插件与依赖隔离**：在 `Cargo.toml` 中将 `tray-icon`、`single-instance`、`updater`、`portable-pty`、`serialport`、`cryptoki`、`libloading` 设为 `#[cfg(desktop)]` 依赖或可选 feature；`rdp` 并非 Cargo 依赖，而是 `src-tauri/src/lib.rs` 中的本地 `mod rdp`，需在该文件中用 `#[cfg(desktop)]` 隔离。
2. **密钥存储适配**：iOS 可复用 `keyring` 的 `apple-native`（Keychain）；Android 需补充 Android Keystore 存储实现或提供纯端侧主密码解锁模式。
3. **OAuth 登录回调**：将桌面端本地环回 HTTP 服务（`oauth::start_oauth_loopback`）替换为移动端系统浏览器 + Custom Scheme Deep Link 回调。
4. **移动网络与后台保活**：强化 App 从后台切回前台时的 TCP/SSH 死连接瞬时探活与无感自动重连机制（应对 iOS 与 Android 后台挂起 Socket 限制）。
5. **iOS 上架前置准备**：准备 Apple Developer 账号（Xcode 签名打包）、完善 App Store 出口加密合规声明（SSH/AES-GCM）。

### 4. 前端与移动端 UI/UX 改造重点
1. **响应式外壳与安全区**：解除 `tauri.conf.json` 中默认 `1400×900` 窗口及 `1000×700` 最小尺寸（`minWidth`/`minHeight`）约束的假设，适配刘海屏与底部手势区（`env(safe-area-inset-*)`）；首页与设置页改为移动抽屉侧栏 + 底部 Tab 导航，单屏全屏切换替代多路分屏。
2. **触屏交互重构**：将现有大量基于 `ContextMenu` / `onContextMenu` 的桌面右键交互、鼠标框选（`useMarqueeSelection`）与悬停（Hover）操作改为长按弹出菜单、显式操作按钮与底部 `ActionSheet`。
3. **终端触控与虚拟按键栏（核心体验项）**：
   - 在 `xterm.js` 上方/键盘顶部提供随软键盘浮动的快捷虚拟按键条（`Esc`、`Tab`、`Ctrl`、`Alt`、`↑ ↓ ← →`、`|`、`/`、`~` 等与组合键状态切换）；
   - 处理软键盘弹出时的视口动态收缩与光标行自动滚动，避免遮挡命令行；
   - 优化移动端 WebView 下中文输入法（IME）输入稳定性、单指滑动滚动与双指缩放字号手势。

---

## 二、鸿蒙（HarmonyOS NEXT）评估状态
- **当前状态**：**暂不列入近期开发排期**。
- **原因**：Tauri 2 官方与 Wry 目前尚未支持 `ohos` / ArkWeb 后端。后续仅在官方/社区生态完善，或确有原生 ArkTS + Rust NAPI-RS 封装需求时再行立项。

---

## 三、桌面端与工程持续完善备选（低成本可随时推进）
1. **Linux ARM64（`aarch64`）原生安装包**：在 GitHub Actions 增加 `ubuntu-22.04-arm` 构建节点，覆盖国产飞腾/鲲鹏 ARM PC、树莓派桌面及 Apple Silicon 下的 ARM Linux 虚拟机。
2. **Windows 原生 ARM64（`aarch64-pc-windows-msvc`）**：目前通过 Win11 x64 仿真运行已可满足绝大多数场景，后续视 ARM PC 用户反馈按需补齐原生编译。
3. **macOS Apple Developer ID 签名与公证（Notarization）**：接入开发者证书消除首次安装时的 Gatekeeper 系统拦截提示。
4. **工程元数据与构建细节**：将 `src-tauri/Cargo.toml` 与 `package.json` 中的 `homepage` 更新为官网地址 `https://tomshushu.github.io/Qshell/`（消除新版 Cargo `cargo::redundant_homepage` 警告），并按需对前端主 bundle 做按需拆包优化。
