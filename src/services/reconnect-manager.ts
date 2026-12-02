/**
 * 全局统一重连管理器 (ReconnectManager)
 *
 * 功能规范（参考市面成熟产品 Termius / VS Code Remote-SSH）：
 * 1. 自动退避重连（Auto-reconnect with Exponential Backoff）：
 *    - 最大重试次数：3 次（MAX_RECONNECT_ATTEMPTS = 3）
 *    - 退避间隔：2s、4s、8s（RETRY_DELAYS_SEC = [2, 4, 8]）
 *    - 倒计时与状态可视化（idle | countdown | reconnecting | exhausted）
 *    - 熔断保护：认证失败、HostKey 不匹配等不可恢复错误直接放弃，不刷连接
 *    - 手动断开（manualDisconnect）不触发自动重连
 * 2. 笔记本休眠唤醒感知（Sleep / Wake-up Detection）：
 *    - 1 秒低开销时钟探针（Heartbeat Clock Drift：delta > 3500ms 判定为系统休眠挂起并唤醒）
 *    - 协同监听 online（网络恢复）与 visibilitychange（标签页可见）事件
 *    - 唤醒后秒级主动探活（调用 Rust 后端 ssh_probe_connections）
 *    - 若处于倒计时或意外断线状态，唤醒后立即打断等待触发第 1 次重连（开盖即连）
 * 3. 工作台与 SFTP 状态统一：
 *    - 统一单例，跨模块共享重连状态，避免重复请求
 */

import { useSyncExternalStore } from 'react'
import { sshService } from './ssh-service'
import { ConnectionState, SshErrorKind, shouldRetry } from './ssh-connection-state'
import { useAppStore } from '@/store'
import { getServerConnectionFlags, isPureVncServer } from '@/services/connection-targets'

export const MAX_RECONNECT_ATTEMPTS = 3
export const RETRY_DELAYS_SEC = [2, 4, 8]

export type ReconnectStatus = 'idle' | 'countdown' | 'reconnecting' | 'exhausted'

export interface ReconnectState {
  status: ReconnectStatus
  attempt: number
  maxAttempts: number
  remainingSec: number
  error?: string | null
  errorKind?: SshErrorKind | null
}

const DEFAULT_STATE: Readonly<ReconnectState> = Object.freeze({
  status: 'idle',
  attempt: 0,
  maxAttempts: MAX_RECONNECT_ATTEMPTS,
  remainingSec: 0,
  error: null,
  errorKind: null,
})

type Listener = (state: ReconnectState) => void

class ReconnectManager {
  private states = new Map<string, ReconnectState>()
  private countdownTimers = new Map<string, ReturnType<typeof setInterval>>()
  private listeners = new Map<string, Set<Listener>>()
  private globalListeners = new Set<() => void>()
  /**
   * 重连轮次内已尝试次数（独立于 states 存储）：
   * 后端 connect 失败会推送 Failed 事件并把 state 重置为 idle，
   * 若把 attempt 存在 state 里会导致轮次进度丢失、退避重试无限循环。
   */
  private attemptCounters = new Map<string, number>()
  /** 每次执行重试/取消/重置递增序号，用于隔离过期异步 reconnect/getState 续体 */
  private operationEpochs = new Map<string, number>()
  private pendingWakeRetryServers = new Set<string>()
  private lastTick = Date.now()
  private lastWakeProbeAt = 0
  private isInitialized = false

  private getBaseServerId(serverId: string): string {
    if (serverId.startsWith('ws:')) return serverId.slice(3).split(':')[0]
    if (serverId.startsWith('sftp:')) return serverId.slice(5)
    return serverId
  }

  private isManualDisconnect(
    serverId: string,
    manualDisconnect: Record<string, boolean> = useAppStore.getState().manualDisconnect,
  ): boolean {
    const baseServerId = this.getBaseServerId(serverId)
    return manualDisconnect[serverId] ?? manualDisconnect[baseServerId] ?? false
  }

  private bumpEpoch(serverId: string): number {
    const next = (this.operationEpochs.get(serverId) ?? 0) + 1
    this.operationEpochs.set(serverId, next)
    return next
  }

  constructor() {
    this.initSleepDetection()
    this.initSshStateListener()
  }

  /**
   * 初始化休眠唤醒检测
   */
  private initSleepDetection() {
    if (typeof window === 'undefined') return

    // 1. 时钟心跳漂移检测（Clock Drift）：休眠时 JS 定时器挂起
    setInterval(() => {
      const now = Date.now()
      const delta = now - this.lastTick
      this.lastTick = now

      // 间隔超过 3500ms（正常应约为 1000ms），说明系统经历了休眠唤醒
      if (delta > 3500) {
        console.warn(`[ReconnectManager] System sleep/wake-up detected (delta: ${delta}ms). Triggering probe in 1.5s...`)
        // 唤醒后延迟 1.5s 给予操作系统网络栈与 Wi-Fi DHCP 重新建立网络连接的时间
        setTimeout(() => {
          this.handleSystemWakeUp('clock_drift')
        }, 1500)
      }
    }, 1000)

    // 2. 操作系统网络恢复事件
    window.addEventListener('online', () => {
      console.log('[ReconnectManager] Network is online. Triggering probe in 1.5s...')
      setTimeout(() => {
        this.handleSystemWakeUp('network_online')
      }, 1500)
    })

    // 3. 标签页/窗口重新聚焦与可见（即使未触发浏览器 online 或未睡眠，外切 Wi-Fi/VPN 后回到窗口也做节流探活）
    const triggerReturnProbe = (source: string) => {
      const now = Date.now()
      if (now >= this.lastWakeProbeAt && now - this.lastWakeProbeAt < 5000) return
      this.lastWakeProbeAt = now
      console.log(`[ReconnectManager] App returned (${source}). Checking connections...`)
      void this.handleSystemWakeUp(source)
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        triggerReturnProbe('visibility_change')
      }
    })

    window.addEventListener('focus', () => {
      triggerReturnProbe('window_focus')
    })
  }

  /**
   * 监听全局 SSH 状态流转
   */
  private initSshStateListener() {
    if (this.isInitialized) return
    this.isInitialized = true

    sshService.onStateChanged((data) => {
      const serverId = data.serverId
      const current = this.getState(serverId)

      if (data.state === ConnectionState.Ready) {
        // 连接成功：重置重连状态
        this.reset(serverId)
        return
      }

      if (data.state === ConnectionState.Failed) {
        // 正在由 ReconnectManager 主动执行重试时，交由 executeReconnect/handleReconnectFailure 统一推进状态，避免短暂闪回 idle
        if (current.status === 'reconnecting') {
          return
        }
        // 首次连接服务器失败：不自动重连，清空倒计时，状态重置为 idle 并记录错误
        this.clearTimer(serverId)
        this.setState(serverId, {
          ...DEFAULT_STATE,
          error: data.error,
          errorKind: data.errorKind as SshErrorKind | null,
        })
        return
      }

      if (data.state === ConnectionState.Disconnected) {
        const store = useAppStore.getState()
        const baseServerId = this.getBaseServerId(serverId)
        const server = store.servers.find((s) => s.id === baseServerId)
        // 形态位只判断串口；protocol === 'rdp' / 'vnc' / 纯 VNC 排除在 SSH 重连之外
        if (getServerConnectionFlags(server?.targetType, server?.protocol).isSerialServer || server?.protocol === 'rdp' || server?.protocol === 'vnc' || isPureVncServer(server)) {
          return
        }
        const isManual = this.isManualDisconnect(serverId)
        const autoReconnectEnabled = store.terminalAutoReconnect ?? false

        // 检查是否支持自动重试
        const canRetry = shouldRetry(data.errorKind as SshErrorKind | undefined)

        if (!canRetry) {
          this.setState(serverId, {
            status: 'exhausted',
            attempt: current.attempt,
            maxAttempts: MAX_RECONNECT_ATTEMPTS,
            remainingSec: 0,
            error: data.error,
            errorKind: data.errorKind as SshErrorKind | null,
          })
          return
        }

        if (isManual || !autoReconnectEnabled) {
          this.setState(serverId, {
            ...DEFAULT_STATE,
            error: data.error,
            errorKind: data.errorKind as SshErrorKind | null,
          })
          return
        }

        // 仅在当前未处于重试或倒计时中时发起自动重试
        if (current.status === 'idle') {
          this.scheduleNextAttempt(serverId, data.error, data.errorKind as SshErrorKind | null)
        }
      }
    })
  }

  /**
   * 系统休眠唤醒 / 网络恢复处理逻辑
   */
  public async handleSystemWakeUp(source: string) {
    this.lastWakeProbeAt = Date.now()
    try {
      // 1. 调用 Rust 后端主动探针，并发秒级探测并清理死连接
      const deadServers = await sshService.probeConnections()
      if (deadServers && deadServers.length > 0) {
        console.log(`[ReconnectManager] probeConnections found ${deadServers.length} dead servers:`, deadServers)
        // 对于当前打开但被判定为死连接的服务器，仅在开启自动重连、未被手动断开且未因不可重试错误熔断时触发重试
        const store = useAppStore.getState()
        const autoReconnectEnabled = store.terminalAutoReconnect ?? false
        for (const serverId of deadServers) {
          const state = this.getState(serverId)
          if (
            !this.isManualDisconnect(serverId, store.manualDisconnect) &&
            autoReconnectEnabled &&
            shouldRetry(state.errorKind ?? undefined)
          ) {
            this.retryImmediately(serverId)
          }
        }
      }
    } catch (err) {
      console.error('[ReconnectManager] probeConnections failed on wake up:', err)
    }

    // 2. 对于当前正处于倒计时中的会话，立即打断等待，执行重连；
    //    已耗尽重试次数的非手动断开会话仅在错误可重试且开启自动重连时开新一轮重试
    const store = useAppStore.getState()
    const autoReconnectEnabled = store.terminalAutoReconnect ?? false
    for (const [serverId, state] of this.states.entries()) {
      const isManual = this.isManualDisconnect(serverId, store.manualDisconnect)
      if (state.status === 'countdown') {
        if (isManual) {
          this.cancelRetry(serverId)
          continue
        }
        console.log(`[ReconnectManager] Accelerating reconnect for ${serverId} on wake up (${source})`)
        this.retryImmediately(serverId)
      } else if (state.status === 'exhausted') {
        if (!isManual && autoReconnectEnabled && shouldRetry(state.errorKind ?? undefined)) {
          console.log(`[ReconnectManager] Retrying exhausted session ${serverId} on wake up (${source})`)
          this.retryImmediately(serverId)
        }
      } else if (
        state.status === 'reconnecting' &&
        (source === 'network_online' || source === 'clock_drift') &&
        !isManual &&
        autoReconnectEnabled &&
        shouldRetry(state.errorKind ?? undefined)
      ) {
        // 旧网络下正在进行的连接超时失败后，基于新网络立即开新一轮重连
        this.pendingWakeRetryServers.add(serverId)
      }
    }
  }

  /**
   * 获取指定服务器的当前重连状态（保证默认状态引用恒定，防止 useSyncExternalStore 无限重渲染）
   */
  public getState(serverId: string): ReconnectState {
    return this.states.get(serverId) ?? DEFAULT_STATE
  }

  /**
   * 订阅指定服务器的重连状态变化
   */
  public subscribe(serverId: string, listener: Listener): () => void {
    if (!this.listeners.has(serverId)) {
      this.listeners.set(serverId, new Set())
    }
    this.listeners.get(serverId)!.add(listener)

    return () => {
      const set = this.listeners.get(serverId)
      if (set) {
        set.delete(listener)
        if (set.size === 0) {
          this.listeners.delete(serverId)
        }
      }
    }
  }

  /**
   * 订阅任意服务器状态变化（全局通知）
   */
  public subscribeGlobal(listener: () => void): () => void {
    this.globalListeners.add(listener)
    return () => {
      this.globalListeners.delete(listener)
    }
  }

  /**
   * 安排下一次重试（退避调度与秒级倒计时）
   */
  public scheduleNextAttempt(
    serverId: string,
    error?: string | null,
    errorKind?: SshErrorKind | null,
  ) {
    this.clearTimer(serverId)

    const nextAttempt = (this.attemptCounters.get(serverId) ?? 0) + 1
    const current = this.getState(serverId)

    if (nextAttempt > MAX_RECONNECT_ATTEMPTS) {
      this.setState(serverId, {
        status: 'exhausted',
        attempt: this.attemptCounters.get(serverId) ?? MAX_RECONNECT_ATTEMPTS,
        maxAttempts: MAX_RECONNECT_ATTEMPTS,
        remainingSec: 0,
        error: error ?? current.error,
        errorKind: errorKind ?? current.errorKind,
      })
      return
    }

    this.attemptCounters.set(serverId, nextAttempt)
    const delaySec = RETRY_DELAYS_SEC[nextAttempt - 1] ?? 8

    this.setState(serverId, {
      status: 'countdown',
      attempt: nextAttempt,
      maxAttempts: MAX_RECONNECT_ATTEMPTS,
      remainingSec: delaySec,
      error: error ?? current.error,
      errorKind: errorKind ?? current.errorKind,
    })

    let remaining = delaySec
    const timer = setInterval(() => {
      remaining -= 1
      if (remaining <= 0) {
        this.clearTimer(serverId)
        this.executeReconnect(serverId)
      } else {
        const state = this.getState(serverId)
        if (state.status === 'countdown') {
          this.setState(serverId, {
            ...state,
            remainingSec: remaining,
          })
        }
      }
    }, 1000)

    this.countdownTimers.set(serverId, timer)
  }

  /**
   * 立即重试（用户手动点击或休眠唤醒加速）
   */
  public retryImmediately(serverId: string) {
    this.clearTimer(serverId)
    const current = this.getState(serverId)
    // 已耗尽的轮次重新计数：手动重试或网络恢复触发的重试都应获得完整的新一轮机会
    if (current.status === 'exhausted') {
      this.attemptCounters.delete(serverId)
    }
    // 立即重试同样计入轮次次数（新轮次从第 1 次起算）
    const counter = this.attemptCounters.get(serverId) ?? 0
    const attempt = counter > 0 ? counter : 1
    this.attemptCounters.set(serverId, attempt)

    this.setState(serverId, {
      ...current,
      status: 'reconnecting',
      attempt,
      remainingSec: 0,
    })

    this.executeReconnect(serverId)
  }

  /**
   * 执行实际连接动作
   */
  private async executeReconnect(serverId: string) {
    const epoch = this.bumpEpoch(serverId)
    const current = this.getState(serverId)
    this.setState(serverId, {
      ...current,
      status: 'reconnecting',
      remainingSec: 0,
    })

    try {
      const res = await sshService.connect(serverId)
      if (this.operationEpochs.get(serverId) !== epoch || this.isManualDisconnect(serverId)) {
        return
      }
      if (res.success) {
        this.reset(serverId)
      } else {
        // 重连失败：若错误类型可重试（网络未就绪/超时等）且还有剩余次数，
        // 继续按退避间隔重试，而不是直接放弃（否则切换网络后会永久卡死在断开界面）。
        // 认证失败、HostKey 不匹配等不可恢复错误或次数耗尽才进入 exhausted 终态。
        await this.handleReconnectFailure(serverId, res.error ?? null, epoch)
      }
    } catch (err: unknown) {
      if (this.operationEpochs.get(serverId) !== epoch || this.isManualDisconnect(serverId)) {
        return
      }
      const msg = err instanceof Error ? err.message : String(err)
      await this.handleReconnectFailure(serverId, msg, epoch)
    }
  }

  /**
   * 重连失败统一处理：可重试错误继续退避重试，否则进入 exhausted 终态
   */
  private async handleReconnectFailure(serverId: string, error: string | null, epoch: number) {
    if (this.operationEpochs.get(serverId) !== epoch || this.isManualDisconnect(serverId)) {
      return
    }
    this.clearTimer(serverId)

    // 从后端状态机拉取错误分类（connect 返回值不含 errorKind）
    let errorKind: SshErrorKind | null = null
    try {
      const st = await sshService.getState(serverId)
      if (this.operationEpochs.get(serverId) !== epoch || this.isManualDisconnect(serverId)) {
        return
      }
      errorKind = (st.errorKind as SshErrorKind | null) ?? null
      if (!error) error = st.error ?? null
    } catch {
      if (this.operationEpochs.get(serverId) !== epoch || this.isManualDisconnect(serverId)) {
        return
      }
      // 拉取失败按保守策略继续重试
    }

    const wakeAccelerated = this.pendingWakeRetryServers.delete(serverId)
    if (wakeAccelerated && shouldRetry(errorKind)) {
      this.attemptCounters.delete(serverId)
      this.retryImmediately(serverId)
      return
    }

    const attempt = this.attemptCounters.get(serverId) ?? 0
    if (shouldRetry(errorKind) && attempt < MAX_RECONNECT_ATTEMPTS) {
      this.scheduleNextAttempt(serverId, error, errorKind)
    } else {
      this.setState(serverId, {
        status: 'exhausted',
        attempt: Math.max(attempt, 1),
        maxAttempts: MAX_RECONNECT_ATTEMPTS,
        remainingSec: 0,
        error,
        errorKind,
      })
    }
  }

  /**
   * 取消自动重试（用户主动点击取消）
   */
  public cancelRetry(serverId: string) {
    this.bumpEpoch(serverId)
    this.clearTimer(serverId)
    this.attemptCounters.delete(serverId)
    this.pendingWakeRetryServers.delete(serverId)
    this.setState(serverId, {
      status: 'idle',
      attempt: 0,
      maxAttempts: MAX_RECONNECT_ATTEMPTS,
      remainingSec: 0,
    })
  }

  /**
   * 重置服务器重连状态（连接成功或切换时）
   */
  public reset(serverId: string) {
    this.bumpEpoch(serverId)
    this.clearTimer(serverId)
    this.attemptCounters.delete(serverId)
    this.pendingWakeRetryServers.delete(serverId)
    if (this.states.has(serverId)) {
      this.states.delete(serverId)
      // 通知该 serverId 的专属监听器
      const listeners = this.listeners.get(serverId)
      if (listeners) {
        listeners.forEach((fn) => fn(DEFAULT_STATE))
      }
      this.globalListeners.forEach((fn) => fn())
    }
  }

  private clearTimer(serverId: string) {
    const timer = this.countdownTimers.get(serverId)
    if (timer) {
      clearInterval(timer)
      this.countdownTimers.delete(serverId)
    }
  }

  private setState(serverId: string, next: ReconnectState) {
    const prev = this.states.get(serverId)
    if (
      prev &&
      prev.status === next.status &&
      prev.attempt === next.attempt &&
      prev.remainingSec === next.remainingSec &&
      prev.error === next.error &&
      prev.errorKind === next.errorKind
    ) {
      return
    }

    this.states.set(serverId, next)

    // 通知该 serverId 的专属监听器
    const listeners = this.listeners.get(serverId)
    if (listeners) {
      listeners.forEach((fn) => fn(next))
    }

    // 通知全局监听器
    this.globalListeners.forEach((fn) => fn())
  }
}

export const reconnectManager = new ReconnectManager()

/**
 * React Hook：订阅指定服务器的重连状态（基于 useSyncExternalStore，零撕裂高效率）
 */
export function useReconnectState(serverId: string | undefined | null): ReconnectState {
  return useSyncExternalStore(
    (onStoreChange) => {
      if (!serverId) return () => {}
      return reconnectManager.subscribe(serverId, () => onStoreChange())
    },
    () => {
      if (!serverId) return DEFAULT_STATE
      return reconnectManager.getState(serverId)
    },
    () => DEFAULT_STATE,
  )
}
