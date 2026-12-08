# Qshell 官方发版标准作业程序 (Release SOP & Collaboration Guide)

> 本文档面向 Qshell 核心维护者、协同开发成员与开源贡献者。为了保证跨平台客户端的稳定性、多环境版本号一致性以及自动化 CI/CD 构建成功率，在进行任何版本发布时**必须严格遵守本发版规程**。

> [!IMPORTANT]
> **📌 发版说明数据源约定 (`CHANGELOG.md` 优先)**
> 每次发布新版本时，**务必先更新根目录的 [`CHANGELOG.md`](./CHANGELOG.md)**，将本次发布的变更整理到 `## [vX.Y.Z] - YYYY-MM-DD` 小节下。
> GitHub Actions 发版流水线（`.github/workflows/release.yml`）会按以下优先级自动生成 GitHub Release 正文与客户端 OTA `latest.json` 中的 `notes`：
> 1. **优先读取 `CHANGELOG.md`** 对应版本号段落（强烈推荐）；
> 2. 若未填写 `CHANGELOG.md`，降级读取 Git 附注标签（`git tag -a`）正文；
> 3. 若仍为空，则由 GitHub API 自动汇总上一个 Tag 至本次 Tag 的 Commit 列表。
>
> 云端流水线完成全平台打包、Minisign 签名与 `latest.json` 生成后，再由本地脚本同步至 Gitee 镜像仓库。

---

## 目录
- [一、 发版生命周期全景流程图](#一-发版生命周期全景流程图)
- [二、 步骤一：版本号规约与文件同步清单](#二-步骤一版本号规约与文件同步清单)
- [三、 步骤二：发版前本地全量质量门禁](#三-步骤二发版前本地全量质量门禁)
- [四、 步骤三：更新 `CHANGELOG.md` 与规范化代码提交（每次发版必做）](#四-步骤三更新-changelogmd-与规范化代码提交每次发版必做)
- [五、 步骤四：创建 Git 附注标签 (Annotated Tag)](#五-步骤四创建-git-附注标签-annotated-tag)
- [六、 步骤五：双源推送与 CI/CD 自动化构建](#六-步骤五双源推送与-cicd-自动化构建)
- [七、 步骤六：GitHub 产物验收、本地同步 Gitee 与 OTA 验证](#七-步骤六github-产物验收本地同步-gitee-与-ota-验证)
- [八、 协同发版常见问题与避坑指南 (FAQ)](#八-协同发版常见问题与避坑指南-faq)

---

## 一、 发版生命周期全景流程图

```mermaid
flowchart TD
    A[准备发版] --> B[1. 确定语义化版本号 SemVer]
    B --> C[2. 运行 npm run bump 同步版本号]
    C --> C2[3. 更新根目录 CHANGELOG.md 新增 vX.Y.Z 小节]
    C2 --> D[4. 执行本地全量门禁检查]
    
    subgraph 质量门禁 [必须 100% 通过]
        D --> D1[cargo check --manifest-path src-tauri/Cargo.toml]
        D --> D2[npx tsc -b --noEmit]
        D --> D3[npm run check:undefined]
        D --> D4[npx vitest run (全量单元测试)]
        D --> D5[npm run build (生产环境打包模拟)]
    end
    
    D1 & D2 & D3 & D4 & D5 --> E{全部门禁是否通过?}
    E -- 存在失败 --> F[本地排查并修复 BUG]
    F --> C
    E -- 全部通过 --> G[4. 规范化提交: release(vX.Y.Z)]
    G --> H[5. 创建专业附注标签: git tag -a vX.Y.Z]
    H --> I[6. 双源推送分支与标签]
    
    subgraph 远端自动化流水线 [GitHub Actions]
        I --> J[推送到 GitHub / Gitee: git push origin main && git push origin vX.Y.Z]
        J --> L[触发 release.yml 流水线]
        L --> M1[Windows 矩阵构建: NSIS 安装包 + 便携 ZIP]
        L --> M2[macOS 矩阵构建: Universal / Apple Silicon / Intel]
        L --> M3[Linux 矩阵构建: AppImage / Deb / RPM]
        M1 & M2 & M3 --> N[发布 GitHub Release 与标准化 latest.json]
    end
    
    N --> S[本地执行 sync_release_assets.py 同步 Gitee Release 与 main/latest.json]
    S --> O[发版圆满完成 🚀]
```

---

## 二、 步骤一：版本号规约与一键自动化同步

Qshell 严格遵循 [语义化版本规范 (Semantic Versioning 2.0.0)](https://semver.org/lang/zh-CN/)：
- **主版本号 (Major)**：架构级不兼容变动（如协议升级、重大底层重构）；
- **次版本号 (Minor)**：向后兼容的功能性重大新增（如新增云漫游模块、新增图表工具）；
- **修订版本号 (Patch)**：向后兼容的缺陷修复与细节体验优化。

### 🚀 全局单一版本源（SSOT）一键同步机制

Qshell 已经实现了**全工程单一事实来源 (Single Source of Truth)**，前端代码已全量动态注入，源码中无需任何硬编码修改。发版时只需通过以下任一方式**改动一个地方**即可：

#### 方式 A：命令行一键自动递增（最推荐，零手动改文件）

```bash
# 自动递增补丁号 (Patch): 1.0.7 -> 1.0.8
npm run bump patch

# 自动递增次版本号 (Minor): 1.0.7 -> 1.1.0
npm run bump minor

# 或者直接指定版本号:
npm run bump 1.0.8
```

#### 方式 B：仅在 `package.json` 修改一个数字

若习惯直接改文件，您只需要打开根目录的 [`package.json`](./package.json)，将 `"version"` 修改为新版本号（如 `"1.0.8"`），然后在终端运行：

```bash
npm run version:sync
```

脚本将自动级联同步以下全部文件，并自动刷新 `Cargo.lock`：
- `package.json`
- `src-tauri/tauri.conf.json`
- `src-tauri/Cargo.toml`
- `README.md` 与 `docs/README_*.md`（Release 徽标与下载链接）
- `src-tauri/Cargo.lock` (自动通过 `cargo check` 刷新)

---

## 三、 步骤二：发版前本地全量质量门禁

为避免将问题推送到云端导致 GitHub Actions 矩阵构建失败（耗时且污染版本号），发版前**必须按顺序在本地通过以下 5 项测试**：

```bash
# 1. Rust 后端类型与依赖编译检查（确保 0 errors, 0 warnings）
cargo check --manifest-path src-tauri/Cargo.toml

# 2. 前后端 IPC 契约检查
npm run check:ipc

# 3. TypeScript 严格类型检查（确保 0 类型报错）
npx tsc -b --noEmit

# 4. 运行时未定义标识符专项拦截（防范打包后浏览器报错）
npm run check:undefined

# 5. 全量前端与集成单元测试套件（确保 100% 测试通过）
npx vitest run

# 6. 生产环境打包预演（验证静态资源压缩与动态分包）
npm run build
```

只有当终端全部返回 **Exit Code 0** 时，方可进入下一步。

---

## 四、 步骤三：更新 `CHANGELOG.md` 与规范化代码提交（每次发版必做）

### 1. 必做：更新根目录 [`CHANGELOG.md`](./CHANGELOG.md)

在提交发版 Commit 和推送 Tag **之前**，请务必打开根目录的 `CHANGELOG.md`：
1. 将 `## [Unreleased]` 下积累的新功能、体验优化、缺陷修复整理并移动到新版本小节；
2. 标题需使用标准版本号格式（推荐使用方括号并附发布日期）：

```markdown
## [v1.0.23] - 2026-12-03

### 新增与体验优化
- **功能名称**：面向用户的简明功能说明。

### 缺陷修复
- 修复某具体场景下出现的问题。
```

> **提示**：流水线支持识别 `## [v1.0.23]`、`## [1.0.23]`、`## v1.0.23` 等二级标题，并会在构建结束后将这段说明同时写入 **GitHub Release 页面正文** 与 **`latest.json` 的 `notes` 字段**（客户端检查更新弹窗直接可见）。若本次遗漏填写 `CHANGELOG.md`，流水线会依次降级读取 `git tag -a` 附注标签正文或 GitHub 自动生成的 Commit 列表。

### 2. 规范化提交发版 Commit

我们遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 规范。发版提交建议采用 `release(vX.Y.Z)` 作为标题，并将更新过的 `CHANGELOG.md` 一并提交：

### 推荐的提交描述模板

```text
release(vX.Y.Z): <版本一句话核心概述>

- [Feature] <新特性分类与详细功能描述>
  - <关键子项特性 1>
  - <关键子项特性 2>
- [Security] <安全性与密码学规范改进>
  - <安全标准与防御机制>
- [Refactor & UX] <界面重构与用户交互优化>
  - <布局或视觉微调>
- [Fixes] <已知 BUG 修复与边界保护>
- [Reliability] <性能优化与测试覆盖率>
```

### 执行提交命令

```bash
# 1. 暂存所有已变更文件
git add -A

# 2. 执行规范化提交
git commit -m "release(v1.0.6): 全量配置端到端零知识漫游与现代化工作区交互重构"
```

---

## 五、 步骤四：创建 Git 附注标签 (Annotated Tag)

> ⚠️ **重要规则**：
> 1. 发版 Tag 必须为**附注标签**（使用 `-a` 参数），**严禁使用轻量标签**（无签名、无日志）。
> 2. 标签名必须以小写字母 `v` 开头，如 `v1.0.6`（GitHub Actions 正则匹配触发依赖：`tags: - 'v*'`）。

### 步骤示范

1. 准备发版说明文件（或直接通过多行参数传入）：
```bash
git tag -a v1.0.6 -F .git/RELEASE_TAG_MSG.txt
```

2. 验证 Tag 是否创建成功：
```bash
git tag -l -n5 "v1.0.6"
git cat-file -p v1.0.6
```

---

## 六、 步骤五：双源推送与 CI/CD 自动化构建

Qshell 维护了两个官方代码托管源：
1. **GitHub**（主仓，负责 Actions 构建、打包与发布托管）
2. **Gitee**（国内镜像仓，负责国内加速克隆与同步分发）

### 合并 `main` 与推送指令（关键步骤）

> ⚠️ **发版必做前置操作**：由于每次本地同步脚本更新 Gitee 根目录 `latest.json` 都会在 Gitee `main` 分支产生一条 `chore(release): update latest.json ... [skip ci]` 提交，合入 `develop` 前**务必先拉取并合并 `gitee/main`**，否则推送时 Gitee 会报 `non-fast-forward` 被拒绝。

```bash
# 1. 切回 main 并先合并 Gitee 上最新的 latest.json 提交
git checkout main
git fetch gitee && git merge --no-edit gitee/main

# 2. 合并 develop 分支并打附注标签
git merge --no-edit develop
git tag -a v1.0.23 -m "Release v1.0.23"

# 3. 推送分支与标签至远端（⚠️ 推送 Tag 将自动触发 GitHub Actions 打包流水线）
# （若 origin 已同时配置 GitHub 与 Gitee 双 pushurl，推送 origin 即可双源同步；否则另执行 git push gitee）
git push origin develop
git push origin main
git push origin v1.0.23
```

> **提示**：全部推送完成后建议本地切回 `develop`（`git checkout develop`），避免后续开发误直接提交到 `main`。

---

## 七、 步骤六：GitHub 产物验收、本地同步 Gitee 与 OTA 验证

标签推送成功后，按以下顺序完成最终分发与验收：

1. **观察并等待 Actions 全部跑绿**：
   - 访问 `https://github.com/Tomshushu/Qshell/actions`；
   - 找到名为 `Release Qshell (全平台自动化打包与 OTA 发布)` 的运行实例；
   - 务必等待**所有构建矩阵及末尾 `publish-and-sync` 步骤全部完成**（这一步会规范化资产命名，并将包含 `CHANGELOG.md` 说明的 `latest.json` 覆盖上传到 GitHub Release）。
2. **检查 GitHub Release 产物发布清单**：
   - 确认 GitHub Release 中已包含 `Qshell_<version>_x64-setup.exe`（Windows）、`Qshell_<version>_aarch64.dmg` / `.app.tar.gz`（macOS）、`Qshell_<version>_amd64.AppImage` / `.deb`（Linux）、对应 `.sig` 签名文件以及 `latest.json`。
3. **同步 Gitee Release 与直链（Actions 跑完后再执行）**：
   - **方式 A（推荐，公开仓库 CI 同步）**：在 GitHub Actions 中手动触发 `.github/workflows/sync-gitee.yml`（内部调用 `tools/sync-gitee-release.mjs`），将安装包、`.sig` 与 Gitee 直链版 `latest.json` 同步至 Gitee Releases。
   - **方式 B（维护者本地脚本，若存在未入库的 `tools-ui` 本地辅助包）**：在本地运行维护者自用同步脚本（`tools-ui/` 默认不随公开仓库分发）：
     ```bash
     python tools-ui/sync_packet/sync_release_assets.py
     ```
     如需先演练比对差异不实际上传，可执行 `--dry-run`。
4. **OTA 升级自测**：
   - 打开旧版本客户端，进入【设置】->【检查更新】，验证默认通道（Gitee）是否能够正常探知新版本、展示 `CHANGELOG.md` 更新日志，并走 Gitee 直链完成下载更新。

---

## 八、 协同发版常见问题与避坑指南 (FAQ)

### Q1: `cargo check` 提示 `Blocking waiting for file lock on build directory`？
- **原因**：本地可能有正在运行的 `cargo run`、`tauri dev` 进程，或者 IDE 的 `rust-analyzer` 后台线程正在占用构建锁。
- **排查与解决**：
  在 PowerShell 中运行 `Get-Process *cargo*` 查看并关闭卡住的旧进程，或等待当前运行结束即可自动释放。

### Q2: 为什么推了 Tag 之后 GitHub Actions 没有触发打包？
- **原因 1**：Tag 名称未以 `v` 开头（例如打成了 `1.0.6` 而不是 `v1.0.6`）。
- **原因 2**：仅执行了 `git push` 而未推送标签（必须显式执行 `git push origin <tag_name>` 或 `git push origin --tags`）。

### Q3: 为什么发版后客户端检查更新提示“当前已是最新版本”？
- **原因 1**：尚未等待 GitHub Actions 完全跑完并执行本地 `sync_release_assets.py`，导致 **Gitee `main` 分支根目录 `latest.json`**（客户端默认国内首选端点）仍停留在上一版本。只要 Gitee 返回 HTTP 200 的旧版 JSON，客户端就不会继续回退检查 GitHub。
- **原因 2**：Release 资产中未生成 `latest.json`，或其中的版本号未严格大于当前客户端版本。
- **解决**：确认 GitHub Actions 全部跑绿后，执行 `python tools-ui/sync_packet/sync_release_assets.py` 并核实 `https://gitee.com/Tom-shushu/qshell/raw/main/latest.json` 的 `version` 已更新。

### Q4: 发版后发现严重阻断性 BUG 怎么处理？
- **严禁强制覆盖（Force Push）已有正式 Tag**。
- **规范做法**：立即定位原因，在本地修复并通过全部门禁后，递增 Patch 版本号（例如从 `v1.0.6` 升级为 `v1.0.7`），按本 SOP 重新发布修复版本。

### Q5: 为什么 GitHub Release 页面或客户端更新弹窗里没有显示本次新功能说明？
- **原因**：忘记在提交与打 Tag 前更新根目录 [`CHANGELOG.md`](./CHANGELOG.md)，或二级标题版本号与 Tag 不匹配（例如 Tag 为 `v1.0.23`，而 `CHANGELOG.md` 仍停留在 `[Unreleased]`）。
- **解决**：确保存在形如 `## [v1.0.23] - YYYY-MM-DD` 的二级标题且下方正文非空。若是已发布的 Release 漏写，可直接补充 `CHANGELOG.md` 后在 GitHub Release 页面手动编辑正文并更新 `latest.json` 中的 `notes` 字段。

### Q6: 推送 `main` 到 Gitee 时提示 `non-fast-forward (rejected)` 怎么办？
- **原因**：上一次发版同步脚本通过 API 提交更新了 Gitee `main` 分支根目录的 `latest.json`（产生了一条 `[skip ci]` commit），本地 `main` 尚未拉取该提交。
- **解决**：切到 `main` 分支执行 `git fetch gitee && git merge --no-edit gitee/main` 合并后再重新推送即可（注意不要使用 `--force` 强推）。
