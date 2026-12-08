# Qshell 工具箱指南 (Tools & Utilities)

本文档记录 `tools/` 目录下的工程辅助脚本与日常运维工具。

---

## 🛠️ tools 目录实用工具一览

| 脚本文件 | 作用说明 | 常见使用时机 |
| :--- | :--- | :--- |
| **`extract-release-notes.mjs`** | 按「`CHANGELOG.md` → Git 附注标签」优先级提取当前版本的发布说明 | GitHub Actions 自动化发版流水线自动执行 |
| **`upload-platform-release.mjs`** | 将 Windows / macOS（Universal·ARM64·Intel）/ Linux（AppImage·DEB·RPM）产物规范上传并无竞态合并 `latest.json` | GitHub Actions 自动化发版流水线自动执行 |
| **`sync-release-manifest.mjs`** | 为 GitHub Releases 规范化命名、注入加速镜像并将版本说明写入 `latest.json` (`notes`) | GitHub Actions 构建打包末尾自动执行 |
| **`sync-gitee-release.mjs`** | 将 GitHub Releases 安装包与 `latest.json` 同步到 Gitee Releases（受保护冻结脚本） | `.github/workflows/sync-gitee.yml` 手动触发执行 |
| **`bump-version.mjs`** | 一键同步 `package.json`、`tauri.conf.json`、`Cargo.toml`、`README.md` 与 `docs/README_*.md` 版本并刷新 `Cargo.lock` | 发布新版本前执行版本号递增 |
| **`check-undefined.mjs`** | 编译前静态检测前端代码是否存在运行时未定义引用的风险 | `npm run build` / CI 时自动前置校验 |
| **`check-ipc-contract.mjs`** | 静态校验前端调用的 Tauri IPC 命令是否均已在 Rust 侧注册 | CI 门禁 / 调整前后端 IPC 命令后执行 |
| **`build-win-zip.mjs`** | 将 Windows NSIS 打包产物制作成便于免安装便携使用的 ZIP 包 | Windows 打包时生成便携包 |
| **`gen-dmg-bg.py` / `gen-nsis-bg.py`** | 生成 macOS DMG 安装背景图与 Windows NSIS 安装向导横幅背景 | UI 视觉与安装向导品牌定制 |
| **`bmc-mock/`** | 本地 Redfish/BMC 模拟服务端与测试证书（仅用于本地调试，非生产凭据） | 开发调试 BMC 电源/传感器面板时启动 |
| **`mock-servers/`** | 本地 SSH/SFTP 模拟服务端配置与非生产测试夹具（`certs/` 内均为虚拟密钥） | 本地协议与证书认证集成测试 |
| **`stress/`** | SSH 连接池与压测辅助脚本 | 性能与稳定性压测验证 |
