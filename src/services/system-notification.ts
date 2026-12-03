/**
 * 系统原生通知（P1-10）
 *
 * 仅在应用窗口不可见/未聚焦时发送，窗口在前台时由应用内提示承担，避免重复打扰。
 * 内置三层防刷屏机制：
 * 1. 同源去重（dedupeKey + 30s 冷却）：分屏多窗格或同一台主机短时反复抖动不重复计次；
 * 2. 短窗聚合（1.5s 合并窗口）：切网/休眠导致多台服务器或批量文件同时结束时自动汇总为 1 条；
 * 3. 分类冷却（10s 最小间隔）：同一类别通知在冷却期内继续聚合，冷却结束统一发出汇总。
 */
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'
import { isTauri } from '@/services/api'

export type SystemNotificationCategory =
  | 'disconnect'
  | 'transfer_completed'
  | 'transfer_failed'
  | 'app_locked'
  | 'generic'

export interface SystemNotificationOptions {
  /** 通知分类，用于窗口聚合与冷却限流 */
  category?: SystemNotificationCategory
  /** 同源去重键（例如 disconnect:<serverId>），避免分屏或同源事件重复触发 */
  dedupeKey?: string
  /** 聚合汇总时展示的条目短名（如服务器名 / 文件名） */
  itemLabel?: string
  /** 自定义批量汇总文案生成器 */
  formatBatch?: (count: number, labels: string[]) => { title: string; body: string }
  /** 是否跳过聚合等待立即发送（仍受权限/前后台/系统开关及可选 dedupeKey 约束） */
  immediate?: boolean
}

interface PendingNotificationItem {
  title: string
  body: string
  dedupeKey?: string
  itemLabel?: string
  formatBatch?: (count: number, labels: string[]) => { title: string; body: string }
}

interface CategoryBucket {
  items: PendingNotificationItem[]
  seenDedupeKeys: Set<string>
  timer: ReturnType<typeof setTimeout> | null
}

export const NOTIFICATION_BATCH_WINDOW_MS = 1500
export const NOTIFICATION_CATEGORY_COOLDOWN_MS = 10_000
export const NOTIFICATION_DEDUPE_WINDOW_MS = 30_000

let permissionCache: boolean | null = null
const pendingBuckets = new Map<SystemNotificationCategory, CategoryBucket>()
const lastCategorySentAt = new Map<SystemNotificationCategory, number>()
const recentDedupeKeys = new Map<string, number>()

async function ensurePermission(): Promise<boolean> {
  if (!isTauri) return false
  if (permissionCache !== null) return permissionCache
  try {
    let granted = await isPermissionGranted()
    if (!granted) granted = (await requestPermission()) === 'granted'
    permissionCache = granted
    return granted
  } catch {
    permissionCache = false
    return false
  }
}

/** 窗口是否在前台（前台时不需要系统通知） */
function isWindowForeground(): boolean {
  if (typeof document === 'undefined') return false
  return document.visibilityState === 'visible' && document.hasFocus()
}

function pruneExpiredDedupeKeys(now: number): void {
  for (const [key, ts] of recentDedupeKeys.entries()) {
    if (now - ts >= NOTIFICATION_DEDUPE_WINDOW_MS) {
      recentDedupeKeys.delete(key)
    }
  }
}

function isDedupeSuppressed(dedupeKey: string | undefined, now: number, bucket?: CategoryBucket): boolean {
  if (!dedupeKey) return false
  if (bucket?.seenDedupeKeys.has(dedupeKey)) return true
  const lastAt = recentDedupeKeys.get(dedupeKey)
  return lastAt !== undefined && now - lastAt < NOTIFICATION_DEDUPE_WINDOW_MS
}

function recordDedupeKeys(keys: Iterable<string>, now: number): void {
  pruneExpiredDedupeKeys(now)
  for (const key of keys) {
    recentDedupeKeys.set(key, now)
  }
}

function formatItemLabelsSummary(labels: string[], totalCount: number): string {
  const unique = Array.from(new Set(labels.map((s) => s.trim()).filter(Boolean)))
  if (unique.length === 0) return String(totalCount)
  const preview = unique.slice(0, 3).join(', ')
  const extra = Math.max(0, totalCount - Math.min(unique.length, 3))
  return extra > 0 ? `${preview} (+${extra})` : preview
}

async function formatDefaultBatch(
  category: SystemNotificationCategory,
  count: number,
  labels: string[],
  fallbackTitle: string,
): Promise<{ title: string; body: string }> {
  const { translate } = await import('@/i18n')
  const names = formatItemLabelsSummary(labels, count)

  if (category === 'disconnect') {
    return {
      title: translate('notify_disconnected_batch_title', { count }),
      body: translate('notify_disconnected_batch_body', { names, count }),
    }
  }
  if (category === 'transfer_completed') {
    return {
      title: translate('notify_transfer_completed_batch_title', { count }),
      body: translate('notify_transfer_completed_batch_body', { names, count }),
    }
  }
  if (category === 'transfer_failed') {
    return {
      title: translate('notify_transfer_failed_batch_title', { count }),
      body: translate('notify_transfer_failed_batch_body', { names, count }),
    }
  }
  return {
    title: `${fallbackTitle} (${count})`,
    body: names,
  }
}

async function canDispatchNow(): Promise<boolean> {
  if (!isTauri) return false
  // 懒加载 store，避免与 transfer-queue-store 形成模块循环依赖
  const { useAppStore } = await import('@/store')
  if (!useAppStore.getState().systemNotificationsEnabled) return false
  if (isWindowForeground()) return false
  return await ensurePermission()
}

async function flushCategory(category: SystemNotificationCategory): Promise<void> {
  const bucket = pendingBuckets.get(category)
  if (!bucket) return
  pendingBuckets.delete(category)
  if (bucket.timer) {
    clearTimeout(bucket.timer)
    bucket.timer = null
  }
  if (bucket.items.length === 0) return

  if (!(await canDispatchNow())) {
    return
  }

  let payload: { title: string; body: string }
  if (bucket.items.length === 1) {
    payload = {
      title: bucket.items[0].title,
      body: bucket.items[0].body,
    }
  } else {
    const labels = bucket.items
      .map((item) => item.itemLabel?.trim())
      .filter((v): v is string => Boolean(v))
    const customFormatter = bucket.items.find((item) => item.formatBatch)?.formatBatch
    payload = customFormatter
      ? customFormatter(bucket.items.length, labels)
      : await formatDefaultBatch(category, bucket.items.length, labels, bucket.items[0].title)
  }

  const now = Date.now()
  lastCategorySentAt.set(category, now)
  recordDedupeKeys(bucket.seenDedupeKeys, now)

  try {
    sendNotification({ title: payload.title, body: payload.body })
  } catch {
    // 系统通知不可用（无通知服务/被策略禁用）时静默降级
  }
}

/**
 * 发送系统通知。用户关闭了「系统通知」开关、窗口在前台、
 * 或系统权限不可用时直接返回，不抛错。
 */
export async function notifySystem(
  title: string,
  body: string,
  options?: SystemNotificationOptions,
): Promise<void> {
  if (!isTauri) return
  const { useAppStore } = await import('@/store')
  if (!useAppStore.getState().systemNotificationsEnabled) return
  if (isWindowForeground()) return

  const category: SystemNotificationCategory = options?.category ?? 'generic'
  const immediate = options?.immediate ?? category === 'generic'
  const now = Date.now()
  const existingBucket = pendingBuckets.get(category)

  if (isDedupeSuppressed(options?.dedupeKey, now, existingBucket)) {
    return
  }

  if (immediate) {
    if (!(await ensurePermission())) return
    lastCategorySentAt.set(category, now)
    if (options?.dedupeKey) {
      recordDedupeKeys([options.dedupeKey], now)
    }
    try {
      sendNotification({ title, body })
    } catch {
      // 系统通知不可用（无通知服务/被策略禁用）时静默降级
    }
    return
  }

  let bucket = existingBucket
  if (!bucket) {
    bucket = {
      items: [],
      seenDedupeKeys: new Set<string>(),
      timer: null,
    }
    pendingBuckets.set(category, bucket)
  }

  bucket.items.push({
    title,
    body,
    dedupeKey: options?.dedupeKey,
    itemLabel: options?.itemLabel,
    formatBatch: options?.formatBatch,
  })
  if (options?.dedupeKey) {
    bucket.seenDedupeKeys.add(options.dedupeKey)
  }

  if (!bucket.timer) {
    const lastSentAt = lastCategorySentAt.get(category)
    const cooldownRemaining =
      lastSentAt !== undefined
        ? Math.max(0, NOTIFICATION_CATEGORY_COOLDOWN_MS - (now - lastSentAt))
        : 0
    const delayMs = Math.max(NOTIFICATION_BATCH_WINDOW_MS, cooldownRemaining)
    bucket.timer = setTimeout(() => {
      void flushCategory(category)
    }, delayMs)
  }
}

/** 重置权限缓存（用户重新打开开关时调用，允许重新申请权限） */
export function resetNotificationPermissionCache(): void {
  permissionCache = null
}

/** 清空待发送聚合队列与冷却记录（主要用于测试隔离） */
export function resetSystemNotificationQueue(): void {
  for (const bucket of pendingBuckets.values()) {
    if (bucket.timer) {
      clearTimeout(bucket.timer)
    }
  }
  pendingBuckets.clear()
  lastCategorySentAt.clear()
  recentDedupeKeys.clear()
}
