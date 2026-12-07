import { invoke } from '@tauri-apps/api/core'
import { isTauri } from '@/services/api'

export const VAULT_KEY_GITEE_TOKEN = 'sync:gitee_token'
export const VAULT_KEY_GITHUB_TOKEN = 'sync:github_token'
export const VAULT_KEY_MASTER_PASSWORD = 'sync:master_password'
export const VAULT_KEY_SUPABASE_ANON_KEY = 'supabase:custom_anon_key'
export const VAULT_KEY_SUPABASE_SESSION = 'supabase:auth_session'
export const VAULT_KEY_AI_SETTINGS_API_KEY = 'ai:settings_api_key'

export function aiProviderVaultKey(providerId: string): string {
  return `ai:provider_api_key:${providerId}`
}

const LEGACY_LOCALSTORAGE_SECRET_MAP: Array<[string, string]> = [
  ['qshell_gitee_sync_token', VAULT_KEY_GITEE_TOKEN],
  ['qshell_github_sync_token', VAULT_KEY_GITHUB_TOKEN],
  ['qshell_sync_master_password', VAULT_KEY_MASTER_PASSWORD],
  ['qshell_custom_supabase_anon_key', VAULT_KEY_SUPABASE_ANON_KEY],
  ['qshell_supabase_auth_token', VAULT_KEY_SUPABASE_SESSION],
]

const memoryVault = new Map<string, string>()
let hydrated = false
let hydratePromise: Promise<void> | null = null
let pendingWrites: Promise<void> = Promise.resolve()

function enqueueTauriWrite(task: () => Promise<void>): void {
  pendingWrites = pendingWrites
    .then(task)
    .catch((err) => {
      console.warn('[SecretVault] Persisting secret to Rust Vault failed:', err)
    })
}

export function isSecretVaultHydrated(): boolean {
  return hydrated
}

export function getSecret(key: string): string {
  return memoryVault.get(key) ?? ''
}

export function setSecret(key: string, value: string): void {
  if (!value) {
    deleteSecret(key)
    return
  }
  memoryVault.set(key, value)
  if (isTauri) {
    enqueueTauriWrite(() => invoke<void>('vault_set', { key, value }))
  }
}

export function deleteSecret(key: string): void {
  memoryVault.delete(key)
  // 在冷启动密库水合尚未完成前，绝不能因模块初始化时的空内存值反向发送 vault_delete 误删持久化凭据
  if (isTauri && hydrated) {
    enqueueTauriWrite(() => invoke<void>('vault_delete', { key }))
  }
}

export async function setSecretsBatch(entries: Record<string, string>): Promise<void> {
  const keys = Object.keys(entries)
  if (keys.length === 0) return
  for (const [k, v] of Object.entries(entries)) {
    if (!v) {
      memoryVault.delete(k)
    } else {
      memoryVault.set(k, v)
    }
  }
  if (isTauri) {
    await invoke<void>('vault_set_many', { entries })
  }
}

/** 仅用于测试环境重置内存缓存 */
export function clearSecretVaultMemory(): void {
  memoryVault.clear()
  hydrated = false
  hydratePromise = null
}

/** 等待当前所有异步 Vault 写入落盘完成（测试或退出前可用） */
export async function flushSecretVaultWrites(): Promise<void> {
  await pendingWrites
}

/**
 * 扫描并迁移旧版明文保存在 localStorage 中的敏感凭据（Sync Token / Master Password /
 * Supabase Anon Key & Session / AI API Key），迁入内存（及桌面端 Rust AES-256-GCM 密库），
 * 并立即清除或脱敏 localStorage 中的明文字段。
 */
export function migrateLegacyLocalStorageSecrets(): Record<string, string> {
  const migrated: Record<string, string> = {}
  if (typeof localStorage === 'undefined') return migrated

  // 1. 独立凭据键：读取后立即移除明文键
  for (const [legacyKey, vaultKey] of LEGACY_LOCALSTORAGE_SECRET_MAP) {
    try {
      const raw = localStorage.getItem(legacyKey)
      if (raw !== null) {
        const val = legacyKey === 'qshell_supabase_auth_token' ? raw : raw.trim()
        if (val) {
          migrated[vaultKey] = val
        }
        localStorage.removeItem(legacyKey)
      }
    } catch {
      /* ignore localStorage access errors */
    }
  }

  // 2. AI 全局设置 JSON 中的 apiKey 字段
  for (const lsKey of ['qshell_ai_settings_v1', 'qshell_ai_settings']) {
    try {
      const raw = localStorage.getItem(lsKey)
      if (!raw) continue
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) {
        migrated[VAULT_KEY_AI_SETTINGS_API_KEY] = parsed.apiKey.trim()
        localStorage.setItem(lsKey, JSON.stringify({ ...parsed, apiKey: '' }))
      }
    } catch {
      /* ignore malformed JSON */
    }
  }

  // 3. AI 已配置提供商数组中的 apiKey 字段
  for (const lsKey of ['qshell_ai_configured_providers_v1', 'qshell_ai_configured_providers']) {
    try {
      const raw = localStorage.getItem(lsKey)
      if (!raw) continue
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) continue
      let changed = false
      const sanitized = parsed.map((item) => {
        if (
          item &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.apiKey === 'string' &&
          item.apiKey.trim()
        ) {
          migrated[aiProviderVaultKey(item.id)] = item.apiKey.trim()
          changed = true
          return { ...item, apiKey: '' }
        }
        return item
      })
      if (changed) {
        localStorage.setItem(lsKey, JSON.stringify(sanitized))
      }
    } catch {
      /* ignore malformed JSON */
    }
  }

  // 将迁出的非空凭据放入内存（Vault 已有更新值时不覆盖）
  for (const [vaultKey, val] of Object.entries(migrated)) {
    if (!memoryVault.has(vaultKey) && val) {
      memoryVault.set(vaultKey, val)
    }
  }

  return migrated
}

/**
 * 启动期水合：从 Rust SQLite AES-256-GCM 密库读取全部凭据入内存，
 * 并自动执行一次旧版 localStorage 明文凭据的安全迁移与擦除。
 */
export async function hydrateSecretVault(): Promise<void> {
  if (hydrated) return
  if (hydratePromise) return hydratePromise

  hydratePromise = (async () => {
    if (isTauri) {
      try {
        const entries = await invoke<Record<string, string>>('vault_get_all')
        if (entries && typeof entries === 'object') {
          for (const [k, v] of Object.entries(entries)) {
            if (typeof v === 'string' && v.length > 0) {
              memoryVault.set(k, v)
            }
          }
        }
      } catch (err) {
        console.warn('[SecretVault] Failed to load vault entries from backend:', err)
      }

      const migrated = migrateLegacyLocalStorageSecrets()
      const toPersist: Record<string, string> = {}
      for (const [k, v] of Object.entries(migrated)) {
        const current = memoryVault.get(k)
        if (current && v) {
          toPersist[k] = current
        }
      }
      if (Object.keys(toPersist).length > 0) {
        try {
          await invoke<void>('vault_set_many', { entries: toPersist })
        } catch (err) {
          console.warn('[SecretVault] Failed to persist migrated legacy secrets:', err)
        }
      }
    }
    hydrated = true
  })()

  return hydratePromise
}

/**
 * 供 Supabase Auth 使用的存储适配器：
 * - 桌面端读写内存 + Rust AES-256-GCM 密库（不写入明文 localStorage）
 * - 纯浏览器 OAuth 中转回跳页仍兼容读写浏览器自身 localStorage，便于一键传回桌面端
 */
export const supabaseVaultStorage = {
  getItem(key: string): string | null {
    if (isTauri) {
      return memoryVault.get(VAULT_KEY_SUPABASE_SESSION) ?? null
    }
    const mem = memoryVault.get(VAULT_KEY_SUPABASE_SESSION)
    if (mem !== undefined) return mem
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
    } catch {
      return null
    }
  },
  setItem(key: string, value: string): void {
    setSecret(VAULT_KEY_SUPABASE_SESSION, value)
    if (!isTauri) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(key, value)
        }
      } catch {
        /* ignore */
      }
    }
  },
  removeItem(key: string): void {
    deleteSecret(VAULT_KEY_SUPABASE_SESSION)
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(key)
      }
    } catch {
      /* ignore */
    }
  },
}
