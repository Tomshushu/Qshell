import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  extractChangelogSection,
  isMatchingVersionHeading,
  stripGitTagSignature,
  resolveReleaseNotes,
} from '../../../tools/extract-release-notes.mjs'

describe('extract-release-notes', () => {
  it('matches standard SemVer level-2 headings without partial-prefix false positives', () => {
    expect(isMatchingVersionHeading('[v1.0.22] - 2026-12-01', '1.0.22')).toBe(true)
    expect(isMatchingVersionHeading('[1.0.22]', '1.0.22')).toBe(true)
    expect(isMatchingVersionHeading('v1.0.22 (2026-12-01)', '1.0.22')).toBe(true)
    expect(isMatchingVersionHeading('1.0.22: release', '1.0.22')).toBe(true)
    expect(isMatchingVersionHeading('[v1.0.22]', '1.0.2')).toBe(false)
    expect(isMatchingVersionHeading('[Unreleased]', '1.0.22')).toBe(false)
  })

  it('extracts only the requested version section from CHANGELOG.md', () => {
    const md = `# Changelog

## [Unreleased]

- Pending change

## [v1.0.23] - 2026-12-03

### 新增
- 支持分组显示
- 左下角重连浮窗

## [v1.0.22] - 2026-12-01

### 优化
- 协议增强
`
    expect(extractChangelogSection(md, 'v1.0.23')).toBe(
      '### 新增\n- 支持分组显示\n- 左下角重连浮窗',
    )
    expect(extractChangelogSection(md, '1.0.22')).toBe('### 优化\n- 协议增强')
    expect(extractChangelogSection(md, 'v1.0.99')).toBeNull()
  })

  it('returns null when version section exists in CHANGELOG.md but has no body', () => {
    const md = `## [v1.0.23] - 2026-12-03

## [v1.0.22] - 2026-12-01
- 旧版本说明
`
    expect(extractChangelogSection(md, 'v1.0.23')).toBeNull()
  })

  it('strips PGP/SSH signatures from annotated tag messages', () => {
    const signed = `新增某项特性
- 修复某问题

-----BEGIN SSH SIGNATURE-----
U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAg...
-----END SSH SIGNATURE-----
`
    expect(stripGitTagSignature(signed)).toBe('新增某项特性\n- 修复某问题')
  })

  it('prefers CHANGELOG.md over fallback sources in resolveReleaseNotes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qshell-changelog-'))
    try {
      const changelogPath = join(dir, 'CHANGELOG.md')
      writeFileSync(
        changelogPath,
        `## [v1.0.22] - 2026-12-01\n\n- 优先命中 CHANGELOG\n`,
        'utf8',
      )

      expect(
        resolveReleaseNotes({ tagName: 'v1.0.22', changelogPath }),
      ).toEqual({
        source: 'changelog',
        notes: '- 优先命中 CHANGELOG',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
