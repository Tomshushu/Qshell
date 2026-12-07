import { createClient, type SupabaseClient, type User, type Session } from '@supabase/supabase-js'
import { translate } from '@/i18n'
import {
  getSecret,
  setSecret,
  deleteSecret,
  VAULT_KEY_SUPABASE_ANON_KEY,
  supabaseVaultStorage,
} from '@/lib/secret-vault'

export const CUSTOM_SUPABASE_URL_KEY = 'qshell_custom_supabase_url'
export const CUSTOM_SUPABASE_ANON_KEY = 'qshell_custom_supabase_anon_key'

export interface SupabaseConfigInfo {
  url: string
  anonKey: string
  isCustom: boolean
  isConfigured: boolean
}

let cachedClient: SupabaseClient | null = null
let currentClientKey = ''

/**
 * 规范化 Supabase 基础 URL：
 * 去除末尾斜杠，并自动剥离用户误粘的 API 子路径（如 /rest/v1、/auth/v1 等）
 */
export function normalizeSupabaseUrl(url: string): string {
  let u = url.trim()
  if (!u) return ''
  u = u.replace(/\/+$/, '')
  u = u.replace(/\/(rest|auth)\/v1\/?$/i, '')
  u = u.replace(/\/+$/, '')
  return u
}

/**
 * 获取当前生效的 Supabase 配置信息（优先使用用户自定义配置，其次使用环境变量注入）
 */
export function getSupabaseConfig(): SupabaseConfigInfo {
  let customUrl = ''
  let customKey = ''
  try {
    customUrl = localStorage.getItem(CUSTOM_SUPABASE_URL_KEY)?.trim() || ''
    customKey = getSecret(VAULT_KEY_SUPABASE_ANON_KEY).trim()
    if (!customKey) {
      const legacyKey = localStorage.getItem(CUSTOM_SUPABASE_ANON_KEY)?.trim() || ''
      if (legacyKey) {
        customKey = legacyKey
        setSecret(VAULT_KEY_SUPABASE_ANON_KEY, legacyKey)
        localStorage.removeItem(CUSTOM_SUPABASE_ANON_KEY)
      }
    }
  } catch {
    /* ignore localStorage errors */
  }

  const envUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim()
  const envKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim()

  const rawUrl = customUrl || envUrl
  const url = normalizeSupabaseUrl(rawUrl)
  const anonKey = customKey || envKey
  const isCustom = Boolean(customUrl && customKey)
  const isConfigured = Boolean(url && anonKey)

  return {
    url,
    anonKey,
    isCustom,
    isConfigured,
  }
}

/**
 * 获取当前 Supabase Client 实例（若未配置则返回 null）
 */
export function getSupabaseClient(): SupabaseClient | null {
  const config = getSupabaseConfig()
  if (!config.isConfigured) {
    cachedClient = null
    currentClientKey = ''
    return null
  }

  const clientKey = `${config.url}::${config.anonKey}`
  if (cachedClient && currentClientKey === clientKey) {
    return cachedClient
  }

  try {
    // 基础合法性校验
    new URL(config.url)
    cachedClient = createClient(config.url, config.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'qshell_supabase_auth_token',
        storage: supabaseVaultStorage,
      },
    })
    currentClientKey = clientKey
    return cachedClient
  } catch (err) {
    console.error('[Supabase] Failed to initialize client:', err)
    cachedClient = null
    currentClientKey = ''
    return null
  }
}

/**
 * 设置并保存用户自定义的 Supabase 配置
 */
export function setCustomSupabaseConfig(url: string, anonKey: string): void {
  try {
    localStorage.setItem(CUSTOM_SUPABASE_URL_KEY, normalizeSupabaseUrl(url))
    setSecret(VAULT_KEY_SUPABASE_ANON_KEY, anonKey.trim())
    localStorage.removeItem(CUSTOM_SUPABASE_ANON_KEY)
    // 切换后端实例时主动清空旧实例的 Session 缓存，避免跨后端 JWT 签名冲突
    supabaseVaultStorage.removeItem('qshell_supabase_auth_token')
  } catch (err) {
    console.error('[Supabase] Failed to save custom config:', err)
  }
  cachedClient = null
  currentClientKey = ''
}

/**
 * 清除用户自定义的 Supabase 配置（恢复默认环境变量）
 */
export function resetCustomSupabaseConfig(): void {
  try {
    localStorage.removeItem(CUSTOM_SUPABASE_URL_KEY)
    localStorage.removeItem(CUSTOM_SUPABASE_ANON_KEY)
    deleteSecret(VAULT_KEY_SUPABASE_ANON_KEY)
    // 恢复默认配置时清空旧自定义实例的 Session 缓存
    supabaseVaultStorage.removeItem('qshell_supabase_auth_token')
  } catch {
    /* ignore */
  }
  cachedClient = null
  currentClientKey = ''
}

/** 获取当前 Supabase 会话缓存 JSON（优先从安全密库读取） */
export function getSupabaseAuthTokenSnapshot(): string | null {
  return supabaseVaultStorage.getItem('qshell_supabase_auth_token')
}

/**
 * 测试指定的 Supabase 实例配置是否连通有效
 */
export async function testSupabaseConnection(
  url: string,
  anonKey: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const trimmedUrl = normalizeSupabaseUrl(url)
    const trimmedKey = anonKey.trim()
    if (!trimmedUrl || !trimmedKey) {
      return { success: false, error: translate('auth_dlg_err_empty_url_key') }
    }
    new URL(trimmedUrl)

    const tempClient = createClient(trimmedUrl, trimmedKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    })

    // 请求 Auth 服务健康状态或会话状态
    const { error } = await tempClient.auth.getSession()
    if (error) {
      return { success: false, error: formatAuthError(error) }
    }
    return { success: true }
  } catch (err) {
    return {
      success: false,
      error: formatAuthError(err),
    }
  }
}

/**
 * 将 Supabase Auth 返回的英文错误信息转换为友好的中文化错误提示
 */
export function formatAuthError(err: unknown): string {
  if (!err) return translate('auth_dlg_err_unknown')
  const message =
    typeof err === 'string'
      ? err
      : (err as { message?: string })?.message || String(err)
  const lower = message.toLowerCase()

  if (lower.includes('invalid login credentials')) {
    return translate('auth_dlg_err_invalid_credentials')
  }
  if (lower.includes('email not confirmed')) {
    return translate('auth_dlg_err_email_not_confirmed')
  }
  if (lower.includes('user already registered')) {
    return translate('auth_dlg_err_already_registered')
  }
  if (lower.includes('password should be at least')) {
    return translate('auth_dlg_err_pwd_min_length')
  }
  if (lower.includes('signup requires a valid password')) {
    return translate('auth_dlg_err_pwd_valid')
  }
  if (lower.includes('token has expired') || lower.includes('otp expired')) {
    return translate('auth_dlg_err_otp_expired')
  }
  if (lower.includes('invalid token') || lower.includes('token is invalid')) {
    return translate('auth_dlg_err_otp_invalid')
  }
  if (lower.includes('email link is invalid or has expired')) {
    return translate('auth_dlg_err_link_expired')
  }
  if (lower.includes('error sending') || lower.includes('smtp')) {
    return translate('auth_dlg_err_email_service')
  }
  if (
    lower.includes('rate limit') ||
    lower.includes('over_email_send_rate_limit') ||
    lower.includes('only request this once every')
  ) {
    return translate('auth_dlg_err_rate_limit')
  }
  if (lower.includes('user not found')) {
    return translate('auth_dlg_err_user_not_found')
  }
  if (lower.includes('signups not allowed')) {
    return translate('auth_dlg_err_signups_disabled')
  }
  if (lower.includes('network') || lower.includes('failed to fetch')) {
    return translate('auth_dlg_err_network')
  }
  if (lower.includes('unable to validate email address')) {
    return translate('auth_dlg_err_invalid_email')
  }

  return message
}

export type { User, Session }

