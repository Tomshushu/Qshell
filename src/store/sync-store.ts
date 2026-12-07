/**
 * src/store/sync-store.ts
 *
 * Qshell 云端多端同步状态中心（Gitee + GitHub 双擎驱动）：
 * 1. 采用零知识端到端加密（E2EE），主密码绝不上云；
 * 2. 支持自由切换 Gitee（国内 15ms 秒级直连）与 GitHub（全球开发者首选）；
 * 3. 独立持久化两个平台的 Token、用户信息与最后同步时间；
 * 4. 从云端拉取、解密并原子性还原到本地 SQLite 与 Zustand Store；
 * 5. 全量同步：服务器、分组、SSH密钥库、标签目录、已知主机指纹、收藏指令、书签、终端背景媒体与全量偏好设置；
 * 6. 历史版本快照回滚能力（基于平台原生 Git Commit 历史）。
 */

import { create } from 'zustand'
import { appDataDir, join } from '@tauri-apps/api/path'
import { convertFileSrc } from '@tauri-apps/api/core'
import { encryptData, decryptData } from '@/utils/crypto-sync'
import * as giteeAdapter from '@/services/sync/gitee-sync-adapter'
import * as githubAdapter from '@/services/sync/github-sync-adapter'
import { sshService } from '@/services/ssh-service'
import { useAppStore } from '@/store'
import { useAIStore } from '@/store/ai-store'
import { useShortcutStore } from '@/store/shortcut-store'
import { useUpdaterStore, type PreferredMirror } from '@/store/updater-store'
import { loadLegacyBookmarks } from '@/store/slices/sftp-slice'
import { translate } from '@/i18n'
import {
  getSecret,
  setSecret,
  deleteSecret,
  hydrateSecretVault,
  VAULT_KEY_GITEE_TOKEN,
  VAULT_KEY_GITHUB_TOKEN,
  VAULT_KEY_MASTER_PASSWORD,
  VAULT_KEY_AI_SETTINGS_API_KEY,
  aiProviderVaultKey,
} from '@/lib/secret-vault'
import { registerAutoSyncHandler } from '@/lib/auto-sync-bus'
import type { Server, ServerGroup, LogBookmark } from '@/types'
import type {
  SshKey,
  AuthProfile,
  TagRow,
  KnownHostRecord,
  FavoriteCommand,
  SyncBackgroundItem,
} from '@/services/api/types'
import type { TerminalTheme } from '@/utils/terminal-themes'

export type SyncProvider = 'gitee' | 'github'

export interface SyncUser {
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

export const SYNC_PROVIDER_STORAGE_KEY = 'qshell_sync_provider'
export const GITEE_TOKEN_STORAGE_KEY = 'qshell_gitee_sync_token'
export const GITHUB_TOKEN_STORAGE_KEY = 'qshell_github_sync_token'
export const GITEE_LAST_SYNC_STORAGE_KEY = 'qshell_gitee_last_sync_time'
export const GITHUB_LAST_SYNC_STORAGE_KEY = 'qshell_github_last_sync_time'
export const MASTER_PASSWORD_STORAGE_KEY = 'qshell_sync_master_password'
export const SYNC_INCLUDE_CREDENTIALS_STORAGE_KEY = 'qshell_sync_include_credentials'
export const SYNC_TERMINAL_BACKGROUNDS_STORAGE_KEY = 'qshell_sync_terminal_backgrounds'
export const AUTO_SYNC_STORAGE_KEY = 'qshell_sync_auto_sync'

export interface RestoreStats {
  servers: number
  groups: number
  authProfiles?: number
  sshKeys?: number
  tags?: number
  favCmds?: number
  knownHosts?: number
  bookmarks?: number
  backgrounds?: number
  pathBookmarks?: number
  serialMacros?: number
  automationRules?: number
  customShortcuts?: number
}

export interface SyncPayload {
  format: 'qshell-backup-package'
  version: string
  timestamp: string
  servers: Server[]
  groups: ServerGroup[]
  authProfiles?: AuthProfile[]
  sshKeys?: SshKey[]
  preferences?: Record<string, unknown>
  favorites?: unknown[]
  favCmds?: FavoriteCommand[]
  favCmdsCustomOrder?: string[]
  tags?: TagRow[]
  knownHosts?: KnownHostRecord[]
  bookmarks?: LogBookmark[]
  backgrounds?: SyncBackgroundItem[]
  recentConnections?: Array<{ serverId: string; at: number }>
  commandHistory?: string[]
  pathBookmarks?: Record<string, string[]>
  aiSettings?: unknown
  aiConfiguredProviders?: unknown[]
  aiMasterEnabled?: boolean
  serialMacroSequences?: unknown[]
  serialSendHistory?: string[]
  automationTriggers?: unknown[]
  automationMacros?: unknown[]
  automationScripts?: unknown[]
  customShortcuts?: Record<string, string>
  serialMacrosByScope?: Record<string, unknown[]>
  serialWorkbenchPrefs?: Record<string, unknown>
}

export interface SyncState {
  provider: SyncProvider
  giteeToken: string
  githubToken: string
  masterPassword: string
  syncPasswords: boolean
  syncTerminalBackgrounds: boolean
  autoSync: boolean

  giteeUser: SyncUser | null
  githubUser: SyncUser | null

  // 活跃提供商的聚合计算状态
  currentUser: SyncUser | null
  currentToken: string
  isConfigured: boolean
  isSyncing: boolean
  lastSyncTime: string | null
  lastSyncResult: { success: boolean; msg: string } | null
  historyList: BackupCommitInfo[]
  historyLimit: number
  hasMoreHistory: boolean
  isLoadingMoreHistory: boolean
  isSyncDialogOpen: boolean

  // Actions
  init: () => Promise<void>
  setProvider: (provider: SyncProvider) => void
  setToken: (token: string, targetProvider?: SyncProvider) => Promise<{ success: boolean; error?: string }>
  clearToken: (targetProvider?: SyncProvider) => void
  setMasterPassword: (pwd: string) => void
  clearMasterPassword: () => void
  setSyncPasswords: (enabled: boolean) => void
  setSyncTerminalBackgrounds: (enabled: boolean) => void
  setAutoSync: (enabled: boolean) => void
  triggerAutoSync: (source?: string) => void
  checkStartupSync: () => Promise<void>
  backup: (overridePassword?: string) => Promise<{ success: boolean; error?: string }>
  restore: (
    overridePassword?: string,
    commitSha?: string,
  ) => Promise<{ success: boolean; stats?: RestoreStats; error?: string }>
  fetchHistory: (limit?: number) => Promise<void>
  loadMoreHistory: () => Promise<void>
  resetHistoryLimit: () => Promise<void>
  openSyncDialog: () => void
  closeSyncDialog: () => void

  // 针对现有逻辑的别名兼容（确保原有 Gitee 单元测试及调用 100% 正常）
  setGiteeToken: (token: string) => Promise<{ success: boolean; error?: string }>
  clearGiteeToken: () => void
  backupToGitee: (overridePassword?: string) => Promise<{ success: boolean; error?: string }>
  restoreFromGitee: (
    overridePassword?: string,
    commitSha?: string,
  ) => Promise<{ success: boolean; stats?: RestoreStats; error?: string }>

  setGitHubToken: (token: string) => Promise<{ success: boolean; error?: string }>
  clearGitHubToken: () => void
  backupToGitHub: (overridePassword?: string) => Promise<{ success: boolean; error?: string }>
  restoreFromGitHub: (
    overridePassword?: string,
    commitSha?: string,
  ) => Promise<{ success: boolean; stats?: RestoreStats; error?: string }>
}

function getSavedItem(key: string): string {
  try {
    return localStorage.getItem(key)?.trim() || ''
  } catch {
    return ''
  }
}

function setSavedItem(key: string, val: string): void {
  try {
    localStorage.setItem(key, val)
  } catch {
    /* ignore */
  }
}

function removeSavedItem(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    /* ignore */
  }
}

function readJsonStorage<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return undefined
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

function readFirstJsonStorage<T>(keys: string[]): T | undefined {
  for (const key of keys) {
    const val = readJsonStorage<T>(key)
    if (val !== undefined) return val
  }
  return undefined
}

function writeJsonStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignore */
  }
}

const SENSITIVE_FIELD_RE =
  /password|passphrase|token|secret|apikey|api_key|privatekey|kubeconfig|accesskey/i

function redactObjectSecrets(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactObjectSecrets(item))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_FIELD_RE.test(k) ? '' : redactObjectSecrets(v)
    }
    return out
  }
  return value
}

function redactSensitiveJsonString<T extends string | null | undefined>(raw: T): T {
  if (!raw) return raw
  try {
    const parsed = JSON.parse(raw)
    return JSON.stringify(redactObjectSecrets(parsed)) as T
  } catch {
    return raw
  }
}

function stripServerSecretsForSync(server: Server): Server {
  return {
    ...server,
    password: '',
    privateKeyPassphrase: '',
    vncPassword: '',
    proxyConfig: redactSensitiveJsonString(server.proxyConfig),
    fileTransferConfig: redactSensitiveJsonString(server.fileTransferConfig),
    credentialsConfig: redactSensitiveJsonString(server.credentialsConfig),
  }
}

function collectSerialMacrosByScope(): Record<string, unknown[]> | undefined {
  try {
    const result: Record<string, unknown[]> = {}
    const prefix = 'qshell_serial_macros:'
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key || !key.startsWith(prefix)) continue
      const scope = key.slice(prefix.length)
      if (!scope) continue
      const parsed = readJsonStorage<unknown>(key)
      if (Array.isArray(parsed)) {
        result[scope] = parsed
      }
    }
    return Object.keys(result).length > 0 ? result : undefined
  } catch {
    return undefined
  }
}

function normalizeMediaPath(p: string | undefined): string | undefined {
  if (!p) return undefined
  if (p.startsWith('data:')) return p
  if (p.startsWith('media://')) return p
  const match = p.match(/(?:backgrounds[/\\]|^|asset:\/\/[^/]+\/|https?:\/\/[^/]+\/)([^/?#/\\]+\.[a-zA-Z0-9]+)(?:[?#]|$)/)
  if (match && match[1]) {
    return `media://${match[1]}`
  }
  return p
}

async function resolveMediaPath(p: string | undefined, isVideo = false): Promise<string | undefined> {
  if (!p) return undefined
  if (!p.startsWith('media://')) return p
  const filename = p.replace('media://', '')
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try {
      const dir = await appDataDir()
      const localFilePath = await join(dir, 'backgrounds', filename)
      if (isVideo) {
        return localFilePath
      } else {
        return convertFileSrc(localFilePath)
      }
    } catch {
      return p
    }
  }
  return p
}

function computeConfigFingerprint(
  servers: any[],
  groups: any[],
  keys: any[],
  authProfiles: any[] = [],
  includeSecrets = true,
): string {
  const normServers = (servers || [])
    .map((s) => ({
      id: s.id,
      name: s.name,
      host: s.host,
      port: s.port,
      username: s.username,
      groupId: s.groupId || '',
      authProfileId: s.authProfileId || '',
      terminalType: s.terminalType || '',
      tags: typeof s.tags === 'string' ? s.tags : JSON.stringify(s.tags || []),
    }))
    .sort((a, b) => a.id.localeCompare(b.id))

  const normGroups = (groups || [])
    .map((g) => ({ id: g.id, name: g.name, parentId: g.parentId || '' }))
    .sort((a, b) => a.id.localeCompare(b.id))

  const normKeys = (keys || [])
    .map((k) => ({ id: k.id, name: k.name, keyType: k.keyType }))
    .sort((a, b) => a.id.localeCompare(b.id))

  const normProfiles = (authProfiles || [])
    .map((p) => ({
      id: p.id,
      name: p.name,
      username: p.username || '',
      authType: p.authType || 'password',
      password: includeSecrets ? p.password || '' : '',
      sshKeyId: p.sshKeyId || '',
      privateKeyPath: p.privateKeyPath || '',
      privateKeyPassphrase: includeSecrets ? p.privateKeyPassphrase || '' : '',
      certificatePath: p.certificatePath || '',
      agentIdentity: p.agentIdentity || '',
      forwardAgent: Boolean(p.forwardAgent),
      notes: p.notes || '',
      updatedAt: p.updatedAt || '',
    }))
    .sort((a, b) => a.id.localeCompare(b.id))

  return JSON.stringify({ s: normServers, g: normGroups, k: normKeys, ap: normProfiles })
}

const AUTO_SYNC_DEBOUNCE_MS = 2500
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null
let autoSyncSuppressed = false
let unsubscribeMutationListener: (() => void) | null = null

function clearPendingAutoSync() {
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer)
    autoSyncTimer = null
  }
}

export const useSyncStore = create<SyncState>((set, get) => ({
  provider: 'gitee',
  giteeToken: '',
  githubToken: '',
  masterPassword: '',
  syncPasswords: true,
  syncTerminalBackgrounds: true,
  autoSync: true,
  giteeUser: null,
  githubUser: null,
  currentUser: null,
  currentToken: '',
  isConfigured: false,
  isSyncing: false,
  lastSyncTime: null,
  lastSyncResult: null,
  historyList: [],
  historyLimit: 3,
  hasMoreHistory: false,
  isLoadingMoreHistory: false,
  isSyncDialogOpen: false,

  openSyncDialog: () => set({ isSyncDialogOpen: true }),
  closeSyncDialog: () => set({ isSyncDialogOpen: false }),

  init: async () => {
    await hydrateSecretVault()

    if (!unsubscribeMutationListener) {
      unsubscribeMutationListener =
        sshService.onDataMutated?.((source) => {
          get().triggerAutoSync(source)
        }) ?? null
    }
    registerAutoSyncHandler((source) => {
      get().triggerAutoSync(source)
    })

    let savedProvider: SyncProvider = 'gitee'
    try {
      const p = localStorage.getItem(SYNC_PROVIDER_STORAGE_KEY)
      if (p === 'github' || p === 'gitee') {
        savedProvider = p
      }
    } catch {
      /* ignore */
    }

    const readMigratedSecret = (vaultKey: string, legacyStorageKey: string): string => {
      const fromVault = getSecret(vaultKey).trim()
      if (fromVault) return fromVault
      const legacy = getSavedItem(legacyStorageKey)
      if (legacy) {
        setSecret(vaultKey, legacy)
        removeSavedItem(legacyStorageKey)
      }
      return legacy
    }

    const savedGiteeToken = readMigratedSecret(VAULT_KEY_GITEE_TOKEN, GITEE_TOKEN_STORAGE_KEY)
    const savedGitHubToken = readMigratedSecret(VAULT_KEY_GITHUB_TOKEN, GITHUB_TOKEN_STORAGE_KEY)
    const savedGiteeSyncTime = getSavedItem(GITEE_LAST_SYNC_STORAGE_KEY) || null
    const savedGitHubSyncTime = getSavedItem(GITHUB_LAST_SYNC_STORAGE_KEY) || null
    const savedMasterPassword = readMigratedSecret(VAULT_KEY_MASTER_PASSWORD, MASTER_PASSWORD_STORAGE_KEY)
    let savedAutoSync = true
    try {
      const a = localStorage.getItem(AUTO_SYNC_STORAGE_KEY)
      if (a !== null) {
        savedAutoSync = a === 'true'
      }
    } catch {
      /* ignore */
    }

    const currentToken = savedProvider === 'gitee' ? savedGiteeToken : savedGitHubToken
    const currentSyncTime = savedProvider === 'gitee' ? savedGiteeSyncTime : savedGitHubSyncTime

    set({
      provider: savedProvider,
      giteeToken: savedGiteeToken,
      githubToken: savedGitHubToken,
      masterPassword: savedMasterPassword,
      syncPasswords: getSavedItem(SYNC_INCLUDE_CREDENTIALS_STORAGE_KEY) !== 'false',
      syncTerminalBackgrounds: getSavedItem(SYNC_TERMINAL_BACKGROUNDS_STORAGE_KEY) !== 'false',
      autoSync: savedAutoSync,
      currentToken,
      isConfigured: Boolean(currentToken),
      lastSyncTime: currentSyncTime,
    })

    // 静默验证当前提供商令牌
    if (savedProvider === 'gitee' && savedGiteeToken) {
      const res = await giteeAdapter.verifyGiteeToken(savedGiteeToken)
      if (res.success && res.user) {
        set({ giteeUser: res.user, currentUser: res.user, isConfigured: true })
        void get().fetchHistory()
      } else {
        set({ isConfigured: false, giteeUser: null, currentUser: null })
      }
    } else if (savedProvider === 'github' && savedGitHubToken) {
      const res = await githubAdapter.verifyGitHubToken(savedGitHubToken)
      if (res.success && res.user) {
        set({ githubUser: res.user, currentUser: res.user, isConfigured: true })
        void get().fetchHistory()
      } else {
        set({ isConfigured: false, githubUser: null, currentUser: null })
      }
    }
  },

  setProvider: (newProvider: SyncProvider) => {
    setSavedItem(SYNC_PROVIDER_STORAGE_KEY, newProvider)
    const { giteeToken, githubToken, giteeUser, githubUser } = get()

    const currentToken = newProvider === 'gitee' ? giteeToken : githubToken
    const currentUser = newProvider === 'gitee' ? giteeUser : githubUser
    const lastSyncTimeKey = newProvider === 'gitee' ? GITEE_LAST_SYNC_STORAGE_KEY : GITHUB_LAST_SYNC_STORAGE_KEY
    const lastSyncTime = getSavedItem(lastSyncTimeKey) || null

    set({
      provider: newProvider,
      currentToken,
      currentUser,
      isConfigured: Boolean(currentToken && currentUser),
      lastSyncTime,
      lastSyncResult: null,
      historyList: [],
      historyLimit: 3,
      hasMoreHistory: false,
      isLoadingMoreHistory: false,
    })

    if (currentToken && currentUser) {
      void get().fetchHistory()
    } else if (currentToken && !currentUser) {
      // 若有令牌但尚未拉取用户，则触发验证
      void get().setToken(currentToken, newProvider)
    }
  },

  setToken: async (token: string, targetProvider?: SyncProvider) => {
    const prov = targetProvider || get().provider
    const trimmed = token.trim()
    if (!trimmed) {
      return { success: false, error: translate('sync_err_token_invalid', { platform: prov === 'gitee' ? 'Gitee' : 'GitHub' }) }
    }

    set({ isSyncing: true })
    if (prov === 'gitee') {
      const res = await giteeAdapter.verifyGiteeToken(trimmed)
      set({ isSyncing: false })
      if (res.success && res.user) {
        setSecret(VAULT_KEY_GITEE_TOKEN, trimmed)
        removeSavedItem(GITEE_TOKEN_STORAGE_KEY)
        set({
          giteeToken: trimmed,
          giteeUser: res.user,
          ...(get().provider === 'gitee'
            ? {
                currentToken: trimmed,
                currentUser: res.user,
                isConfigured: true,
                lastSyncResult: null,
              }
            : {}),
        })
        void get().fetchHistory()
        return { success: true }
      }
      return { success: false, error: res.error || translate('sync_err_gitee_token_failed') }
    } else {
      const res = await githubAdapter.verifyGitHubToken(trimmed)
      set({ isSyncing: false })
      if (res.success && res.user) {
        setSecret(VAULT_KEY_GITHUB_TOKEN, trimmed)
        removeSavedItem(GITHUB_TOKEN_STORAGE_KEY)
        set({
          githubToken: trimmed,
          githubUser: res.user,
          ...(get().provider === 'github'
            ? {
                currentToken: trimmed,
                currentUser: res.user,
                isConfigured: true,
                lastSyncResult: null,
              }
            : {}),
        })
        void get().fetchHistory()
        return { success: true }
      }
      return { success: false, error: res.error || translate('sync_err_github_token_failed') }
    }
  },

  clearToken: (targetProvider?: SyncProvider) => {
    const prov = targetProvider || get().provider
    if (prov === get().provider) {
      clearPendingAutoSync()
    }
    if (prov === 'gitee') {
      deleteSecret(VAULT_KEY_GITEE_TOKEN)
      removeSavedItem(GITEE_TOKEN_STORAGE_KEY)
      set({
        giteeToken: '',
        giteeUser: null,
        ...(get().provider === 'gitee'
          ? {
              currentToken: '',
              currentUser: null,
              isConfigured: false,
              historyList: [],
            }
          : {}),
      })
    } else {
      deleteSecret(VAULT_KEY_GITHUB_TOKEN)
      removeSavedItem(GITHUB_TOKEN_STORAGE_KEY)
      set({
        githubToken: '',
        githubUser: null,
        ...(get().provider === 'github'
          ? {
              currentToken: '',
              currentUser: null,
              isConfigured: false,
              historyList: [],
            }
          : {}),
      })
    }
  },

  setMasterPassword: (pwd: string) => {
    const trimmed = pwd.trim()
    setSecret(VAULT_KEY_MASTER_PASSWORD, trimmed)
    removeSavedItem(MASTER_PASSWORD_STORAGE_KEY)
    set({ masterPassword: trimmed })
  },

  clearMasterPassword: () => {
    clearPendingAutoSync()
    deleteSecret(VAULT_KEY_MASTER_PASSWORD)
    removeSavedItem(MASTER_PASSWORD_STORAGE_KEY)
    set({ masterPassword: '' })
  },

  setSyncPasswords: (enabled: boolean) => {
    setSavedItem(SYNC_INCLUDE_CREDENTIALS_STORAGE_KEY, String(enabled))
    set({ syncPasswords: enabled })
  },

  setSyncTerminalBackgrounds: (enabled: boolean) => {
    setSavedItem(SYNC_TERMINAL_BACKGROUNDS_STORAGE_KEY, String(enabled))
    set({ syncTerminalBackgrounds: enabled })
  },

  setAutoSync: (enabled: boolean) => {
    setSavedItem(AUTO_SYNC_STORAGE_KEY, String(enabled))
    if (!enabled) {
      clearPendingAutoSync()
    }
    set({ autoSync: enabled })
  },

  triggerAutoSync: (source?: string) => {
    if (autoSyncSuppressed) return
    const { autoSync, currentToken, currentUser, masterPassword } = get()
    if (!autoSync || !currentToken || !currentUser || !masterPassword?.trim()) {
      return
    }
    clearPendingAutoSync()
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = null
      if (autoSyncSuppressed) return
      const state = get()
      if (
        !state.autoSync ||
        !state.currentToken ||
        !state.currentUser ||
        !state.masterPassword?.trim()
      ) {
        return
      }
      if (state.isSyncing) {
        state.triggerAutoSync(source)
        return
      }
      void state.backup()
    }, AUTO_SYNC_DEBOUNCE_MS)
  },

  checkStartupSync: async () => {
    const { provider, currentToken, currentUser, masterPassword, autoSync, isSyncing, lastSyncTime } = get()
    if (!currentToken || !currentUser || !masterPassword || !autoSync || isSyncing) {
      return
    }

    try {
      await get().fetchHistory()
      const history = get().historyList
      if (history.length === 0) {
        // 云端仓库尚无历史备份，若本地已有服务器资产，则自动初次备份上云
        const localServers = await sshService.listServers()
        if (localServers.length > 0) {
          await get().backup()
        }
        return
      }

      // 1. 获取云端最新快照密文并尝试本地解密比对
      let downloadRes: { success: boolean; content?: string; error?: string }
      if (provider === 'gitee') {
        downloadRes = await giteeAdapter.downloadBackupFile(currentToken, currentUser.login)
      } else {
        downloadRes = await githubAdapter.downloadBackupFile(currentToken, currentUser.login)
      }

      if (!downloadRes.success || !downloadRes.content) {
        return
      }

      const decryptedPlaintext = await decryptData(downloadRes.content, masterPassword)
      const cloudPayload: SyncPayload = JSON.parse(decryptedPlaintext)
      if (cloudPayload.format !== 'qshell-backup-package') {
        return
      }

      // 2. 提取本地配置指纹与云端配置指纹进行一致性比对
      const localServers = await sshService.listServersForSync()
      const localGroups = await sshService.listGroups()
      const localKeys = await sshService.listKeysForSync()
      const localAuthProfiles = (await sshService.listAuthProfilesForSync?.()) ?? []

      const includeSecrets = get().syncPasswords
      const cloudFp = computeConfigFingerprint(
        cloudPayload.servers || [],
        cloudPayload.groups || [],
        cloudPayload.sshKeys || [],
        cloudPayload.authProfiles || [],
        includeSecrets,
      )
      const localFp = computeConfigFingerprint(
        localServers,
        localGroups,
        localKeys,
        localAuthProfiles,
        includeSecrets,
      )

      // 3. 若配置指纹完全一致，说明本地与云端已保持同步，无需产生任何云端提交与同步读写
      if (cloudFp === localFp) {
        return
      }

      // 4. 若不一致，判定云端较新还是本地较新
      const cloudCommitTime = history[0]?.date ? new Date(history[0].date).getTime() : 0
      const localLastTime = lastSyncTime ? new Date(lastSyncTime).getTime() : 0

      if (!lastSyncTime || cloudCommitTime > localLastTime) {
        // 云端存在更新快照（由其他设备上传），自动拉取并还原到本地
        await get().restore()
      } else {
        // 本地有未上云改动，自动推送备份至云端
        await get().backup()
      }
    } catch (err) {
      console.warn('[AutoSync] Startup comparison failed silently:', err)
    }
  },

  backup: async (overridePassword?: string) => {
    const { provider, currentToken, currentUser, masterPassword, syncPasswords, syncTerminalBackgrounds } = get()
    const password = overridePassword !== undefined ? overridePassword : masterPassword

    const providerLabel = provider === 'gitee' ? 'Gitee' : 'GitHub'
    if (!currentToken || !currentUser) {
      return { success: false, error: translate('sync_err_bind_first', { platform: providerLabel }) }
    }
    if (!password || password.trim().length === 0) {
      return { success: false, error: translate('sync_err_set_pwd_first') }
    }

    clearPendingAutoSync()
    set({ isSyncing: true, lastSyncResult: null })

    try {
      // 1. 提取全量服务器、分组、全局身份凭证与 SSH 密钥
      let servers: Server[] = []
      let groups: ServerGroup[] = []
      let sshKeys: SshKey[] = []
      let authProfiles: AuthProfile[] = []
      try {
        servers = await sshService.listServersForSync()
        groups = await sshService.listGroups()
        sshKeys = await sshService.listKeysForSync()
      } catch {
        servers = useAppStore.getState().servers || []
        sshKeys = useAppStore.getState().keys || []
      }
      try {
        authProfiles = (await sshService.listAuthProfilesForSync?.()) ?? []
      } catch {
        authProfiles = []
      }

      // 若用户关闭了密码同步，剥离敏感密码、口令、内联代理凭据、VNC 密码与传输凭证
      if (!syncPasswords) {
        servers = servers.map(stripServerSecretsForSync)
        sshKeys = sshKeys.map((k) => ({
          ...k,
          privateKeyContent: '',
          privateKeyPassphrase: '',
          certificateContent: '',
        }))
        authProfiles = authProfiles.map((p) => ({
          ...p,
          password: '',
          privateKeyPassphrase: '',
        }))
      }

      // 提取独立字典与资源：标签、已知主机、收藏指令、书签
      let tags: TagRow[] = []
      let knownHosts: KnownHostRecord[] = []
      let favCmds: FavoriteCommand[] = []
      let bookmarks: LogBookmark[] = []
      try {
        tags = await sshService.listTagsAll()
      } catch {
        /* ignore */
      }
      try {
        knownHosts = await sshService.listKnownHosts()
      } catch {
        /* ignore */
      }
      try {
        favCmds = await sshService.listFavCmds()
      } catch {
        /* ignore */
      }
      try {
        bookmarks = await sshService.listBookmarksAll()
      } catch {
        /* ignore */
      }

      // 提取终端自定义背景图片与视频
      let backgrounds: SyncBackgroundItem[] = []
      if (syncTerminalBackgrounds) {
        try {
          backgrounds = await sshService.listBackgroundsForSync()
        } catch {
          /* ignore */
        }
      }

      // 提取核心偏好与个性化设置
      const appState = useAppStore.getState()

      // 规范化自定义主题中的媒体路径（转换为 media://filename）
      const normalizedThemes = (appState.customTerminalThemes || []).map((t) => {
        if (!t.background) return t
        return {
          ...t,
          background: {
            ...t.background,
            image: normalizeMediaPath(t.background.image),
            videoPath: normalizeMediaPath(t.background.videoPath),
          },
        }
      })

      const normalizedOverrides: Record<string, unknown> = {}
      if (appState.terminalThemeOverrides) {
        for (const [themeId, override] of Object.entries(appState.terminalThemeOverrides)) {
          if (!override) continue
          normalizedOverrides[themeId] = {
            ...override,
            image: normalizeMediaPath(override.image),
            videoPath: normalizeMediaPath(override.videoPath),
          }
        }
      }

      const preferences: Record<string, unknown> = {
        theme: appState.theme,
        uiStyle: appState.uiStyle,
        customCursorEnabled: appState.customCursorEnabled,
        closeToTray: appState.closeToTray,
        systemNotificationsEnabled: appState.systemNotificationsEnabled,
        uiSoundEnabled: appState.uiSoundEnabled,
        autoRefresh: appState.autoRefresh,
        refreshInterval: appState.refreshInterval,
        terminalFontSize: appState.terminalFontSize,
        terminalFontFamily: appState.terminalFontFamily,
        terminalCjkFontFamily: appState.terminalCjkFontFamily,
        terminalThemeId: appState.terminalThemeId,
        customTerminalThemes: normalizedThemes,
        terminalThemeOverrides: normalizedOverrides,
        terminalHighlightEnabled: appState.terminalHighlightEnabled,
        terminalHighlightRules: appState.terminalHighlightRules,
        terminalAutoReconnect: appState.terminalAutoReconnect,
        terminalAntiIdleEnabled: appState.terminalAntiIdleEnabled,
        terminalAntiIdleInterval: appState.terminalAntiIdleInterval,
        terminalAntiIdleMode: appState.terminalAntiIdleMode,
        terminalAntiIdleCustomString: appState.terminalAntiIdleCustomString,
        terminalCopyPaste: appState.terminalCopyPaste,
        terminalOsc52Read: appState.terminalOsc52Read,
        terminalSelectionToolbar: appState.terminalSelectionToolbar,
        terminalBellSound: appState.terminalBellSound,
        terminalWordSeparator: appState.terminalWordSeparator,
        terminalDrawBoldInBrightColors: appState.terminalDrawBoldInBrightColors,
        terminalHintEnabled: appState.terminalHintEnabled,
        terminalScrollbackLines: appState.terminalScrollbackLines,
        terminalWindowSizeKb: appState.terminalWindowSizeKb,
        terminalRecordingDirectory: appState.terminalRecordingDirectory,
        terminalEncoding: appState.terminalEncoding,
        terminalType: appState.terminalType,
        terminalBracketedPaste: appState.terminalBracketedPaste,
        terminalRecordingMaxSizeMb: appState.terminalRecordingMaxSizeMb,
        terminalQuickCommandBarVisible: appState.terminalQuickCommandBarVisible,
        terminalQuickCommandBarCollapsed: appState.terminalQuickCommandBarCollapsed,
        globalLogonScriptsConfig: appState.globalLogonScriptsConfig,
        terminalShowTimestamps: appState.terminalShowTimestamps,
        terminalAutoLogSession: appState.terminalAutoLogSession,
        terminalSessionLogFormat: appState.terminalSessionLogFormat,
        terminalComposeBarVisible: appState.terminalComposeBarVisible,
        terminalComposeBarExpanded: appState.terminalComposeBarExpanded,
        terminalComposeBarHeight: appState.terminalComposeBarHeight,
        terminalComposeTarget: appState.terminalComposeTarget,
        terminalComposeSendMode: appState.terminalComposeSendMode,
        terminalComposeLineByLine: appState.terminalComposeLineByLine,
        terminalComposeConvertEscapes: appState.terminalComposeConvertEscapes,
        terminalComposeHistory: appState.terminalComposeHistory,
        sftpDefaultViewMode: appState.sftpDefaultViewMode,
        sftpLocalViewMode: appState.sftpLocalViewMode,
        sftpRemoteViewMode: appState.sftpRemoteViewMode,
        sftpShowHidden: appState.sftpShowHidden,
        sftpThumbnailsLocal: appState.sftpThumbnailsLocal,
        sftpThumbnailsRemote: appState.sftpThumbnailsRemote,
        sftpLocalShowHidden: appState.sftpLocalShowHidden,
        sftpRemoteShowHidden: appState.sftpRemoteShowHidden,
        sftpFileIconTheme: appState.sftpFileIconTheme,
        sftpTransferConcurrency: appState.sftpTransferConcurrency,
        transferRateLimit: appState.transferRateLimit,
        sftpExclusionEnabled: appState.sftpExclusionEnabled,
        sftpExclusionPatterns: appState.sftpExclusionPatterns,
        sftpRespectGitignore: appState.sftpRespectGitignore,
        sftpSymlinkPolicy: appState.sftpSymlinkPolicy,
        sftpPaneMode: appState.sftpPaneMode,
        sftpShowDirectoryTree: appState.sftpShowDirectoryTree,
        externalEditMaxSizeMb: appState.externalEditMaxSizeMb,
        sftpIncludePatterns: appState.sftpIncludePatterns,
        sftpMinSizeKb: appState.sftpMinSizeKb,
        sftpMaxSizeKb: appState.sftpMaxSizeKb,
        sftpLocalSortField: appState.sftpLocalSortField,
        sftpLocalSortOrder: appState.sftpLocalSortOrder,
        sftpRemoteSortField: appState.sftpRemoteSortField,
        sftpRemoteSortOrder: appState.sftpRemoteSortOrder,
        workspaceFileSortField: appState.workspaceFileSortField,
        workspaceFileSortDirection: appState.workspaceFileSortDirection,
        workspaceFileShowHidden: appState.workspaceFileShowHidden,
        sidebarWidth: appState.sidebarWidth,
        language: appState.language,
        tabColors: appState.tabColors,
        appLockEnabled: appState.appLockEnabled,
        appLockType: appState.appLockType,
        appLockPasswordHash: appState.appLockPasswordHash,
        appLockIdleMinutes: appState.appLockIdleMinutes,
        terminalPasteWarnEnabled: appState.terminalPasteWarnEnabled,
        floatingMonitorVisible: (() => {
          try {
            const fmv = localStorage.getItem('qshell_floating_monitor_visible_v1')
            return fmv !== null ? fmv === 'true' : true
          } catch {
            return true
          }
        })(),
        aiShowFloatingMascot: (() => {
          try {
            const val = localStorage.getItem('qshell_ai_show_floating_mascot_v1')
            return val !== null ? val === 'true' : undefined
          } catch {
            return undefined
          }
        })(),
        updaterAutoCheck: (() => {
          try {
            const val = localStorage.getItem('qshell_updater_auto_check')
            return val !== null ? val !== 'false' : undefined
          } catch {
            return undefined
          }
        })(),
        updaterPreferredMirror: (() => {
          try {
            const val = localStorage.getItem('qshell_updater_preferred_mirror')
            return val === 'auto' || val === 'gitee' || val === 'github' ? val : undefined
          } catch {
            return undefined
          }
        })(),
      }

      let favorites: unknown[] = []
      try {
        const favRaw = localStorage.getItem('qshell_cmd_favorites')
        if (favRaw) favorites = JSON.parse(favRaw)
      } catch {
        /* ignore */
      }

      const favCmdsCustomOrder = readJsonStorage<string[]>('qshell:fav_cmds_custom_order')

      let recentConnections: Array<{ serverId: string; at: number }> = []
      try {
        const rcRaw = localStorage.getItem('trae:recent-connections')
        if (rcRaw) recentConnections = JSON.parse(rcRaw)
      } catch {
        /* ignore */
      }

      let commandHistory: string[] = []
      try {
        const chRaw = localStorage.getItem('trae:command-history')
        if (chRaw) commandHistory = JSON.parse(chRaw)
      } catch {
        /* ignore */
      }

      const pathBookmarks: Record<string, string[]> = {
        ...loadLegacyBookmarks(),
        ...(appState.pathBookmarks || {}),
      }

      // 兼容读写：ai-store 实际使用 *_v1 键，apiKey 由密库或内存 Zustand Store 补全
      let aiSettings = readFirstJsonStorage<Record<string, unknown>>([
        'qshell_ai_settings_v1',
        'qshell_ai_settings',
      ])
      const liveAiState = useAIStore.getState()
      if (aiSettings && typeof aiSettings === 'object') {
        const currentApiKey = typeof aiSettings.apiKey === 'string' ? aiSettings.apiKey.trim() : ''
        if (!currentApiKey) {
          const resolvedKey =
            getSecret(VAULT_KEY_AI_SETTINGS_API_KEY) || liveAiState.settings.apiKey || ''
          if (resolvedKey) {
            aiSettings = { ...aiSettings, apiKey: resolvedKey }
          }
        }
      }
      let aiConfiguredProviders = readFirstJsonStorage<Array<Record<string, unknown>>>([
        'qshell_ai_configured_providers_v1',
        'qshell_ai_configured_providers',
      ])
      if (Array.isArray(aiConfiguredProviders)) {
        aiConfiguredProviders = aiConfiguredProviders.map((item) => {
          if (!item || typeof item !== 'object') return item
          const itemKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : ''
          if (itemKey) return item
          const itemId = typeof item.id === 'string' ? item.id : ''
          const fromVault = itemId ? getSecret(aiProviderVaultKey(itemId)) : ''
          const fromLive =
            liveAiState.configuredProviders.find((p) => p.id === itemId)?.apiKey || ''
          const resolvedKey = fromVault || fromLive
          return resolvedKey ? { ...item, apiKey: resolvedKey } : item
        })
      }
      let aiMasterEnabled: boolean | undefined = undefined
      try {
        const masterRaw =
          localStorage.getItem('qshell_ai_master_enabled_v1') ??
          localStorage.getItem('qshell_ai_master_enabled')
        if (masterRaw !== null) aiMasterEnabled = masterRaw === 'true'
      } catch {
        /* ignore */
      }
      if (!syncPasswords) {
        if (aiSettings && typeof aiSettings === 'object') {
          aiSettings = redactObjectSecrets(aiSettings) as Record<string, unknown>
        }
        if (Array.isArray(aiConfiguredProviders)) {
          aiConfiguredProviders = aiConfiguredProviders.map(
            (item) => redactObjectSecrets(item) as Record<string, unknown>,
          )
        }
      }

      let serialMacroSequences: unknown[] = []
      try {
        const smsRaw = localStorage.getItem('serial-macro-sequences')
        if (smsRaw) serialMacroSequences = JSON.parse(smsRaw)
      } catch {
        /* ignore */
      }

      let serialSendHistory: string[] = []
      try {
        const sshRaw = localStorage.getItem('serial-send-history')
        if (sshRaw) serialSendHistory = JSON.parse(sshRaw)
      } catch {
        /* ignore */
      }

      // 自动化中心：触发器 / 宏序列 / 自动化脚本
      const automationTriggers = readJsonStorage<unknown[]>('qshell-automation-triggers')
      const automationMacros = readJsonStorage<unknown[]>('qshell-automation-macros')
      const automationScripts = readJsonStorage<unknown[]>('qshell-automation-scripts')

      // 自定义快捷键覆盖
      const customShortcutsRaw = useShortcutStore.getState().customBindings
      const customShortcuts =
        customShortcutsRaw && Object.keys(customShortcutsRaw).length > 0 ? { ...customShortcutsRaw } : undefined

      // 串口工作台：按设备/全局快捷预设、二进制帧规则、日志高亮规则与交互偏好
      const serialMacrosByScope = collectSerialMacrosByScope()
      const serialWorkbenchPrefs: Record<string, unknown> = {
        binaryFrameConfig: readJsonStorage<unknown>('qshell_serial_binary_frame_cfg'),
        logHighlightEnabled: (() => {
          try {
            const val = localStorage.getItem('qshell_serial_log_hl_enabled')
            return val !== null ? val === '1' : undefined
          } catch {
            return undefined
          }
        })(),
        logHighlightRules: readJsonStorage<unknown[]>('qshell_serial_log_hl_rules'),
        sidebarSections: readJsonStorage<unknown>('qshell_serial_sidebar_sections'),
        usbAutoReconnect: (() => {
          try {
            const val = localStorage.getItem('qshell_serial_usb_auto_reconnect')
            return val !== null ? val !== '0' : undefined
          } catch {
            return undefined
          }
        })(),
        sendExpanded: (() => {
          try {
            const val = localStorage.getItem('qshell_serial_send_expanded')
            return val !== null ? val === '1' : undefined
          } catch {
            return undefined
          }
        })(),
        quickSerialDefaults: readJsonStorage<unknown>('qshell_quick_serial_defaults'),
      }

      const payload: SyncPayload = {
        format: 'qshell-backup-package',
        version: '2.0.0',
        timestamp: new Date().toISOString(),
        servers,
        groups,
        authProfiles,
        sshKeys,
        tags,
        knownHosts,
        favCmds,
        favCmdsCustomOrder,
        bookmarks,
        backgrounds,
        preferences,
        favorites,
        recentConnections,
        commandHistory,
        pathBookmarks,
        aiSettings,
        aiConfiguredProviders,
        aiMasterEnabled,
        serialMacroSequences,
        serialSendHistory,
        automationTriggers,
        automationMacros,
        automationScripts,
        customShortcuts,
        serialMacrosByScope,
        serialWorkbenchPrefs,
      }

      // 2. 本地 AES-256-GCM 加密
      const encryptedJson = await encryptData(JSON.stringify(payload), password, '2.0.0')

      // 3. 提交到私有仓库
      let uploadRes: { success: boolean; sha?: string; error?: string }
      if (provider === 'gitee') {
        uploadRes = await giteeAdapter.uploadBackupFile(currentToken, currentUser.login, encryptedJson)
      } else {
        uploadRes = await githubAdapter.uploadBackupFile(currentToken, currentUser.login, encryptedJson)
      }

      if (!uploadRes.success) {
        set({
          isSyncing: false,
          lastSyncResult: { success: false, msg: uploadRes.error || translate('sync_err_upload_failed', { platform: providerLabel }) },
        })
        return { success: false, error: uploadRes.error }
      }

      const nowIso = new Date().toISOString()
      const lastSyncKey = provider === 'gitee' ? GITEE_LAST_SYNC_STORAGE_KEY : GITHUB_LAST_SYNC_STORAGE_KEY
      setSavedItem(lastSyncKey, nowIso)

      set({
        isSyncing: false,
        lastSyncTime: nowIso,
        lastSyncResult: {
          success: true,
          msg: translate('sync_msg_backup_success', { count: servers.length, platform: providerLabel }),
        },
      })

      void get().fetchHistory()
      return { success: true }
    } catch (err: unknown) {
      const errorMsg = (err as Error)?.message || translate('sync_err_backup_exception')
      set({
        isSyncing: false,
        lastSyncResult: { success: false, msg: errorMsg },
      })
      return { success: false, error: errorMsg }
    }
  },

  restore: async (overridePassword?: string, commitSha?: string) => {
    const { provider, currentToken, currentUser, masterPassword } = get()
    const password = overridePassword !== undefined ? overridePassword : masterPassword

    const providerLabel = provider === 'gitee' ? 'Gitee' : 'GitHub'
    if (!currentToken || !currentUser) {
      return { success: false, error: translate('sync_err_bind_first', { platform: providerLabel }) }
    }
    if (!password || password.trim().length === 0) {
      return { success: false, error: translate('sync_err_enter_pwd') }
    }

    clearPendingAutoSync()
    autoSyncSuppressed = true
    set({ isSyncing: true, lastSyncResult: null })

    try {
      // 1. 从云端拉取密文
      let downloadRes: { success: boolean; content?: string; error?: string }
      if (provider === 'gitee') {
        downloadRes = await giteeAdapter.downloadBackupFile(
          currentToken,
          currentUser.login,
          undefined,
          undefined,
          commitSha,
        )
      } else {
        downloadRes = await githubAdapter.downloadBackupFile(
          currentToken,
          currentUser.login,
          undefined,
          undefined,
          commitSha,
        )
      }

      if (!downloadRes.success || !downloadRes.content) {
        set({
          isSyncing: false,
          lastSyncResult: { success: false, msg: downloadRes.error || translate('sync_err_download_failed') },
        })
        return { success: false, error: downloadRes.error }
      }

      // 2. 本地端到端解密
      const decryptedPlaintext = await decryptData(downloadRes.content, password)
      const payload: SyncPayload = JSON.parse(decryptedPlaintext)

      if (payload.format !== 'qshell-backup-package' || !Array.isArray(payload.servers)) {
        throw new Error(translate('sync_err_invalid_format'))
      }

      // 3. 还原分组到本地 SQLite
      let restoredGroupsCount = 0
      try {
        const existingGroups = await sshService.listGroups()
        const resolvedGroupSet = new Set(existingGroups.map((g) => g.id))
        resolvedGroupSet.add('host')
        let currentRemaining = [...(payload.groups || [])].filter((g) => g.id)

        let progress = true
        while (currentRemaining.length > 0 && progress) {
          progress = false
          const nextRemaining: typeof currentRemaining = []
          for (const g of currentRemaining) {
            const pid = g.parentId?.trim()
            if (!pid || pid === 'host' || resolvedGroupSet.has(pid)) {
              await sshService.addGroup(g.name, pid || null, g.id)
              resolvedGroupSet.add(g.id)
              restoredGroupsCount++
              progress = true
            } else {
              nextRemaining.push(g)
            }
          }
          currentRemaining = nextRemaining
          if (!progress && currentRemaining.length > 0) {
            // 存在孤立或环形父分组引用，降级挂载到根目录 (host)
            for (const g of currentRemaining) {
              await sshService.addGroup(g.name, 'host', g.id)
              resolvedGroupSet.add(g.id)
              restoredGroupsCount++
            }
            break
          }
        }
      } catch (err) {
        console.warn('[Sync] Failed to restore groups:', err)
      }

      // 3.5 还原 SSH 密钥库到本地 SQLite
      let restoredKeysCount = 0
      if (Array.isArray(payload.sshKeys) && payload.sshKeys.length > 0) {
        try {
          const existingKeys = await sshService.listKeys()
          const existingKeyMap = new Map(existingKeys.map((k) => [k.id, k]))
          for (const k of payload.sshKeys) {
            if (existingKeyMap.has(k.id)) {
              await sshService.updateKey(k.id, k)
            } else {
              await sshService.addKey(k)
            }
            restoredKeysCount++
          }
        } catch (err) {
          console.warn('[Sync] Failed to restore SSH keys:', err)
        }
      }

      // 3.6 还原标签目录到本地 SQLite
      let restoredTagsCount = 0
      if (Array.isArray(payload.tags) && payload.tags.length > 0) {
        try {
          restoredTagsCount = await sshService.restoreTags(payload.tags)
        } catch (err) {
          console.warn('[Sync] Failed to restore tags:', err)
        }
      }

      // 3.7 还原已知主机指纹
      let restoredKnownHostsCount = 0
      if (Array.isArray(payload.knownHosts) && payload.knownHosts.length > 0) {
        try {
          restoredKnownHostsCount = await sshService.restoreKnownHosts(payload.knownHosts)
        } catch (err) {
          console.warn('[Sync] Failed to restore known hosts:', err)
        }
      }

      // 3.8 还原收藏指令
      let restoredFavCmdsCount = 0
      if (Array.isArray(payload.favCmds) && payload.favCmds.length > 0) {
        try {
          await sshService.restoreFavCmds(payload.favCmds)
          restoredFavCmdsCount = payload.favCmds.length
        } catch (err) {
          console.warn('[Sync] Failed to restore favCmds:', err)
        }
      }

      // 3.9 还原书签
      let restoredBookmarksCount = 0
      if (Array.isArray(payload.bookmarks) && payload.bookmarks.length > 0) {
        try {
          await sshService.restoreBookmarks(payload.bookmarks)
          restoredBookmarksCount = payload.bookmarks.length
        } catch (err) {
          console.warn('[Sync] Failed to restore bookmarks:', err)
        }
      }

      // 3.10 还原终端自定义背景图片与视频文件
      let restoredBgCount = 0
      if (Array.isArray(payload.backgrounds) && payload.backgrounds.length > 0) {
        try {
          restoredBgCount = await sshService.restoreBackgrounds(payload.backgrounds)
        } catch (err) {
          console.warn('[Sync] Failed to restore background media:', err)
        }
      }

      // 3.55 还原全局身份凭证到本地 SQLite（必须在还原服务器之前，避免 authProfileId 悬空）
      let restoredAuthProfilesCount = 0
      if (Array.isArray(payload.authProfiles) && payload.authProfiles.length > 0 && sshService.listAuthProfiles) {
        try {
          const existingProfiles = await sshService.listAuthProfiles()
          const existingProfileMap = new Map(existingProfiles.map((p) => [p.id, p]))
          for (const p of payload.authProfiles) {
            const sanitizeSecret = (val?: string) => (val && val !== '•••••' ? val : undefined)
            const passwordVal = sanitizeSecret(p.password)
            const passphraseVal = sanitizeSecret(p.privateKeyPassphrase)
            if (existingProfileMap.has(p.id)) {
              await sshService.updateAuthProfile(p.id, {
                name: p.name,
                username: p.username,
                authType: p.authType,
                ...(passwordVal !== undefined ? { password: passwordVal } : {}),
                sshKeyId: p.sshKeyId ?? '',
                privateKeyPath: p.privateKeyPath ?? '',
                ...(passphraseVal !== undefined ? { privateKeyPassphrase: passphraseVal } : {}),
                agentIdentity: p.agentIdentity ?? '',
                certificatePath: p.certificatePath ?? '',
                forwardAgent: p.forwardAgent,
                notes: p.notes ?? '',
              })
            } else {
              await sshService.addAuthProfile({
                id: p.id,
                name: p.name,
                username: p.username,
                authType: p.authType,
                password: passwordVal,
                sshKeyId: p.sshKeyId,
                privateKeyPath: p.privateKeyPath,
                privateKeyPassphrase: passphraseVal,
                agentIdentity: p.agentIdentity,
                certificatePath: p.certificatePath,
                forwardAgent: p.forwardAgent,
                notes: p.notes,
              })
            }
            restoredAuthProfilesCount++
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('qshell:auth-profiles-changed'))
          }
        } catch (err) {
          console.warn('[Sync] Failed to restore auth profiles:', err)
        }
      }

      // 4. 还原服务器到本地 SQLite
      let importedCount = 0
      try {
        const existingServers = await sshService.listServers()
        const existingServerMap = new Map(existingServers.map((s) => [s.id, s]))

        for (const s of payload.servers) {
          if (existingServerMap.has(s.id)) {
            await sshService.updateServer(s.id, s)
          } else {
            await sshService.addServer(s)
          }
          importedCount++
        }
      } catch (err) {
        console.warn('[Sync] Database import error, applying to in-memory store:', err)
      }

      // 5. 还原全量偏好设置
      if (payload.preferences) {
        const prefs = payload.preferences

        // 动态解析恢复主题与覆盖层中的本地媒体路径
        let restoredThemes = (prefs.customTerminalThemes as TerminalTheme[]) || []
        if (Array.isArray(restoredThemes)) {
          restoredThemes = await Promise.all(
            restoredThemes.map(async (t) => {
              if (!t.background) return t
              const newImage = await resolveMediaPath(t.background.image, false)
              const newVideo = await resolveMediaPath(t.background.videoPath, true)
              return {
                ...t,
                background: {
                  ...t.background,
                  image: newImage,
                  videoPath: newVideo,
                },
              }
            })
          )
        }

        let restoredOverrides: Record<string, unknown> | undefined = undefined
        if (prefs.terminalThemeOverrides && typeof prefs.terminalThemeOverrides === 'object') {
          restoredOverrides = {}
          for (const [themeId, rawOv] of Object.entries(prefs.terminalThemeOverrides as Record<string, any>)) {
            if (!rawOv) continue
            const newImage = await resolveMediaPath(rawOv.image, false)
            const newVideo = await resolveMediaPath(rawOv.videoPath, true)
            restoredOverrides[themeId] = {
              ...rawOv,
              image: newImage,
              videoPath: newVideo,
            }
          }
        }

        useAppStore.setState((prev) => ({
          ...prev,
          theme: (prefs.theme as typeof prev.theme) ?? prev.theme,
          uiStyle: (prefs.uiStyle as typeof prev.uiStyle) ?? prev.uiStyle,
          customCursorEnabled: (prefs.customCursorEnabled as boolean) ?? prev.customCursorEnabled,
          closeToTray: (prefs.closeToTray as boolean) ?? prev.closeToTray,
          systemNotificationsEnabled:
            (prefs.systemNotificationsEnabled as boolean) ?? prev.systemNotificationsEnabled,
          uiSoundEnabled: (prefs.uiSoundEnabled as boolean) ?? prev.uiSoundEnabled,
          autoRefresh: (prefs.autoRefresh as boolean) ?? prev.autoRefresh,
          refreshInterval: (prefs.refreshInterval as number) ?? prev.refreshInterval,
          terminalFontSize: (prefs.terminalFontSize as number) ?? prev.terminalFontSize,
          terminalFontFamily: (prefs.terminalFontFamily as string) ?? prev.terminalFontFamily,
          terminalCjkFontFamily: (prefs.terminalCjkFontFamily as string) ?? prev.terminalCjkFontFamily,
          terminalThemeId: (prefs.terminalThemeId as string) ?? prev.terminalThemeId,
          customTerminalThemes: restoredThemes ?? prev.customTerminalThemes,
          terminalThemeOverrides: (restoredOverrides as typeof prev.terminalThemeOverrides) ?? prev.terminalThemeOverrides,
          terminalHighlightEnabled: (prefs.terminalHighlightEnabled as boolean) ?? prev.terminalHighlightEnabled,
          terminalHighlightRules: (prefs.terminalHighlightRules as typeof prev.terminalHighlightRules) ?? prev.terminalHighlightRules,
          terminalAutoReconnect: (prefs.terminalAutoReconnect as boolean) ?? prev.terminalAutoReconnect,
          terminalAntiIdleEnabled: (prefs.terminalAntiIdleEnabled as boolean) ?? prev.terminalAntiIdleEnabled,
          terminalAntiIdleInterval: (prefs.terminalAntiIdleInterval as number) ?? prev.terminalAntiIdleInterval,
          terminalAntiIdleMode: (prefs.terminalAntiIdleMode as typeof prev.terminalAntiIdleMode) ?? prev.terminalAntiIdleMode,
          terminalAntiIdleCustomString: (prefs.terminalAntiIdleCustomString as string) ?? prev.terminalAntiIdleCustomString,
          terminalCopyPaste: (prefs.terminalCopyPaste as boolean) ?? prev.terminalCopyPaste,
          terminalOsc52Read: (prefs.terminalOsc52Read as boolean) ?? prev.terminalOsc52Read,
          terminalSelectionToolbar: (prefs.terminalSelectionToolbar as boolean) ?? prev.terminalSelectionToolbar,
          terminalBellSound: (prefs.terminalBellSound as boolean) ?? prev.terminalBellSound,
          terminalWordSeparator: (prefs.terminalWordSeparator as string) ?? prev.terminalWordSeparator,
          terminalDrawBoldInBrightColors: (prefs.terminalDrawBoldInBrightColors as boolean) ?? prev.terminalDrawBoldInBrightColors,
          terminalHintEnabled: (prefs.terminalHintEnabled as boolean) ?? prev.terminalHintEnabled,
          terminalScrollbackLines: (prefs.terminalScrollbackLines as number) ?? prev.terminalScrollbackLines,
          terminalWindowSizeKb: (prefs.terminalWindowSizeKb as number) ?? prev.terminalWindowSizeKb,
          terminalRecordingDirectory: (prefs.terminalRecordingDirectory as string) ?? prev.terminalRecordingDirectory,
          terminalEncoding: (prefs.terminalEncoding as string) ?? prev.terminalEncoding,
          terminalType: (prefs.terminalType as string) ?? prev.terminalType,
          terminalBracketedPaste: (prefs.terminalBracketedPaste as boolean) ?? prev.terminalBracketedPaste,
          terminalRecordingMaxSizeMb: (prefs.terminalRecordingMaxSizeMb as number) ?? prev.terminalRecordingMaxSizeMb,
          terminalQuickCommandBarVisible:
            (prefs.terminalQuickCommandBarVisible as boolean) ?? prev.terminalQuickCommandBarVisible,
          terminalQuickCommandBarCollapsed:
            (prefs.terminalQuickCommandBarCollapsed as boolean) ?? prev.terminalQuickCommandBarCollapsed,
          globalLogonScriptsConfig:
            (prefs.globalLogonScriptsConfig as typeof prev.globalLogonScriptsConfig) ??
            prev.globalLogonScriptsConfig,
          terminalShowTimestamps: (prefs.terminalShowTimestamps as boolean) ?? prev.terminalShowTimestamps,
          terminalAutoLogSession: (prefs.terminalAutoLogSession as boolean) ?? prev.terminalAutoLogSession,
          terminalSessionLogFormat:
            (prefs.terminalSessionLogFormat as typeof prev.terminalSessionLogFormat) ??
            prev.terminalSessionLogFormat,
          terminalComposeBarVisible:
            (prefs.terminalComposeBarVisible as boolean) ?? prev.terminalComposeBarVisible,
          terminalComposeBarExpanded:
            (prefs.terminalComposeBarExpanded as boolean) ?? prev.terminalComposeBarExpanded,
          terminalComposeBarHeight:
            (prefs.terminalComposeBarHeight as number) ?? prev.terminalComposeBarHeight,
          terminalComposeTarget:
            (prefs.terminalComposeTarget as typeof prev.terminalComposeTarget) ?? prev.terminalComposeTarget,
          terminalComposeSendMode:
            (prefs.terminalComposeSendMode as typeof prev.terminalComposeSendMode) ?? prev.terminalComposeSendMode,
          terminalComposeLineByLine:
            (prefs.terminalComposeLineByLine as boolean) ?? prev.terminalComposeLineByLine,
          terminalComposeConvertEscapes:
            (prefs.terminalComposeConvertEscapes as boolean) ?? prev.terminalComposeConvertEscapes,
          terminalComposeHistory: Array.isArray(prefs.terminalComposeHistory)
            ? (prefs.terminalComposeHistory as string[])
            : prev.terminalComposeHistory,
          sftpDefaultViewMode: (prefs.sftpDefaultViewMode as typeof prev.sftpDefaultViewMode) ?? prev.sftpDefaultViewMode,
          sftpLocalViewMode: (prefs.sftpLocalViewMode as typeof prev.sftpLocalViewMode) ?? prev.sftpLocalViewMode,
          sftpRemoteViewMode: (prefs.sftpRemoteViewMode as typeof prev.sftpRemoteViewMode) ?? prev.sftpRemoteViewMode,
          sftpShowHidden: (prefs.sftpShowHidden as boolean) ?? prev.sftpShowHidden,
          sftpThumbnailsLocal: (prefs.sftpThumbnailsLocal as boolean) ?? prev.sftpThumbnailsLocal,
          sftpThumbnailsRemote: (prefs.sftpThumbnailsRemote as boolean) ?? prev.sftpThumbnailsRemote,
          sftpLocalShowHidden: (prefs.sftpLocalShowHidden as boolean) ?? prev.sftpLocalShowHidden,
          sftpRemoteShowHidden: (prefs.sftpRemoteShowHidden as boolean) ?? prev.sftpRemoteShowHidden,
          sftpFileIconTheme: (prefs.sftpFileIconTheme as typeof prev.sftpFileIconTheme) ?? prev.sftpFileIconTheme,
          sftpTransferConcurrency: (prefs.sftpTransferConcurrency as number) ?? prev.sftpTransferConcurrency,
          transferRateLimit: (prefs.transferRateLimit as number) ?? prev.transferRateLimit,
          sftpExclusionEnabled: (prefs.sftpExclusionEnabled as boolean) ?? prev.sftpExclusionEnabled,
          sftpExclusionPatterns: (prefs.sftpExclusionPatterns as string[]) ?? prev.sftpExclusionPatterns,
          sftpRespectGitignore: (prefs.sftpRespectGitignore as boolean) ?? prev.sftpRespectGitignore,
          sftpSymlinkPolicy:
            (prefs.sftpSymlinkPolicy as typeof prev.sftpSymlinkPolicy) ?? prev.sftpSymlinkPolicy,
          sftpPaneMode: (prefs.sftpPaneMode as typeof prev.sftpPaneMode) ?? prev.sftpPaneMode,
          sftpShowDirectoryTree: (prefs.sftpShowDirectoryTree as boolean) ?? prev.sftpShowDirectoryTree,
          externalEditMaxSizeMb: (prefs.externalEditMaxSizeMb as number) ?? prev.externalEditMaxSizeMb,
          sftpIncludePatterns: (prefs.sftpIncludePatterns as string[]) ?? prev.sftpIncludePatterns,
          sftpMinSizeKb: (prefs.sftpMinSizeKb as number) ?? prev.sftpMinSizeKb,
          sftpMaxSizeKb: (prefs.sftpMaxSizeKb as number) ?? prev.sftpMaxSizeKb,
          sftpLocalSortField: (prefs.sftpLocalSortField as typeof prev.sftpLocalSortField) ?? prev.sftpLocalSortField,
          sftpLocalSortOrder: (prefs.sftpLocalSortOrder as typeof prev.sftpLocalSortOrder) ?? prev.sftpLocalSortOrder,
          sftpRemoteSortField: (prefs.sftpRemoteSortField as typeof prev.sftpRemoteSortField) ?? prev.sftpRemoteSortField,
          sftpRemoteSortOrder: (prefs.sftpRemoteSortOrder as typeof prev.sftpRemoteSortOrder) ?? prev.sftpRemoteSortOrder,
          workspaceFileSortField: (prefs.workspaceFileSortField as typeof prev.workspaceFileSortField) ?? prev.workspaceFileSortField,
          workspaceFileSortDirection: (prefs.workspaceFileSortDirection as typeof prev.workspaceFileSortDirection) ?? prev.workspaceFileSortDirection,
          workspaceFileShowHidden: (prefs.workspaceFileShowHidden as boolean) ?? prev.workspaceFileShowHidden,
          sidebarWidth: (prefs.sidebarWidth as number) ?? prev.sidebarWidth,
          language: (prefs.language as typeof prev.language) ?? prev.language,
          tabColors: (prefs.tabColors as typeof prev.tabColors) ?? prev.tabColors,
          appLockEnabled: (prefs.appLockEnabled as boolean) ?? prev.appLockEnabled,
          appLockType: (prefs.appLockType as typeof prev.appLockType) ?? prev.appLockType,
          appLockPasswordHash: (prefs.appLockPasswordHash as string) ?? prev.appLockPasswordHash,
          appLockIdleMinutes: (prefs.appLockIdleMinutes as number) ?? prev.appLockIdleMinutes,
          terminalPasteWarnEnabled: (prefs.terminalPasteWarnEnabled as boolean) ?? prev.terminalPasteWarnEnabled,
        }))
        // 触发带副作用的 setter，确保音效、队列并发与后端限速/过滤策略立即生效
        try {
          const appState = useAppStore.getState()
          if (prefs.uiSoundEnabled !== undefined) appState.setUiSoundEnabled?.(appState.uiSoundEnabled)
          if (prefs.sftpTransferConcurrency !== undefined) appState.setSftpTransferConcurrency?.(appState.sftpTransferConcurrency)
          if (prefs.transferRateLimit !== undefined) appState.setTransferRateLimit?.(appState.transferRateLimit)
          if (prefs.sftpExclusionEnabled !== undefined) appState.setSftpExclusionEnabled?.(appState.sftpExclusionEnabled)
          if (prefs.sftpSymlinkPolicy !== undefined) appState.setSftpSymlinkPolicy?.(appState.sftpSymlinkPolicy)
        } catch {
          // 单元测试中 sshService 可能未完整 mock 传输限速/过滤接口，忽略非关键副作用异常
        }
      }

      // 5.5 还原全量路径收藏（SFTP 与工作台）
      let restoredPathBookmarksCount = 0
      if (payload.pathBookmarks && typeof payload.pathBookmarks === 'object') {
        try {
          useAppStore.getState().setAllPathBookmarks(payload.pathBookmarks)
          for (const list of Object.values(payload.pathBookmarks)) {
            if (Array.isArray(list)) {
              restoredPathBookmarksCount += list.length
            }
          }
        } catch (err) {
          console.warn('[Sync] Failed to restore pathBookmarks:', err)
        }
      }

      // 5.6 还原 AI 配置、更新器偏好与 localStorage 兼容回写
      if (payload.preferences) {
        try {
          const p = payload.preferences
          if (p.sftpLocalSortField) localStorage.setItem('qshell.sftp.local.sortField', String(p.sftpLocalSortField))
          if (p.sftpLocalSortOrder) localStorage.setItem('qshell.sftp.local.sortOrder', String(p.sftpLocalSortOrder))
          if (p.sftpRemoteSortField) localStorage.setItem('qshell.sftp.remote.sortField', String(p.sftpRemoteSortField))
          if (p.sftpRemoteSortOrder) localStorage.setItem('qshell.sftp.remote.sortOrder', String(p.sftpRemoteSortOrder))
          if (p.workspaceFileSortField) localStorage.setItem('qshell.workspace.files.sortField', String(p.workspaceFileSortField))
          if (p.workspaceFileSortDirection) localStorage.setItem('qshell.workspace.files.sortDirection', String(p.workspaceFileSortDirection))
          if (typeof p.workspaceFileShowHidden === 'boolean') localStorage.setItem('qshell.workspace.files.showHidden', String(p.workspaceFileShowHidden))
          if (typeof p.floatingMonitorVisible === 'boolean') localStorage.setItem('qshell_floating_monitor_visible_v1', String(p.floatingMonitorVisible))
          if (typeof p.aiShowFloatingMascot === 'boolean') {
            localStorage.setItem('qshell_ai_show_floating_mascot_v1', String(p.aiShowFloatingMascot))
            useAIStore.setState({ showFloatingMascot: p.aiShowFloatingMascot })
          }
          if (typeof p.updaterAutoCheck === 'boolean') {
            localStorage.setItem('qshell_updater_auto_check', String(p.updaterAutoCheck))
            useUpdaterStore.setState({ autoCheckOnStartup: p.updaterAutoCheck })
          }
          if (
            p.updaterPreferredMirror === 'auto' ||
            p.updaterPreferredMirror === 'gitee' ||
            p.updaterPreferredMirror === 'github'
          ) {
            localStorage.setItem('qshell_updater_preferred_mirror', p.updaterPreferredMirror)
            useUpdaterStore.setState({ preferredMirror: p.updaterPreferredMirror as PreferredMirror })
          }
        } catch { /* ignore */ }
      }
      if (payload.aiSettings && typeof payload.aiSettings === 'object') {
        const restoredSettings = payload.aiSettings as Record<string, unknown>
        const restoredApiKey =
          typeof restoredSettings.apiKey === 'string' ? restoredSettings.apiKey : ''
        setSecret(VAULT_KEY_AI_SETTINGS_API_KEY, restoredApiKey)
        const sanitizedSettings = { ...restoredSettings, apiKey: '' }
        writeJsonStorage('qshell_ai_settings_v1', sanitizedSettings)
        writeJsonStorage('qshell_ai_settings', sanitizedSettings)
        useAIStore.setState((prev) => ({
          settings: {
            ...prev.settings,
            ...(restoredSettings as Partial<typeof prev.settings>),
          },
        }))
      }
      if (Array.isArray(payload.aiConfiguredProviders)) {
        const restoredProviders = payload.aiConfiguredProviders as Array<Record<string, unknown>>
        const sanitizedProviders = restoredProviders.map((item) => {
          if (!item || typeof item !== 'object') return item
          const id = typeof item.id === 'string' ? item.id : ''
          const key = typeof item.apiKey === 'string' ? item.apiKey : ''
          if (id) {
            setSecret(aiProviderVaultKey(id), key)
          }
          return { ...item, apiKey: '' }
        })
        writeJsonStorage('qshell_ai_configured_providers_v1', sanitizedProviders)
        writeJsonStorage('qshell_ai_configured_providers', sanitizedProviders)
        useAIStore.setState({
          configuredProviders: restoredProviders as unknown as ReturnType<
            typeof useAIStore.getState
          >['configuredProviders'],
        })
      }
      if (typeof payload.aiMasterEnabled === 'boolean') {
        try {
          localStorage.setItem('qshell_ai_master_enabled_v1', String(payload.aiMasterEnabled))
          localStorage.setItem('qshell_ai_master_enabled', String(payload.aiMasterEnabled))
          useAIStore.setState({ enableAiGlobal: payload.aiMasterEnabled })
        } catch { /* ignore */ }
      }

      // 6. 还原命令收藏、自定义排序、最近连接与历史记录到本地
      if (Array.isArray(payload.favorites)) {
        writeJsonStorage('qshell_cmd_favorites', payload.favorites)
      }
      if (Array.isArray(payload.favCmdsCustomOrder)) {
        writeJsonStorage('qshell:fav_cmds_custom_order', payload.favCmdsCustomOrder)
      }
      if (Array.isArray(payload.recentConnections)) {
        writeJsonStorage('trae:recent-connections', payload.recentConnections)
      }
      if (Array.isArray(payload.commandHistory)) {
        writeJsonStorage('trae:command-history', payload.commandHistory)
      }

      // 6.5 还原自动化中心（触发器/宏/脚本）、自定义快捷键、串口工作台配置与历史
      let restoredAutomationRulesCount = 0
      if (Array.isArray(payload.automationTriggers)) {
        writeJsonStorage('qshell-automation-triggers', payload.automationTriggers)
        restoredAutomationRulesCount += payload.automationTriggers.length
      }
      if (Array.isArray(payload.automationMacros)) {
        writeJsonStorage('qshell-automation-macros', payload.automationMacros)
        restoredAutomationRulesCount += payload.automationMacros.length
      }
      if (Array.isArray(payload.automationScripts)) {
        writeJsonStorage('qshell-automation-scripts', payload.automationScripts)
        restoredAutomationRulesCount += payload.automationScripts.length
      }

      let restoredCustomShortcutsCount = 0
      if (payload.customShortcuts && typeof payload.customShortcuts === 'object') {
        useShortcutStore.setState({ customBindings: payload.customShortcuts })
        restoredCustomShortcutsCount = Object.keys(payload.customShortcuts).length
      }

      let restoredSerialMacrosCount = 0
      if (Array.isArray(payload.serialMacroSequences)) {
        writeJsonStorage('serial-macro-sequences', payload.serialMacroSequences)
        restoredSerialMacrosCount += payload.serialMacroSequences.length
      }
      if (payload.serialMacrosByScope && typeof payload.serialMacrosByScope === 'object') {
        for (const [scope, list] of Object.entries(payload.serialMacrosByScope)) {
          if (!scope || !Array.isArray(list)) continue
          writeJsonStorage(`qshell_serial_macros:${scope}`, list)
          restoredSerialMacrosCount += list.length
        }
      }
      if (Array.isArray(payload.serialSendHistory)) {
        writeJsonStorage('serial-send-history', payload.serialSendHistory)
      }
      if (payload.serialWorkbenchPrefs && typeof payload.serialWorkbenchPrefs === 'object') {
        const swp = payload.serialWorkbenchPrefs
        if (swp.binaryFrameConfig !== undefined) {
          writeJsonStorage('qshell_serial_binary_frame_cfg', swp.binaryFrameConfig)
        }
        if (typeof swp.logHighlightEnabled === 'boolean') {
          try {
            localStorage.setItem('qshell_serial_log_hl_enabled', swp.logHighlightEnabled ? '1' : '0')
          } catch { /* ignore */ }
        }
        if (Array.isArray(swp.logHighlightRules)) {
          writeJsonStorage('qshell_serial_log_hl_rules', swp.logHighlightRules)
        }
        if (swp.sidebarSections && typeof swp.sidebarSections === 'object') {
          writeJsonStorage('qshell_serial_sidebar_sections', swp.sidebarSections)
        }
        if (typeof swp.usbAutoReconnect === 'boolean') {
          try {
            localStorage.setItem('qshell_serial_usb_auto_reconnect', swp.usbAutoReconnect ? '1' : '0')
          } catch { /* ignore */ }
        }
        if (typeof swp.sendExpanded === 'boolean') {
          try {
            localStorage.setItem('qshell_serial_send_expanded', swp.sendExpanded ? '1' : '0')
          } catch { /* ignore */ }
        }
        if (swp.quickSerialDefaults && typeof swp.quickSerialDefaults === 'object') {
          writeJsonStorage('qshell_quick_serial_defaults', swp.quickSerialDefaults)
        }
      }

      // 7. 触发工作台刷新与事件广播
      await useAppStore.getState().loadServers()
      try {
        const refreshedKeys = await sshService.listKeys()
        useAppStore.getState().setKeys(refreshedKeys)
      } catch {
        /* ignore */
      }
      try {
        const refreshedGroups = await sshService.listGroups()
        useAppStore.getState().setServerGroups(refreshedGroups)
      } catch {
        /* ignore */
      }
      try {
        await useAppStore.getState().loadTags()
      } catch {
        /* ignore */
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('refresh-terminal-theme'))
        window.dispatchEvent(new Event('recent-connections-changed'))
      }

      const nowIso = new Date().toISOString()
      const lastSyncKey = provider === 'gitee' ? GITEE_LAST_SYNC_STORAGE_KEY : GITHUB_LAST_SYNC_STORAGE_KEY
      setSavedItem(lastSyncKey, nowIso)

      set({
        isSyncing: false,
        lastSyncTime: nowIso,
        lastSyncResult: {
          success: true,
          msg: translate('sync_msg_restore_success', { platform: providerLabel, count: importedCount }),
        },
      })

      return {
        success: true,
        stats: {
          servers: importedCount,
          pathBookmarks: restoredPathBookmarksCount,
          groups: restoredGroupsCount,
          authProfiles: restoredAuthProfilesCount,
          sshKeys: restoredKeysCount,
          tags: restoredTagsCount,
          knownHosts: restoredKnownHostsCount,
          favCmds: restoredFavCmdsCount,
          bookmarks: restoredBookmarksCount,
          backgrounds: restoredBgCount,
          serialMacros: restoredSerialMacrosCount,
          automationRules: restoredAutomationRulesCount,
          customShortcuts: restoredCustomShortcutsCount,
        },
      }
    } catch (err: unknown) {
      const errorMsg = (err as Error)?.message || translate('sync_err_restore_exception')
      set({
        isSyncing: false,
        lastSyncResult: { success: false, msg: errorMsg },
      })
      return { success: false, error: errorMsg }
    } finally {
      autoSyncSuppressed = false
    }
  },

  fetchHistory: async (limit?: number) => {
    const { provider, currentToken, currentUser, historyLimit } = get()
    if (!currentToken || !currentUser) return

    const effectiveLimit = limit ?? historyLimit ?? 3
    let res: { success: boolean; history?: BackupCommitInfo[]; error?: string }
    if (provider === 'gitee') {
      res = await giteeAdapter.getBackupHistory(currentToken, currentUser.login, undefined, undefined, effectiveLimit)
    } else {
      res = await githubAdapter.getBackupHistory(currentToken, currentUser.login, undefined, undefined, effectiveLimit)
    }

    if (res.success && res.history) {
      set({
        historyList: res.history,
        hasMoreHistory: res.history.length >= effectiveLimit,
      })
    }
  },

  loadMoreHistory: async () => {
    const currentLimit = get().historyLimit
    const newLimit = currentLimit + 10
    set({ isLoadingMoreHistory: true })
    await get().fetchHistory(newLimit)
    const list = get().historyList
    set({
      historyLimit: newLimit,
      hasMoreHistory: list.length >= newLimit,
      isLoadingMoreHistory: false,
    })
  },

  resetHistoryLimit: async () => {
    set({ historyLimit: 3, isLoadingMoreHistory: false })
    await get().fetchHistory(3)
  },

  // 现有方法别名（100% 保持原有兼容性）
  setGiteeToken: async (token: string) => get().setToken(token, 'gitee'),
  clearGiteeToken: () => get().clearToken('gitee'),
  backupToGitee: async (pwd?: string) => {
    get().setProvider('gitee')
    return get().backup(pwd)
  },
  restoreFromGitee: async (pwd?: string, sha?: string) => {
    get().setProvider('gitee')
    return get().restore(pwd, sha)
  },

  setGitHubToken: async (token: string) => get().setToken(token, 'github'),
  clearGitHubToken: () => get().clearToken('github'),
  backupToGitHub: async (pwd?: string) => {
    get().setProvider('github')
    return get().backup(pwd)
  },
  restoreFromGitHub: async (pwd?: string, sha?: string) => {
    get().setProvider('github')
    return get().restore(pwd, sha)
  },
}))
