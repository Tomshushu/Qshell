import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mocks = vi.hoisted(() => {
  return {
    stateListener: null as ((data: any) => void) | null,
  }
})

import {
  reconnectManager,
  MAX_RECONNECT_ATTEMPTS,
  RETRY_DELAYS_SEC,
} from '../reconnect-manager'
import { sshService } from '../ssh-service'
import { ConnectionState, SshErrorKind } from '../ssh-connection-state'
import { useAppStore } from '@/store'

vi.mock('@/services/ssh-service', () => ({
  sshService: {
    isAvailable: vi.fn(() => true),
    connect: vi.fn(),
    probeConnections: vi.fn().mockResolvedValue([]),
    getState: vi.fn().mockResolvedValue({
      state: 'failed',
      errorKind: 'networkError',
      generation: 1,
    }),
    onStateChanged: vi.fn((cb) => {
      mocks.stateListener = cb
      return () => {}
    }),
  },
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: vi.fn(() => ({
      servers: [{ id: 'srv-1', protocol: 'ssh' }],
      manualDisconnect: {},
      terminalAutoReconnect: true,
    })),
  },
}))

describe('ReconnectManager', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.mocked(sshService.probeConnections).mockResolvedValue([])
    vi.mocked(useAppStore.getState).mockReturnValue({
      servers: [{ id: 'srv-1', protocol: 'ssh' }],
      manualDisconnect: {},
      terminalAutoReconnect: true,
    } as never)
    reconnectManager.reset('srv-1')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('初始状态为 idle', () => {
    const state = reconnectManager.getState('srv-1')
    expect(state.status).toBe('idle')
    expect(state.attempt).toBe(0)
    expect(state.maxAttempts).toBe(MAX_RECONNECT_ATTEMPTS)
  })

  it('第 1 次调度重试应设置 2s 倒计时 (attempt=1)', () => {
    reconnectManager.scheduleNextAttempt('srv-1', 'network error', SshErrorKind.NetworkError)
    const state = reconnectManager.getState('srv-1')
    expect(state.status).toBe('countdown')
    expect(state.attempt).toBe(1)
    expect(state.remainingSec).toBe(RETRY_DELAYS_SEC[0]) // 2s
  })

  it('倒计时随时间自减，归零时执行重连', async () => {
    const connectSpy = vi.spyOn(sshService, 'connect').mockResolvedValue({ success: true })

    reconnectManager.scheduleNextAttempt('srv-1', 'timeout', SshErrorKind.Timeout)
    expect(reconnectManager.getState('srv-1').remainingSec).toBe(2)

    // 前进 1 秒
    vi.advanceTimersByTime(1000)
    expect(reconnectManager.getState('srv-1').remainingSec).toBe(1)

    // 前进 1 秒（达到 2 秒，触发连接）
    vi.advanceTimersByTime(1000)
    expect(connectSpy).toHaveBeenCalledWith('srv-1')
  })

  it('重试超过 3 次后自动停机进入 exhausted 状态', () => {
    // 模拟前 3 次重试
    reconnectManager.scheduleNextAttempt('srv-1')
    reconnectManager.scheduleNextAttempt('srv-1')
    reconnectManager.scheduleNextAttempt('srv-1')

    expect(reconnectManager.getState('srv-1').attempt).toBe(3)

    // 第 4 次尝试超过上限
    reconnectManager.scheduleNextAttempt('srv-1')
    const finalState = reconnectManager.getState('srv-1')
    expect(finalState.status).toBe('exhausted')
    expect(finalState.attempt).toBe(3)
  })

  it('点击取消重试能够清理定时器并恢复 idle', () => {
    reconnectManager.scheduleNextAttempt('srv-1')
    expect(reconnectManager.getState('srv-1').status).toBe('countdown')

    reconnectManager.cancelRetry('srv-1')
    expect(reconnectManager.getState('srv-1').status).toBe('idle')
  })

  it('连接服务器失败 (ConnectionState.Failed) 时不触发自动重连，保持 idle 状态', () => {
    expect(mocks.stateListener).toBeDefined()
    mocks.stateListener!({
      serverId: 'srv-1',
      state: ConnectionState.Failed,
      error: 'Host unreachable',
      errorKind: SshErrorKind.NetworkError,
    })

    const state = reconnectManager.getState('srv-1')
    expect(state.status).toBe('idle')
    expect(state.remainingSec).toBe(0)
    expect(state.error).toBe('Host unreachable')

    // 时间推进不触发任何重连
    const connectSpy = vi.spyOn(sshService, 'connect')
    vi.advanceTimersByTime(1000)
    vi.advanceTimersByTime(1000)
    expect(connectSpy).not.toHaveBeenCalled()
  })

  it('重连失败后继续按退避重试，耗尽 3 次后进入 exhausted 终态', async () => {
    const connectSpy = vi.spyOn(sshService, 'connect').mockResolvedValue({
      success: false,
      error: 'Connection refused',
    })

    // 调度一次重试（例如原由意外断开事件触发）
    reconnectManager.scheduleNextAttempt('srv-1', 'initial error', SshErrorKind.Timeout)
    expect(reconnectManager.getState('srv-1').status).toBe('countdown')

    // 第 1 次重连失败 → 自动安排第 2 次（4s 退避），而不是直接放弃
    await vi.advanceTimersByTimeAsync(2000)
    expect(connectSpy).toHaveBeenCalledTimes(1)
    expect(reconnectManager.getState('srv-1').status).toBe('countdown')
    expect(reconnectManager.getState('srv-1').attempt).toBe(2)
    expect(reconnectManager.getState('srv-1').remainingSec).toBe(4)

    // 第 2 次失败 → 安排第 3 次（8s 退避）
    await vi.advanceTimersByTimeAsync(4000)
    expect(connectSpy).toHaveBeenCalledTimes(2)
    expect(reconnectManager.getState('srv-1').attempt).toBe(3)

    // 第 3 次失败 → 次数耗尽，进入 exhausted 终态
    await vi.advanceTimersByTimeAsync(8000)
    expect(connectSpy).toHaveBeenCalledTimes(3)
    const finalState = reconnectManager.getState('srv-1')
    expect(finalState.status).toBe('exhausted')
    expect(finalState.error).toBe('Connection refused')

    // 耗尽后不再自动重试
    connectSpy.mockClear()
    await vi.advanceTimersByTimeAsync(20000)
    expect(connectSpy).not.toHaveBeenCalled()
  })

  it('网络恢复/唤醒时对已耗尽重试的非手动断开会话自动开新一轮重试', async () => {
    const connectSpy = vi.spyOn(sshService, 'connect').mockResolvedValue({
      success: false,
      error: 'Connection refused',
    })

    // 连续调度 4 次进入 exhausted
    reconnectManager.scheduleNextAttempt('srv-1')
    reconnectManager.scheduleNextAttempt('srv-1')
    reconnectManager.scheduleNextAttempt('srv-1')
    reconnectManager.scheduleNextAttempt('srv-1')
    expect(reconnectManager.getState('srv-1').status).toBe('exhausted')

    connectSpy.mockClear()

    // 网络恢复触发唤醒 → 应对 exhausted 会话开新一轮重试（计数器清零，立即重试计为第 1 次）
    await reconnectManager.handleSystemWakeUp('network_online')
    expect(connectSpy).toHaveBeenCalledWith('srv-1')

    // 新一轮失败后继续退避重试而非放弃（第 2 次退避 4s，此处推进到 3999ms 观察倒计时中间态）
    await vi.advanceTimersByTimeAsync(3999)
    expect(connectSpy).toHaveBeenCalledTimes(1)
    expect(reconnectManager.getState('srv-1').status).toBe('countdown')
    expect(reconnectManager.getState('srv-1').attempt).toBe(2)

    // 推进到 4s 整，第 2 次重连执行
    await vi.advanceTimersByTimeAsync(1)
    expect(connectSpy).toHaveBeenCalledTimes(2)
  })

  it('系统休眠唤醒探测能够打断倒计时立即触发重试', async () => {
    const connectSpy = vi.spyOn(sshService, 'connect').mockResolvedValue({ success: true })
    const probeSpy = vi.spyOn(sshService, 'probeConnections').mockResolvedValue(['srv-1'])

    // 进入 8 秒倒计时
    reconnectManager.scheduleNextAttempt('srv-1')
    expect(reconnectManager.getState('srv-1').status).toBe('countdown')

    // 触发休眠唤醒
    await reconnectManager.handleSystemWakeUp('clock_drift')

    expect(probeSpy).toHaveBeenCalled()
    expect(connectSpy).toHaveBeenCalledWith('srv-1')
  })

  it('认证失败/主机指纹不匹配熔断后，唤醒不会重新发起连接', async () => {
    const connectSpy = vi.spyOn(sshService, 'connect').mockResolvedValue({ success: false })
    mocks.stateListener!({
      serverId: 'srv-1',
      state: ConnectionState.Disconnected,
      error: 'Authentication failed',
      errorKind: SshErrorKind.AuthError,
    })
    expect(reconnectManager.getState('srv-1').status).toBe('exhausted')

    await reconnectManager.handleSystemWakeUp('visibility_change')
    expect(connectSpy).not.toHaveBeenCalled()
  })

  it('关闭自动重连后，唤醒不会重试已耗尽会话', async () => {
    const connectSpy = vi.spyOn(sshService, 'connect').mockResolvedValue({ success: false })
    reconnectManager.scheduleNextAttempt('srv-1', 'network error', SshErrorKind.NetworkError)
    reconnectManager.scheduleNextAttempt('srv-1')
    reconnectManager.scheduleNextAttempt('srv-1')
    reconnectManager.scheduleNextAttempt('srv-1')
    expect(reconnectManager.getState('srv-1').status).toBe('exhausted')

    vi.mocked(useAppStore.getState).mockReturnValue({
      servers: [{ id: 'srv-1', protocol: 'ssh' }],
      manualDisconnect: {},
      terminalAutoReconnect: false,
    } as never)

    await reconnectManager.handleSystemWakeUp('network_online')
    expect(connectSpy).not.toHaveBeenCalled()
  })

  it('重连异步等待期间调用 cancelRetry，失败续体不会重新进入倒计时', async () => {
    let resolveConnect!: (val: { success: boolean; error?: string }) => void
    vi.spyOn(sshService, 'connect').mockImplementation(
      () => new Promise((resolve) => { resolveConnect = resolve }),
    )

    reconnectManager.scheduleNextAttempt('srv-1', 'timeout', SshErrorKind.Timeout)
    vi.advanceTimersByTime(2000)
    expect(reconnectManager.getState('srv-1').status).toBe('reconnecting')

    reconnectManager.cancelRetry('srv-1')
    expect(reconnectManager.getState('srv-1').status).toBe('idle')

    resolveConnect({ success: false, error: 'still down' })
    await Promise.resolve()
    await Promise.resolve()

    expect(reconnectManager.getState('srv-1').status).toBe('idle')
  })

  it('旧网络重连在途期间切网触发 network_online，超时失败后会立即在新网络开启第 1 次重连', async () => {
    let callIdx = 0
    let resolveFirst!: (val: { success: boolean; error?: string }) => void
    const connectSpy = vi.spyOn(sshService, 'connect').mockImplementation(() => {
      callIdx += 1
      if (callIdx === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.resolve({ success: true })
    })

    reconnectManager.scheduleNextAttempt('srv-1', 'network error', SshErrorKind.NetworkError)
    vi.advanceTimersByTime(2000)
    expect(reconnectManager.getState('srv-1').status).toBe('reconnecting')
    expect(reconnectManager.getState('srv-1').attempt).toBe(1)

    await reconnectManager.handleSystemWakeUp('network_online')

    resolveFirst({ success: false, error: 'old socket timed out' })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(connectSpy).toHaveBeenCalledTimes(2)
    expect(reconnectManager.getState('srv-1').status).toBe('idle')
  })

  it('窗口重新聚焦即使未睡眠也会做节流探活，并在 5 秒窗口内防抖', async () => {
    const probeSpy = vi.spyOn(sshService, 'probeConnections').mockResolvedValue([])

    vi.advanceTimersByTime(10000)
    window.dispatchEvent(new Event('focus'))
    await Promise.resolve()
    expect(probeSpy).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1000)
    window.dispatchEvent(new Event('focus'))
    await Promise.resolve()
    expect(probeSpy).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(5000)
    window.dispatchEvent(new Event('focus'))
    await Promise.resolve()
    expect(probeSpy).toHaveBeenCalledTimes(2)
  })
})
