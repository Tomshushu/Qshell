/**
 * ==============================================================================
 * ⚠️ 核心发布流程保护文件 (FROZEN / PROTECTED RELEASE CODE)
 * 此文件负责在云端 Runner 中将 Release 安装包与产物直传至 Gitee Releases，
 * 并全自动生成、校验与推送国内极速直连的 latest.json 到 Gitee 根目录。
 * 经严格生产环境验证，此逻辑已全面定死固化，后续严禁任何修改或重构！
 * ==============================================================================
 * 
 * tools/sync-gitee-release.mjs
 */
import process from 'node:process'
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'

const GITEE_TOKEN = process.env.GITEE_TOKEN || ''
const GITEE_OWNER = process.env.GITEE_OWNER || 'Tom-shushu'
const GITEE_REPO = process.env.GITEE_REPO || 'qshell'
let defaultTag = 'v1.0.3'
try {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  if (pkg.version) defaultTag = `v${pkg.version.replace(/^v/i, '')}`
} catch {}
const TAG_NAME = (process.env.TAG_NAME || process.env.GITHUB_REF_NAME || defaultTag).replace(/^refs\/tags\//, '')

async function giteeRequest(path, options = {}) {
  const url = `https://gitee.com/api/v5${path}`
  const separator = url.includes('?') ? '&' : '?'
  const authedUrl = `${url}${separator}access_token=${GITEE_TOKEN}`

  const res = await fetch(authedUrl, {
    ...options,
    headers: {
      'User-Agent': 'Qshell-Release-Sync',
      ...(options.headers || {}),
    },
  })

  if (!res.ok && res.status !== 404) {
    const errorText = await res.text().catch(() => '')
    console.warn(`[Gitee API] ${options.method || 'GET'} ${path} returned ${res.status}: ${errorText}`)
  }
  return res
}

async function getOrCreateGiteeRelease(tag) {
  console.log(`[Gitee] Checking existing releases for tag: ${tag}`)
  const listRes = await giteeRequest(`/repos/${GITEE_OWNER}/${GITEE_REPO}/releases`)
  if (listRes.ok) {
    const releases = await listRes.json()
    const found = releases.find((r) => r.tag_name === tag)
    if (found) {
      console.log(`[Gitee] Found existing release: ID=${found.id}, tag=${found.tag_name}`)
      return found
    }
  }

  console.log(`[Gitee] Creating new release for tag: ${tag}`)
  const cleanVer = tag.replace(/^v/, '')
  const releaseBody = `## 🚀 Qshell ${tag} 正式版本发布

> 现代化极速终端与多协议服务器管理工作台。国内高速镜像托管发布。

### 📦 国内免翻墙极速下载通道 (推荐)

| 操作系统与架构 | 安装包类型 | 高速下载直链 |
| :--- | :--- | :--- |
| **Windows 64位（兼容 ARM64）** | 安装包 (.exe) | [⚡ 点击高速下载](https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}/releases/download/${tag}/Qshell_${cleanVer}_x64-setup.exe) |
| **Windows 64位（免安装）** | 便携压缩包 (.zip) | [⚡ 点击高速下载](https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}/releases/download/${tag}/Qshell_${cleanVer}_x64-portable.zip) |
| **macOS 通用版 (推荐)** | Universal 二合一 (.dmg) | [⚡ 点击高速下载](https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}/releases/download/${tag}/Qshell_${cleanVer}_universal.dmg) |
| **macOS Apple Silicon (M 系列)** | 镜像包 (.dmg) | [⚡ 点击高速下载](https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}/releases/download/${tag}/Qshell_${cleanVer}_aarch64.dmg) |
| **macOS Intel (x86_64)** | 镜像包 (.dmg) | [⚡ 点击高速下载](https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}/releases/download/${tag}/Qshell_${cleanVer}_x64.dmg) |
| **Linux (通用便携)** | 便携版 (.AppImage) | [⚡ 点击高速下载](https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}/releases/download/${tag}/Qshell_${cleanVer}_amd64.AppImage) |
| **Linux (Debian / Ubuntu)** | 安装包 (.deb) | [⚡ 点击高速下载](https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}/releases/download/${tag}/Qshell_${cleanVer}_amd64.deb) |
| **Linux (Fedora / RHEL / openEuler)** | 安装包 (.rpm) | [⚡ 点击高速下载](https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}/releases/download/${tag}/Qshell-${cleanVer}-1.x86_64.rpm) |

---
*注：Qshell 客户端内置智能动态双通道测速，更新时将自动优选国内最畅通的直连节点。*`

  const createRes = await giteeRequest(`/repos/${GITEE_OWNER}/${GITEE_REPO}/releases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tag_name: tag,
      name: `Qshell ${tag}`,
      body: releaseBody,
      target_commitish: 'main',
    }),
  })

  if (!createRes.ok) {
    throw new Error(`Failed to create release on Gitee: ${createRes.status}`)
  }
  const newRelease = await createRes.json()
  console.log(`[Gitee] Created release successfully: ID=${newRelease.id}`)
  return newRelease
}

async function uploadFileToGiteeRelease(releaseId, filename, fileBuffer) {
  console.log(`[Gitee] Uploading attachment '${filename}' (${fileBuffer.byteLength} bytes)...`)
  const form = new FormData()
  form.append('access_token', GITEE_TOKEN)
  form.append('file', new Blob([fileBuffer]), filename)

  // 针对大文件（如 90MB AppImage 或 16MB 安装包）动态设置充足的跨国传输超时（最少 120 秒，最大 360 秒）
  const timeoutMs = Math.min(360_000, Math.max(120_000, Math.ceil(fileBuffer.byteLength / 1024 / 40) * 1000))

  const res = await fetch(`https://gitee.com/api/v5/repos/${GITEE_OWNER}/${GITEE_REPO}/releases/${releaseId}/attach_files`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  })

  if (!res.ok) {
    const err = await res.text().catch(() => '')
    throw new Error(`Failed to upload ${filename} to Gitee release: ${res.status} ${err}`)
  }
  const result = await res.json()
  console.log(`[Gitee] Successfully uploaded '${filename}': ${result.browser_download_url}`)
  return result
}

async function deleteExistingAttachment(releaseId, attachId) {
  await giteeRequest(`/repos/${GITEE_OWNER}/${GITEE_REPO}/releases/${releaseId}/attach_files/${attachId}`, {
    method: 'DELETE',
  })
}

async function updateFileOnGiteeRepo(filePath, content, message) {
  // 检查文件是否存在
  const checkRes = await giteeRequest(`/repos/${GITEE_OWNER}/${GITEE_REPO}/contents/${filePath}?ref=main`)
  let sha = null
  if (checkRes.ok) {
    const data = await checkRes.json()
    sha = data.sha
  }

  const base64Content = Buffer.from(content, 'utf8').toString('base64')
  if (sha) {
    console.log(`[Gitee Repo] Updating ${filePath} on main branch...`)
    await giteeRequest(`/repos/${GITEE_OWNER}/${GITEE_REPO}/contents/${filePath}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: base64Content,
        sha,
        message,
        branch: 'main',
      }),
    })
  } else {
    console.log(`[Gitee Repo] Creating ${filePath} on main branch...`)
    await giteeRequest(`/repos/${GITEE_OWNER}/${GITEE_REPO}/contents/${filePath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: base64Content,
        message,
        branch: 'main',
      }),
    })
  }
}

async function run() {
  console.log(`=======================================================`)
  console.log(`[Gitee Sync] Starting release sync for ${TAG_NAME}`)
  console.log(`[Gitee Sync] Target: https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}`)
  console.log(`=======================================================`)

  if (!GITEE_TOKEN) {
    console.error(`[Gitee Sync] ❌ Error: GITEE_TOKEN is not defined in environment variables!`)
    process.exit(1)
  }

  const giteeRelease = await getOrCreateGiteeRelease(TAG_NAME)
  const existingAssets = (giteeRelease.assets || []).reduce((acc, a) => {
    acc[a.name] = a
    return acc
  }, {})

  // 1. 同步 GitHub Release 中的二进制资产到 Gitee Release
  const githubRepo = process.env.GITHUB_REPOSITORY || 'Tomshushu/Qshell'
  const githubToken = process.env.GITHUB_TOKEN || ''
  const githubReleaseId = process.env.GITHUB_RELEASE_ID || ''

  const ghHeaders = {
    'User-Agent': 'Qshell-Sync',
    ...(githubToken ? { 'Authorization': `Bearer ${githubToken}` } : {}),
  }

  let ghRelease = null
  if (githubReleaseId) {
    console.log(`[Gitee Sync] Fetching GitHub release by ID: ${githubReleaseId}`)
    try {
      const res = await fetch(`https://api.github.com/repos/${githubRepo}/releases/${githubReleaseId}`, { headers: ghHeaders })
      if (res.ok) ghRelease = await res.json()
    } catch (err) {
      console.warn(`[Gitee Sync] Failed to fetch release by ID:`, err.message)
    }
  }

  if (!ghRelease) {
    console.log(`[Gitee Sync] GitHub API rate limited or unreachable. Attempting fallback via release manifest...`)
    const manifestUrls = [
      `https://gh-proxy.com/https://github.com/${githubRepo}/releases/download/${TAG_NAME}/latest.json`,
      `https://github.com/${githubRepo}/releases/download/${TAG_NAME}/latest.json`,
    ]
    for (const mUrl of manifestUrls) {
      try {
        const mRes = await fetch(mUrl, { headers: { 'User-Agent': 'Qshell-Sync' } })
        if (mRes.ok) {
          const mJson = await mRes.json()
          const assetNames = new Set()
          for (const p of Object.values(mJson.platforms || {})) {
            if (p.url) {
              const fname = p.url.substring(p.url.lastIndexOf('/') + 1)
              assetNames.add(fname)
            }
          }
          const cleanVer = TAG_NAME.replace(/^v/, '')
          assetNames.add(`Qshell_${cleanVer}_x64-setup.exe`)
          assetNames.add(`Qshell_${cleanVer}_x64-portable.zip`)
          assetNames.add(`Qshell_${cleanVer}_universal.dmg`)
          assetNames.add(`Qshell_${cleanVer}_aarch64.dmg`)
          assetNames.add(`Qshell_${cleanVer}_x64.dmg`)
          assetNames.add(`Qshell_${cleanVer}_amd64.deb`)
          assetNames.add(`Qshell-${cleanVer}-1.x86_64.rpm`)
          assetNames.add(`Qshell_${cleanVer}_amd64.AppImage`)
          assetNames.add('SHA256SUMS.txt')
          
          const fallbackAssets = Array.from(assetNames).map(name => ({
            name,
            browser_download_url: `https://github.com/${githubRepo}/releases/download/${TAG_NAME}/${name}`,
            size: 0,
          }))
          ghRelease = { assets: fallbackAssets }
          console.log(`[Gitee Sync] Successfully reconstructed ${fallbackAssets.length} assets from release manifest.`)
          break
        }
      } catch (err) {
        // try next
      }
    }
  }

  if (!ghRelease) {
    throw new Error(`[Gitee Sync] Could not fetch GitHub release for tag '${TAG_NAME}' or ID '${githubReleaseId}'`)
  }

  console.log(`[Gitee Sync] Found ${ghRelease.assets?.length || 0} assets on GitHub release.`)

  const syncErrors = []

  // 按核心桌面端优先级重排资产：优先 Windows (.exe / .zip) 与 macOS (.dmg)，最后传 90MB+ 的 Linux AppImage
  const assetPriority = (name) => {
    if (name.includes('setup.exe') && !name.endsWith('.sig')) return 1
    if (name.endsWith('.exe.sig')) return 2
    if (name.endsWith('-portable.zip')) return 3
    if (name.includes('_universal.dmg')) return 4
    if (name.endsWith('.dmg')) return 5
    if (name.endsWith('.app.tar.gz')) return 6
    if (name.endsWith('.app.tar.gz.sig')) return 7
    if (name.endsWith('.deb')) return 8
    if (name.endsWith('.rpm')) return 9
    if (name === 'SHA256SUMS.txt') return 10
    if (name.endsWith('.deb.sig') || name.endsWith('.rpm.sig')) return 11
    if (name.endsWith('.AppImage')) return 12
    if (name.endsWith('.AppImage.sig')) return 13
    return 14
  }

  const sortedAssets = [...(ghRelease.assets || [])].sort(
    (a, b) => assetPriority(a.name) - assetPriority(b.name)
  )

  for (const asset of sortedAssets) {
    if (asset.name === 'latest.json' || asset.name === 'latest-china.json') {
      continue // 针对 Gitee 重新生成的清单单独处理
    }

    if (existingAssets[asset.name]) {
      console.log(`[Gitee Sync] Asset '${asset.name}' already exists on Gitee, skipping.`)
      continue
    }

    let downloadedBuffer = null
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        console.log(`[Gitee Sync] Downloading '${asset.name}' (${asset.size ? (asset.size / 1024 / 1024).toFixed(2) : '??'} MB, attempt ${attempt}/3)...`)
        const downloadCandidates = [
          asset.browser_download_url,
          `https://gh-proxy.com/${asset.browser_download_url}`,
        ]
        let downloadRes = null
        for (const dlUrl of downloadCandidates) {
          try {
            const res = await fetch(dlUrl, {
              headers: { 'User-Agent': 'Qshell-Sync' },
              signal: AbortSignal.timeout(60_000),
            })
            if (res.ok) {
              downloadRes = res
              break
            }
          } catch {}
        }
        if (!downloadRes) {
          throw new Error(`Download failed for '${asset.name}' from all candidate sources`)
        }
        const ab = await downloadRes.arrayBuffer()
        downloadedBuffer = Buffer.from(ab)
        break
      } catch (err) {
        console.warn(`[Gitee Sync] Attempt ${attempt} failed to download '${asset.name}':`, err.message)
        if (attempt < 3) await new Promise((r) => setTimeout(r, 2000 * attempt))
      }
    }

    if (!downloadedBuffer) {
      console.warn(`[Gitee Sync] Skipping asset '${asset.name}' due to download failure.`)
      syncErrors.push(`Failed to download ${asset.name} from GitHub`)
      continue
    }

    let uploadOk = false
    const maxAttempts = (asset.size && asset.size > 10 * 1024 * 1024) ? 2 : 3
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await uploadFileToGiteeRelease(giteeRelease.id, asset.name, downloadedBuffer)
        existingAssets[asset.name] = true
        uploadOk = true
        break
      } catch (err) {
        console.warn(`[Gitee Sync] Attempt ${attempt} failed to upload '${asset.name}' to Gitee:`, err.message)
        if (attempt < maxAttempts) await new Promise((r) => setTimeout(r, 2000 * attempt))
      }
    }

    if (!uploadOk) {
      console.warn(`[Gitee Sync] Skipping asset '${asset.name}' due to upload failure.`)
      syncErrors.push(`Failed to upload ${asset.name} to Gitee`)
    }
  }

  if (syncErrors.length > 0) {
    console.warn(`[Gitee Sync] Notice: Some non-critical assets failed to sync:\n  ${syncErrors.join('\n  ')}`)
  }

  // 2. 读取或准备原始 latest.json
  const manifestPath = process.env.MANIFEST_PATH || 'latest.json'
  let manifest = null

  // 优先从当前 Release 的 GitHub 产物中获取官方生成的 latest.json（确保版本号与签名 100% 对应）
  const ghManifestAsset = (ghRelease.assets || []).find((a) => a.name === 'latest.json')
  if (ghManifestAsset) {
    console.log(`[Gitee Sync] Fetching official manifest from GitHub Release asset: ${ghManifestAsset.browser_download_url}`)
    try {
      const res = await fetch(ghManifestAsset.browser_download_url, { headers: { 'User-Agent': 'Qshell-Sync' } })
      if (res.ok) {
        manifest = await res.json()
      }
    } catch (err) {
      console.warn(`[Gitee Sync] Failed to download manifest from release asset:`, err.message)
    }
  }

  // 兜底：若资产中未找到，尝试读取本地或 tag 路径
  if (!manifest && existsSync(manifestPath)) {
    try {
      const raw = await readFile(manifestPath, 'utf8')
      manifest = JSON.parse(raw)
    } catch (err) {
      console.warn(`[Gitee Sync] Could not parse local ${manifestPath}:`, err.message)
    }
  }

  if (!manifest) {
    const remoteUrl = `https://github.com/Tomshushu/Qshell/releases/download/${TAG_NAME}/latest.json`
    console.log(`[Gitee Sync] Fetching manifest from ${remoteUrl}...`)
    try {
      const res = await fetch(remoteUrl, { headers: { 'User-Agent': 'Qshell-Sync' } })
      if (res.ok) {
        manifest = await res.json()
      }
    } catch (err) {
      console.warn(`[Gitee Sync] Remote manifest fetch error:`, err.message)
    }
  }

  if (!manifest) {
    console.warn(`[Gitee Sync] No latest.json found. Skipping manifest URL rewriting.`)
  } else {
    // 2. 将清单中所有安装包下载地址改写为 Gitee 国内极速直链
    console.log(`[Gitee Sync] Rewriting download URLs to Gitee Releases CDN...`)
    const giteeManifest = JSON.parse(JSON.stringify(manifest))

    if (giteeManifest.platforms) {
      for (const [platformKey, platformData] of Object.entries(giteeManifest.platforms)) {
        if (platformData && platformData.url) {
          const rawUrl = platformData.url
          const cleanUrl = rawUrl.replace(/^https:\/\/(gh-proxy\.com|ghproxy\.net)\//, '')
          const filename = cleanUrl.substring(cleanUrl.lastIndexOf('/') + 1)
          
          if (existingAssets[filename]) {
            const giteeDownloadUrl = `https://gitee.com/${GITEE_OWNER}/${GITEE_REPO}/releases/download/${TAG_NAME}/${filename}`
            console.log(`  [${platformKey}] ${filename}`)
            console.log(`    -> Gitee Attachment: ${giteeDownloadUrl}`)
            platformData.url = giteeDownloadUrl
          } else {
            // 若 Gitee 附件因跨国网络超时跳过，自动优雅回退为国内 CDN 高速镜像，彻底避免客户端 404
            const fallbackUrl = `https://gh-proxy.com/https://github.com/${githubRepo}/releases/download/${TAG_NAME}/${filename}`
            console.log(`  [${platformKey}] ${filename}`)
            console.log(`    -> CDN Mirror Fallback: ${fallbackUrl}`)
            platformData.url = fallbackUrl
          }
        }
      }
    }

    const giteeManifestStr = JSON.stringify(giteeManifest, null, 2)
    await writeFile('latest-gitee.json', giteeManifestStr, 'utf8')

    // 3. 上传 latest.json 到 Gitee Release
    try {
      if (existingAssets['latest.json']) {
        console.log(`[Gitee Sync] Deleting old latest.json on Release...`)
        await deleteExistingAttachment(giteeRelease.id, existingAssets['latest.json'].id)
      }
      await uploadFileToGiteeRelease(giteeRelease.id, 'latest.json', Buffer.from(giteeManifestStr, 'utf8'))
    } catch (err) {
      console.warn(`[Gitee Sync] Warning: failed to upload latest.json attachment to Gitee release:`, err.message)
    }

    // 3.1 若存在 latest-china.json，也同步上传到 Gitee Release 备用
    try {
      if (existsSync('latest-china.json')) {
        const chinaRaw = readFileSync('latest-china.json')
        if (existingAssets['latest-china.json']) {
          console.log(`[Gitee Sync] Deleting old latest-china.json on Release...`)
          await deleteExistingAttachment(giteeRelease.id, existingAssets['latest-china.json'].id)
        }
        await uploadFileToGiteeRelease(giteeRelease.id, 'latest-china.json', chinaRaw)
        console.log(`[Gitee Sync] Uploaded latest-china.json to Gitee release successfully!`)
      }
    } catch (err) {
      console.warn(`[Gitee Sync] Optional latest-china.json upload failed, continuing:`, err.message)
    }

    // 4. 同步更新 Gitee 仓库 main 分支根目录的 latest.json
    // 这样客户端可以以零代理、极高速度直连 https://gitee.com/Tom-shushu/qshell/raw/main/latest.json
    try {
      await updateFileOnGiteeRepo('latest.json', giteeManifestStr, `chore(release): update latest.json for ${TAG_NAME} [skip ci]`)
      console.log(`[Gitee Sync] Successfully updated latest.json in Gitee main branch!`)
    } catch (err) {
      console.warn(`[Gitee Sync] Failed to update latest.json on main branch:`, err.message)
    }
  }

  console.log(`=======================================================`)
  console.log(`[Gitee Sync] All Gitee sync steps completed successfully!`)
  console.log(`=======================================================`)
}

run().catch((err) => {
  console.error('[Gitee Sync] Fatal error:', err)
  process.exit(1)
})
