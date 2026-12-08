/**
 * sync-release-manifest.mjs
 *
 * 在 GitHub Actions 构建完成后处理 tauri-action 生成的 latest.json 清单：
 * 1. 规范化 Release 资产文件名与注入国内 CDN 加速前缀；
 * 2. 若提供 RELEASE_NOTES_PATH / RELEASE_NOTES，将本次版本更新说明写入 manifest.notes，
 *    供客户端 OTA 更新弹窗展示。
 */
import process from 'node:process'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'

async function run() {
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '')
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  const manifestPath = process.env.MANIFEST_PATH || 'latest.json'
  const mirrorPrefix = process.env.CHINA_MIRROR_PREFIX || 'https://ghproxy.net/'

  console.log(`[Sync] Reading release manifest from: ${manifestPath}`)

  let manifestContent = ''
  try {
    manifestContent = await readFile(manifestPath, 'utf8')
  } catch (err) {
    console.error(`[Sync] Error reading manifest:`, err)
    process.exit(1)
  }

  let manifest
  try {
    manifest = JSON.parse(manifestContent)
  } catch (err) {
    console.error(`[Sync] Failed to parse JSON manifest:`, err)
    process.exit(1)
  }

  console.log(`[Sync] Manifest version: ${manifest.version || 'unknown'}`)

  const version = manifest.version || (process.env.TAG_NAME || '').replace(/^v/, '')

  // 0. 写入版本更新说明（优先读取流程提取出的 release-notes.md）
  const notesPath = process.env.RELEASE_NOTES_PATH || ''
  let releaseNotes = (process.env.RELEASE_NOTES || '').trim()
  if (!releaseNotes && notesPath && existsSync(notesPath)) {
    try {
      releaseNotes = (await readFile(notesPath, 'utf8')).trim()
    } catch {
      // 忽略读取失败，继续生成规范清单
    }
  }
  if (releaseNotes) {
    manifest.notes = releaseNotes
    console.log(`[Sync] Attached release notes (${releaseNotes.length} chars) to manifest.notes`)
  }

  // 1. 规范化平台包文件名：将未携带版本号的 macOS 产物命名统一包含版本号
  if (manifest.platforms && version) {
    for (const [platformKey, platformData] of Object.entries(manifest.platforms)) {
      if (platformData && platformData.url) {
        platformData.url = platformData.url
          .replace(/Qshell_aarch64\.app\.tar\.gz$/, `Qshell_${version}_aarch64.app.tar.gz`)
          .replace(/Qshell_(x64|x86_64)\.app\.tar\.gz$/, `Qshell_${version}_x64.app.tar.gz`)
          .replace(/Qshell_universal\.app\.tar\.gz$/, `Qshell_${version}_universal.app.tar.gz`)
      }
    }
  }

  // 2. 为安装包链接注入高速 CDN 镜像加速前缀（若有配置）
  if (manifest.platforms && mirrorPrefix) {
    for (const [platformKey, platformData] of Object.entries(manifest.platforms)) {
      if (platformData && platformData.url && platformData.url.startsWith('https://github.com/')) {
        const acceleratedUrl = `${mirrorPrefix}${platformData.url}`
        console.log(`[Sync] Accelerated ${platformKey}:`)
        console.log(`       Direct:      ${platformData.url}`)
        console.log(`       Accelerated: ${acceleratedUrl}`)
        platformData.url = acceleratedUrl
      }
    }
  }

  const updatedJson = JSON.stringify(manifest, null, 2)

  // 覆盖原 latest.json（标准唯一清单）
  await writeFile(manifestPath, updatedJson, 'utf8')
  console.log(`[Sync] Successfully updated ${manifestPath}`)

  // 2. 可选：若配置了 Supabase URL 与 Service Key，同步推送到 Supabase Storage 作为备用
  if (supabaseUrl && serviceKey) {
    console.log(`[Sync] Optional Supabase sync enabled: ${supabaseUrl}`)
    const uploadUrl = `${supabaseUrl}/storage/v1/object/ota-releases/latest.json`

    try {
      const response = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${serviceKey}`,
          'Content-Type': 'application/json',
          'x-upsert': 'true',
        },
        body: updatedJson,
      })

      if (!response.ok) {
        const putRes = await fetch(uploadUrl, {
          method: 'PUT',
          headers: {
            'Authorization': `Bearer ${serviceKey}`,
            'Content-Type': 'application/json',
          },
          body: updatedJson,
        })
        if (putRes.ok) {
          console.log('[Sync] Synced to Supabase via PUT')
        } else {
          console.warn('[Sync] Optional Supabase upload failed, ignoring.')
        }
      } else {
        console.log('[Sync] Synced to Supabase via POST')
      }
    } catch (err) {
      console.warn('[Sync] Supabase sync network error (optional, ignoring):', err?.message || err)
    }
  } else {
    console.log('[Sync] Option C active: Pure GitHub Releases + CDN mirror mode. No Supabase storage needed.')
  }

  console.log('[Sync] Manifest synchronization completed successfully.')
}

run().catch((err) => {
  console.error('[Sync] Fatal error:', err)
  process.exit(1)
})
