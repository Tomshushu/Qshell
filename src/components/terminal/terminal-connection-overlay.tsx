import React, { memo, useEffect, useMemo, useState } from 'react'
import { QshellLoader } from '@/components/ui/qshell-loader'
import { Button } from '@/components/ui/button'
import { RefreshCw, RotateCcw, Settings2, WifiOff, X } from 'lucide-react'
import { useTranslation } from '@/i18n'
import { friendlyError } from '@/lib/error-messages'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { RETRY_DELAYS_SEC, type ReconnectStatus } from '@/services/reconnect-manager'
import type { Server } from '@/types'

export interface TerminalConnectionOverlayProps {
  status: 'connecting' | 'connected' | 'error' | 'disconnected' | 'reconnecting'
  error?: string
  reconnectAttempt?: number
  /** 当前会话是否曾经成功建立连接；为 true 时保留终端现场并以左下角浮窗替代全屏遮罩 */
  hasConnectedOnce?: boolean
  /** 全局重连管理器实时状态，用于展示精确倒计时与取消重试 */
  reconnectStatus?: ReconnectStatus
  reconnectRemainingSec?: number
  reconnectMaxAttempts?: number
  /** 是否为当前激活窗格/标签，仅在激活时响应 Enter 快捷键重连 */
  isActivePane?: boolean
  server?: Server | null
  termName?: string
  onReconnect: () => void
  onCancelReconnect?: () => void
  onEditServer?: () => void
  onCancel?: () => void
  /** 关闭当前会话并返回服务器列表（连接中/失败时都要给用户退路） */
  onBack?: () => void
}

const RING_RADIUS = 15
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

const CountdownRing = memo(function CountdownRing({
  remainingSec,
  totalSec,
  isAnime,
}: {
  remainingSec: number
  totalSec: number
  isAnime: boolean
}) {
  const safeTotal = Math.max(totalSec, remainingSec, 1)
  const progress = Math.max(0, Math.min(1, remainingSec / safeTotal))
  const dashOffset = RING_CIRCUMFERENCE * (1 - progress)

  return (
    <div
      className={cn(
        'relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full',
        isAnime ? 'bg-pink-500/10 text-pink-500' : 'bg-primary/10 text-primary',
      )}
    >
      <svg className="h-9 w-9 -rotate-90" viewBox="0 0 36 36" aria-hidden="true">
        <circle
          cx="18"
          cy="18"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          className="opacity-20"
        />
        <circle
          cx="18"
          cy="18"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
          className="transition-[stroke-dashoffset] duration-700 ease-linear"
        />
      </svg>
      <span className="absolute font-mono text-xs font-semibold tabular-nums text-foreground">
        {remainingSec}
      </span>
    </div>
  )
})

export const TerminalConnectionOverlay = memo(function TerminalConnectionOverlay({
  status,
  error,
  reconnectAttempt,
  hasConnectedOnce = false,
  reconnectStatus,
  reconnectRemainingSec = 0,
  reconnectMaxAttempts = 3,
  isActivePane = true,
  server,
  termName,
  onReconnect,
  onCancelReconnect,
  onEditServer,
  onCancel,
  onBack,
}: TerminalConnectionOverlayProps) {
  const { t } = useTranslation()
  const uiStyle = useAppStore((s) => s.uiStyle)
  const isAnime = uiStyle === 'anime'
  const friendly = useMemo(() => friendlyError(error || ''), [error])
  const backHandler = onCancel || onBack
  const backLabel = onBack
    ? (t('ws_back_to_dashboard') || '返回服务器列表')
    : (t('common_cancel') || '取消')

  const [collapsed, setCollapsed] = useState(false)
  const [prevStatus, setPrevStatus] = useState(status)
  if (status !== prevStatus) {
    setPrevStatus(status)
    if (status === 'connected' || (prevStatus === 'reconnecting' && status === 'error')) {
      setCollapsed(false)
    }
  }

  const isCountdown =
    status === 'reconnecting' &&
    reconnectStatus === 'countdown' &&
    reconnectRemainingSec > 0
  const isDialing = status === 'reconnecting' && !isCountdown

  // 允许按 Enter 立即触发手动重连：
  // - 首次连接失败全屏错误页
  // - 曾经连通过，中途处于断开/倒计时/重连失败的激活窗格（且未打开弹窗或聚焦其它输入框）
  const allowEnterReconnect =
    isActivePane &&
    (status === 'error' ||
      (hasConnectedOnce && (isCountdown || status === 'disconnected')))

  useEffect(() => {
    if (!allowEnterReconnect) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== 'Enter' ||
        e.repeat ||
        e.isComposing ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey
      ) {
        return
      }
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        return
      }
      const active = document.activeElement
      if (active instanceof HTMLButtonElement) {
        return
      }
      if (
        active instanceof Element &&
        active.closest(
          'input, textarea:not(.xterm-helper-textarea), select, [contenteditable="true"], .terminal-search-bar, .terminal-compose-bar',
        )
      ) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      onReconnect()
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [allowEnterReconnect, onReconnect])

  // 连接目标描述串
  const targetLabel = useMemo(() => {
    if (!server) return termName || 'Terminal'
    const isSerial = server.targetType === 'serial' || server.protocol === 'serial'
    if (isSerial) {
      return `串口 ${server.host || 'COM'} (${server.port || 115200} baud)`
    }
    const isTelnet = server.protocol === 'telnet'
    const protocolStr = isTelnet ? 'Telnet' : 'SSH'
    const username = server.username || 'root'
    const host = server.host || 'server'
    const port = server.port || 22
    return `${username}@${host}:${port} (${protocolStr})`
  }, [server, termName])

  // 已连接成功则彻底隐藏所有遮罩与浮窗
  if (status === 'connected') {
    return null
  }

  // ===== 运行中途断线 / 重连中 / 重连失败：保留终端现场，改用左下角 Qshell 风格紧凑浮窗 =====
  if (hasConnectedOnce) {
    const attemptNum = Math.max(reconnectAttempt || 1, 1)
    const maxNum = Math.max(reconnectMaxAttempts || 3, attemptNum)
    const totalDelayForAttempt =
      RETRY_DELAYS_SEC[Math.min(attemptNum - 1, RETRY_DELAYS_SEC.length - 1)] ?? 8

    const retryProgressText = t('reconnect_retrying')
      .replace('{attempt}', String(attemptNum))
      .replace('{max}', String(maxNum))
    const countdownText = t('reconnect_countdown').replace(
      '{sec}',
      String(reconnectRemainingSec),
    )

    const cardTitle =
      status === 'error'
        ? t('tm_connection_failed') || '终端连接失败'
        : t('ws_disconnected') || '连接已断开'

    const cardSubtitle = isCountdown
      ? `${retryProgressText} · ${countdownText}`
      : isDialing
        ? reconnectAttempt
          ? retryProgressText
          : t('term_reconnecting_server') || '正在重连...'
        : status === 'error'
          ? friendly.message || targetLabel
          : targetLabel

    if (collapsed) {
      return (
        <div
          className={cn(
            'pointer-events-auto absolute bottom-3 left-3 z-20 flex items-center gap-2 rounded-full border bg-background/95 px-2.5 py-1 text-xs shadow-lg backdrop-blur-md select-none animate-in fade-in duration-150',
            isAnime
              ? 'border-pink-400/35 shadow-[0_6px_20px_rgba(236,72,153,0.14)]'
              : 'border-border/70',
          )}
        >
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="flex items-center gap-1.5 text-left text-foreground/90 transition-colors hover:text-foreground cursor-pointer"
            title={cardSubtitle}
          >
            <span
              className={cn(
                'h-2 w-2 shrink-0 rounded-full',
                status === 'error'
                  ? 'bg-destructive'
                  : isCountdown || isDialing
                    ? isAnime
                      ? 'bg-pink-500 animate-pulse'
                      : 'bg-amber-500 animate-pulse'
                    : 'bg-amber-500',
              )}
            />
            <span className="font-medium">
              {isCountdown
                ? `${t('term_reconnecting') || '重连中'} ${reconnectRemainingSec}s`
                : isDialing
                  ? t('term_reconnecting') || '重连中'
                  : cardTitle}
            </span>
          </button>
          {!isDialing && (
            <>
              <span className="h-3 w-px bg-border/60" />
              <button
                type="button"
                onClick={onReconnect}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                  isAnime
                    ? 'text-pink-500 hover:bg-pink-500/10'
                    : 'text-primary hover:bg-primary/10',
                )}
              >
                <RotateCcw className="h-3 w-3" />
                <span>{isCountdown ? t('reconnect_now') || '立即重试' : t('ws_reconnect') || '重新连接'}</span>
              </button>
            </>
          )}
        </div>
      )
    }

    return (
      <div
        role="status"
        aria-live="polite"
        className={cn(
          'pointer-events-auto absolute bottom-3 left-3 z-20 w-[min(336px,calc(100%-1.5rem))] rounded-xl border bg-background/95 p-3 shadow-xl backdrop-blur-md select-none animate-in fade-in slide-in-from-bottom-2 duration-200',
          isAnime
            ? 'border-pink-400/35 shadow-[0_8px_28px_rgba(236,72,153,0.14)]'
            : 'border-border/70',
        )}
      >
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          className="absolute right-2 top-2 inline-flex h-5 w-5 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
          title={t('common_hide') || '收起'}
          aria-label={t('common_hide') || '收起'}
        >
          <X className="h-3.5 w-3.5" />
        </button>

        <div className="flex items-start gap-2.5 pr-5">
          {isCountdown ? (
            <CountdownRing
              remainingSec={reconnectRemainingSec}
              totalSec={totalDelayForAttempt}
              isAnime={isAnime}
            />
          ) : isDialing ? (
            <div
              className={cn(
                'flex h-9 w-9 shrink-0 items-center justify-center rounded-full border',
                isAnime
                  ? 'border-pink-400/30 bg-pink-500/10 text-pink-500'
                  : 'border-primary/25 bg-primary/10 text-primary',
              )}
            >
              <RefreshCw className="h-4 w-4 animate-spin" />
            </div>
          ) : (
            <div
              className={cn(
                'flex h-9 w-9 shrink-0 items-center justify-center rounded-full border',
                status === 'error'
                  ? 'border-destructive/25 bg-destructive/10 text-destructive'
                  : 'border-amber-500/25 bg-amber-500/10 text-amber-500',
              )}
            >
              <WifiOff className="h-4 w-4" />
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-semibold text-foreground">
              {cardTitle}
            </div>
            <p
              className={cn(
                'mt-0.5 text-[11px] leading-snug text-muted-foreground',
                status === 'error' ? 'line-clamp-2' : 'truncate',
              )}
              title={cardSubtitle}
            >
              {cardSubtitle}
            </p>
          </div>
        </div>

        <div className="mt-2.5 flex items-center gap-1.5">
          {isDialing ? (
            <Button
              type="button"
              size="sm"
              disabled
              className="h-7 px-2.5 text-[11px] font-medium gap-1.5"
            >
              <RefreshCw className="h-3 w-3 animate-spin" />
              <span>{t('term_reconnecting') || '重连中'}</span>
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              className={cn(
                'h-7 px-2.5 text-[11px] font-medium gap-1.5 shadow-xs',
                isAnime && 'bg-pink-500 hover:bg-pink-600 text-white',
              )}
              onClick={onReconnect}
            >
              <RotateCcw className="h-3 w-3" />
              <span>
                {isCountdown
                  ? t('reconnect_now') || '立即重试'
                  : t('ws_reconnect') || '重新连接'}
              </span>
              <kbd className="ml-0.5 rounded bg-primary-foreground/15 px-1 py-px font-mono text-[9px] leading-none">
                ↵
              </kbd>
            </Button>
          )}

          {isCountdown && onCancelReconnect && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-[11px]"
              onClick={onCancelReconnect}
            >
              {t('reconnect_cancel') || '取消'}
            </Button>
          )}

          {!isCountdown && !isDialing && onEditServer && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-[11px] gap-1"
              onClick={onEditServer}
              title={t('db_edit_server') || '编辑配置'}
            >
              <Settings2 className="h-3 w-3" />
            </Button>
          )}

          {!isCountdown && backHandler && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={backHandler}
            >
              {onCancel ? t('common_cancel') || '取消' : t('common_close') || '关闭'}
            </Button>
          )}
        </div>
      </div>
    )
  }

  // 未连通过且处于断开态时不额外弹出首次全屏遮罩
  if (status === 'disconnected') {
    return null
  }

  // ===== 1. 首次建立连接中状态 (connecting) =====
  if (status === 'connecting') {
    return (
      <div className="pointer-events-auto absolute inset-0 z-20 flex flex-col items-center justify-center p-6 bg-background/90 backdrop-blur-md select-none animate-in fade-in duration-200">
        <div className="flex flex-col items-center max-w-sm text-center">
          <QshellLoader
            size="lg"
            text={
              <div className="flex flex-col items-center gap-1.5 mt-2">
                <span className="text-sm font-semibold text-foreground">
                  {t('tm_connecting') || '正在建立终端连接...'}
                </span>
                <span className="text-xs text-muted-foreground font-mono truncate max-w-[280px]">
                  {targetLabel}
                </span>
              </div>
            }
          />

          {backHandler && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-8 h-7 px-3 text-xs"
              onClick={backHandler}
            >
              {backLabel}
            </Button>
          )}
        </div>
      </div>
    )
  }

  // ===== 2. 首次连接阶段重连中状态 (reconnecting, 未曾连接成功) =====
  if (status === 'reconnecting') {
    return (
      <div className="pointer-events-auto absolute inset-0 z-20 flex flex-col items-center justify-center p-6 bg-background/90 backdrop-blur-md select-none animate-in fade-in duration-200">
        <div className="flex flex-col items-center max-w-sm text-center">
          <QshellLoader
            size="lg"
            text={
              <div className="flex flex-col items-center gap-1.5 mt-2">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-500 text-xs font-medium">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                  <span>{t('term_reconnecting') || '正在重新连接...'}</span>
                </div>
                <span className="text-xs text-muted-foreground font-mono truncate max-w-[280px]">
                  {reconnectAttempt ? `已尝试第 ${reconnectAttempt} 次自动重连` : targetLabel}
                </span>
              </div>
            }
          />

          {backHandler && (
            <div className="mt-6 flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-8 px-3 text-xs"
                onClick={backHandler}
              >
                {backLabel}
              </Button>
            </div>
          )}
        </div>
      </div>
    )
  }

  // ===== 3. 首次连接失败状态 (error)：完全沿用加载页面结构，字母定格静止（不跳动），下方显示提示与重试/编辑配置按钮 =====
  return (
    <div className="pointer-events-auto absolute inset-0 z-20 flex flex-col items-center justify-center p-6 bg-background/92 backdrop-blur-md select-none animate-in fade-in duration-200">
      <div className="flex flex-col items-center max-w-md w-full text-center">
        <QshellLoader
          size="lg"
          isStatic={true}
        />

        <div className="mt-4 flex flex-col items-center gap-2 w-full">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-destructive shrink-0" />
            <span className="text-sm font-semibold text-foreground">
              {t('tm_connection_failed') || '终端连接失败'}
            </span>
            <span className="text-xs text-muted-foreground font-mono truncate max-w-[220px]">
              {targetLabel}
            </span>
          </div>

          {friendly.message && (
            <p className="max-w-[320px] text-xs leading-relaxed text-muted-foreground">
              {friendly.message}
            </p>
          )}

          <div className="mt-4 flex items-center gap-2.5">
            <Button
              size="sm"
              className="h-8 px-4 text-xs font-semibold gap-1.5 shadow-sm"
              onClick={onReconnect}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{t('ws_reconnect') || '重新连接'} (Enter)</span>
            </Button>

            {onEditServer && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 px-3 text-xs gap-1.5"
                onClick={onEditServer}
              >
                <Settings2 className="h-3.5 w-3.5" />
                <span>{t('db_edit_server') || '编辑配置'}</span>
              </Button>
            )}

            {onCancel && (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                onClick={onCancel}
              >
                {t('common_cancel') || '取消'}
              </Button>
            )}

            {onBack && (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                onClick={onBack}
              >
                {t('ws_back_to_dashboard') || '返回服务器列表'}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
})
