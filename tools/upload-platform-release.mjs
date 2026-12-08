/**
 * tools/upload-platform-release.mjs
 *
 * 在 GitHub Actions 各平台构建完成后：
 * 1. 精准定位并按统一规范命名上传安装包与 OTA 签名产物到 Draft Release（支持幂等重跑）；
 * 2. 输出各平台独立的 platform-manifest-<platform>.json，最终在 publish-and-sync 阶段
 *    无竞态合并为标准 latest.json。
 */
import process from 'node:process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function getCleanVersion() {
  const tag = (process.env.TAG_NAME || process.env.GITHUB_REF_NAME || '').trim()
  if (tag) return tag.replace(/^refs\/tags\//, '').replace(/^v/i, '')
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  return (pkg.version || '1.0.0').replace(/^v/i, '')
}

function findSingleFile(dir, predicate, label) {
  if (!existsSync(dir)) {
    throw new Error(`[Upload] Directory not found for ${label}: ${dir}`)
  }
  const matches = readdirSync(dir).filter((name) => predicate(name))
  if (matches.length === 0) {
    throw new Error(`[Upload] No matching file for ${label} in ${dir}`)
  }
  if (matches.length > 1) {
    matches.sort()
    console.warn(`[Upload] Multiple matches for ${label} in ${dir}: ${matches.join(', ')}; picking ${matches[0]}`)
  }
  return join(dir, matches[0])
}

async function ghRequest(url, options = {}) {
  const token = process.env.GITHUB_TOKEN || ''
  if (!token) throw new Error('[Upload] Missing GITHUB_TOKEN')
  const res = await fetch(url, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'Qshell-Release-Uploader',
      ...(options.headers || {}),
    },
  })
  return res
}

async function listReleaseAssets(ownerRepo, releaseId) {
  const res = await ghRequest(
    `https://api.github.com/repos/${ownerRepo}/releases/${releaseId}/assets?per_page=100`,
  )
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`[Upload] Failed to list release assets (${res.status}): ${text}`)
  }
  return res.json()
}

async function deleteAssetIfExists(ownerRepo, existingAssets, assetName) {
  const found = existingAssets.find((a) => a.name === assetName)
  if (!found) return
  console.log(`[Upload] Deleting stale asset '${assetName}' (ID=${found.id})...`)
  const res = await ghRequest(
    `https://api.github.com/repos/${ownerRepo}/releases/assets/${found.id}`,
    { method: 'DELETE' },
  )
  if (!res.ok && res.status !== 404) {
    const text = await res.text().catch(() => '')
    throw new Error(`[Upload] Failed to delete asset '${assetName}' (${res.status}): ${text}`)
  }
}

async function uploadReleaseAsset(ownerRepo, releaseId, existingAssets, filePath, targetName) {
  if (!existsSync(filePath)) {
    throw new Error(`[Upload] Missing local file: ${filePath}`)
  }
  const buffer = readFileSync(filePath)
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const sizeMb = (buffer.byteLength / 1024 / 1024).toFixed(2)

  for (let attempt = 1; attempt <= 3; attempt++) {
    await deleteAssetIfExists(ownerRepo, existingAssets, targetName)
    console.log(`[Upload] Uploading '${targetName}' (${sizeMb} MB, attempt ${attempt}/3)...`)
    const uploadUrl = `https://uploads.github.com/repos/${ownerRepo}/releases/${releaseId}/assets?name=${encodeURIComponent(targetName)}`
    const res = await ghRequest(uploadUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(buffer.byteLength),
      },
      body: buffer,
      signal: AbortSignal.timeout(Math.max(120_000, Math.ceil(buffer.byteLength / 1024 / 20) * 1000)),
    })

    if (res.ok) {
      const data = await res.json()
      console.log(`[Upload] Uploaded '${targetName}' -> ${data.browser_download_url}`)
      return { name: targetName, sha256, asset: data }
    }

    const errText = await res.text().catch(() => '')
    console.warn(`[Upload] Attempt ${attempt} failed for '${targetName}' (${res.status}): ${errText}`)
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 2000 * attempt))
      existingAssets = await listReleaseAssets(ownerRepo, releaseId)
    } else {
      throw new Error(`[Upload] Failed to upload '${targetName}' after 3 attempts`)
    }
  }
}

function readSignature(sigPath) {
  return readFileSync(sigPath, 'utf8').trim()
}

function buildDownloadUrl(ownerRepo, tagName, assetName) {
  return `https://github.com/${ownerRepo}/releases/download/${tagName}/${assetName}`
}

async function handleWindows(ctx) {
  const { ownerRepo, releaseId, tagName, cleanVer } = ctx
  const existingAssets = await listReleaseAssets(ownerRepo, releaseId)
  const platforms = {}
  const checksums = []

  const nsisDir = join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis')
  const exePath = findSingleFile(nsisDir, (n) => n.endsWith('-setup.exe'), 'Windows NSIS exe')
  const exeName = `Qshell_${cleanVer}_x64-setup.exe`
  const exeUp = await uploadReleaseAsset(ownerRepo, releaseId, existingAssets, exePath, exeName)
  checksums.push({ name: exeUp.name, sha256: exeUp.sha256 })

  // Minisign 签名仅写入 latest.json 供客户端 OTA 校验，不再作为零散 .sig 附件上传
  const exeSigPath = `${exePath}.sig`
  if (existsSync(exeSigPath)) {
    const entry = {
      signature: readSignature(exeSigPath),
      url: buildDownloadUrl(ownerRepo, tagName, exeName),
    }
    platforms['windows-x86_64'] = entry
    platforms['windows-x86_64-nsis'] = entry
  } else {
    console.warn(`[Upload] Warning: signature not found at ${exeSigPath}`)
  }

  const zipDir = join(root, 'src-tauri', 'target', 'bundle')
  const zipPath = findSingleFile(zipDir, (n) => n.endsWith('-portable.zip'), 'Windows portable zip')
  const zipName = `Qshell_${cleanVer}_x64-portable.zip`
  const zipUp = await uploadReleaseAsset(ownerRepo, releaseId, existingAssets, zipPath, zipName)
  checksums.push({ name: zipUp.name, sha256: zipUp.sha256 })

  return { platforms, checksums }
}

async function handleLinux(ctx) {
  const { ownerRepo, releaseId, tagName, cleanVer } = ctx
  const existingAssets = await listReleaseAssets(ownerRepo, releaseId)
  const platforms = {}
  const checksums = []
  const baseBundle = join(root, 'src-tauri', 'target', 'release', 'bundle')

  // AppImage
  const appImageDir = join(baseBundle, 'appimage')
  const appImagePath = findSingleFile(appImageDir, (n) => n.endsWith('.AppImage'), 'Linux AppImage')
  const appImageName = `Qshell_${cleanVer}_amd64.AppImage`
  const appUp = await uploadReleaseAsset(ownerRepo, releaseId, existingAssets, appImagePath, appImageName)
  checksums.push({ name: appUp.name, sha256: appUp.sha256 })

  const appImageSigPath = `${appImagePath}.sig`
  if (existsSync(appImageSigPath)) {
    const entry = {
      signature: readSignature(appImageSigPath),
      url: buildDownloadUrl(ownerRepo, tagName, appImageName),
    }
    platforms['linux-x86_64'] = entry
    platforms['linux-x86_64-appimage'] = entry
  }

  // DEB
  const debDir = join(baseBundle, 'deb')
  const debPath = findSingleFile(debDir, (n) => n.endsWith('.deb'), 'Linux deb')
  const debName = `Qshell_${cleanVer}_amd64.deb`
  const debUp = await uploadReleaseAsset(ownerRepo, releaseId, existingAssets, debPath, debName)
  checksums.push({ name: debUp.name, sha256: debUp.sha256 })

  const debSigPath = `${debPath}.sig`
  if (existsSync(debSigPath)) {
    platforms['linux-x86_64-deb'] = {
      signature: readSignature(debSigPath),
      url: buildDownloadUrl(ownerRepo, tagName, debName),
    }
  }

  // RPM
  const rpmDir = join(baseBundle, 'rpm')
  const rpmPath = findSingleFile(rpmDir, (n) => n.endsWith('.rpm'), 'Linux rpm')
  const rpmName = `Qshell-${cleanVer}-1.x86_64.rpm`
  const rpmUp = await uploadReleaseAsset(ownerRepo, releaseId, existingAssets, rpmPath, rpmName)
  checksums.push({ name: rpmUp.name, sha256: rpmUp.sha256 })

  const rpmSigPath = `${rpmPath}.sig`
  if (existsSync(rpmSigPath)) {
    platforms['linux-x86_64-rpm'] = {
      signature: readSignature(rpmSigPath),
      url: buildDownloadUrl(ownerRepo, tagName, rpmName),
    }
  }

  return { platforms, checksums }
}

async function handleMacos(ctx) {
  const { ownerRepo, releaseId, tagName, cleanVer } = ctx
  const existingAssets = await listReleaseAssets(ownerRepo, releaseId)
  const platforms = {}
  const checksums = []

  const targets = [
    {
      triple: 'aarch64-apple-darwin',
      archTag: 'aarch64',
      keys: ['darwin-aarch64', 'darwin-aarch64-app'],
    },
    {
      triple: 'x86_64-apple-darwin',
      archTag: 'x64',
      keys: ['darwin-x86_64', 'darwin-x86_64-app'],
    },
    {
      triple: 'universal-apple-darwin',
      archTag: 'universal',
      keys: ['darwin-universal', 'darwin-universal-app'],
    },
  ]

  for (const t of targets) {
    const targetBundle = join(root, 'src-tauri', 'target', t.triple, 'release', 'bundle')
    const dmgPath = findSingleFile(join(targetBundle, 'dmg'), (n) => n.endsWith('.dmg'), `${t.triple} dmg`)
    const dmgName = `Qshell_${cleanVer}_${t.archTag}.dmg`
    const dmgUp = await uploadReleaseAsset(ownerRepo, releaseId, existingAssets, dmgPath, dmgName)
    checksums.push({ name: dmgUp.name, sha256: dmgUp.sha256 })

    const tarPath = findSingleFile(
      join(targetBundle, 'macos'),
      (n) => n.endsWith('.app.tar.gz'),
      `${t.triple} app.tar.gz`,
    )
    const tarName = `Qshell_${cleanVer}_${t.archTag}.app.tar.gz`
    const tarUp = await uploadReleaseAsset(ownerRepo, releaseId, existingAssets, tarPath, tarName)
    checksums.push({ name: tarUp.name, sha256: tarUp.sha256 })

    const sigPath = `${tarPath}.sig`
    if (existsSync(sigPath)) {
      const entry = {
        signature: readSignature(sigPath),
        url: buildDownloadUrl(ownerRepo, tagName, tarName),
      }
      for (const k of t.keys) {
        platforms[k] = entry
      }
    } else {
      console.warn(`[Upload] Warning: signature not found at ${sigPath}`)
    }
  }

  return { platforms, checksums }
}

function handleMerge(manifestDir, outputPath, checksumsPath, cleanVer) {
  const merged = {}
  const preferredOrder = [
    'darwin-universal',
    'darwin-universal-app',
    'darwin-aarch64',
    'darwin-aarch64-app',
    'darwin-x86_64',
    'darwin-x86_64-app',
    'linux-x86_64',
    'linux-x86_64-appimage',
    'linux-x86_64-deb',
    'linux-x86_64-rpm',
    'windows-x86_64',
    'windows-x86_64-nsis',
  ]

  const files = existsSync(manifestDir)
    ? readdirSync(manifestDir).filter((f) => f.startsWith('platform-manifest-') && f.endsWith('.json'))
    : []

  const rawPlatforms = {}
  const allChecksums = []
  for (const file of files) {
    const raw = readFileSync(join(manifestDir, file), 'utf8').replace(/^\uFEFF/, '')
    const content = JSON.parse(raw)
    Object.assign(rawPlatforms, content.platforms || {})
    if (Array.isArray(content.checksums)) {
      allChecksums.push(...content.checksums)
    }
  }

  for (const key of preferredOrder) {
    if (rawPlatforms[key]) {
      merged[key] = rawPlatforms[key]
      delete rawPlatforms[key]
    }
  }
  for (const [key, val] of Object.entries(rawPlatforms)) {
    merged[key] = val
  }

  const finalManifest = {
    version: cleanVer,
    notes: '',
    pub_date: new Date().toISOString(),
    platforms: merged,
  }

  writeFileSync(outputPath, JSON.stringify(finalManifest, null, 2), 'utf8')
  console.log(`[Merge] Merged ${files.length} platform manifests (${Object.keys(merged).length} entries) -> ${outputPath}`)

  if (checksumsPath && allChecksums.length > 0) {
    const uniqueByName = new Map()
    for (const item of allChecksums) {
      if (item && item.name && item.sha256) {
        uniqueByName.set(item.name, item.sha256)
      }
    }
    const lines = Array.from(uniqueByName.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, sha256]) => `${sha256}  ${name}`)
    writeFileSync(checksumsPath, lines.join('\n') + '\n', 'utf8')
    console.log(`[Merge] Generated ${checksumsPath} (${lines.length} SHA-256 entries)`)
  }
}

async function main() {
  const mode = (process.argv[2] || '').trim()
  const cleanVer = getCleanVersion()

  if (mode === 'merge') {
    const inputDir = process.argv[3] || '.'
    const outputFile = process.argv[4] || 'latest.json'
    const checksumsFile = process.argv[5] ? resolve(process.argv[5]) : null
    handleMerge(resolve(inputDir), resolve(outputFile), checksumsFile, cleanVer)
    return
  }

  const ownerRepo = process.env.GITHUB_REPOSITORY || 'Tomshushu/Qshell'
  const releaseId = process.env.GITHUB_RELEASE_ID || ''
  const tagName = (process.env.TAG_NAME || process.env.GITHUB_REF_NAME || `v${cleanVer}`).replace(/^refs\/tags\//, '')

  if (!releaseId) {
    throw new Error('[Upload] Missing GITHUB_RELEASE_ID')
  }

  const ctx = { ownerRepo, releaseId, tagName, cleanVer }
  let result

  if (mode === 'windows') {
    result = await handleWindows(ctx)
  } else if (mode === 'linux') {
    result = await handleLinux(ctx)
  } else if (mode === 'macos') {
    result = await handleMacos(ctx)
  } else {
    throw new Error(`[Upload] Unknown mode '${mode}'. Expected: windows | linux | macos | merge`)
  }

  const manifestFile = resolve(root, `platform-manifest-${mode}.json`)
  writeFileSync(
    manifestFile,
    JSON.stringify(
      {
        version: cleanVer,
        platforms: result.platforms,
        checksums: result.checksums,
      },
      null,
      2,
    ),
    'utf8',
  )
  console.log(
    `[Upload] Generated ${manifestFile} (${Object.keys(result.platforms).length} platform entries, ${result.checksums.length} checksums)`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
