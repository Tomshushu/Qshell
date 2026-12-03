import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import zhCN from '@/i18n/locales/zh-CN'

const sendNotificationMock = vi.fn()
const isPermissionGrantedMock = vi.fn(async () => true)
const requestPermissionMock = vi.fn(async () => 'granted')
let mockSystemNotificationsEnabled = true

vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: () => isPermissionGrantedMock(),
  requestPermission: () => requestPermissionMock(),
  sendNotification: (payload: unknown) => sendNotificationMock(payload),
}))

vi.mock('@/services/api', () => ({
  isTauri: true,
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      systemNotificationsEnabled: mockSystemNotificationsEnabled,
    }),
  },
}))

vi.mock('@/i18n', () => ({
  translate: (key: string, params?: Record<string, string | number>) => {
    let text = (zhCN as Record<string, string>)[key] ?? key
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v))
      }
    }
    return text
  },
}))

import {
  notifySystem,
  resetNotificationPermissionCache,
  resetSystemNotificationQueue,
  NOTIFICATION_BATCH_WINDOW_MS,
  NOTIFICATION_CATEGORY_COOLDOWN_MS,
  NOTIFICATION_DEDUPE_WINDOW_MS,
} from '../system-notification'

describe('system-notification', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-03T12:00:00Z'))
    vi.clearAllMocks()
    mockSystemNotificationsEnabled = true
    resetNotificationPermissionCache()
    resetSystemNotificationQueue()
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    })
  })

  afterEach(() => {
    resetSystemNotificationQueue()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does not dispatch when window is in foreground or setting is disabled', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })

    await notifySystem('连接已断开', 'Host A', {
      category: 'disconnect',
      dedupeKey: 'disconnect:a',
      itemLabel: 'Host A',
    })
    await vi.advanceTimersByTimeAsync(NOTIFICATION_BATCH_WINDOW_MS)
    expect(sendNotificationMock).not.toHaveBeenCalled()

    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    })
    mockSystemNotificationsEnabled = false

    await notifySystem('连接已断开', 'Host A', {
      category: 'disconnect',
      dedupeKey: 'disconnect:a',
      itemLabel: 'Host A',
    })
    await vi.advanceTimersByTimeAsync(NOTIFICATION_BATCH_WINDOW_MS)
    expect(sendNotificationMock).not.toHaveBeenCalled()
  })

  it('coalesces multi-server disconnects and deduplicates duplicate split-pane events', async () => {
    const servers = [
      { id: 's1', name: 'Prod-1' },
      { id: 's2', name: 'Prod-2' },
      { id: 's1', name: 'Prod-1' }, // duplicate split-pane event for same server
      { id: 's3', name: 'Staging' },
      { id: 's4', name: 'Monitor' },
      { id: 's5', name: 'Backup' },
    ]

    for (const s of servers) {
      await notifySystem('连接已断开', `${s.name} 的连接已异常断开`, {
        category: 'disconnect',
        dedupeKey: `disconnect:${s.id}`,
        itemLabel: s.name,
      })
    }

    expect(sendNotificationMock).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(NOTIFICATION_BATCH_WINDOW_MS)

    expect(sendNotificationMock).toHaveBeenCalledTimes(1)
    expect(sendNotificationMock).toHaveBeenCalledWith({
      title: '5 台服务器连接已断开',
      body: 'Prod-1, Prod-2, Staging (+2) 的连接已异常断开',
    })
  })

  it('preserves detailed single notification when only one item occurs in window', async () => {
    await notifySystem('连接已断开', '公司红帽系统 的连接已异常断开', {
      category: 'disconnect',
      dedupeKey: 'disconnect:rh-1',
      itemLabel: '公司红帽系统',
    })

    await vi.advanceTimersByTimeAsync(NOTIFICATION_BATCH_WINDOW_MS)

    expect(sendNotificationMock).toHaveBeenCalledTimes(1)
    expect(sendNotificationMock).toHaveBeenCalledWith({
      title: '连接已断开',
      body: '公司红帽系统 的连接已异常断开',
    })
  })

  it('enforces category cooldown and dedupe window without dropping new servers', async () => {
    await notifySystem('连接已断开', 'Host-1 断开', {
      category: 'disconnect',
      dedupeKey: 'disconnect:1',
      itemLabel: 'Host-1',
    })
    await vi.advanceTimersByTimeAsync(NOTIFICATION_BATCH_WINDOW_MS)
    expect(sendNotificationMock).toHaveBeenCalledTimes(1)

    // Repeat same server within 30s dedupe window -> suppressed
    await notifySystem('连接已断开', 'Host-1 断开', {
      category: 'disconnect',
      dedupeKey: 'disconnect:1',
      itemLabel: 'Host-1',
    })
    // Two different servers drop during 10s category cooldown -> buffered until cooldown expires
    await notifySystem('连接已断开', 'Host-2 断开', {
      category: 'disconnect',
      dedupeKey: 'disconnect:2',
      itemLabel: 'Host-2',
    })
    await notifySystem('连接已断开', 'Host-3 断开', {
      category: 'disconnect',
      dedupeKey: 'disconnect:3',
      itemLabel: 'Host-3',
    })

    await vi.advanceTimersByTimeAsync(NOTIFICATION_BATCH_WINDOW_MS)
    expect(sendNotificationMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(NOTIFICATION_CATEGORY_COOLDOWN_MS)
    expect(sendNotificationMock).toHaveBeenCalledTimes(2)
    expect(sendNotificationMock).toHaveBeenLastCalledWith({
      title: '2 台服务器连接已断开',
      body: 'Host-2, Host-3 的连接已异常断开',
    })

    // After dedupe window expires, Host-1 can notify again
    await vi.advanceTimersByTimeAsync(NOTIFICATION_DEDUPE_WINDOW_MS)
    await notifySystem('连接已断开', 'Host-1 断开', {
      category: 'disconnect',
      dedupeKey: 'disconnect:1',
      itemLabel: 'Host-1',
    })
    await vi.advanceTimersByTimeAsync(NOTIFICATION_BATCH_WINDOW_MS)
    expect(sendNotificationMock).toHaveBeenCalledTimes(3)
  })

  it('cancels pending batch if user brings window back to foreground before flush', async () => {
    await notifySystem('连接已断开', 'Host-1 断开', {
      category: 'disconnect',
      dedupeKey: 'disconnect:1',
      itemLabel: 'Host-1',
    })

    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })

    await vi.advanceTimersByTimeAsync(NOTIFICATION_BATCH_WINDOW_MS)
    expect(sendNotificationMock).not.toHaveBeenCalled()
  })

  it('coalesces concurrent completed transfers into one summary notification', async () => {
    await notifySystem('传输完成', 'a.tar.gz 已传输完成', {
      category: 'transfer_completed',
      itemLabel: 'a.tar.gz',
    })
    await notifySystem('传输完成', 'b.log 已传输完成', {
      category: 'transfer_completed',
      itemLabel: 'b.log',
    })
    await notifySystem('传输完成', 'c.json 已传输完成', {
      category: 'transfer_completed',
      itemLabel: 'c.json',
    })

    await vi.advanceTimersByTimeAsync(NOTIFICATION_BATCH_WINDOW_MS)
    expect(sendNotificationMock).toHaveBeenCalledTimes(1)
    expect(sendNotificationMock).toHaveBeenCalledWith({
      title: '3 项文件传输完成',
      body: 'a.tar.gz, b.log, c.json 已传输完成',
    })
  })
})
