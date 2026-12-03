/**
 * tools/extract-release-notes.mjs
 *
 * 按优先级提取当前发版 Tag 对应的版本更新说明：
 *   1. 优先从根目录 CHANGELOG.md 中匹配对应版本段落（如 `## [v1.0.23]` / `## 1.0.23`）；
 *   2. 若 CHANGELOG.md 未填写该版本，尝试读取 Git 附注标签（Annotated Tag）正文；
 *   3. 若仍为空（如仅使用了默认单行占位 Tag 信息或轻量标签），返回空字符串，
 *      由 release.yml 降级调用 GitHub API `generateReleaseNotes` 自动生成。
 */
import process from 'node:process'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/**
 * 判断二级标题文本是否匹配指定版本号
 */
export function isMatchingVersionHeading(headingText, cleanVersion) {
  if (!headingText || !cleanVersion) return false
  const trimmed = headingText.trim()
  // 提取 [v1.0.23] 或首个版本 token（允许后接日期、空格、连字符、括号或冒号）
  const bracketMatch = trimmed.match(/^\[([^\]]+)\]/)
  const candidate = (bracketMatch ? bracketMatch[1] : trimmed.split(/[\s\-–—(:]/, 1)[0]).trim()
  const normalizedCandidate = candidate.replace(/^v/i, '')
  return normalizedCandidate === cleanVersion
}

/**
 * 从 CHANGELOG.md 文本中提取指定 tag/版本号对应的二级标题段落内容
 */
export function extractChangelogSection(markdown, tagName) {
  if (!markdown || !tagName) return null
  const cleanVersion = String(tagName).trim().replace(/^refs\/tags\//, '').replace(/^v/i, '')
  if (!cleanVersion) return null

  const lines = String(markdown).replace(/\r\n/g, '\n').split('\n')
  let capturing = false
  const captured = []

  for (const line of lines) {
    const h2 = line.match(/^##\s+(.+?)\s*$/)
    if (h2) {
      if (capturing) break
      if (isMatchingVersionHeading(h2[1], cleanVersion)) {
        capturing = true
      }
      continue
    }
    if (capturing) {
      captured.push(line)
    }
  }

  if (!capturing) return null
  const body = captured.join('\n').trim()
  return body.length > 0 ? body : null
}

/**
 * 清理 Git Tag 附注中的 PGP/SSH 签名块，保留纯版本说明
 */
export function stripGitTagSignature(rawMessage) {
  if (!rawMessage) return ''
  return String(rawMessage)
    .replace(/\r\n/g, '\n')
    .replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g, '')
    .trim()
}

/**
 * 判断附注标签内容是否仅为无信息量的单行占位文案（例如 "Release v1.0.23"）
 */
function isTrivialTagMessage(message, tagName) {
  const cleanVer = String(tagName).trim().replace(/^refs\/tags\//, '').replace(/^v/i, '')
  const trimmed = message.trim()
  if (!trimmed) return true
  const escaped = cleanVer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^(?:release\\s+)?v?${escaped}$`, 'i').test(trimmed)
}

/**
 * 尝试读取本地 Git 附注标签正文（轻量标签直接跳过，避免误把普通 commit 标题当发布说明）
 */
export function readAnnotatedTagNotes(tagName) {
  if (!tagName) return null
  const cleanTag = String(tagName).trim().replace(/^refs\/tags\//, '')
  try {
    const objType = execFileSync('git', ['cat-file', '-t', `refs/tags/${cleanTag}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (objType !== 'tag') return null

    const raw = execFileSync('git', ['tag', '-l', '--format=%(contents)', cleanTag], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const cleaned = stripGitTagSignature(raw)
    if (!cleaned || isTrivialTagMessage(cleaned, cleanTag)) return null
    return cleaned
  } catch {
    return null
  }
}

/**
 * 按优先级解析发版更新说明：CHANGELOG.md -> Git 附注标签
 */
export function resolveReleaseNotes({
  tagName,
  changelogPath = 'CHANGELOG.md',
} = {}) {
  if (!tagName) return { source: 'none', notes: '' }

  if (changelogPath && existsSync(changelogPath)) {
    const markdown = readFileSync(changelogPath, 'utf8')
    const section = extractChangelogSection(markdown, tagName)
    if (section) {
      return { source: 'changelog', notes: section }
    }
  }

  const tagNotes = readAnnotatedTagNotes(tagName)
  if (tagNotes) {
    return { source: 'git-tag', notes: tagNotes }
  }

  return { source: 'none', notes: '' }
}

function main() {
  const tagName = (process.env.TAG_NAME || process.env.GITHUB_REF_NAME || process.argv[2] || '')
    .trim()
    .replace(/^refs\/tags\//, '')
  const changelogPath = process.env.CHANGELOG_PATH || 'CHANGELOG.md'
  const outputPath = process.env.OUTPUT_PATH || ''

  const result = resolveReleaseNotes({ tagName, changelogPath })
  console.log(`[ReleaseNotes] tag=${tagName || '(empty)'} source=${result.source} length=${result.notes.length}`)

  if (outputPath) {
    writeFileSync(outputPath, result.notes, 'utf8')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
