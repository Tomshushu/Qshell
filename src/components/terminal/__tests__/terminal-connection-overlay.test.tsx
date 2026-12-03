import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { TerminalConnectionOverlay } from '../terminal-connection-overlay'
import { useAppStore } from '@/store'
import zhCN from '@/i18n/locales/zh-CN'
import type { Server } from '@/types'

vi.mock('@/i18n', () => ({
  useTranslation: () => ({
    language: 'zh-CN',
    t: (key: string) => (zhCN as Record<string, string>)[key] ?? key,
  }),
}))

const sampleServer: Server = {
  id: 'srv-1',
  name: 'Prod Host',
  host: '172.30.8.123',
  port: 22,
  username: 'root',
  authType: 'password',
  protocol: 'ssh',
  tags: [],
  favorite: false,
  status: 'online',
  createdAt: 0,
  updatedAt: 0,
}

describe('TerminalConnectionOverlay', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAppStore.setState({ uiStyle: 'default' })
  })

  afterEach(() => {
    cleanup()
  })

  it('renders full-screen loader during initial connecting before any session connected', () => {
    const { container } = render(
      <TerminalConnectionOverlay
        status="connecting"
        hasConnectedOnce={false}
        server={sampleServer}
        onReconnect={vi.fn()}
      />,
    )

    expect(screen.getByText(zhCN.tm_connecting)).toBeInTheDocument()
    expect(container.firstChild).toHaveClass('inset-0')
  })

  it('renders compact bottom-left floating card with countdown when disconnected after connecting', () => {
    const onReconnect = vi.fn()
    const onCancelReconnect = vi.fn()
    const { container } = render(
      <TerminalConnectionOverlay
        status="reconnecting"
        hasConnectedOnce={true}
        reconnectStatus="countdown"
        reconnectAttempt={1}
        reconnectMaxAttempts={3}
        reconnectRemainingSec={4}
        isActivePane={true}
        server={sampleServer}
        onReconnect={onReconnect}
        onCancelReconnect={onCancelReconnect}
      />,
    )

    const card = screen.getByRole('status')
    expect(card).toBeInTheDocument()
    expect(card).toHaveClass('bottom-3', 'left-3')
    expect(container.querySelector('.inset-0')).toBeNull()

    expect(screen.getByText('4')).toBeInTheDocument()
    expect(screen.getByText('连接已断开')).toBeInTheDocument()
    expect(screen.getByText('正在重连 (1/3)… · 4秒后重试')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /立即重试/ }))
    expect(onReconnect).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onCancelReconnect).toHaveBeenCalledTimes(1)
  })

  it('collapses floating card to a compact pill and expands back on click', () => {
    const onReconnect = vi.fn()
    const onBack = vi.fn()
    render(
      <TerminalConnectionOverlay
        status="disconnected"
        hasConnectedOnce={true}
        server={sampleServer}
        onReconnect={onReconnect}
        onBack={onBack}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '隐藏' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // Compact pill still shows title + reconnect action
    fireEvent.click(screen.getByRole('button', { name: /重新连接/ }))
    expect(onReconnect).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: /连接已断开/ }))
    expect(screen.getByRole('status')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('shows dialing state with disabled button during active reconnect attempt', () => {
    render(
      <TerminalConnectionOverlay
        status="reconnecting"
        hasConnectedOnce={true}
        reconnectStatus="reconnecting"
        reconnectAttempt={2}
        reconnectMaxAttempts={3}
        server={sampleServer}
        onReconnect={vi.fn()}
      />,
    )

    expect(screen.getByText('正在重连 (2/3)…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重连中' })).toBeDisabled()
  })

  it('triggers onReconnect on Enter only when pane is active and ignores Enter when inactive', () => {
    const onReconnect = vi.fn()
    const { rerender } = render(
      <TerminalConnectionOverlay
        status="disconnected"
        hasConnectedOnce={true}
        isActivePane={false}
        server={sampleServer}
        onReconnect={onReconnect}
      />,
    )

    fireEvent.keyDown(window, { key: 'Enter' })
    expect(onReconnect).not.toHaveBeenCalled()

    rerender(
      <TerminalConnectionOverlay
        status="disconnected"
        hasConnectedOnce={true}
        isActivePane={true}
        server={sampleServer}
        onReconnect={onReconnect}
      />,
    )

    fireEvent.keyDown(window, { key: 'Enter' })
    expect(onReconnect).toHaveBeenCalledTimes(1)
  })

  it('renders nothing when status is connected', () => {
    const { container } = render(
      <TerminalConnectionOverlay
        status="connected"
        hasConnectedOnce={true}
        server={sampleServer}
        onReconnect={vi.fn()}
      />,
    )
    expect(container.firstChild).toBeNull()
  })
})
