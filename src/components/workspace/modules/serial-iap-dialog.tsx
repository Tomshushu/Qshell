import { useState, useEffect, useRef, useCallback } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useToast } from '@/components/ui/toast'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import sshService from '@/services/ssh-service'
import type { FirmwareInfo, SerialIapConfig, SerialIapProgress } from '@/services/api/types'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/i18n'
import {
  Cpu,
  Upload,
  FileCode,
  CheckCircle2,
  AlertCircle,
  XCircle,
  Copy,
  Trash2,
  Zap,
  Activity,
  Layers,
  ChevronDown,
  ChevronUp,
  RotateCw,
  HardDrive,
  Hash,
  Clock,
  Check,
} from 'lucide-react'

interface SerialIapDialogProps {
  open: boolean
  sessionId: string
  serverName?: string
  portName?: string
  baudRate?: number
  onClose: () => void
}

export function SerialIapDialog({
  open,
  sessionId,
  serverName,
  portName,
  baudRate,
  onClose,
}: SerialIapDialogProps) {
  const { toast } = useToast()
  const { t } = useTranslation()
  const [filePath, setFilePath] = useState('')
  const [firmwareInfo, setFirmwareInfo] = useState<FirmwareInfo | null>(null)
  const [parsing, setParsing] = useState(false)

  // 协议模式配置
  // 协议标识：由后端透传给 IAP 引擎，这里放宽为 string，选项列表见下方协议 Pill 单选组
  const [protocol, setProtocol] = useState<SerialIapConfig['protocol']>('ymodem-1k')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [preCommand, setPreCommand] = useState('')
  const [preBreakDuration, setPreBreakDuration] = useState('0')
  const [preDelayMs, setPreDelayMs] = useState('800')
  const [timeoutSecs, setTimeoutSecs] = useState('60')
  const [maxRetries, setMaxRetries] = useState('10')
  const [rawChunkSize, setRawChunkSize] = useState('256')
  const [rawDelayMs, setRawDelayMs] = useState('20')
  const [expectedSha256, setExpectedSha256] = useState('')
  const [verificationCommand, setVerificationCommand] = useState('')
  const [verificationExpected, setVerificationExpected] = useState('')
  const [postDelayMs, setPostDelayMs] = useState('1500')
  const [pendingConfig, setPendingConfig] = useState<SerialIapConfig | null>(null)

  // 传输运行态
  const [isRunning, setIsRunning] = useState(false)
  const [progress, setProgress] = useState<SerialIapProgress | null>(null)
  const [logs, setLogs] = useState<Array<{ id: string; time: string; text: string; type: 'info' | 'send' | 'recv' | 'warn' | 'error' | 'success' }>>([])
  const [iapHistory, setIapHistory] = useState<Array<{
    id: string; fileName: string; sha256: string; protocol: string; startedAt: number;
    finishedAt: number; result: string; message: string;
  }>>(() => {
    try {
      const value = JSON.parse(localStorage.getItem('serial-iap-history') || '[]')
      return Array.isArray(value)
        ? value.filter((item) => item && typeof item.id === 'string' && typeof item.fileName === 'string' && typeof item.sha256 === 'string' && typeof item.protocol === 'string' && typeof item.startedAt === 'number' && typeof item.finishedAt === 'number' && typeof item.result === 'string' && typeof item.message === 'string').slice(0, 50)
        : []
    } catch { return [] }
  })
  const logContainerRef = useRef<HTMLDivElement>(null)
  const startInFlightRef = useRef(false)
  const activeRunSessionRef = useRef<string | null>(null)
  const runMetaRef = useRef<{ fileName: string; sha256: string; protocol: string; startedAt: number } | null>(null)

  // 自动滚动日志
  useEffect(() => {
    if (logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight
    }
  }, [logs])

  const appendLog = useCallback((text: string, type: 'info' | 'send' | 'recv' | 'warn' | 'error' | 'success' = 'info') => {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
    setLogs((prev) => [...prev.slice(-499), { id: `${Date.now()}-${Math.random()}`, time, text, type }])
  }, [])

  // 选择固件文件
  const handleSelectFile = async () => {
    try {
      const selected = await openDialog({
        multiple: false,
        filters: [
          { name: t('iap_filter_firmware'), extensions: ['bin', 'hex', 'raw'] },
          { name: t('iap_filter_all'), extensions: ['*'] },
        ],
      })
      if (!selected || typeof selected !== 'string') return

      setFilePath(selected)
      setFirmwareInfo(null)
      setParsing(true)
      appendLog(`${t('iap_selected_firmware')}: ${selected}`, 'info')

      try {
        const info = await sshService.parseFirmware(selected)
        setFirmwareInfo(info)
        appendLog(
          `${t('iap_firmware_parsed')}: ${info.fileName} (${info.formattedSize}, ${t('iap_firmware_type')}: ${info.fileType.toUpperCase()}${info.startAddress ? `, ${t('iap_base_addr_inline')}: ${info.startAddress}` : ''}, CRC32: ${info.crc32})`,
          'success',
        )
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setFirmwareInfo(null)
        toast.error(`${t('iap_parse_failed')}: ${msg}`)
        appendLog(`${t('iap_parse_error')}: ${msg}`, 'error')
      } finally {
        setParsing(false)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(`${t('iap_open_dialog_failed')}: ${msg}`)
    }
  }

  // 监听 IAP 遥测进度事件（使用 activeRunSessionRef 避免串口中途掉线 sessionId 变空时卸载监听造成永久锁死）
  useEffect(() => {
    if (!open) return
    const unlisten = sshService.onSerialIapProgress((data) => {
      const targetSid = activeRunSessionRef.current || sessionId
      if (!targetSid || data.sessionId !== targetSid) return
      setProgress(data)

      if (data.log) {
        let type: 'info' | 'send' | 'recv' | 'warn' | 'error' | 'success' = 'info'
        if (data.log.includes('[SEND]')) type = 'send'
        else if (data.log.includes('[RECV]')) type = 'recv'
        else if (data.log.includes('[RETRY]') || data.log.includes('[WARN]')) type = 'warn'
        else if (data.log.includes('[ERROR]') || data.log.includes('[CANCELLED]')) type = 'error'
        else if (data.log.includes('[SUCCESS]')) type = 'success'
        appendLog(data.log, type)
      }

      if (data.phase === 'completed' || data.phase === 'verified') {
        activeRunSessionRef.current = null
        setIsRunning(false)
        startInFlightRef.current = false
        toast.success(data.phase === 'verified' ? t('iap_transfer_verified') : t('iap_transfer_completed'))
      } else if (data.phase === 'error') {
        activeRunSessionRef.current = null
        setIsRunning(false)
        startInFlightRef.current = false
        toast.error(`${t('iap_upgrade_failed')}: ${data.error || data.message}`)
      } else if (data.phase === 'cancelled') {
        activeRunSessionRef.current = null
        setIsRunning(false)
        startInFlightRef.current = false
        toast.info(t('iap_upgrade_aborted'))
      }

      if (['completed', 'verified', 'error', 'cancelled'].includes(data.phase) && runMetaRef.current) {
        const entry = {
          id: crypto.randomUUID(),
          ...runMetaRef.current,
          finishedAt: Date.now(),
          result: data.phase,
          message: data.error || data.message,
        }
        try {
          const previous = JSON.parse(localStorage.getItem('serial-iap-history') || '[]')
          const safePrevious = Array.isArray(previous)
            ? previous.filter((item) => item && typeof item.id === 'string' && typeof item.fileName === 'string' && typeof item.sha256 === 'string')
            : []
          const next = [entry, ...safePrevious].slice(0, 50)
          localStorage.setItem('serial-iap-history', JSON.stringify(next))
          setIapHistory(next)
        } catch {
          try {
            localStorage.setItem('serial-iap-history', JSON.stringify([entry]))
          } catch {
            // 隐私模式或配额溢出时忽略持久化异常
          }
          setIapHistory([entry])
        }
        runMetaRef.current = null
      }
    })

    return () => {
      unlisten()
    }
  }, [open, sessionId, appendLog, t])

  // 若升级途中串口意外关闭且未收到结束事件，安全解锁弹窗关闭按钮
  useEffect(() => {
    if (isRunning && !sessionId && activeRunSessionRef.current) {
      const timer = setTimeout(() => {
        if (activeRunSessionRef.current && !sessionId) {
          activeRunSessionRef.current = null
          startInFlightRef.current = false
          setIsRunning(false)
          appendLog(t('iap_serial_disconnected_log'), 'error')
          toast.error(t('iap_serial_disconnected_toast'))
        }
      }, 600)
      return () => clearTimeout(timer)
    }
  }, [isRunning, sessionId, appendLog, t])

  // 开始升级
  const handleStartIap = async () => {
    if (startInFlightRef.current || isRunning) return
    if (!filePath || !firmwareInfo) {
      toast.warning(t('iap_select_valid_firmware'))
      return
    }

    const timeout = Number(timeoutSecs)
    const retries = Number(maxRetries)
    const preDelay = Number(preDelayMs)
    const breakDuration = Number(preBreakDuration)
    const rawDelay = Number(rawDelayMs)
    const rawSize = Number(rawChunkSize)
    const postDelay = Number(postDelayMs)
    if (!Number.isFinite(timeout) || timeout < 5 || timeout > 300) return void toast.warning(t('iap_err_timeout_range'))
    if (!Number.isInteger(retries) || retries < 1 || retries > 50) return void toast.warning(t('iap_err_retries_range'))
    if (!Number.isFinite(preDelay) || preDelay < 0 || preDelay > 60000) return void toast.warning(t('iap_err_pre_delay_range'))
    if (!Number.isFinite(breakDuration) || breakDuration < 0 || breakDuration > 10000) return void toast.warning(t('iap_err_break_range'))
    if (!Number.isFinite(rawDelay) || rawDelay < 0 || rawDelay > 5000) return void toast.warning(t('iap_err_raw_delay_range'))
    if (protocol === 'raw' && (!Number.isInteger(rawSize) || rawSize < 64 || rawSize > 4096)) return void toast.warning(t('iap_err_raw_size_range'))
    if (!Number.isFinite(postDelay) || postDelay < 0 || postDelay > 120000) return void toast.warning(t('iap_err_post_delay_range'))
    if (Boolean(verificationCommand.trim()) !== Boolean(verificationExpected)) return void toast.warning(t('iap_err_verify_pair'))
    if (expectedSha256.trim() && !/^[0-9a-fA-F]{64}$/.test(expectedSha256.trim())) return void toast.warning(t('iap_err_sha256_format'))

    const config: SerialIapConfig = {
      sessionId,
      filePath,
      protocol,
      packetSize: protocol.endsWith('-1k') ? 1024 : protocol === 'raw' ? rawSize : 128,
      timeoutSecs: timeout,
      maxRetries: retries,
      preCommand: preCommand ? preCommand : undefined,
      preBreakDurationMs: parseInt(preBreakDuration) > 0 ? parseInt(preBreakDuration) : undefined,
      preDelayMs: preDelay,
      rawChunkDelayMs: rawDelay,
      expectedSha256: expectedSha256.trim() || undefined,
      verificationCommand: verificationCommand.trim() || undefined,
      verificationExpected: verificationExpected || undefined,
      postDelayMs: postDelay,
    }

    setPendingConfig(config)
  }

  const confirmStartIap = async () => {
    const config = pendingConfig
    if (!config || !firmwareInfo || startInFlightRef.current || isRunning) return
    setPendingConfig(null)
    startInFlightRef.current = true
    activeRunSessionRef.current = config.sessionId
    setIsRunning(true)
    setProgress(null)
    appendLog(`========================================`, 'info')
    appendLog(`🚀 ${t('iap_starting_upgrade')}: ${firmwareInfo.fileName}`, 'info')
    appendLog(`⚙️ ${t('iap_mode_label')}: ${protocol.toUpperCase()}, ${t('iap_packet_size_label')}: ${config.packetSize} ${t('iap_bytes_unit')}`, 'info')
    runMetaRef.current = { fileName: firmwareInfo.fileName, sha256: firmwareInfo.sha256, protocol, startedAt: Date.now() }

    try {
      const result = await sshService.startSerialIap(config)
      if (!result.success) {
        startInFlightRef.current = false
        runMetaRef.current = null
        setIsRunning(false)
        toast.error(`${t('iap_start_failed_toast')}: ${result.error || t('iap_unknown_error')}`)
        appendLog(`${t('iap_start_failed_log')}: ${result.error}`, 'error')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      startInFlightRef.current = false
      runMetaRef.current = null
      setIsRunning(false)
      toast.error(`${t('iap_engine_call_failed')}: ${msg}`)
      appendLog(`${t('iap_invoke_error')}: ${msg}`, 'error')
    }
  }

  // 中止升级
  const handleCancelIap = async () => {
    try {
      appendLog(`[ACTION] ${t('iap_cancelling_log')}`, 'warn')
      const result = await sshService.cancelSerialIap(sessionId)
      if (!result.success) throw new Error(result.error || t('iap_backend_cancel_failed'))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(`${t('iap_cancel_failed')}: ${msg}`)
    }
  }

  // 格式化时间
  const formatTime = (secs: number) => {
    if (!secs || isNaN(secs) || secs < 0) return '00:00'
    const m = Math.floor(secs / 60)
    const s = Math.floor(secs % 60)
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
  }

  // 格式化速率
  const formatSpeed = (bps: number) => {
    if (!bps || isNaN(bps) || bps <= 0) return '0.00 KB/s'
    if (bps < 1024) return `${bps.toFixed(0)} B/s`
    if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(2)} KB/s`
    return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`
  }

  const percent = progress && progress.totalBytes > 0
    ? Math.min(100, Math.round((progress.bytesSent * 100) / progress.totalBytes))
    : 0

  return (
    <Dialog open={open} onOpenChange={(v) => !isRunning && !v && onClose()}>
      <DialogContent className="max-w-3xl max-h-[92vh] flex flex-col p-0 gap-0 overflow-hidden border-border/80 shadow-2xl bg-background/95 backdrop-blur-xl">
        {pendingConfig && firmwareInfo && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-background/80 p-6 backdrop-blur-sm">
            <div className="w-full max-w-lg rounded-2xl border border-amber-500/35 bg-background p-5 shadow-2xl">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 rounded-full bg-amber-500/15 p-2 text-amber-600 dark:text-amber-400">
                  <AlertCircle className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-semibold text-foreground">{t('iap_confirm_title')}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {t('iap_confirm_desc')}
                  </p>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-xl border border-border/60 bg-muted/25 p-3 text-xs">
                <span className="text-muted-foreground">{t('iap_confirm_target')}</span>
                <span className="truncate font-medium text-foreground">{serverName || t('iap_current_serial')} · {portName || 'Serial'} @ {baudRate || 115200}</span>
                <span className="text-muted-foreground">{t('iap_confirm_firmware')}</span>
                <span className="truncate font-medium text-foreground" title={firmwareInfo.fileName}>{firmwareInfo.fileName} · {firmwareInfo.formattedSize}</span>
                <span className="text-muted-foreground">SHA256</span>
                <span className="break-all font-mono text-[10px] text-foreground">{firmwareInfo.sha256}</span>
                <span className="text-muted-foreground">{t('iap_confirm_protocol')}</span>
                <span className="font-mono font-medium text-foreground">{pendingConfig.protocol.toUpperCase()} · {pendingConfig.packetSize}B</span>
                <span className="text-muted-foreground">{t('iap_confirm_verify')}</span>
                <span className={pendingConfig.verificationCommand ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                  {pendingConfig.verificationCommand ? t('iap_verify_configured') : t('iap_verify_not_configured')}
                </span>
              </div>
              {pendingConfig.protocol === 'raw' && (
                <p className="mt-3 rounded-lg border border-rose-500/25 bg-rose-500/8 px-3 py-2 text-[11px] leading-relaxed text-rose-600 dark:text-rose-400">
                  {t('iap_raw_warning')}
                </p>
              )}
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setPendingConfig(null)} className="h-8 text-xs">{t('iap_review_btn')}</Button>
                <Button size="sm" onClick={() => void confirmStartIap()} className="h-8 bg-amber-600 text-xs text-white hover:bg-amber-700">
                  {t('iap_confirm_start_btn')}
                </Button>
              </div>
            </div>
          </div>
        )}
        {/* 顶部 Header */}
        <DialogHeader className="px-6 py-4 border-b border-border/60 bg-muted/20 flex flex-row items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-primary/10 border border-primary/25 flex items-center justify-center text-primary shadow-sm shrink-0">
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <DialogTitle className="text-base font-semibold flex items-center gap-2">
                {t('iap_title')}
                <span className="text-[11px] font-normal px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 font-mono">
                  {t('iap_generic_bootloader')}
                </span>
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-0.5 flex items-center gap-2">
                <span>{t('iap_target_colon')} {serverName || t('iap_current_serial')}</span>
                {portName && <span className="font-mono font-medium text-foreground">({portName} @ {baudRate || 115200} baud)</span>}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* 内容区 */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4 text-xs">
          {/* 1. 固件文件选择卡片 */}
          <div className="rounded-xl border border-border/70 bg-card p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold flex items-center gap-1.5 text-foreground">
                <FileCode className="h-3.5 w-3.5 text-primary" />
                {t('iap_firmware_image')} (.bin / .hex)
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={isRunning || parsing}
                onClick={handleSelectFile}
                className="h-7 text-xs gap-1.5 border-primary/40 hover:border-primary cursor-pointer hover:bg-primary/5"
              >
                <Upload className="h-3.5 w-3.5 text-primary" />
                {t('iap_browse_btn')}
              </Button>
            </div>

            {firmwareInfo ? (
              <div className="rounded-lg bg-muted/40 border border-border/50 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-foreground truncate">{firmwareInfo.fileName}</span>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-primary/10 text-primary border border-primary/20 uppercase font-semibold">
                      {firmwareInfo.fileType}
                    </span>
                  </div>
                  <span className="font-mono font-semibold text-foreground shrink-0">{firmwareInfo.formattedSize}</span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] text-muted-foreground pt-1 border-t border-border/40 font-mono">
                  <div className="flex items-center gap-1">
                    <Hash className="h-3 w-3 text-muted-foreground/70 shrink-0" />
                    <span>CRC32: <span className="text-foreground font-semibold">{firmwareInfo.crc32}</span></span>
                  </div>
                  {firmwareInfo.startAddress && (
                    <div className="flex items-center gap-1">
                      <HardDrive className="h-3 w-3 text-muted-foreground/70 shrink-0" />
                      <span>{t('iap_base_address_colon')} <span className="text-foreground font-semibold">{firmwareInfo.startAddress}</span></span>
                    </div>
                  )}
                  <div className="flex items-center gap-1 col-span-2 sm:col-span-1 truncate" title={firmwareInfo.sha256}>
                    <CheckCircle2 className="h-3 w-3 text-emerald-500 shrink-0" />
                    <span className="truncate">SHA: {firmwareInfo.sha256.substring(0, 10)}...</span>
                  </div>
                </div>
              </div>
            ) : (
              <div
                onClick={!isRunning ? handleSelectFile : undefined}
                className={cn(
                  "border-2 border-dashed border-border/70 rounded-xl p-5 text-center flex flex-col items-center justify-center gap-1.5 transition-colors cursor-pointer bg-muted/10 hover:bg-primary/5 hover:border-primary/50",
                  isRunning && "cursor-not-allowed opacity-60",
                )}
              >
                <Upload className="h-6 w-6 text-muted-foreground/60 mb-0.5" />
                <p className="text-xs font-medium text-foreground">{t('iap_drop_select_title')}</p>
                <p className="text-[11px] text-muted-foreground">{t('iap_drop_select_desc')}</p>
              </div>
            )}
          </div>

          {/* 2. 协议与高级配置卡片 */}
          <div className="rounded-xl border border-border/70 bg-card p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold flex items-center gap-1.5 text-foreground">
                <Layers className="h-3.5 w-3.5 text-primary" />
                {t('iap_transfer_protocol')}
              </label>
              <button
                type="button"
                onClick={() => setShowAdvanced(!showAdvanced)}
                className="text-[11px] text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer transition-colors"
              >
                <span>{t('iap_advanced')}</span>
                {showAdvanced ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            </div>

            {/* 协议 Pill 单选组 */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {[
                { key: 'ymodem-1k', label: t('iap_proto_ymodem_1k'), desc: t('iap_proto_ymodem_1k_desc') },
                { key: 'ymodem', label: t('iap_proto_ymodem'), desc: t('iap_proto_ymodem_desc') },
                { key: 'xmodem-1k', label: 'XModem-1K', desc: t('iap_proto_xmodem_1k_desc') },
                { key: 'xmodem', label: 'XModem', desc: t('iap_proto_xmodem_desc') },
                { key: 'raw', label: t('iap_proto_raw'), desc: t('iap_proto_raw_desc') },
              ].map((item) => (
                <button
                  key={item.key}
                  type="button"
                  disabled={isRunning}
                  onClick={() => setProtocol(item.key as SerialIapConfig['protocol'])}
                  className={cn(
                    "flex flex-col text-left p-2.5 rounded-lg border text-xs transition-all cursor-pointer",
                    protocol === item.key
                      ? "border-primary bg-primary/10 text-foreground font-medium shadow-xs"
                      : "border-border/60 bg-muted/20 text-muted-foreground hover:border-border hover:bg-muted/40",
                    isRunning && "cursor-not-allowed opacity-60",
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-foreground">{item.label}</span>
                    {protocol === item.key && <Check className="h-3 w-3 text-primary shrink-0" />}
                  </div>
                  <span className="text-[10px] text-muted-foreground mt-0.5 leading-tight">{item.desc}</span>
                </button>
              ))}
            </div>
            <p className="rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[10.5px] leading-relaxed text-amber-700 dark:text-amber-300">
              {t('iap_proto_disclaimer')}
            </p>

            {/* 高级折叠面板 */}
            {showAdvanced && (
              <div className="pt-3 border-t border-border/50 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="text-[11px] text-muted-foreground mb-1 block">{t('iap_pre_cmd_label')}</label>
                  <Input
                    placeholder={t('iap_pre_cmd_placeholder')}
                    value={preCommand}
                    disabled={isRunning}
                    onChange={(e) => setPreCommand(e.target.value)}
                    className="h-7 text-xs font-mono"
                  />
                  <span className="text-[10px] text-muted-foreground">{t('iap_pre_cmd_hint')}</span>
                </div>

                <div className="sm:col-span-2">
                  <label className="text-[11px] text-muted-foreground mb-1 block">{t('iap_sha256_label')}</label>
                  <Input
                    value={expectedSha256}
                    disabled={isRunning}
                    onChange={(e) => setExpectedSha256(e.target.value.replace(/\s/g, ''))}
                    placeholder={t('iap_sha256_placeholder')}
                    className="h-7 text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground mb-1 block">{t('iap_verify_cmd_label')}</label>
                  <Input
                    value={verificationCommand}
                    disabled={isRunning}
                    onChange={(e) => setVerificationCommand(e.target.value)}
                    placeholder={t('iap_verify_cmd_placeholder')}
                    className="h-7 text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground mb-1 block">{t('iap_verify_expected_label')}</label>
                  <Input
                    value={verificationExpected}
                    disabled={isRunning}
                    onChange={(e) => setVerificationExpected(e.target.value)}
                    placeholder={t('iap_verify_expected_placeholder')}
                    className="h-7 text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground mb-1 block">{t('iap_post_delay_label')}</label>
                  <Input
                    type="number"
                    min={0}
                    max={120000}
                    value={postDelayMs}
                    disabled={isRunning}
                    onChange={(e) => setPostDelayMs(e.target.value)}
                    className="h-7 text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground mb-1 block">{t('iap_pre_break_label')}</label>
                  <Input
                    type="number"
                    placeholder={t('iap_pre_break_placeholder')}
                    value={preBreakDuration}
                    disabled={isRunning}
                    onChange={(e) => setPreBreakDuration(e.target.value)}
                    className="h-7 text-xs font-mono"
                  />
                  <span className="text-[10px] text-muted-foreground">{t('iap_pre_break_hint')}</span>
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground mb-1 block">{t('iap_pre_delay_label')}</label>
                  <Input
                    type="number"
                    min={0}
                    max={60000}
                    value={preDelayMs}
                    disabled={isRunning}
                    onChange={(e) => setPreDelayMs(e.target.value)}
                    className="h-7 text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground mb-1 block">{t('iap_timeout_label')}</label>
                  <Input
                    type="number"
                    value={timeoutSecs}
                    disabled={isRunning}
                    onChange={(e) => setTimeoutSecs(e.target.value)}
                    className="h-7 text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground mb-1 block">{t('iap_retries_label')}</label>
                  <Input
                    type="number"
                    value={maxRetries}
                    disabled={isRunning}
                    onChange={(e) => setMaxRetries(e.target.value)}
                    className="h-7 text-xs font-mono"
                  />
                </div>

                {protocol === 'raw' && (
                  <>
                    <div>
                      <label className="text-[11px] text-muted-foreground mb-1 block">{t('iap_raw_size_label')}</label>
                      <Input
                        type="number"
                        value={rawChunkSize}
                        disabled={isRunning}
                        onChange={(e) => setRawChunkSize(e.target.value)}
                        className="h-7 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-muted-foreground mb-1 block">{t('iap_raw_delay_label')}</label>
                      <Input
                        type="number"
                        value={rawDelayMs}
                        disabled={isRunning}
                        onChange={(e) => setRawDelayMs(e.target.value)}
                        className="h-7 text-xs font-mono"
                      />
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          {iapHistory.length > 0 && (
            <div className="rounded-xl border border-border/70 bg-card p-4 space-y-2 shadow-xs">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold flex items-center gap-1.5 text-foreground">
                  <Clock className="h-3.5 w-3.5 text-primary" />
                  {t('iap_history_title')}
                </label>
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => {
                    localStorage.removeItem('serial-iap-history')
                    setIapHistory([])
                  }}
                  className="text-[10.5px] text-muted-foreground hover:text-destructive disabled:opacity-50"
                >
                  {t('iap_clear_history')}
                </button>
              </div>
              <div className="divide-y divide-border/50 rounded-lg border border-border/50 overflow-hidden">
                {iapHistory.slice(0, 5).map((item) => (
                  <div key={item.id} className="grid grid-cols-[minmax(0,1fr)_90px_120px] items-center gap-2 px-3 py-2 text-[10.5px] bg-muted/15">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-foreground" title={item.fileName}>{item.fileName}</div>
                      <div className="truncate font-mono text-muted-foreground" title={item.sha256}>SHA256 {item.sha256.slice(0, 16)}…</div>
                    </div>
                    <span className="font-mono text-muted-foreground">{item.protocol.toUpperCase()}</span>
                    <div className="text-right">
                      <div className={cn('font-medium', item.result === 'verified' || item.result === 'completed' ? 'text-emerald-600 dark:text-emerald-400' : item.result === 'cancelled' ? 'text-amber-500' : 'text-rose-500')}>
                        {item.result === 'verified' ? t('iap_result_verified') : item.result === 'completed' ? t('iap_result_completed') : item.result === 'cancelled' ? t('iap_result_cancelled') : t('iap_result_failed')}
                      </div>
                      <div className="text-muted-foreground">{new Date(item.finishedAt).toLocaleString()}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 3. 实时可视化升级大屏 */}
          <div className="rounded-xl border border-border/70 bg-card p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold flex items-center gap-1.5 text-foreground">
                <Activity className="h-3.5 w-3.5 text-primary" />
                {t('iap_progress_title')}
              </label>
              <span className="text-[11px] font-mono text-muted-foreground">
                {progress ? progress.message : t('iap_ready')}
              </span>
            </div>

            {/* 动态发光进度条 */}
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono">
                <span className="font-semibold text-foreground flex items-center gap-1.5">
                  {progress?.phase === 'handshaking' && <RotateCw className="h-3 w-3 animate-spin text-amber-500" />}
                  {progress?.phase === 'transferring' && <Zap className="h-3 w-3 text-emerald-500 animate-pulse" />}
                  {(progress?.phase === 'completed' || progress?.phase === 'verified') && <CheckCircle2 className="h-3 w-3 text-emerald-500" />}
                  {progress?.phase === 'error' && <XCircle className="h-3 w-3 text-rose-500" />}
                  {progress?.phase ? progress.phase.toUpperCase() : 'IDLE'}
                </span>
                <span className="font-bold text-primary">{percent}%</span>
              </div>
              <div className="h-2.5 w-full bg-muted/60 rounded-full overflow-hidden border border-border/40 relative">
                <div
                  className={cn(
                    "h-full transition-all duration-300 rounded-full",
                    progress?.phase === 'error' ? 'bg-rose-500 shadow-[0_0_10px_#f43f5e]' :
                    (progress?.phase === 'completed' || progress?.phase === 'verified') ? 'bg-emerald-500 shadow-[0_0_10px_#10b981]' :
                    progress?.phase === 'handshaking' ? 'bg-amber-500 shadow-[0_0_10px_#f59e0b]' :
                    'bg-primary shadow-[0_0_10px_rgba(var(--primary),0.6)]',
                  )}
                  style={{ width: `${percent}%` }}
                />
              </div>
            </div>

            {/* 6 块核心遥测指标卡片 */}
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 pt-1">
              <div className="bg-muted/30 border border-border/40 rounded-lg p-2 text-center">
                <span className="text-[10px] text-muted-foreground block">{t('iap_stat_sent_total')}</span>
                <span className="text-xs font-mono font-semibold text-foreground">
                  {progress ? `${(progress.bytesSent / 1024).toFixed(1)}K` : '0K'}/{firmwareInfo ? `${(firmwareInfo.sizeBytes / 1024).toFixed(1)}K` : '0K'}
                </span>
              </div>

              <div className="bg-muted/30 border border-border/40 rounded-lg p-2 text-center">
                <span className="text-[10px] text-muted-foreground block">{t('iap_stat_speed')}</span>
                <span className="text-xs font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                  {progress ? formatSpeed(progress.speedBps) : '0.00 KB/s'}
                </span>
              </div>

              <div className="bg-muted/30 border border-border/40 rounded-lg p-2 text-center">
                <span className="text-[10px] text-muted-foreground block">{t('iap_stat_packet')}</span>
                <span className="text-xs font-mono font-semibold text-foreground">
                  {progress ? `${progress.currentPacket}/${progress.totalPackets}` : '0/0'}
                </span>
              </div>

              <div className="bg-muted/30 border border-border/40 rounded-lg p-2 text-center">
                <span className="text-[10px] text-muted-foreground block">{t('iap_stat_retries')}</span>
                <span className={cn("text-xs font-mono font-semibold", progress && progress.retries > 0 ? "text-amber-500 font-bold" : "text-foreground")}>
                  {progress ? progress.retries : 0}
                </span>
              </div>

              <div className="bg-muted/30 border border-border/40 rounded-lg p-2 text-center">
                <span className="text-[10px] text-muted-foreground block">{t('iap_stat_elapsed')}</span>
                <span className="text-xs font-mono font-semibold text-foreground">
                  {progress ? formatTime(progress.elapsedSecs) : '00:00'}
                </span>
              </div>

              <div className="bg-muted/30 border border-border/40 rounded-lg p-2 text-center">
                <span className="text-[10px] text-muted-foreground block">{t('iap_stat_remaining')}</span>
                <span className="text-xs font-mono font-semibold text-foreground">
                  {progress ? formatTime(progress.estimatedRemainingSecs) : '00:00'}
                </span>
              </div>
            </div>

            {/* 协议日志视窗 */}
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>{t('iap_log_title')}</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const text = logs.map((l) => `[${l.time}] ${l.text}`).join('\n')
                      navigator.clipboard.writeText(text)
                      toast.success(t('iap_log_copied'))
                    }}
                    className="hover:text-foreground flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <Copy className="h-3 w-3" />
                    {t('iap_copy_btn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogs([])}
                    className="hover:text-foreground flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <Trash2 className="h-3 w-3" />
                    {t('iap_clear_btn')}
                  </button>
                </div>
              </div>

              <div
                ref={logContainerRef}
                className="h-36 rounded-lg bg-slate-950 text-slate-100 p-2.5 font-mono text-[11px] overflow-y-auto space-y-1 border border-border/50 select-text"
              >
                {logs.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-slate-500">
                    {t('iap_log_empty')}
                  </div>
                ) : (
                  logs.map((log) => (
                    <div
                      key={log.id}
                      className={cn(
                        "leading-relaxed break-all",
                        log.type === 'send' && 'text-blue-400',
                        log.type === 'recv' && 'text-emerald-400',
                        log.type === 'warn' && 'text-amber-400',
                        log.type === 'error' && 'text-rose-400 font-semibold',
                        log.type === 'success' && 'text-emerald-300 font-bold',
                        log.type === 'info' && 'text-slate-300',
                      )}
                    >
                      <span className="text-slate-500 mr-1.5 select-none">[{log.time}]</span>
                      {log.text}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 底部操作栏 */}
        <div className="px-6 py-3.5 border-t border-border/60 bg-muted/20 flex items-center justify-between">
          <div className="text-[11px] text-muted-foreground flex items-center gap-1.5">
            <span className={cn("inline-block h-2 w-2 rounded-full mr-0.5", isRunning ? "bg-emerald-500 animate-ping" : "bg-muted-foreground/40")} />
            <span>{t('iap_footer_hint')}</span>
          </div>

          <div className="flex items-center gap-2">
            {isRunning ? (
              <Button
                variant="destructive"
                size="sm"
                onClick={handleCancelIap}
                className="h-8 text-xs gap-1.5 cursor-pointer shadow-sm"
              >
                <XCircle className="h-3.5 w-3.5" />
                {t('iap_abort_btn')}
              </Button>
            ) : (
              <Button
                variant="default"
                size="sm"
                disabled={!firmwareInfo}
                onClick={handleStartIap}
                className="h-8 text-xs gap-1.5 bg-primary hover:bg-primary/90 text-primary-foreground font-semibold cursor-pointer shadow-md transition-all hover:shadow-primary/20"
              >
                <Upload className="h-3.5 w-3.5" />
                {t('iap_start_btn')}
              </Button>
            )}

            <Button
              variant="outline"
              size="sm"
              disabled={isRunning}
              onClick={onClose}
              className="h-8 text-xs cursor-pointer border-border/70"
            >
              {t('iap_close_btn')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
