/**
 * tools/bump-version.mjs
 *
 * Qshell 全局版本一键同步工具：
 * 遵循单一事实来源（SSOT）原则，发版时只需指定一个版本号，即可全自动同步：
 * 1. package.json ("version": "x.y.z")
 * 2. src-tauri/tauri.conf.json ("version": "x.y.z")
 * 3. src-tauri/Cargo.toml (version = "x.y.z")
 * 4. README.md 与 docs/README_*.md (GitHub/Gitee 版本徽标与下载链接)
 * 5. 自动运行 cargo check 刷新 src-tauri/Cargo.lock
 *
 * 用法：
 * 1. 方式一（传参一键递增）：
 *    npm run bump 1.0.8        # 直接指定新版本
 *    npm run bump patch        # 自动递增补丁号: 1.0.7 -> 1.0.8
 *    npm run bump minor        # 自动递增次版本: 1.0.7 -> 1.1.0
 *    npm run bump major        # 自动递增主版本: 1.0.7 -> 2.0.0
 *
 * 2. 方式二（仅在 package.json 改一个数字）：
 *    在 package.json 修改 version 后直接执行：
 *    npm run version:sync
 */

import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execSync } from 'node:child_process'
import process from 'node:process'
import { extractChangelogSection } from './extract-release-notes.mjs'

function parseSemver(ver) {
  const clean = ver.trim().replace(/^v/, '')
  const parts = clean.split('.').map(Number)
  if (parts.length !== 3 || parts.some(n => isNaN(n))) {
    throw new Error(`非法的语义化版本格式: "${ver}" (需符合 X.Y.Z 格式)`)
  }
  return { major: parts[0], minor: parts[1], patch: parts[2], string: clean }
}

function bumpSemver(current, type) {
  const sem = parseSemver(current)
  if (type === 'patch') sem.patch += 1
  else if (type === 'minor') { sem.minor += 1; sem.patch = 0 }
  else if (type === 'major') { sem.major += 1; sem.minor = 0; sem.patch = 0 }
  else throw new Error(`未知的递增类型: ${type} (支持 patch, minor, major)`)
  return `${sem.major}.${sem.minor}.${sem.patch}`
}

async function run() {
  const pkgRaw = await readFile('package.json', 'utf8')
  const pkg = JSON.parse(pkgRaw)
  const currentVersion = pkg.version

  const targetArg = process.argv[2]
  let newVersion = currentVersion

  if (targetArg) {
    if (['patch', 'minor', 'major'].includes(targetArg.toLowerCase())) {
      newVersion = bumpSemver(currentVersion, targetArg.toLowerCase())
    } else {
      newVersion = parseSemver(targetArg).string
    }
  }

  console.log(`=======================================================`)
  console.log(`[Version Tool] 当前版本: ${currentVersion} -> 目标版本: ${newVersion}`)
  console.log(`=======================================================`)

  const updatedFiles = []

  // 1. 更新 package.json
  if (pkg.version !== newVersion) {
    pkg.version = newVersion
    await writeFile('package.json', JSON.stringify(pkg, null, 2) + '\n', 'utf8')
    updatedFiles.push('package.json')
  }

  // 2. 更新 src-tauri/tauri.conf.json
  const tauriPath = 'src-tauri/tauri.conf.json'
  if (existsSync(tauriPath)) {
    const raw = await readFile(tauriPath, 'utf8')
    const tauriConfig = JSON.parse(raw)
    if (tauriConfig.version !== newVersion) {
      tauriConfig.version = newVersion
      await writeFile(tauriPath, JSON.stringify(tauriConfig, null, 2) + '\n', 'utf8')
      updatedFiles.push(tauriPath)
    }
  }

  // 3. 更新 src-tauri/Cargo.toml
  const cargoTomlPath = 'src-tauri/Cargo.toml'
  if (existsSync(cargoTomlPath)) {
    const raw = await readFile(cargoTomlPath, 'utf8')
    // 仅替换 [package] 下的 version
    const updated = raw.replace(/(^\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m, `$1${newVersion}$2`)
    if (updated !== raw) {
      await writeFile(cargoTomlPath, updated, 'utf8')
      updatedFiles.push(cargoTomlPath)
    }
  }

  // 4. 更新全部 README 中的版本徽标与发布下载链接
  const readmeTargets = [
    'README.md',
    'docs/README_zh-CN.md',
    'docs/README_zh-TW.md',
    'docs/README_ja.md',
    'docs/README_ko.md',
  ]
  for (const readmePath of readmeTargets) {
    if (!existsSync(readmePath)) continue
    const raw = await readFile(readmePath, 'utf8')
    const updated = raw
      .replace(/(GitHub-v)[0-9.]+(-blue\.svg)/g, `$1${newVersion}$2`)
      .replace(/(Gitee-v)[0-9.]+(-red\.svg)/g, `$1${newVersion}$2`)
      .replace(/(Release-v)[0-9.]+(-blue\.svg)/g, `$1${newVersion}$2`)
      .replace(/(\/releases\/download\/v)[0-9.]+(\/Qshell_)[0-9.]+/g, `$1${newVersion}$2${newVersion}`)
      .replace(/(\/releases\/tag\/v)[0-9.]+/g, `$1${newVersion}`)
    if (updated !== raw) {
      await writeFile(readmePath, updated, 'utf8')
      updatedFiles.push(readmePath)
    }
  }

  // 5. 自动刷新 src-tauri/Cargo.lock
  console.log(`\n[Cargo] 正在同步 Rust 依赖锁文件 (Cargo.lock)...`)
  try {
    execSync('cargo check --manifest-path src-tauri/Cargo.toml', { stdio: 'inherit' })
    updatedFiles.push('src-tauri/Cargo.lock')
  } catch (err) {
    console.warn(`[Cargo] 警告: cargo check 执行失败，请手动检查 Rust 后端:`, err.message)
  }

  // 6. 检查 CHANGELOG.md 是否已准备对应版本的发版日志
  let hasChangelogEntry = false
  if (existsSync('CHANGELOG.md')) {
    try {
      const changelogRaw = await readFile('CHANGELOG.md', 'utf8')
      hasChangelogEntry = Boolean(extractChangelogSection(changelogRaw, `v${newVersion}`))
    } catch {
      hasChangelogEntry = false
    }
  }

  console.log(`\n=======================================================`)
  console.log(`✨ 版本同步成功完成！全局版本统一对齐至: v${newVersion}`)
  console.log(`=======================================================`)
  console.log(`已同步的配置文件清单:`)
  for (const f of updatedFiles) {
    console.log(`  ✓ ${f}`)
  }

  if (!hasChangelogEntry) {
    console.log(`\n⚠️ [必做提醒] 尚未在 CHANGELOG.md 中找到 "## [v${newVersion}]" 版本说明！`)
    console.log(`   发版工作流将优先提取 CHANGELOG.md 内容作为 GitHub Release 描述与 OTA notes。`)
    console.log(`   请先在 CHANGELOG.md 中添加如下段落再提交与打 Tag:`)
    console.log(`     ## [v${newVersion}] - ${new Date().toISOString().slice(0, 10)}`)
  } else {
    console.log(`\n✓ CHANGELOG.md 已包含 v${newVersion} 版本说明。`)
  }

  console.log(`\n👉 推荐的下一步发版 Git 命令:`)
  console.log(`  git add -A`)
  console.log(`  git commit -m "release(v${newVersion}): bump version to v${newVersion}"`)
  console.log(`  git tag -a v${newVersion} -m "Release v${newVersion}"`)
  console.log(`  git push origin main && git push origin v${newVersion}`)
  console.log(`  git push gitee main && git push gitee v${newVersion}\n`)
}

run().catch((err) => {
  console.error('[Version Tool] 失败:', err.message)
  process.exit(1)
})
