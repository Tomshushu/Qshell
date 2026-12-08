# Qshell AI Agent & Contributor Guidelines

## 🚨 CRITICAL RULE: Release Pipeline Code Protection (固化发版流程保护协议)

> **⚠️ 严禁修改发版流程代码**
> 本项目已打通「云端全平台编译 ➔ Minisign数字签名 ➔ GitHub Release规范发布 ➔ Gitee Release 同步分发 ➔ 国内加速直链与 `latest.json` 更新」发版流程。
> **受保护发版流水线脚本逻辑已固化，后续常规开发与维护中严禁修改以下受保护文件！**

### 1. 受保护的文件清单 (FROZEN / PROTECTED FILES)
以下文件属于受保护的核心发版基础设施，**任何情况下均不得修改、重命名或重构**：
- `[PROTECTED]` `.github/workflows/release.yml` —— GitHub Actions 自动化编译打包、多平台签名与双端同步流水线
- `[PROTECTED]` `tools/upload-platform-release.mjs` —— 多平台产物规范化上传与 `latest.json` 无竞态合并引擎
- `[PROTECTED]` `tools/build-win-zip.mjs` —— Windows 便携免安装压缩包 (`-portable.zip`) 打包工具
- `[PROTECTED]` `tools/sync-gitee-release.mjs` —— 云端 Runner 极速直传 Gitee Releases 与清单同步引擎
- `[PROTECTED]` `tools/sync-release-manifest.mjs` —— Release 清单处理与国内镜像注入工具
- `[PROTECTED]` `tools/aliyun-fc-index.js` —— 阿里云 Serverless 云函数国内转存逻辑（已加入 .gitignore 忽略）

### 2. 行为准则 (Enforcement Rules)
1. **禁止主动修改**：在进行任何常规业务功能开发、Bug 修复、UI 调整或依赖升级时，**绝对禁止**修改上述受保护文件。
2. **禁止修改发版参数**：禁止更改 Gitee 仓库名、发布流程、双通道 Webhook 机制及全平台产物规范命名规则：
   - Windows：`Qshell_x.y.z_x64-setup.exe`、`Qshell_x.y.z_x64-portable.zip`
   - macOS：`Qshell_x.y.z_universal.{dmg,app.tar.gz}`、`Qshell_x.y.z_aarch64.{dmg,app.tar.gz}`、`Qshell_x.y.z_x64.{dmg,app.tar.gz}`
   - Linux：`Qshell_x.y.z_amd64.AppImage`、`Qshell_x.y.z_amd64.deb`、`Qshell-x.y.z-1.x86_64.rpm`
   - 校验与清单：`SHA256SUMS.txt`、`latest.json`（Minisign 签名内联于 `latest.json`，不单独上传零散 `.sig` 附件）
3. **后续常规发版极简规范**：
   后续版本发版时，**不需要人工全程监控，也不需要修改任何发版代码**，只需按标准发版三步走：
   - 步骤 1：在 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 中递增对应版本号（如 `1.1.0`）；
   - 步骤 2：提交版本号更新 `git commit -am "release(vX.Y.Z): bump version"`；
   - 步骤 3：创建**附注标签**（严禁轻量标签）并推送到远端 `git tag -a vX.Y.Z -m "Release vX.Y.Z" && git push origin main && git push origin vX.Y.Z && git push gitee main && git push gitee vX.Y.Z`。
   GitHub Actions `release.yml` 将自动完成全平台编译、OTA 签名与发布（Gitee Release 同步由 `.github/workflows/sync-gitee.yml` 手动触发或由维护者同步脚本完成）。
