/**
 * src/services/sync/gitee-sync-adapter.ts
 *
 * Gitee OpenAPI v5 驱动适配器：
 * 负责与 Gitee 交互，包含：
 * 1. 验证用户私人令牌 (Personal Access Token) 并获取用户信息（头像、登录名）；
 * 2. 检查并全自动创建私有备份仓库（qshell-cloud-backup）；
 * 3. 上传与下载 E2EE 加密备份文件；
 * 4. 查询历史备份快照版本（基于 Git Commit 历史）。
 */

import { translate } from '@/i18n'

export interface GiteeUser {
  id: number
  login: string
  name: string
  avatar_url: string
  html_url: string
}

export interface BackupCommitInfo {
  sha: string
  message: string
  date: string
}

export interface GiteeSyncOptions {
  token: string
  repoName?: string
  filePath?: string
}

const DEFAULT_REPO_NAME = 'qshell-cloud-backup'
const DEFAULT_FILE_PATH = 'qshell-backup.enc'
const GITEE_API_BASE = 'https://gitee.com/api/v5'

// 请求超时限制，防止弱网时死锁
const DEFAULT_TIMEOUT_MS = 10000

async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': 'Qshell-Desktop-Sync',
        ...(options.headers || {}),
      },
    })
    return res
  } catch (err: unknown) {
    if ((err as Error)?.name === 'AbortError') {
      throw new Error(translate('sync_err_gitee_timeout'), { cause: err })
    }
    throw err
  } finally {
    clearTimeout(timeoutId)
  }
}

/**
 * 验证 Gitee 私人令牌并获取用户信息
 */
export async function verifyGiteeToken(token: string): Promise<{ success: boolean; user?: GiteeUser; error?: string }> {
  const trimmed = token.trim()
  if (!trimmed) {
    return { success: false, error: translate('sync_err_gitee_empty_token') }
  }

  try {
    const res = await fetchWithTimeout(`${GITEE_API_BASE}/user?access_token=${encodeURIComponent(trimmed)}`)
    if (res.status === 401) {
      return { success: false, error: translate('sync_err_gitee_invalid_token') }
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      return { success: false, error: translate('sync_err_gitee_api', { status: res.status, error: errText }) }
    }

    const data = await res.json()
    return {
      success: true,
      user: {
        id: data.id,
        login: data.login,
        name: data.name || data.login,
        avatar_url: data.avatar_url || '',
        html_url: data.html_url || `https://gitee.com/${data.login}`,
      },
    }
  } catch (err: unknown) {
    return { success: false, error: (err as Error)?.message || translate('sync_err_network_failed') }
  }
}

/**
 * 确保备份私有仓库存在（若不存在则自动创建为私有仓库）
 */
export async function ensureBackupRepo(
  token: string,
  owner: string,
  repoName = DEFAULT_REPO_NAME,
): Promise<{ success: boolean; defaultBranch: string; error?: string }> {
  // 1. 检查仓库是否存在
  try {
    const checkRes = await fetchWithTimeout(`${GITEE_API_BASE}/repos/${owner}/${repoName}?access_token=${encodeURIComponent(token)}`)
    if (checkRes.ok) {
      const repoData = await checkRes.json()
      return { success: true, defaultBranch: repoData.default_branch || 'master' }
    }

    // 2. 若不存在 (404)，自动创建私有仓库
    if (checkRes.status === 404) {
      console.log(`[Gitee Sync] 正在自动创建私有备份仓库: ${owner}/${repoName}...`)
      const createRes = await fetchWithTimeout(`${GITEE_API_BASE}/user/repos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          access_token: token,
          name: repoName,
          description: translate('sync_err_gitee_repo_desc'),
          private: true,
          auto_init: true, // 自动生成默认分支
        }),
      })

      if (!createRes.ok) {
        const errText = await createRes.text().catch(() => '')
        return { success: false, defaultBranch: 'master', error: translate('sync_err_gitee_create_repo', { status: createRes.status, error: errText }) }
      }

      const newRepo = await createRes.json()
      return { success: true, defaultBranch: newRepo.default_branch || 'master' }
    }

    return { success: false, defaultBranch: 'master', error: translate('sync_err_gitee_check_repo', { status: checkRes.status }) }
  } catch (err: unknown) {
    return { success: false, defaultBranch: 'master', error: (err as Error)?.message || translate('sync_err_network_error') }
  }
}

/**
 * 上传/提交加密备份文件到 Gitee
 */
export async function uploadBackupFile(
  token: string,
  owner: string,
  encryptedContent: string,
  repoName = DEFAULT_REPO_NAME,
  filePath = DEFAULT_FILE_PATH,
): Promise<{ success: boolean; sha?: string; error?: string }> {
  try {
    // 1. 确保仓库存在
    const repoInfo = await ensureBackupRepo(token, owner, repoName)
    if (!repoInfo.success) {
      return { success: false, error: repoInfo.error }
    }
    const branch = repoInfo.defaultBranch

    // 2. 检查现有文件以获取 sha
    const fileRes = await fetchWithTimeout(
      `${GITEE_API_BASE}/repos/${owner}/${repoName}/contents/${filePath}?ref=${branch}&access_token=${encodeURIComponent(token)}`,
    )

    let fileSha: string | null = null
    if (fileRes.ok) {
      const existing = await fileRes.json()
      fileSha = existing.sha
    }

    // 3. UTF-8 转 Base64
    const base64Content = btoa(unescape(encodeURIComponent(encryptedContent)))
    const commitMsg = `sync: auto backup from Qshell at ${new Date().toLocaleString('zh-CN')} [skip ci]`

    const url = `${GITEE_API_BASE}/repos/${owner}/${repoName}/contents/${filePath}`
    const payload = {
      access_token: token,
      content: base64Content,
      message: commitMsg,
      branch,
      ...(fileSha ? { sha: fileSha } : {}),
    }

    const uploadRes = await fetchWithTimeout(url, {
      method: fileSha ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })

    if (!uploadRes.ok) {
      const errText = await uploadRes.text().catch(() => '')
      return { success: false, error: translate('sync_err_gitee_upload_write', { status: uploadRes.status, error: errText }) }
    }

    const result = await uploadRes.json()
    return { success: true, sha: result.content?.sha }
  } catch (err: unknown) {
    return { success: false, error: (err as Error)?.message || translate('sync_err_upload_generic_failed') }
  }
}

/**
 * 从 Gitee 拉取加密备份文件
 * @param commitSha 可选，指定拉取特定历史 commit 版本的快照文件；缺省时拉取最新主分支
 */
export async function downloadBackupFile(
  token: string,
  owner: string,
  repoName = DEFAULT_REPO_NAME,
  filePath = DEFAULT_FILE_PATH,
  commitSha?: string,
): Promise<{ success: boolean; content?: string; error?: string }> {
  try {
    const refParam = commitSha ? `&ref=${encodeURIComponent(commitSha)}` : ''
    const url = `${GITEE_API_BASE}/repos/${owner}/${repoName}/contents/${filePath}?access_token=${encodeURIComponent(token)}${refParam}`

    const res = await fetchWithTimeout(url)
    if (res.status === 404) {
      return { success: false, error: translate('sync_err_gitee_not_found') }
    }
    if (!res.ok) {
      return { success: false, error: translate('sync_err_download_http', { status: res.status }) }
    }

    const data = await res.json()
    if (!data.content) {
      return { success: false, error: translate('sync_err_empty_backup') }
    }

    // Base64 解码为 UTF-8
    const cleaned = data.content.replace(/\s+/g, '')
    const decoded = decodeURIComponent(escape(atob(cleaned)))
    return { success: true, content: decoded }
  } catch (err: unknown) {
    return { success: false, error: (err as Error)?.message || translate('sync_err_download_error') }
  }
}

/**
 * 查询历史备份版本列表（基于 Git Commit 提交记录）
 */
export async function getBackupHistory(
  token: string,
  owner: string,
  repoName = DEFAULT_REPO_NAME,
  filePath = DEFAULT_FILE_PATH,
  limit = 10,
): Promise<{ success: boolean; history?: BackupCommitInfo[]; error?: string }> {
  try {
    const url = `${GITEE_API_BASE}/repos/${owner}/${repoName}/commits?path=${filePath}&page=1&per_page=${limit}&access_token=${encodeURIComponent(token)}`
    const res = await fetchWithTimeout(url)
    if (!res.ok) {
      return { success: false, error: translate('sync_err_history_http', { status: res.status }) }
    }

    const commits = await res.json()
    if (!Array.isArray(commits)) {
      return { success: true, history: [] }
    }

    const list: BackupCommitInfo[] = commits.map((c) => ({
      sha: c.sha,
      message: c.commit?.message || translate('sync_err_backup_snapshot'),
      date: c.commit?.author?.date || '',
    }))

    return { success: true, history: list }
  } catch (err: unknown) {
    return { success: false, error: (err as Error)?.message || translate('sync_err_history_failed') }
  }
}
