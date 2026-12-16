import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { SelectPopover } from '@/components/ui/select-popover'
import { GroupTreeSelect } from '@/components/ui/group-tree-picker'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { useToast } from '@/components/ui/toast'
import { useAppStore } from '@/store'
import { useSettingsDialogStore } from '@/store/settings-dialog-store'
import { HOST_GROUP_ID, HOST_GROUP_NAME } from '@/lib/server-groups'
import { sshService } from '@/services/ssh-service'
import { backend } from '@/services/api'
import { useTranslation, translate } from '@/i18n'
import { cn } from '@/lib/utils'
import { playSound, SoundType } from '@/lib/sound'
import {
  AlertTriangle,
  Eye,
  EyeOff,
  Loader2,
  Zap,
  Shield,
  RefreshCw,
  ChevronDown,
} from 'lucide-react'
import {
  getEnabledTargetTypes,
  getTargetTypeSpec,
  getProtocolSpec,
  getTargetCapabilities,
  getServerProtocols,
  inferServerProtocols,
  parseFileTransferConfig,
  parseLocalShellConfig,
} from '@/services/connection-targets'
import { InlineProxyEditor, InlineTunnelEditor } from '@/components/server/inline-network-config'
import { LogonScriptsTab } from './logon-scripts-tab'
import { Pkcs11IdentityPicker } from './pkcs11-identity-picker'
import type { LogonScriptsConfig } from '@/types'
import { getSerialParityOptions, getSerialStopBitOptions } from '@/lib/serial-utils'
import { SelectKeyDialog } from '@/components/server/select-key-dialog'

/** 自定义会话图标预设（P1-13），支持自由输入任意 emoji 覆盖 */
const SESSION_ICON_PRESETS = [
  '🖥️', '🐧', '🪟', '🍎', '🗄️', '☁️', '🌐', '🔒',
  '⚙️', '🚀', '🐳', '📦', '🧪', '🏢', '🛰️', '🔧',
]

import type {
  Server as ServerType,
  ProxyConfig,
  TunnelConfig,
  ServerKeyEntry,
  SerialPortInfo,
  SerialConfig,
  LocalShellProfile,
  FileTransferConfig,
  FileTransferEncoding,
  SessionLogFormat,
  X11EnvironmentProbe,
} from '@/types'
import type { AuthProfile, SshAgentIdentity, SshAgentStatus } from '@/services/api/types'

export type FormCategory = 'connection' | 'fileTransfer' | 'proxy' | 'tunnels' | 'logonScripts' | 'advanced'

export interface ServerFormDialogProps {
  open: boolean
  onClose: () => void
  onSaved?: (serverId: string) => void
  mode?: 'add' | 'edit'
  serverId?: string | null
  initialTargetType?: string
  /** 新建时预置所属分组（右键分组 → 新建服务器） */
  initialGroupId?: string | null
}

function parseProxyConfig(raw?: string | null): ProxyConfig | null {
  if (!raw || !raw.trim()) return null
  try {
    const p = JSON.parse(raw)
    return p && typeof p === 'object' && p.type ? (p as ProxyConfig) : null
  } catch {
    return null
  }
}

function parseTunnelsConfig(raw?: string | null): TunnelConfig[] {
  if (!raw || !raw.trim()) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

function parseKeysConfig(raw?: string | null, server?: ServerType): ServerKeyEntry[] {
  if (raw && raw.trim()) {
    try {
      const v = JSON.parse(raw)
      if (Array.isArray(v) && v.length > 0) return v
    } catch {
      // 解析失败则回退到下方默认列表
    }
  }
  if (server && (server.privateKeyPath || server.certificatePath)) {
    const fileName = server.privateKeyPath?.split(/[\\/]/).pop() || translate('srv_ext_default_private_key')
    return [
      {
        id: 'key-default',
        name: fileName.replace(/\.[^/.]+$/, ''),
        keyType: server.authType === 'certificate' ? 'certificate' : 'private',
        privateKeyPath: server.privateKeyPath || '',
        passphrase: '',
        certificatePath: server.certificatePath || '',
        createdAt: Date.now(),
      },
    ]
  }
  return []
}

function parseSerialConfig(raw?: string | null): SerialConfig {
  const defaultCfg: SerialConfig = {
    portName: 'COM1',
    baudRate: 115200,
    dataBits: 8,
    stopBits: 1,
    parity: 'none',
    flowControl: 'none',
    dtr: true,
    rts: true,
    encoding: 'utf-8',
    lineDelayMs: 0,
    newlineMode: 'auto',
    breakDurationMs: 250,
  }
  if (!raw) return defaultCfg
  try {
    const parsed = JSON.parse(raw)
    return {
      ...defaultCfg,
      ...parsed,
      baudRate: parsed.baudRate || 115200,
      stopBits: parsed.stopBits === 2 ? 2 : parsed.stopBits === 1.5 ? 1.5 : 1,
      parity: parsed.parity === 'odd' || parsed.parity === 'even' || parsed.parity === 'mark' || parsed.parity === 'space' ? parsed.parity : 'none',
      dtr: parsed.dtr ?? true,
      rts: parsed.rts ?? true,
      encoding: !parsed.encoding || ['default', 'system', 'auto'].includes(String(parsed.encoding).toLowerCase())
        ? 'utf-8'
        : parsed.encoding,
    }
  } catch {
    return defaultCfg
  }
}

/** 脱敏显示路径 */
function maskPath(path?: string): string {
  if (!path) return ''
  const parts = path.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 2) return path
  const filename = parts[parts.length - 1]
  if (path.startsWith('/')) return `/…/${filename}`
  if (/^[A-Za-z]:[\\/]/.test(path)) return `${parts[0]}\\…\\${filename}`
  return `…/${filename}`
}

/** 下拉可选 + 直接在输入框内展示标签胶囊的标签输入组件 */
function ServerTagInput({
  tags,
  allTags,
  onAddTag,
  onRemoveTag,
}: {
  tags: string[]
  allTags: string[]
  onAddTag: (tag: string) => void
  onRemoveTag: (tag: string) => void
}) {
  const { t } = useTranslation()
  const [inputVal, setInputVal] = useState('')
  const [isOpen, setIsOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // 过滤出未添加的已有标签
  const availableTags = useMemo(() => {
    const unselected = allTags.filter((t) => !tags.includes(t))
    if (!inputVal.trim()) return unselected
    return unselected.filter((t) =>
      t.toLowerCase().includes(inputVal.trim().toLowerCase())
    )
  }, [allTags, tags, inputVal])

  const handleAdd = (val: string) => {
    const trimmed = val.trim().slice(0, 32)
    if (tags.length >= 20) return
    if (trimmed && !tags.includes(trimmed)) {
      onAddTag(trimmed)
      setInputVal('')
      setIsOpen(false)
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (inputVal.trim()) {
        handleAdd(inputVal)
      }
    } else if (e.key === 'Backspace' && !inputVal && tags.length > 0) {
      // 输入框为空时按退格键，删除最后一个标签
      onRemoveTag(tags[tags.length - 1])
    } else if (e.key === 'Escape') {
      setIsOpen(false)
    }
  }

  // 点击外部关闭下拉
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  return (
    <div ref={containerRef} className={cn("flex-1 relative", isOpen && "z-30")}>
      {/* 直接在输入框内呈现已添加的标签胶囊 */}
      <div
        onClick={() => inputRef.current?.focus()}
        className="min-h-7 w-full flex flex-wrap items-center gap-1 px-2 py-0.5 rounded border border-input bg-background focus-within:ring-1 focus-within:ring-primary cursor-text text-xs shadow-2xs"
      >
        {/* 标签胶囊内嵌显示 */}
        {tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[11px] font-medium bg-primary/10 text-primary border border-primary/20 shrink-0 select-none"
          >
            {tag}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onRemoveTag(tag)
              }}
              className="hover:text-destructive text-muted-foreground ml-0.5 text-xs leading-none"
            >
              ×
            </button>
          </span>
        ))}

        {/* 输入框本体 */}
        <input
          ref={inputRef}
          value={inputVal}
          maxLength={32}
          disabled={tags.length >= 20}
          onChange={(e) => {
            setInputVal(e.target.value)
            setIsOpen(true)
          }}
          onFocus={() => setIsOpen(true)}
          onKeyDown={handleKeyDown}
          placeholder={
            tags.length >= 20
              ? t('srv_ext_tag_limit')
              : tags.length === 0
              ? t('srv_ext_tag_add_placeholder')
              : ''
          }
          className="flex-1 min-w-[70px] h-6 bg-transparent border-0 outline-none p-0 text-xs text-foreground placeholder:text-muted-foreground disabled:opacity-60"
        />

        {/* 右侧下拉箭头 */}
        {allTags.filter((tag) => !tags.includes(tag)).length > 0 && (
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation()
              setIsOpen((v) => !v)
              inputRef.current?.focus()
            }}
            className="text-muted-foreground hover:text-foreground px-1 py-0.5 rounded hover:bg-muted shrink-0"
          >
            <ChevronDown className={cn('h-3 w-3 transition-transform', isOpen && 'rotate-180')} />
          </button>
        )}
      </div>

      {/* 下拉候选菜单 */}
      {isOpen && availableTags.length > 0 && (
        <div className="absolute top-full mt-1 left-0 right-0 z-popup max-h-36 overflow-y-auto rounded-md border border-slate-200/90 dark:border-white/15 bg-popover text-popover-foreground shadow-xl p-1 space-y-0.5 animate-in fade-in-50">
          <div className="px-2 py-1 text-[10px] text-muted-foreground font-medium border-b border-border/40">
            {t('srv_ext_tag_existing_hint')}
          </div>
          {availableTags.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => handleAdd(tag)}
              className="w-full text-left px-2 py-1 rounded text-xs hover:bg-muted flex items-center justify-between text-foreground cursor-pointer"
            >
              <span>{tag}</span>
              <span className="text-[10px] text-primary">{t('srv_ext_tag_add_btn')}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function ServerFormDialog({
  open,
  onClose,
  onSaved,
  mode = 'add',
  serverId,
  initialTargetType = 'linux',
  initialGroupId,
}: ServerFormDialogProps) {
  const { t, language } = useTranslation()
  const { toast } = useToast()
  const { servers, addServer, updateServer, serverGroups, tags: catalogTags } = useAppStore()

  const isEditMode = mode === 'edit' && !!serverId
  const existingServer = useMemo(
    () => (serverId ? servers.find((s) => s.id === serverId) : null),
    [servers, serverId]
  )

  const [activeCategory, setActiveCategory] = useState<FormCategory>('connection')
  const [logonScriptsConfig, setLogonScriptsConfig] = useState<LogonScriptsConfig>({
    enabled: false,
    rules: [],
  })
  const [sessionLoggingEnabled, setSessionLoggingEnabled] = useState(false)
  const [sessionLoggingFormat, setSessionLoggingFormat] = useState<SessionLogFormat>('plain')
  const [sessionLoggingDir, setSessionLoggingDir] = useState('')
  const [sessionLoggingPattern, setSessionLoggingPattern] = useState('')

  // 表单字段状态
  const initialSpec = getTargetTypeSpec(initialTargetType)
  const [targetType, setTargetType] = useState<string>(initialTargetType)
  const [protocol, setProtocol] = useState<string>(initialSpec.supportedProtocols[0] || 'ssh')
  const [name, setName] = useState('')
  const [host, setHost] = useState('')
  const [port, setPort] = useState(String(initialSpec.defaultPort))
  const [username, setUsername] = useState(initialSpec.defaultUsername)
  const [authType, setAuthType] = useState<'password' | 'privateKey' | 'sshAgent' | 'certificate' | 'keyboardInteractive' | 'pkcs11' | 'gssapi'>(
    initialTargetType === 'linux' ? initialSpec.defaultAuthType : 'password'
  )
  const [authProfileId, setAuthProfileId] = useState('')
  const [authProfiles, setAuthProfiles] = useState<AuthProfile[]>([])
  const [password, setPassword] = useState('')
  const [privateKeyPath, setPrivateKeyPath] = useState('')
  const [privateKeyPassphrase, setPrivateKeyPassphrase] = useState('')
  const [agentIdentity, setAgentIdentity] = useState('')
  const [gssapiSpn, setGssapiSpn] = useState('')
  const [gssapiDelegate, setGssapiDelegate] = useState(false)
  const [gssapiPrincipal, setGssapiPrincipal] = useState('')
  const [certificatePath, setCertificatePath] = useState('')
  const [sshKeyId, setSshKeyId] = useState('')
  const [forwardAgent, setForwardAgent] = useState(false)
  const [x11Forwarding, setX11Forwarding] = useState(false)
  const [x11Probe, setX11Probe] = useState<X11EnvironmentProbe | null>(null)
  const [probingX11, setProbingX11] = useState(false)
  const [importingX11Addon, setImportingX11Addon] = useState(false)
  const [authKeys, setAuthKeys] = useState<ServerKeyEntry[]>([])
  // 打开弹窗时的 keys_config 快照：列表读取会脱敏 passphrase，未改动时不得回写覆盖库中的加密凭据
  const initialKeysConfigRef = useRef<string | null>(null)
  const [activeKeyId, setActiveKeyId] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [, setNewTagInput] = useState('')
  // 所属分组（空字符串 = 根目录/未分组）
  const [groupId, setGroupId] = useState('')
  const [notes, setNotes] = useState('')
  const [connectionTimeout, setConnectionTimeout] = useState('30')
  const [terminalType, setTerminalType] = useState('')
  // 自定义会话图标（emoji 或 data URL）
  const [sessionIcon, setSessionIcon] = useState('')
  const [rdpPort, setRdpPort] = useState('3389')
  const [vncPort, setVncPort] = useState('')
  const [vncPassword, setVncPassword] = useState('')
  const [showVncPassword, setShowVncPassword] = useState(false)
  // Phase 1-D：用户显式取消的附加协议。空数组表示未干预，保存行为与重构前完全一致。
  const [disabledProtocols, setDisabledProtocols] = useState<string[]>([])

  // 表单当前推断出的协议集合，展示与保存共用同一份规则
  const inferredProtocols = inferServerProtocols({
    targetType,
    protocol,
    sshPort: port,
    rdpPort,
    vncPort: targetType === 'windows' || targetType === 'linux' ? vncPort : undefined,
  })
  const primaryProtocol = inferredProtocols.includes('ssh') ? 'ssh' : inferredProtocols[0]
  // 主协议始终保留（后端 normalize_protocols 同样会把它加回数组）
  const enabledProtocols = inferredProtocols.filter(
    (p) => p === primaryProtocol || !disabledProtocols.includes(p),
  )
  const [bmcPort, setBmcPort] = useState('443')
  const [bmcAllowInvalidCerts, setBmcAllowInvalidCerts] = useState(false)
  const [proxyConfig, setProxyConfig] = useState<ProxyConfig | null>(null)
  const [tunnelsConfig, setTunnelsConfig] = useState<TunnelConfig[]>([])
  const [detectedOsType, setDetectedOsType] = useState<string | null>(null)
  const [detectedOsInfo, setDetectedOsInfo] = useState<string | null>(null)

  // 文件传输设置（SFTP / FTP / FTPS）
  const [ftProtocol, setFtProtocol] = useState<'auto' | 'sftp' | 'scp' | 'ftp' | 'ftps'>('sftp')
  const [ftPort, setFtPort] = useState('21')
  const [ftTlsMode, setFtTlsMode] = useState<'explicit' | 'implicit'>('explicit')
  const [ftUseServerCredentials, setFtUseServerCredentials] = useState(true)
  const [ftAnonymous, setFtAnonymous] = useState(false)
  const [ftUsername, setFtUsername] = useState('')
  const [ftPassword, setFtPassword] = useState('')
  const [showFtPassword, setShowFtPassword] = useState(false)
  const [ftTransferMode, setFtTransferMode] = useState<'passive' | 'active'>('passive')
  const [ftEncoding, setFtEncoding] = useState<FileTransferEncoding>('utf-8')
  const [ftAllowInvalidCerts, setFtAllowInvalidCerts] = useState(false)

  // 本地终端 (Local Shell) 参数状态
  const [localProfileId, setLocalProfileId] = useState('')
  const [localCwd, setLocalCwd] = useState('')
  const [availableLocalProfiles, setAvailableLocalProfiles] = useState<LocalShellProfile[]>([])

  // 串口 (Serial / COM) 参数状态
  const [serialPortName, setSerialPortName] = useState('COM1')
  const [serialBaudRate, setSerialBaudRate] = useState('115200')
  const [serialDataBits, setSerialDataBits] = useState<'5' | '6' | '7' | '8'>('8')
  const [serialStopBits, setSerialStopBits] = useState<'1' | '1.5' | '2'>('1')
  const [serialParity, setSerialParity] = useState<'none' | 'odd' | 'even' | 'mark' | 'space'>('none')
  const [serialFlowControl, setSerialFlowControl] = useState<'none' | 'software' | 'hardware'>('none')
  const [serialDtr, setSerialDtr] = useState(true)
  const [serialRts, setSerialRts] = useState(true)
  const [serialEncoding, setSerialEncoding] = useState('utf-8')
  const [serialLineDelay, setSerialLineDelay] = useState('0')
  const [serialCharDelay, setSerialCharDelay] = useState('0')
  const [serialNewlineMode, setSerialNewlineMode] = useState<'auto' | 'crlf' | 'lf' | 'cr' | 'raw'>('auto')
  const [serialBreakDuration, setSerialBreakDuration] = useState('250')
  const [serialLocalEcho, setSerialLocalEcho] = useState(false)
  const [availableSerialPorts, setAvailableSerialPorts] = useState<SerialPortInfo[]>([])
  const [loadingSerialPorts, setLoadingSerialPorts] = useState(false)

  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [, setShowPassphrase] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // 弹窗状态：选择私钥对话框
  const [selectKeyModalOpen, setSelectKeyModalOpen] = useState(false)
  const [selectedKeyIdInModal, setSelectedKeyIdInModal] = useState<string>('')

  // SSH Agent 状态
  const [agentIdentities, setAgentIdentities] = useState<SshAgentIdentity[]>([])
  const [, setAgentStatus] = useState<SshAgentStatus | null>(null)
  const [loadingAgent, setLoadingAgent] = useState(false)
  const testCooldownUntilRef = useRef(0)

  // 已有标签（合并标签目录与服务器已有标签，保证新建的空标签也可选）
  const allTags = useMemo(
    () => [...new Set<string>([...catalogTags, ...servers.flatMap((s) => s.tags || [])])].sort(),
    [catalogTags, servers],
  )

  // 分组选择改由 GroupTreeSelect（树形分组选择器）处理，不再需要扁平展平选项

  // 当前生效的私钥对象
  const activeKeyEntry = useMemo(
    () => authKeys.find((k) => k.id === activeKeyId),
    [authKeys, activeKeyId]
  )

  // 初始化数据回显
  // 以当前弹窗会话特征作为状态同步依据（模式、目标服务器 ID、更新时间戳、初始分组及类型）
  // 无论组件是条件渲染新挂载（open=true 首次渲染）还是由父组件复用且 open/serverId 发生变更，
  // 都能通过 prevSessionKey 准确触发初始化或回显，且避免 useEffect 级联渲染及 lint warning
  const sessionKey = open
    ? `${mode}:${serverId ?? 'new'}:${existingServer?.id ?? ''}:${existingServer?.updatedAt ?? ''}:${initialGroupId ?? ''}:${initialTargetType}`
    : ''
  const [prevSessionKey, setPrevSessionKey] = useState('')
  if (sessionKey !== prevSessionKey) {
    setPrevSessionKey(sessionKey)
    if (open) {
      initialKeysConfigRef.current = isEditMode && existingServer ? (existingServer.keysConfig || null) : null
      setActiveCategory('connection')
      setValidationError(null)
      setError(null)
      setShowPassword(false)
      setShowVncPassword(false)
      setShowPassphrase(false)

      if (isEditMode) {
        if (existingServer) {
          const isWindows = existingServer.targetType === 'windows'
          const serverProtocol = existingServer.targetType === 'bmc'
            ? 'redfish'
            : existingServer.protocol || (isWindows ? 'rdp' : 'ssh')

          let winSshPort = ''
          let winRdpPort = ''
          if (isWindows) {
            // allowEmpty：空数组要走下方「按端口推断」的旧分支，不能补主协议
            const protocolsArr = getServerProtocols(existingServer, { allowEmpty: true })
            const hasSshConfigured = protocolsArr.length > 0
              ? protocolsArr.includes('ssh')
              : (existingServer.protocol === 'ssh' || (existingServer.port > 0 && existingServer.port !== 3389))
            const hasRdpConfigured = protocolsArr.length > 0
              ? protocolsArr.includes('rdp')
              : (existingServer.protocol === 'rdp' || (existingServer.rdpPort && existingServer.rdpPort > 0) || existingServer.port === 3389)

            if (hasSshConfigured) {
              if (existingServer.port && existingServer.port > 0 && (existingServer.port !== existingServer.rdpPort || existingServer.protocol === 'ssh')) {
                winSshPort = String(existingServer.port)
              } else if (existingServer.protocol === 'ssh' && existingServer.port > 0) {
                winSshPort = String(existingServer.port)
              }
            }

            if (hasRdpConfigured) {
              if (existingServer.rdpPort && existingServer.rdpPort > 0) {
                winRdpPort = String(existingServer.rdpPort)
              } else if (existingServer.protocol === 'rdp' && existingServer.port > 0) {
                winRdpPort = String(existingServer.port)
              } else if (existingServer.rdpPort === undefined) {
                winRdpPort = '3389'
              }
            }

            if (!winSshPort && !winRdpPort) {
              if (existingServer.port && existingServer.port > 0) {
                winSshPort = String(existingServer.port)
              } else if (existingServer.rdpPort && existingServer.rdpPort > 0) {
                winRdpPort = String(existingServer.rdpPort)
              }
            }
          }

          const isPasswordOnlyTarget = isWindows ? !winSshPort : serverProtocol !== 'ssh'
          const supportsAuthProfileOnLoad = isWindows
            ? Boolean(winSshPort || winRdpPort)
            : serverProtocol === 'ssh'

          // Phase 1-D：把已保存的协议声明回填成「用户取消的附加协议」，
          // 否则下次编辑保存会把用户的选择悄悄恢复成按端口推断的全集。
          if (isWindows) {
            const declared = getServerProtocols(existingServer, { allowEmpty: true })
            const inferred = inferServerProtocols({
              targetType: 'windows', sshPort: winSshPort, rdpPort: winRdpPort,
            })
            const primary = inferred.includes('ssh') ? 'ssh' : inferred[0]
            setDisabledProtocols(
              declared.length > 0
                ? inferred.filter((p) => p !== primary && !declared.includes(p))
                : [],
            )
          } else {
            setDisabledProtocols([])
          }

          const normalizedTarget = existingServer.targetType === 'unix' || existingServer.targetType === 'xinchuang' ? 'linux' : (existingServer.targetType || 'linux')
          const declaredProtos = getServerProtocols(existingServer, { allowEmpty: true })
          const isLinuxPureVnc = normalizedTarget === 'linux' && (serverProtocol === 'vnc' || (declaredProtos.length > 0 && !declaredProtos.includes('ssh') && declaredProtos.includes('vnc')))
          setTargetType(normalizedTarget)
          setProtocol(isWindows ? (winSshPort ? 'ssh' : 'rdp') : serverProtocol)
          setName(existingServer.name || '')
          setHost(existingServer.host || '')
          setPort(
            isWindows
              ? winSshPort
              : isLinuxPureVnc
                ? ''
                : String(
                    serverProtocol === 'rdp'
                      ? (existingServer.rdpPort || 3389)
                      : serverProtocol === 'redfish'
                        ? (existingServer.bmcPort || 443)
                        : (existingServer.port || 22)
                  )
          )
          setRdpPort(isWindows ? winRdpPort : String(existingServer.rdpPort || 3389))
          const hasVncConfigured = getServerProtocols(existingServer, { allowEmpty: true }).includes('vnc') || existingServer.protocol === 'vnc'
          setVncPort(hasVncConfigured ? String(existingServer.vncPort || (existingServer.protocol === 'vnc' ? existingServer.port : 5900) || 5900) : '')
          setUsername(existingServer.username || '')
          setAuthType(
            (isPasswordOnlyTarget
              ? 'password'
              : existingServer.authType || 'password') as 'password' | 'privateKey' | 'sshAgent' | 'certificate' | 'keyboardInteractive' | 'pkcs11' | 'gssapi'
          )
          setAuthProfileId(supportsAuthProfileOnLoad ? existingServer.authProfileId || '' : '')
          setPassword('') // 编辑时不回显密码
          setVncPassword('') // 编辑时不回显 VNC 密码
          setPrivateKeyPath(isPasswordOnlyTarget ? '' : existingServer.privateKeyPath || '')
          setPrivateKeyPassphrase('')
          setAgentIdentity(isPasswordOnlyTarget ? '' : existingServer.agentIdentity || '')
          if (!isPasswordOnlyTarget && existingServer.authType === 'gssapi' && existingServer.agentIdentity) {
            try {
              const parsed = JSON.parse(existingServer.agentIdentity) as { spn?: string; delegate?: boolean; principal?: string }
              setGssapiSpn(parsed.spn || '')
              setGssapiDelegate(Boolean(parsed.delegate))
              setGssapiPrincipal(parsed.principal || '')
            } catch {
              setGssapiSpn(existingServer.agentIdentity)
              setGssapiDelegate(false)
              setGssapiPrincipal('')
            }
          } else {
            setGssapiSpn('')
            setGssapiDelegate(false)
            setGssapiPrincipal('')
          }
          setCertificatePath(isPasswordOnlyTarget ? '' : existingServer.certificatePath || '')
          setSshKeyId(isPasswordOnlyTarget ? '' : existingServer.sshKeyId || '')
          setForwardAgent(existingServer.forwardAgent === true)
          setX11Forwarding(existingServer.x11Forwarding === true)
          setX11Probe(null)

          const parsedKeys = parseKeysConfig(existingServer.keysConfig, existingServer)
          setAuthKeys(parsedKeys)
          if (parsedKeys.length > 0) {
            const found = parsedKeys.find((k) => k.privateKeyPath === existingServer.privateKeyPath)
            const activeId = found ? found.id : parsedKeys[0].id
            setActiveKeyId(activeId)
            setSelectedKeyIdInModal(activeId)
          } else {
            setActiveKeyId('')
            setSelectedKeyIdInModal('')
          }

          const safeTags = (() => {
            // 历史数据可能存的是 JSON 字符串，运行时做双形态兼容
            const rawTags = existingServer.tags as unknown as string[] | string
            if (Array.isArray(rawTags)) return rawTags
            if (typeof rawTags === 'string' && rawTags.trim()) {
              try {
                const parsed = JSON.parse(rawTags)
                return Array.isArray(parsed) ? parsed : []
              } catch {
                return []
              }
            }
            return []
          })()
          setTags(safeTags)
          setGroupId(existingServer.groupId || '')
          setDetectedOsType(existingServer.osType || null)
          setDetectedOsInfo(existingServer.osInfo || null)
          setNotes(existingServer.notes || '')
          setConnectionTimeout(String(existingServer.connectionTimeout || 30))
          setTerminalType(existingServer.terminalType || '')
          setSessionIcon(existingServer.icon || '')
          if (!isWindows) {
            setRdpPort(String(existingServer.rdpPort || 3389))
          }
      setBmcPort(String(existingServer.bmcPort || 443))
      setBmcAllowInvalidCerts((existingServer.tlsAllowInvalidCerts ?? existingServer.bmcAllowInvalidCerts) === true)
      setProxyConfig(parseProxyConfig(existingServer.proxyConfig))
      setTunnelsConfig(parseTunnelsConfig(existingServer.tunnelsConfig))

      if (existingServer.logonScriptsConfig) {
        try {
          const lsc = JSON.parse(existingServer.logonScriptsConfig)
          setLogonScriptsConfig({
            enabled: Boolean(lsc.enabled),
            mode: lsc.mode || 'rules',
            inheritGlobal: Boolean(lsc.inheritGlobal),
            timeoutPolicy: lsc.timeoutPolicy || 'ignore',
            rules: Array.isArray(lsc.rules) ? lsc.rules : [],
            parameters: Array.isArray(lsc.parameters) ? lsc.parameters : [],
            customScript: typeof lsc.customScript === 'string' ? lsc.customScript : '',
          })
        } catch {
          setLogonScriptsConfig({ enabled: false, rules: [] })
        }
      } else {
        setLogonScriptsConfig({ enabled: false, rules: [] })
      }

      if (existingServer.sessionLoggingConfig) {
        try {
          const slc = JSON.parse(existingServer.sessionLoggingConfig)
          setSessionLoggingEnabled(Boolean(slc.enabled))
          setSessionLoggingFormat(slc.format || 'plain')
          setSessionLoggingDir(slc.directory || '')
          setSessionLoggingPattern(slc.fileNamePattern || '')
        } catch {
          setSessionLoggingEnabled(false)
          setSessionLoggingFormat('plain')
          setSessionLoggingDir('')
          setSessionLoggingPattern('')
        }
      } else {
        setSessionLoggingEnabled(false)
        setSessionLoggingFormat('plain')
        setSessionLoggingDir('')
        setSessionLoggingPattern('')
      }

      const ftCfg = parseFileTransferConfig(existingServer.fileTransferConfig)
      if (ftCfg) {
        setFtProtocol(ftCfg.protocol || 'sftp')
        setFtPort(String(ftCfg.port || (ftCfg.protocol === 'ftps' && ftCfg.tlsMode === 'implicit' ? 990 : 21)))
        setFtTlsMode(ftCfg.tlsMode || 'explicit')
        setFtUseServerCredentials(ftCfg.useServerCredentials ?? true)
        setFtAnonymous(ftCfg.anonymous ?? false)
        setFtUsername(ftCfg.username || '')
        setFtPassword('')
        setFtTransferMode(ftCfg.transferMode || 'passive')
        setFtEncoding(ftCfg.encoding || 'utf-8')
        setFtAllowInvalidCerts(ftCfg.allowInvalidCerts ?? false)
      } else {
        setFtProtocol('sftp')
        setFtPort('21')
        setFtTlsMode('explicit')
        setFtUseServerCredentials(true)
        setFtAnonymous(false)
        setFtUsername('')
        setFtPassword('')
        setFtTransferMode('passive')
        setFtEncoding('utf-8')
        setFtAllowInvalidCerts(false)
      }

      if (existingServer.targetType === 'serial' || existingServer.protocol === 'serial') {
        const sc = parseSerialConfig(existingServer.serialConfig)
        setSerialPortName(sc.portName || existingServer.host || 'COM1')
        setSerialBaudRate(String(sc.baudRate || existingServer.port || 115200))
        setSerialDataBits(String(sc.dataBits || 8) as '5' | '6' | '7' | '8')
        setSerialStopBits(String(sc.stopBits || 1) as '1' | '1.5' | '2')
        setSerialParity(sc.parity || 'none')
        setSerialFlowControl(sc.flowControl || 'none')
        setSerialDtr(sc.dtr ?? true)
        setSerialRts(sc.rts ?? true)
        setSerialEncoding(sc.encoding || 'utf-8')
        setSerialLineDelay(String(sc.lineDelayMs ?? 0))
        setSerialCharDelay(String(sc.charDelayMs ?? 0))
        setSerialNewlineMode(sc.newlineMode || 'auto')
        setSerialBreakDuration(String(sc.breakDurationMs ?? 250))
        setSerialLocalEcho(sc.localEcho === true)
      }

      if (existingServer.targetType === 'local' || existingServer.protocol === 'local') {
        const lc = parseLocalShellConfig(existingServer.credentialsConfig)
        setLocalProfileId(lc.profileId || '')
        setLocalCwd(lc.cwd || '')
      } else {
        setLocalProfileId('')
        setLocalCwd('')
      }
    }
  } else {
    // 新建模式
      const isWin = initialTargetType === 'windows'
      const spec = getTargetTypeSpec(initialTargetType)
      setTargetType(initialTargetType === 'unix' || initialTargetType === 'xinchuang' ? 'linux' : initialTargetType)
      setProtocol(isWin ? 'rdp' : (spec.supportedProtocols[0] || 'ssh'))
      setName('')
      setHost('')
      setPort(isWin ? '' : String(spec.defaultPort))
      setUsername(spec.defaultUsername)
      setAuthType(initialTargetType === 'linux' ? spec.defaultAuthType : 'password')
      setAuthProfileId('')
      setPassword('')
      setPrivateKeyPath('')
      setPrivateKeyPassphrase('')
      setAgentIdentity('')
      setGssapiSpn('')
      setGssapiDelegate(false)
      setGssapiPrincipal('')
      setCertificatePath('')
      setSshKeyId('')
      setForwardAgent(false)
      setX11Forwarding(false)
      setX11Probe(null)
      setAuthKeys([])
      setActiveKeyId('')
      setSelectedKeyIdInModal('')
      setTags([])
      setGroupId(initialGroupId ?? '')
      setNotes('')
      setConnectionTimeout('30')
      setTerminalType('')
      setSessionIcon('')
      setDisabledProtocols([])
      setRdpPort(isWin ? '3389' : '3389')
      setVncPort('')
      setVncPassword('')
      setBmcPort('443')
      setProxyConfig(null)
      setTunnelsConfig([])
      const globalTpl = useAppStore.getState().globalLogonScriptsConfig
      if (globalTpl?.enabled) {
        setLogonScriptsConfig({
          ...globalTpl,
          rules: (globalTpl.rules || []).map((r) => ({ ...r, id: crypto.randomUUID() })),
          parameters: (globalTpl.parameters || []).map((p) => ({ ...p })),
          inheritGlobal: false,
        })
      } else {
        setLogonScriptsConfig({ enabled: false, rules: [] })
      }
      setSessionLoggingEnabled(false)
      setSessionLoggingFormat('plain')
      setSessionLoggingDir('')
      setSessionLoggingPattern('')
      setFtProtocol('sftp')
      setFtPort('21')
      setFtTlsMode('explicit')
      setFtUseServerCredentials(true)
      setFtAnonymous(false)
      setFtUsername('')
      setFtPassword('')
      setFtTransferMode('passive')
      setFtEncoding('utf-8')
      setFtAllowInvalidCerts(false)
      setSerialPortName('COM1')
      setSerialBaudRate('115200')
      setSerialDataBits('8')
      setSerialStopBits('1')
      setSerialParity('none')
      setSerialFlowControl('none')
      setSerialDtr(true)
      setSerialRts(true)
      setSerialEncoding('utf-8')
      setSerialLineDelay('0')
      setSerialCharDelay('0')
      setSerialNewlineMode('auto')
      setSerialBreakDuration('250')
      setSerialLocalEcho(false)
      setLocalProfileId('')
      setLocalCwd('')
    }
    }
  }

  // 扫描系统可用串口列表
  const loadSerialPorts = useCallback(async () => {
    setLoadingSerialPorts(true)
    try {
      const ports = await sshService.listSerialPorts()
      setAvailableSerialPorts(ports)
      if (ports.length > 0) {
        setSerialPortName((prev) => (prev ? prev : ports[0].portName))
      }
    } catch (e) {
      console.error('Failed to list serial ports:', e)
    } finally {
      setLoadingSerialPorts(false)
    }
  }, [])

  // 打开表单或全局凭证变化时刷新可选全局身份凭证
  useEffect(() => {
    if (!open) return
    let cancelled = false
    const refreshProfiles = () => {
      sshService.listAuthProfiles()
        .then((list) => {
          if (!cancelled) setAuthProfiles(list)
        })
        .catch(() => {})
    }
    refreshProfiles()
    window.addEventListener('qshell:auth-profiles-changed', refreshProfiles)
    return () => {
      cancelled = true
      window.removeEventListener('qshell:auth-profiles-changed', refreshProfiles)
    }
  }, [open])

  // 加载 SSH Agent 身份
  const loadAgentIdentities = useCallback(async () => {
    setLoadingAgent(true)
    try {
      const status = await sshService.testSshAgent()
      setAgentStatus(status)
      if (status.available) {
        const identities = await sshService.listAgentIdentities()
        setAgentIdentities(identities)
      } else {
        setAgentIdentities([])
      }
    } catch (e) {
      setAgentStatus({ available: false, platform: 'unknown', message: (e as Error).message })
      setAgentIdentities([])
    } finally {
      setLoadingAgent(false)
    }
  }, [])

  // 弹窗打开时按当前目标类型预加载串口列表（初始即 serial 时同样生效）
  useEffect(() => {
    if (!open || targetType !== 'serial') return
    void loadSerialPorts()
  }, [open, sessionKey, targetType, loadSerialPorts])

  // 弹窗打开且目标类型为本地终端时，探测系统可用 Shell 列表
  useEffect(() => {
    if (!open || targetType !== 'local') return
    void sshService
      .listLocalShellProfiles()
      .then((profiles) => setAvailableLocalProfiles(profiles))
      .catch(() => {})
  }, [open, sessionKey, targetType])

  // 认证方式切到 SSH Agent 时自动拉取身份，无需手动点「刷新」
  useEffect(() => {
    if (!open || authType !== 'sshAgent') return
    void loadAgentIdentities()
  }, [open, sessionKey, authType, loadAgentIdentities])

  // 切换目标类型
  const handleTargetTypeChange = (newType: string) => {
    const isWin = newType === 'windows'
    const spec = getTargetTypeSpec(newType)
    setActiveCategory('connection')
    setDisabledProtocols([])
    setTargetType(newType)
    const defaultProto = spec.supportedProtocols[0] || 'ssh'
    setProtocol(isWin ? 'rdp' : defaultProto)
    setPort(isWin ? '' : String(spec.defaultPort))
    setRdpPort(isWin ? '3389' : '3389')
    setVncPort('')
    if (!isEditMode || !username.trim() || ['root', 'Administrator', 'admin', 'serial', 'vnc'].includes(username.trim())) {
      setUsername(spec.defaultUsername)
    }
    // 保存时仅在协议含 ssh/rdp 时写入 authProfileId；切到不支持凭证的目标类型时必须清空，
    // 否则残留的 authProfileId 会绕过用户名/密码必填校验，但保存时又被丢弃，存出无凭据配置。
    const nextProtocols = spec.supportedProtocols || []
    if (!nextProtocols.includes('ssh') && !nextProtocols.includes('rdp')) {
      setAuthProfileId('')
    }
    if (newType === 'windows' || newType === 'bmc' || newType === 'serial' || newType === 'local' || newType === 'esxi' || newType === 'kubernetes') {
      setAuthType('password')
    } else if (!isEditMode) {
      setAuthType(spec.defaultAuthType)
    }
    if (isWin && ftProtocol === 'scp') {
      setFtProtocol('sftp')
    }
    // 串口列表由上面的 useEffect 统一加载，避免切换时重复扫描
  }

  // 协议切换时同步默认端口与认证方式，避免 Windows 在 RDP/SSH 间切换后
  // 仍携带错误端口或隐藏的 SSH 凭据。
  const handleProtocolChange = (newProtocol: string) => {
    setProtocol(newProtocol)
    setDisabledProtocols([])
    const protocolSpec = getProtocolSpec(newProtocol)
    const nextPort = newProtocol === 'rdp' && targetType === 'windows'
      ? (parseInt(rdpPort) || protocolSpec.defaultPort)
      : newProtocol === 'redfish'
        ? (parseInt(bmcPort) || protocolSpec.defaultPort)
        : protocolSpec.defaultPort
    setPort(String(nextPort))
    if (newProtocol === 'rdp') setRdpPort(String(nextPort))
    if (newProtocol === 'redfish') setBmcPort(String(nextPort))
    if (newProtocol !== 'ssh') {
      setAuthType('password')
    }
    // 协议切到既非 ssh 也非 rdp 时，凭证绑定不会被保存，同步清空避免校验绕过
    if (newProtocol !== 'ssh' && newProtocol !== 'rdp') {
      setAuthProfileId('')
    }
    if (newProtocol !== 'ssh' && (activeCategory === 'proxy' || activeCategory === 'tunnels')) {
      setActiveCategory('connection')
    }
  }

  // 标签增删
  const handleAddTag = (tagToAdd: string) => {
    const trimmed = tagToAdd.trim().slice(0, 32)
    if (tags.length >= 20) return
    if (trimmed && !tags.includes(trimmed)) {
      setTags([...tags, trimmed])
    }
    setNewTagInput('')
  }
  const handleRemoveTag = (tagToRemove: string) => {
    setTags(tags.filter((t) => t !== tagToRemove))
  }

  // 打开 "选择私钥" 模态框
  const handleOpenSelectKeyDialog = () => {
    setSelectedKeyIdInModal(activeKeyId || (authKeys[0]?.id || ''))
    setSelectKeyModalOpen(true)
  }

  // 测试连接
  const handleTestConnection = async () => {
    const now = Date.now()
    if (now < testCooldownUntilRef.current) {
      const waitSeconds = Math.ceil((testCooldownUntilRef.current - now) / 1000)
      toast.info(t('srv_ext_test_cooldown', { seconds: waitSeconds }), 1800)
      return
    }

    if (targetType === 'local') {
      toast.info(t('srv_ext_test_local_not_needed'), 2200)
      return
    }

    if (targetType === 'serial') {
      if (!serialPortName.trim()) {
        toast.warning(t('srv_ext_test_serial_select_port'), 3000)
        return
      }
      testCooldownUntilRef.current = now + 3000
      setTesting(true)
      try {
        const baudNum = Math.min(12_000_000, Math.max(1, parseInt(serialBaudRate) || 115200))
        const dataBitsNum = parseInt(serialDataBits) || 8
        const stopBitsNum = parseFloat(serialStopBits) || 1
        const res = await sshService.testSerialPort(
          serialPortName.trim(),
          baudNum,
          dataBitsNum,
          stopBitsNum,
          serialParity,
          serialFlowControl
        )
        if (res.success) {
          playSound(SoundType.Confirm)
          toast.success(res.message || t('srv_ext_test_serial_ok', { port: serialPortName }), 3000)
        } else {
          playSound(SoundType.Warn)
          toast.error(`${t('srv_ext_test_serial_failed')}: ${res.error || t('srv_ext_test_serial_cannot_open')}`, 4500)
        }
      } catch (e) {
        playSound(SoundType.Warn)
        toast.error(`${t('srv_ext_test_serial_error')}: ${e instanceof Error ? e.message : String(e)}`, 4000)
      } finally {
        setTesting(false)
      }
      return
    }

    if (activeCategory === 'fileTransfer' && (ftProtocol === 'ftp' || ftProtocol === 'ftps')) {
      if (!host.trim()) {
        toast.warning(t('srv_ext_enter_host_first'))
        return
      }
      testCooldownUntilRef.current = now + 3000
      setTesting(true)
      try {
        const testRes = await sshService.testFtpConnection({
          serverId: isEditMode && serverId ? serverId : undefined,
          host: host.trim(),
          port: parseInt(ftPort) || (ftProtocol === 'ftps' && ftTlsMode === 'implicit' ? 990 : 21),
          protocol: ftProtocol,
          tlsMode: ftTlsMode,
          useServerCredentials: ftUseServerCredentials,
          anonymous: ftAnonymous,
          username: ftUseServerCredentials ? username.trim() : (ftAnonymous ? 'anonymous' : ftUsername.trim()),
          password: ftUseServerCredentials ? password : (ftAnonymous ? '' : ftPassword),
          serverPassword: password || undefined,
          transferMode: ftTransferMode,
          encoding: ftEncoding,
          allowInvalidCerts: ftAllowInvalidCerts,
        })
        if (testRes.success) {
          playSound(SoundType.Confirm)
          toast.success(testRes.message || t('srv_ext_test_ftp_ok'), 3000)
        } else {
          playSound(SoundType.Warn)
          toast.error(`${t('srv_ext_test_ftp_failed')}: ${testRes.error || testRes.message || t('srv_ext_test_ftp_timeout')}`, 5000)
        }
      } catch (e) {
        playSound(SoundType.Warn)
        toast.error(`${t('srv_ext_test_ftp_error')}: ${e instanceof Error ? e.message : String(e)}`, 4500)
      } finally {
        setTesting(false)
      }
      return
    }

    testCooldownUntilRef.current = now + 3000
    setTesting(true)
    try {
      if (targetType === 'bmc' || protocol === 'redfish') {
        const result = await sshService.testBmcConnectionWithConfig({
          id: isEditMode && serverId ? serverId : undefined,
          host: host.trim(),
          port: parseInt(port) || 443,
          username: username.trim(),
          password: password || undefined,
          connectionTimeout: parseInt(connectionTimeout) || 30,
          bmcAllowInvalidCerts,
          tlsAllowInvalidCerts: bmcAllowInvalidCerts,
        })
        if (result.success) {
          toast.success(result.message || t('srv_ext_test_redfish_ok'), 3000)
        } else {
          toast.error(result.error || result.message || t('srv_ext_test_bmc_failed'), 5000)
        }
        return
      }

      // Phase 2-C：Kubernetes 走 API Server + Bearer Token 测试连接
      if (targetType === 'kubernetes' || protocol === 'k8s') {
        const result = await sshService.testK8sConnectionWithConfig({
          id: isEditMode && serverId ? serverId : undefined,
          host: host.trim(),
          port: parseInt(port) || 6443,
          token: password || undefined,
          connectionTimeout: parseInt(connectionTimeout) || 30,
          tlsAllowInvalidCerts: bmcAllowInvalidCerts,
        })
        if (result.success) {
          playSound(SoundType.Confirm)
          toast.success(result.message || t('srv_ext_test_k8s_ok'), 3000)
        } else {
          playSound(SoundType.Warn)
          toast.error(result.error || result.message || t('srv_ext_test_k8s_failed'), 5000)
        }
        return
      }

      // Phase 2-B：ESXi / vCenter 走 HTTPS REST 测试连接，不能落入 SSH 测试链路
      if (targetType === 'esxi' || protocol === 'https') {
        const result = await sshService.testEsxiConnectionWithConfig({
          id: isEditMode && serverId ? serverId : undefined,
          host: host.trim(),
          port: parseInt(port) || 443,
          username: username.trim(),
          password: password || undefined,
          connectionTimeout: parseInt(connectionTimeout) || 30,
          tlsAllowInvalidCerts: bmcAllowInvalidCerts,
        })
        if (result.success) {
          playSound(SoundType.Confirm)
          toast.success(result.message || t('srv_ext_test_esxi_ok'), 3000)
        } else {
          playSound(SoundType.Warn)
          toast.error(result.error || result.message || t('srv_ext_test_esxi_failed'), 5000)
        }
        return
      }

      if ((targetType === 'linux' || targetType === 'windows') && !port.trim() && (targetType !== 'windows' || !rdpPort.trim()) && vncPort.trim()) {
        const vncRes = await backend?.vnc.testConnection({
          host: host.trim(),
          port: parseInt(vncPort.trim(), 10) || 5900,
          timeout: parseInt(connectionTimeout) || 15,
        })
        if (vncRes?.success) {
          playSound(SoundType.Confirm)
          toast.success(vncRes.message || t('srv_ext_test_vnc_ok'), 3000)
        } else {
          playSound(SoundType.Warn)
          toast.error(vncRes?.error || t('srv_ext_test_vnc_failed'), 4500)
        }
        return
      }

      if (targetType === 'windows') {
        const hasSsh = port.trim() !== ''
        const hasRdp = rdpPort.trim() !== ''
        const hasVnc = vncPort.trim() !== ''
        if (!hasSsh && !hasRdp && !hasVnc) {
          toast.warning(t('srv_ext_enable_protocol_port'))
          return
        }
        const okParts: string[] = []
        const errParts: string[] = []

        if (hasSsh) {
          const config = {
            id: isEditMode && serverId ? serverId : undefined,
            host: host.trim(),
            port: parseInt(port.trim(), 10) || 22,
            username: username.trim(),
            authType,
            password: authType === 'password' || authType === 'gssapi' ? password || undefined : undefined,
            privateKeyPath:
              authType === 'privateKey' || authType === 'certificate' || authType === 'pkcs11'
                ? privateKeyPath || existingServer?.privateKeyPath
                : undefined,
            privateKeyPassphrase:
              authType === 'privateKey' || authType === 'certificate' || authType === 'pkcs11'
                ? privateKeyPassphrase || undefined
                : undefined,
            agentIdentity:
              authType === 'sshAgent' || authType === 'pkcs11'
                ? agentIdentity || existingServer?.agentIdentity
                : authType === 'gssapi'
                  ? (gssapiSpn.trim() || gssapiDelegate || gssapiPrincipal.trim()
                      ? JSON.stringify({ spn: gssapiSpn.trim() || undefined, delegate: gssapiDelegate, principal: gssapiPrincipal.trim() || undefined })
                      : undefined)
                  : undefined,
            certificatePath:
              authType === 'certificate' ? certificatePath || existingServer?.certificatePath : undefined,
            connectionTimeout: parseInt(connectionTimeout) || 30,
            targetType: 'windows',
            protocol: 'ssh',
            sshKeyId: sshKeyId || undefined,
            authProfileId: authProfileId || undefined,
          }
          const result = await sshService.testConnectWithConfig(config)
          if (result.success !== false) {
            if (result.osType) setDetectedOsType(result.osType)
            if (result.osInfo) setDetectedOsInfo(result.osInfo)
            const osBadge = result.osInfo ? ` (${result.osInfo})` : (result.osType ? ` [${result.osType}]` : '')
            okParts.push(`SSH (${port.trim() || 22}): ${result.message || t('srv_ext_test_ok_short')}${osBadge}`)
          } else {
            errParts.push(`SSH (${port.trim() || 22}): ${result.error || result.message || t('srv_ext_test_failed_short')}`)
          }
        }

        if (hasRdp) {
          const config = {
            id: isEditMode && serverId ? serverId : undefined,
            host: host.trim(),
            port: parseInt(rdpPort.trim(), 10) || 3389,
            username: username.trim(),
            authType: 'password' as const,
            connectionTimeout: parseInt(connectionTimeout) || 30,
            targetType: 'windows',
            protocol: 'rdp',
          }
          const result = await sshService.testConnectWithConfig(config)
          if (result.success !== false) {
            okParts.push(`RDP (${rdpPort.trim() || 3389}): ${result.message || t('srv_ext_test_rdp_ok')}`)
          } else {
            errParts.push(`RDP (${rdpPort.trim() || 3389}): ${result.error || result.message || t('srv_ext_test_rdp_failed')}`)
          }
        }

        if (hasVnc) {
          const vPort = parseInt(vncPort.trim(), 10) || 5900
          const vncRes = await backend?.vnc.testConnection({
            host: host.trim(),
            port: vPort,
            timeout: parseInt(connectionTimeout) || 15,
          })
          if (vncRes?.success) {
            okParts.push(`VNC (${vPort}): ${vncRes.message || t('srv_ext_test_vnc_handshake_ok')}`)
          } else {
            errParts.push(`VNC (${vPort}): ${vncRes?.error || t('srv_ext_test_failed_short')}`)
          }
        }

        if (errParts.length === 0) {
          playSound(SoundType.Confirm)
          toast.success(okParts.join(' · '), 3500)
        } else {
          playSound(SoundType.Warn)
          toast.error([...errParts, ...okParts].join(' · '), 5000)
        }
        return
      }

      const config = {
        id: isEditMode && serverId ? serverId : undefined,
        host: host.trim(),
        port: parseInt(port) || getProtocolSpec(protocol).defaultPort,
        username: username.trim(),
        authType,
        password: authType === 'password' || authType === 'gssapi' ? password || undefined : undefined,
        privateKeyPath:
          authType === 'privateKey' || authType === 'certificate' || authType === 'pkcs11'
            ? privateKeyPath || existingServer?.privateKeyPath
            : undefined,
        privateKeyPassphrase:
          authType === 'privateKey' || authType === 'certificate' || authType === 'pkcs11'
            ? privateKeyPassphrase || undefined
            : undefined,
        agentIdentity:
          authType === 'sshAgent' || authType === 'pkcs11'
            ? agentIdentity || existingServer?.agentIdentity
            : authType === 'gssapi'
              ? (gssapiSpn.trim() || gssapiDelegate || gssapiPrincipal.trim()
                  ? JSON.stringify({ spn: gssapiSpn.trim() || undefined, delegate: gssapiDelegate, principal: gssapiPrincipal.trim() || undefined })
                  : undefined)
              : undefined,
        certificatePath:
          authType === 'certificate' ? certificatePath || existingServer?.certificatePath : undefined,
        connectionTimeout: parseInt(connectionTimeout) || 30,
        targetType,
        protocol,
        sshKeyId: sshKeyId || undefined,
        authProfileId: authProfileId || undefined,
        proxyConfig: protocol === 'ssh' && proxyConfig
          ? JSON.stringify(proxyConfig)
          : undefined,
      }
      const result = await sshService.testConnectWithConfig(config)
      const success = result.success !== false
      if (targetType === 'linux' && vncPort.trim()) {
        const vPort = parseInt(vncPort.trim(), 10) || 5900
        const vncRes = await backend?.vnc.testConnection({
          host: host.trim(),
          port: vPort,
          timeout: parseInt(connectionTimeout) || 15,
        })
        const osBadge = result.osInfo ? ` (${result.osInfo})` : (result.osType ? ` [${result.osType}]` : '')
        if (success && result.osType) setDetectedOsType(result.osType)
        if (success && result.osInfo) setDetectedOsInfo(result.osInfo)
        const sshPart = success
          ? `SSH (${port.trim() || 22}): ${result.message || t('srv_ext_test_ok_short')}${osBadge}`
          : `SSH (${port.trim() || 22}): ${result.error || result.message || t('srv_ext_test_failed_short')}`
        const vncPart = vncRes?.success
          ? `VNC (${vPort}): ${vncRes.message || t('srv_ext_test_vnc_handshake_ok')}`
          : `VNC (${vPort}): ${vncRes?.error || t('srv_ext_test_failed_short')}`
        if (success && vncRes?.success) {
          playSound(SoundType.Confirm)
          toast.success(`${sshPart} · ${vncPart}`, 3500)
        } else if (success && !vncRes?.success) {
          playSound(SoundType.Warn)
          toast.warning(`${sshPart} · ${vncPart}`, 5000)
        } else {
          playSound(SoundType.Warn)
          toast.error(`${sshPart} · ${vncPart}`, 5000)
        }
      } else if (success) {
        if (result.osType) setDetectedOsType(result.osType)
        if (result.osInfo) setDetectedOsInfo(result.osInfo)
        const osBadge = result.osInfo ? ` (${result.osInfo})` : (result.osType ? ` [${result.osType}]` : '')
        const defaultSuccessMsg = t('srv_ext_conn_success')
        const rawMsg = result.message || ''
        const translatedMsg = (!rawMsg || rawMsg.toLowerCase().startsWith('connection successful')) ? defaultSuccessMsg : rawMsg
        const message = `${translatedMsg}${osBadge}`
        toast.success(message, 3000)
      } else {
        const message = result.error || result.message || t('srv_ext_conn_failed')
        toast.error(message, 5000)
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('srv_ext_conn_failed')
      toast.error(message, 5000)
    } finally {
      setTesting(false)
    }
  }

  // 保存服务器配置
  const handleSave = async () => {
    setValidationError(null)
    setError(null)

    if (targetType === 'local') {
      if (!name.trim()) {
        setValidationError(t('srv_ext_val_conn_name_required'))
        setActiveCategory('connection')
        return
      }
      if (name.trim().length > 100) {
        setValidationError(t('srv_ext_val_conn_name_len'))
        setActiveCategory('connection')
        return
      }
      if (notes.length > 1000) {
        setValidationError(t('srv_ext_val_notes_len'))
        setActiveCategory('connection')
        return
      }

      const localCfgStr = JSON.stringify({
        profileId: localProfileId.trim() || undefined,
        cwd: localCwd.trim() || undefined,
      })
      const displayHost = localProfileId.trim() || 'localhost'

      setSaving(true)
      try {
        if (isEditMode && serverId) {
          const updates: Partial<ServerType> = {
            name: name.trim(),
            host: displayHost,
            port: 0,
            username: 'local',
            authType: 'password',
            tags,
            notes: notes.trim() || undefined,
            connectionTimeout: parseInt(connectionTimeout) || 30,
            terminalType: terminalType.trim(),
            icon: sessionIcon.trim(),
            targetType: 'local',
            protocol: 'local',
            protocols: ['local'],
            credentialsConfig: localCfgStr,
            groupId: groupId || HOST_GROUP_ID,
          }
          const result = await sshService.updateServer(serverId, updates)
          if (!result.success) {
            setError(result.error || t('srv_ext_err_save_local'))
            return
          }
          updateServer(serverId, {
            ...updates,
            icon: sessionIcon.trim() || undefined,
          })
          toast.success(t('srv_ext_saved_success'))
          if (onSaved) onSaved(serverId)
        } else {
          const newId = `server-${crypto.randomUUID()}`
          const serverData = {
            id: newId,
            name: name.trim(),
            host: displayHost,
            port: 0,
            username: 'local',
            authType: 'password',
            tags,
            notes: notes.trim() || undefined,
            connectionTimeout: parseInt(connectionTimeout) || 30,
            terminalType: terminalType.trim() || undefined,
            icon: sessionIcon.trim(),
            targetType: 'local',
            protocol: 'local',
            protocols: ['local'],
            credentialsConfig: localCfgStr,
            groupId: groupId || HOST_GROUP_ID,
          }
          type ServerInput = Parameters<typeof sshService.addServer>[0]
          type StoreServer = Parameters<typeof addServer>[0]
          const addRes = await sshService.addServer(serverData as unknown as ServerInput)
          if (!addRes.success) {
            setError(addRes.error || t('srv_ext_err_save_local'))
            return
          }
          addServer({
            ...(serverData as unknown as StoreServer),
            id: addRes.id || newId,
            status: 'unknown',
            favorite: false,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          })
          toast.success(t('srv_ext_added_success'))
          if (onSaved) onSaved(addRes.id || newId)
        }
        onClose()
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : t('srv_ext_save_failed')
        setError(message)
      } finally {
        setSaving(false)
      }
      return
    }

    const logonScriptsStr =
      logonScriptsConfig.enabled &&
      (logonScriptsConfig.rules.length > 0 ||
        (logonScriptsConfig.parameters?.length ?? 0) > 0 ||
        Boolean(logonScriptsConfig.inheritGlobal) ||
        (logonScriptsConfig.mode === 'script' && Boolean(logonScriptsConfig.customScript?.trim())))
        ? JSON.stringify(logonScriptsConfig)
        : null
    const sessionLoggingStr = sessionLoggingEnabled
      ? JSON.stringify({
          enabled: true,
          format: sessionLoggingFormat,
          directory: sessionLoggingDir.trim() || undefined,
          fileNamePattern: sessionLoggingPattern.trim() || undefined,
        })
      : null

    if (targetType === 'serial') {
      if (!name.trim()) {
        setValidationError(t('srv_ext_val_conn_name_required'))
        setActiveCategory('connection')
        return
      }
      if (name.trim().length > 100) {
        setValidationError(t('srv_ext_val_conn_name_len'))
        setActiveCategory('connection')
        return
      }
      if (!serialPortName.trim()) {
        setValidationError(t('srv_ext_val_serial_port_required'))
        setActiveCategory('connection')
        return
      }
      if (serialPortName.trim().length > 128) {
        setValidationError(t('srv_ext_val_serial_port_len'))
        setActiveCategory('connection')
        return
      }
      if (notes.length > 1000) {
        setValidationError(t('srv_ext_val_notes_len'))
        setActiveCategory('connection')
        return
      }

      const baudNum = parseInt(serialBaudRate) || 115200
      const lineDelayMs = parseInt(serialLineDelay) || 0
      const charDelayMs = parseInt(serialCharDelay) || 0
      const breakDurationMs = parseInt(serialBreakDuration) || 250
      if (baudNum < 1 || baudNum > 12_000_000) {
        setValidationError(t('srv_ext_val_baud_range'))
        return
      }
      if (lineDelayMs < 0 || lineDelayMs > 5000) {
        setValidationError(t('srv_ext_val_line_delay_range'))
        return
      }
      if (charDelayMs < 0 || charDelayMs > 1000) {
        setValidationError(t('srv_ext_val_char_delay_range'))
        return
      }
      if (breakDurationMs < 10 || breakDurationMs > 10000) {
        setValidationError(t('srv_ext_val_break_range'))
        return
      }
      const selectedSerialDevice = availableSerialPorts.find(
        (port) => port.portName.toUpperCase() === serialPortName.trim().toUpperCase(),
      )
      const previousSerialConfig = isEditMode
        ? parseSerialConfig(existingServer?.serialConfig)
        : undefined
      const serialObj: SerialConfig = {
        portName: serialPortName.trim(),
        baudRate: baudNum,
        dataBits: parseInt(serialDataBits) as 5 | 6 | 7 | 8,
        stopBits: (parseFloat(serialStopBits) || 1) as 1 | 1.5 | 2,
        parity: serialParity,
        flowControl: serialFlowControl,
        dtr: serialDtr,
        rts: serialRts,
        encoding: serialEncoding,
        lineDelayMs,
        charDelayMs,
        newlineMode: serialNewlineMode,
        breakDurationMs,
        localEcho: serialLocalEcho,
        deviceVid: selectedSerialDevice?.vid ?? previousSerialConfig?.deviceVid,
        devicePid: selectedSerialDevice?.pid ?? previousSerialConfig?.devicePid,
        deviceSerialNumber: selectedSerialDevice?.serialNumber ?? previousSerialConfig?.deviceSerialNumber,
      }
      const serialConfigStr = JSON.stringify(serialObj)

      setSaving(true)
      try {
        if (isEditMode && serverId) {
          const updates: Partial<ServerType> = {
            name: name.trim(),
            host: serialPortName.trim(),
            port: baudNum,
            username: 'serial',
            authType: 'password',
            tags,
            notes: notes.trim() || undefined,
            connectionTimeout: parseInt(connectionTimeout) || 30,
            targetType: 'serial',
            protocol: 'serial',
            protocols: ['serial'],
            serialConfig: serialConfigStr,
            logonScriptsConfig: logonScriptsStr || '',
            sessionLoggingConfig: sessionLoggingStr || undefined,
            icon: sessionIcon.trim(),
            groupId: groupId || HOST_GROUP_ID,
          }
          const result = await sshService.updateServer(serverId, updates)
          if (!result.success) {
            setError(result.error || t('srv_ext_err_save_serial'))
            return
          }
          updateServer(serverId, {
            ...updates,
            icon: sessionIcon.trim() || undefined,
          })
          toast.success(t('srv_ext_saved_success'))
          if (onSaved) onSaved(serverId)
        } else {
          const newId = `server-${crypto.randomUUID()}`
          const serverData = {
            id: newId,
            name: name.trim(),
            host: serialPortName.trim(),
            port: baudNum,
            username: 'serial',
            authType: 'password',
            tags,
            notes: notes.trim() || undefined,
            connectionTimeout: parseInt(connectionTimeout) || 30,
            targetType: 'serial',
            protocol: 'serial',
            protocols: ['serial'],
            serialConfig: serialConfigStr,
            logonScriptsConfig: logonScriptsStr || '',
            sessionLoggingConfig: sessionLoggingStr || undefined,
            icon: sessionIcon.trim(),
            groupId: groupId || HOST_GROUP_ID,
          }
          type ServerInput = Parameters<typeof sshService.addServer>[0]
          type StoreServer = Parameters<typeof addServer>[0]
          await sshService.addServer(serverData as unknown as ServerInput)
          addServer({
            ...(serverData as unknown as StoreServer),
            status: 'unknown',
            favorite: false,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          })
          toast.success(t('srv_ext_added_success'))
          if (onSaved) onSaved(newId)
        }
        onClose()
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : t('srv_ext_save_failed')
        setError(message)
      } finally {
        setSaving(false)
      }
      return
    }

    // 纯 VNC 协议连接时用户名非必填（默认填充为 vnc）
    const isPureVnc = (targetType === 'linux' || targetType === 'windows')
      && !port.trim()
      && (targetType !== 'windows' || !rdpPort.trim())
      && Boolean(vncPort.trim())

    // Phase 2-C：K8s 用 Bearer Token（存在 password 字段），不需要用户名；绑定了全局身份凭证时用户名从凭证继承
    if (!name.trim() || !host.trim() || (targetType !== 'kubernetes' && !isPureVnc && !authProfileId && !username.trim())) {
      setValidationError(t('srv_ext_val_required_fields'))
      setActiveCategory('connection')
      return
    }

    if (name.trim().length > 100) {
      setValidationError(t('srv_ext_val_server_name_len'))
      setActiveCategory('connection')
      return
    }

    if (host.trim().length > 253) {
      setValidationError(t('srv_ext_val_host_len'))
      setActiveCategory('connection')
      return
    }

    if (username.trim().length > 100) {
      setValidationError(t('srv_ext_val_username_len'))
      setActiveCategory('connection')
      return
    }

    if (password.length > 256) {
      setValidationError(t('srv_ext_val_password_len'))
      setActiveCategory('connection')
      return
    }

    if (notes.length > 1000) {
      setValidationError(t('srv_ext_val_notes_len'))
      setActiveCategory('connection')
      return
    }

    let portNum = 0
    let rdpPortNum = 0
    let vncPortNum = 5900
    let finalProtocol: string
    let finalProtocols: string[] = []

    if (vncPort.trim()) {
      const vp = parseInt(vncPort.trim(), 10)
      if (isNaN(vp) || vp < 1 || vp > 65535) {
        setValidationError(t('srv_ext_val_vnc_port_range'))
        setActiveCategory('connection')
        return
      }
      vncPortNum = vp
    }

    if ((targetType === 'linux' || targetType === 'windows') && (ftProtocol === 'ftp' || ftProtocol === 'ftps')) {
      const ftpPortNum = parseInt(ftPort.trim(), 10)
      if (isNaN(ftpPortNum) || ftpPortNum < 1 || ftpPortNum > 65535) {
        setValidationError(t('srv_ext_val_ft_port_range'))
        setActiveCategory('fileTransfer')
        return
      }
    }

    if (targetType === 'windows') {
      const sshTrim = port.trim()
      const rdpTrim = rdpPort.trim()
      const vncTrim = vncPort.trim()
      const isPureFtp = ftProtocol === 'ftp' || ftProtocol === 'ftps'

      if (!sshTrim && !rdpTrim && !vncTrim && !isPureFtp) {
        setValidationError(t('srv_ext_val_win_protocol_required'))
        setActiveCategory('connection')
        return
      }

      if (sshTrim) {
        const p = parseInt(sshTrim, 10)
        if (isNaN(p) || p < 1 || p > 65535) {
          setValidationError(t('srv_ext_val_ssh_port_range'))
          setActiveCategory('connection')
          return
        }
        portNum = p
      }

      if (rdpTrim) {
        const rp = parseInt(rdpTrim, 10)
        if (isNaN(rp) || rp < 1 || rp > 65535) {
          setValidationError(t('srv_ext_val_rdp_port_range'))
          setActiveCategory('connection')
          return
        }
        rdpPortNum = rp
      }

      finalProtocols = enabledProtocols
      finalProtocol = finalProtocols.includes('ssh') ? 'ssh' : (finalProtocols.includes('rdp') ? 'rdp' : (finalProtocols.includes('vnc') ? 'vnc' : 'rdp'))
    } else if (targetType === 'linux') {
      const sshTrim = port.trim()
      const vncTrim = vncPort.trim()
      const isPureFtp = ftProtocol === 'ftp' || ftProtocol === 'ftps'
      if (!sshTrim && !vncTrim && !isPureFtp) {
        setValidationError(t('srv_ext_val_linux_protocol_required'))
        setActiveCategory('connection')
        return
      }
      if (sshTrim) {
        const p = parseInt(sshTrim, 10)
        if (isNaN(p) || p < 1 || p > 65535) {
          setValidationError(t('srv_ext_val_ssh_port_range'))
          setActiveCategory('connection')
          return
        }
        portNum = p
      } else {
        portNum = vncPortNum
      }
      rdpPortNum = 3389
      finalProtocols = enabledProtocols
      finalProtocol = finalProtocols.includes('ssh') ? 'ssh' : (finalProtocols.includes('vnc') ? 'vnc' : 'ssh')
    } else {
      const p = parseInt(port.trim(), 10)
      if (isNaN(p) || p < 1 || p > 65535) {
        setValidationError(t('srv_ext_val_port_range'))
        setActiveCategory('connection')
        return
      }
      portNum = p
      rdpPortNum = 3389
      finalProtocol = protocol
      // 非 Windows 目标恒为当前主协议，与重构前 [protocol] 等价
      finalProtocols = enabledProtocols
    }

    const effectiveAuthType = targetType === 'windows'
      ? (finalProtocols.includes('ssh') ? authType : 'password')
      : (finalProtocol === 'ssh' ? authType : 'password')

    const canReuseStoredPassword = isEditMode
      && existingServer?.authType === 'password'
      && Boolean(existingServer.password)
    if (!authProfileId) {
      if (effectiveAuthType === 'password' && !isPureVnc && !password && !canReuseStoredPassword) {
        setValidationError(targetType === 'kubernetes' ? t('srv_ext_enter_bearer_token') : t('srv_ext_enter_password'))
        setActiveCategory('connection')
        return
      }

      if (effectiveAuthType === 'privateKey' && !privateKeyPath) {
        setValidationError(t('srv_ext_select_private_key'))
        setActiveCategory('connection')
        return
      }

      if (effectiveAuthType === 'certificate') {
        if (!privateKeyPath) {
          setValidationError(t('srv_ext_val_cert_needs_key'))
          setActiveCategory('connection')
          return
        }
        if (!certificatePath) {
          setValidationError(t('srv_ext_val_select_cert_file'))
          setActiveCategory('connection')
          return
        }
      }
    }

    setSaving(true)
    try {
      const keysConfigStr = authKeys.length > 0 ? JSON.stringify(authKeys) : null
      const keysConfigChanged = keysConfigStr !== initialKeysConfigRef.current
      const canConfigureSshRouting = finalProtocol === 'ssh'
      const proxyConfigStr =
        canConfigureSshRouting && proxyConfig && proxyConfig.type !== 'none' ? JSON.stringify(proxyConfig) : ''
      const tunnelsConfigStr = canConfigureSshRouting && tunnelsConfig.length > 0 ? JSON.stringify(tunnelsConfig) : ''

      let fileTransferConfigStr: string | null = null
      if (targetType === 'linux' || targetType === 'windows') {
        const effectiveFtProtocol =
          targetType === 'windows' && ftProtocol === 'scp' ? 'sftp' : ftProtocol
        const ftObj: FileTransferConfig = {
          protocol: effectiveFtProtocol,
          port: parseInt(ftPort) || (effectiveFtProtocol === 'ftps' && ftTlsMode === 'implicit' ? 990 : 21),
          tlsMode: effectiveFtProtocol === 'ftps' ? ftTlsMode : undefined,
          useServerCredentials: ftUseServerCredentials,
          anonymous: ftAnonymous,
          username: ftUseServerCredentials ? undefined : (ftAnonymous ? undefined : ftUsername.trim()),
          password: ftUseServerCredentials ? undefined : (ftAnonymous ? undefined : (ftPassword || undefined)),
          transferMode: ftTransferMode,
          encoding: ftEncoding,
          allowInvalidCerts: effectiveFtProtocol === 'ftps' ? ftAllowInvalidCerts : undefined,
        }
        fileTransferConfigStr = JSON.stringify(ftObj)
      }

      const selectedAuthProfile = authProfileId
        ? authProfiles.find((p) => p.id === authProfileId)
        : undefined
      const resolvedUsername =
        username.trim() ||
        selectedAuthProfile?.username?.trim() ||
        (isPureVnc ? 'vnc' : authProfileId ? 'root' : '')

      const supportsAuthProfileOnSave =
        finalProtocols.includes('ssh') || finalProtocols.includes('rdp')
      const supportsTerminalTypeOnSave =
        targetType === 'local' ||
        finalProtocol === 'ssh' ||
        finalProtocol === 'telnet' ||
        finalProtocols.includes('ssh')

      if (isEditMode && serverId) {
        const updates: Partial<ServerType> = {
          name: name.trim(),
          host: host.trim(),
          port: portNum,
          username: resolvedUsername,
          authType: effectiveAuthType,
          authProfileId: supportsAuthProfileOnSave ? authProfileId : '',
          targetType,
          protocol: finalProtocol,
          protocols: finalProtocols,
          tags,
          notes: notes.trim() || undefined,
          connectionTimeout: parseInt(connectionTimeout) || 30,
          terminalType: supportsTerminalTypeOnSave ? terminalType.trim() : '',
          icon: sessionIcon.trim(),
          forwardAgent: finalProtocols.includes('ssh') ? forwardAgent : false,
          x11Forwarding: finalProtocols.includes('ssh') ? x11Forwarding : false,
          rdpPort: targetType === 'windows' ? rdpPortNum : 3389,
          vncPort: vncPortNum,
          bmcPort: targetType === 'bmc' ? portNum : 443,
          bmcAllowInvalidCerts: getTargetCapabilities(targetType, protocol).tlsCertOverride ? bmcAllowInvalidCerts : false,
          tlsAllowInvalidCerts: getTargetCapabilities(targetType, protocol).tlsCertOverride ? bmcAllowInvalidCerts : false,
          proxyConfig: proxyConfigStr || '',
          tunnelsConfig: tunnelsConfigStr || '',
          fileTransferConfig: fileTransferConfigStr || '',
          logonScriptsConfig: logonScriptsStr || '',
          sessionLoggingConfig: sessionLoggingStr || '',
          groupId: groupId || HOST_GROUP_ID,
        }
        // 仅当密钥列表确实被改动时才回写，避免脱敏后的空 passphrase 覆盖库中已加密的凭据
        if (keysConfigChanged) {
          updates.keysConfig = keysConfigStr || ''
        }

        if (password) {
          updates.password = password
        }
        if (vncPassword) {
          updates.vncPassword = vncPassword
        }
        if (effectiveAuthType === 'password' || !finalProtocols.includes('ssh')) {
          // 切回密码/RDP/Telnet 时解除活动密钥关联，避免 UI 显示密码认证，
          // 数据库却仍残留一个看似生效的全局密钥。
          updates.sshKeyId = ''
          updates.agentIdentity = ''
          updates.certificatePath = ''
        }
        if (effectiveAuthType === 'privateKey' || effectiveAuthType === 'certificate') {
          updates.sshKeyId = sshKeyId || ''
          if (privateKeyPath) {
            updates.privateKeyPath = privateKeyPath
            if (privateKeyPassphrase) {
              updates.privateKeyPassphrase = privateKeyPassphrase
            }
          }
          if (effectiveAuthType === 'certificate' && certificatePath) {
            updates.certificatePath = certificatePath
          }
        }
        if (effectiveAuthType === 'sshAgent') {
          updates.agentIdentity = agentIdentity || ''
          updates.sshKeyId = ''
        }
        if (effectiveAuthType === 'pkcs11') {
          updates.sshKeyId = ''
          updates.privateKeyPath = privateKeyPath || ''
          if (privateKeyPassphrase) {
            updates.privateKeyPassphrase = privateKeyPassphrase
          }
          updates.agentIdentity = agentIdentity.trim()
        }
        if (effectiveAuthType === 'gssapi') {
          updates.sshKeyId = ''
          updates.agentIdentity = (gssapiSpn.trim() || gssapiDelegate || gssapiPrincipal.trim())
            ? JSON.stringify({ spn: gssapiSpn.trim() || undefined, delegate: gssapiDelegate, principal: gssapiPrincipal.trim() || undefined })
            : ''
        }
        if (detectedOsType) {
          updates.osType = detectedOsType
        }
        if (detectedOsInfo) {
          updates.osInfo = detectedOsInfo
        }

        const result = await sshService.updateServer(serverId, updates)
        if (!result.success) {
          setError(result.error || t('srv_ext_err_save_server'))
          return
        }
        updateServer(serverId, updates)
        toast.success(t('srv_ext_saved_success'))
        if (onSaved) onSaved(serverId)
      } else {
        const newId = `server-${crypto.randomUUID()}`
        const serverData = {
          id: newId,
          name: name.trim(),
          host: host.trim(),
          port: portNum,
          username: resolvedUsername,
          authType: effectiveAuthType,
          authProfileId: supportsAuthProfileOnSave && authProfileId ? authProfileId : undefined,
          password: (effectiveAuthType === 'password' || effectiveAuthType === 'gssapi' || (targetType === 'windows' && Boolean(rdpPort.trim()))) ? (password || undefined) : undefined,
          vncPassword: vncPassword || undefined,
          privateKeyPath:
            effectiveAuthType === 'privateKey' || effectiveAuthType === 'certificate' || effectiveAuthType === 'pkcs11'
              ? privateKeyPath
              : undefined,
          privateKeyPassphrase:
            effectiveAuthType === 'privateKey' || effectiveAuthType === 'certificate' || effectiveAuthType === 'pkcs11'
              ? privateKeyPassphrase || undefined
              : undefined,
          agentIdentity:
            effectiveAuthType === 'sshAgent' || effectiveAuthType === 'pkcs11'
              ? agentIdentity || undefined
              : effectiveAuthType === 'gssapi'
                ? ((gssapiSpn.trim() || gssapiDelegate || gssapiPrincipal.trim())
                    ? JSON.stringify({ spn: gssapiSpn.trim() || undefined, delegate: gssapiDelegate, principal: gssapiPrincipal.trim() || undefined })
                    : undefined)
                : undefined,
          certificatePath: effectiveAuthType === 'certificate' ? certificatePath : undefined,
          sshKeyId: sshKeyId || undefined,
          forwardAgent: finalProtocols.includes('ssh') ? forwardAgent : false,
          x11Forwarding: finalProtocols.includes('ssh') ? x11Forwarding : false,
          tags,
          notes: notes.trim() || undefined,
          connectionTimeout: parseInt(connectionTimeout) || 30,
          terminalType: supportsTerminalTypeOnSave ? (terminalType.trim() || undefined) : undefined,
          icon: sessionIcon.trim(),
          favorite: false,
          status: 'unknown' as const,
          osType: detectedOsType || undefined,
          osInfo: detectedOsInfo || undefined,
          targetType,
          protocol: finalProtocol,
          protocols: finalProtocols,
          rdpPort: targetType === 'windows' ? rdpPortNum : 3389,
          vncPort: vncPortNum,
          bmcPort: targetType === 'bmc' ? portNum : 443,
          bmcAllowInvalidCerts: getTargetCapabilities(targetType, protocol).tlsCertOverride ? bmcAllowInvalidCerts : false,
          tlsAllowInvalidCerts: getTargetCapabilities(targetType, protocol).tlsCertOverride ? bmcAllowInvalidCerts : false,
          proxyConfig: proxyConfigStr,
          tunnelsConfig: tunnelsConfigStr,
          fileTransferConfig: fileTransferConfigStr,
          logonScriptsConfig: logonScriptsStr || undefined,
          sessionLoggingConfig: sessionLoggingStr || undefined,
          keysConfig: keysConfigStr || undefined,
          groupId: groupId || HOST_GROUP_ID,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }

        const result = await sshService.addServer(serverData)
        if (!result.success) {
          setError(result.error || t('srv_ext_save_failed'))
          return
        }
        addServer({ ...serverData, id: result.id || newId })
        toast.success(t('srv_ext_added_success'))
        if (onSaved) onSaved(result.id || newId)
      }
      onClose()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('srv_ext_save_failed')
      setError(message)
    } finally {
      setSaving(false)
    }
  }

  // 导航项定义（按实际目标类型和协议准确显示）
  const connectionNavTitle =
    targetType === 'windows'
      ? t('srv_ext_nav_windows')
      : targetType === 'bmc'
      ? t('srv_ext_nav_bmc')
      : targetType === 'esxi'
      ? t('srv_ext_nav_esxi')
      : targetType === 'network'
      ? t('srv_ext_nav_network')
      : targetType === 'serial'
      ? t('srv_ext_nav_serial')
      : targetType === 'local'
      ? t('ct_local')
      : (!port.trim() && Boolean(vncPort.trim()))
      ? t('srv_ext_nav_vnc')
      : t('srv_ext_nav_ssh')

  const isWindowsTarget = targetType === 'windows'
  const canConfigureSshRouting = isWindowsTarget ? Boolean(port.trim()) : protocol === 'ssh'
  const primaryPortLabel = targetType === 'bmc'
    ? t('srv_ext_mgmt_port')
    : isWindowsTarget
      ? (protocol === 'rdp' ? t('srv_ext_rdp_port') : t('srv_ext_ssh_port'))
      : t('srv_ext_port')

  return (
    <>
      <Dialog open={open} onOpenChange={(v) => { if (!v) onClose() }}>
        <DialogContent className="max-w-[880px] w-[min(880px,calc(100vw-2rem))] h-[min(680px,calc(100vh-2rem))] flex flex-col p-0 gap-0 overflow-hidden border border-border/60 glass-strong shadow-2xl dark:shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08),0_24px_48px_-12px_rgba(0,0,0,0.7)] ring-1 ring-white/5 rounded-2xl">
          {/* 顶部标题栏 */}
          <DialogHeader className="px-5 py-3 pr-10 border-b border-border/60 flex-shrink-0 bg-muted/20 flex flex-row items-center justify-between min-w-0">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <DialogTitle className="text-sm font-semibold text-foreground truncate min-w-0">
                {isEditMode ? `${name || t('srv_ext_server')} - ${t('srv_ext_edit')}` : t('srv_ext_new_connection')}
              </DialogTitle>
              <SelectPopover
                value={targetType}
                onChange={(v) => handleTargetTypeChange(v ?? '')}
                options={getEnabledTargetTypes().map((spec) => ({ value: spec.id, label: t(spec.labelKey) }))}
                className="h-7"
                ariaLabel={t('srv_ext_device_type')}
              />
            </div>
            <DialogDescription className="sr-only">
              {isEditMode ? `${name} - ${t('srv_ext_edit')}` : t('srv_ext_new_connection')}
            </DialogDescription>
          </DialogHeader>

          {/* 错误提示栏 */}
          {(validationError || error) && (
            <div className="px-5 py-1.5 max-h-24 overflow-y-auto bg-destructive/10 border-b border-destructive/20 text-destructive text-xs font-medium flex items-start gap-2 shrink-0">
              <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{validationError || error}</span>
            </div>
          )}

          {/* 主体区：左侧列表 + 右侧 Fieldset 分组面板 */}
          <div className="flex-1 flex min-h-0 overflow-hidden">
            {/* 左侧分组导航列表 */}
            {targetType !== 'local' && <div className="w-36 shrink-0 border-r border-border/60 bg-muted/15 p-2 flex flex-col justify-between overflow-y-auto">
              <div className="border border-input rounded bg-background p-1 space-y-0.5 shadow-2xs">
                <button
                  type="button"
                  onClick={() => setActiveCategory('connection')}
                  className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs font-medium transition-all active:scale-[0.98] cursor-pointer ${
                    activeCategory === 'connection'
                      ? 'bg-primary text-primary-foreground font-semibold'
                      : 'text-foreground hover:bg-muted'
                  }`}
                >
                  {connectionNavTitle}
                </button>
                {(targetType === 'linux' || targetType === 'windows') && (
                  <button
                    type="button"
                    onClick={() => setActiveCategory('fileTransfer')}
                    className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs font-medium transition-all active:scale-[0.98] cursor-pointer flex items-center justify-between ${
                      activeCategory === 'fileTransfer'
                        ? 'bg-primary text-primary-foreground font-semibold'
                        : 'text-foreground hover:bg-muted'
                    }`}
                  >
                    <span>{t('srv_ext_nav_file_transfer')}</span>
                    {ftProtocol !== 'sftp' && (
                      <span className="text-[10px] px-1 py-0.2 rounded font-mono font-semibold bg-amber-500/20 text-amber-600 dark:text-amber-400">
                        {ftProtocol.toUpperCase()}
                      </span>
                    )}
                  </button>
                )}
                {canConfigureSshRouting && (
                  <button
                    type="button"
                    onClick={() => setActiveCategory('proxy')}
                    className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs font-medium transition-all active:scale-[0.98] cursor-pointer ${
                      activeCategory === 'proxy'
                        ? 'bg-primary text-primary-foreground font-semibold'
                        : 'text-foreground hover:bg-muted'
                    }`}
                  >
                    {t('srv_ext_nav_proxy')}
                  </button>
                )}
                {(canConfigureSshRouting || targetType === 'serial') && (
                  <button
                    type="button"
                    onClick={() => setActiveCategory('logonScripts')}
                    className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs font-medium transition-all active:scale-[0.98] cursor-pointer flex items-center justify-between ${
                      activeCategory === 'logonScripts'
                        ? 'bg-primary text-primary-foreground font-semibold'
                        : 'text-foreground hover:bg-muted'
                    }`}
                  >
                    <span>{t('srv_ext_nav_logon_scripts')}</span>
                    {logonScriptsConfig.enabled && (
                      <span className="text-[10px] px-1.5 py-0.2 rounded-full font-mono font-semibold bg-emerald-500/20 text-emerald-600 dark:text-emerald-400">
                        {logonScriptsConfig.mode === 'script'
                          ? 'JS'
                          : logonScriptsConfig.inheritGlobal
                            ? `${logonScriptsConfig.rules.length}+`
                            : logonScriptsConfig.rules.length}
                      </span>
                    )}
                  </button>
                )}
                {canConfigureSshRouting && (
                  <button
                    type="button"
                    onClick={() => setActiveCategory('tunnels')}
                    className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs font-medium transition-all active:scale-[0.98] cursor-pointer ${
                      activeCategory === 'tunnels'
                        ? 'bg-primary text-primary-foreground font-semibold'
                        : 'text-foreground hover:bg-muted'
                    }`}
                  >
                    {t('srv_ext_nav_tunnels')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveCategory('advanced')}
                  className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs font-medium transition-all active:scale-[0.98] cursor-pointer ${
                    activeCategory === 'advanced'
                      ? 'bg-primary text-primary-foreground font-semibold'
                      : 'text-foreground hover:bg-muted'
                  }`}
                >
                  {t('srv_ext_nav_advanced')}
                </button>
              </div>

              {/* 目标设备快捷切换（新建时） */}
            </div>}

            {/* 右侧内容区 */}
            <div className="flex-1 overflow-y-auto p-4 bg-background space-y-3.5">
              {/* ======================= 串口 Serial / COM 面板 ======================= */}
              {activeCategory === 'connection' && targetType === 'serial' && (
                <>
                  {/* 常规设置 - 串口核心参数 GroupBox */}
                  <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-2.5 bg-card/20 shadow-2xs">
                    <legend className="px-1.5 text-xs font-medium text-foreground">{t('srv_ext_general_settings')}</legend>

                    {/* 名称 */}
                    <div className="flex items-center gap-3">
                      <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                        {t('srv_ext_label_name')}
                      </label>
                      <Input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        maxLength={100}
                        placeholder={t('srv_ext_serial_name_placeholder')}
                        className="h-7 text-xs flex-1 bg-background"
                        autoFocus={!isEditMode}
                      />
                    </div>

                    {/* 端口号(P) */}
                    <div className="flex items-center gap-3">
                      <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                        {t('srv_ext_label_port_num')}
                      </label>
                      <div className="flex-1 flex gap-1.5 items-center">
                        <Input
                          list="serial-available-ports"
                          value={serialPortName}
                          onChange={(e) => setSerialPortName(e.target.value)}
                          maxLength={128}
                          placeholder={t('srv_ext_serial_port_placeholder')}
                          className="h-7 text-xs font-mono flex-1 bg-background"
                        />
                        <datalist id="serial-available-ports">
                          {availableSerialPorts.length > 0 ? (
                            availableSerialPorts.map((p) => (
                              <option key={p.portName} value={p.portName}>
                                {p.description ? `${p.portName} - ${p.description}` : p.portName}
                              </option>
                            ))
                          ) : (
                            ['COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', '/dev/ttyUSB0', '/dev/ttyACM0', '/dev/ttyS0'].map((p) => (
                              <option key={p} value={p} />
                            ))
                          )}
                        </datalist>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={loadingSerialPorts}
                          onClick={loadSerialPorts}
                          className="h-7 px-2 text-xs shrink-0 gap-1 cursor-pointer"
                          title={t('srv_ext_rescan_serial_title')}
                        >
                          <RefreshCw className={`h-3 w-3 ${loadingSerialPorts ? 'animate-spin' : ''}`} />
                          {t('srv_ext_refresh')}
                        </Button>
                      </div>
                    </div>

                    {/* 波特率(B) */}
                    <div className="flex items-center gap-3">
                      <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                        {t('srv_ext_label_baud_rate')}
                      </label>
                      <div className="flex-1 flex gap-1.5 items-center">
                        <Input
                          type="text"
                          inputMode="numeric"
                          value={serialBaudRate}
                          onChange={(e) => setSerialBaudRate(e.target.value)}
                          maxLength={10}
                          placeholder="115200"
                          className="h-7 text-xs font-mono flex-1 bg-background"
                        />
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="outline"
                              size="icon"
                              className="h-7 w-7 shrink-0"
                              title={t('srv_ext_preset_baud_title')}
                            >
                              <ChevronDown className="h-3.5 w-3.5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-32 max-h-64 overflow-y-auto">
                            {[
                              '110', '300', '600', '1200', '2400', '4800',
                              '9600', '14400', '19200', '38400', '56000',
                              '57600', '115200', '128000', '230400', '256000',
                              '460800', '921600', '1500000', '2000000', '3000000',
                            ].map((b) => (
                              <DropdownMenuItem
                                key={b}
                                onSelect={() => setSerialBaudRate(b)}
                                className="flex items-center justify-between font-mono text-xs"
                              >
                                <span>{b}</span>
                                {serialBaudRate === b && (
                                  <span className="text-primary font-semibold">✓</span>
                                )}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>

                    {/* 数据位(D) 与 停止位(S) */}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="flex items-center gap-2">
                        <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                          {t('srv_ext_label_data_bits')}
                        </label>
                        <SelectPopover
                          value={serialDataBits}
                          onChange={(v) => setSerialDataBits(v as '5' | '6' | '7' | '8')}
                          options={["5", "6", "7", "8"].map((d) => ({ value: d, label: d }))}
                          className="h-7 flex-1"
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                          {t('srv_ext_label_stop_bits')}
                        </label>
                        <SelectPopover
                          value={serialStopBits}
                          onChange={(v) => setSerialStopBits(v as '1' | '1.5' | '2')}
                          options={getSerialStopBitOptions()}
                          className="h-7 flex-1"
                        />
                      </div>
                    </div>

                    {/* 奇偶校验(A) 与 流控制(F) */}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="flex items-center gap-2">
                        <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                          {t('srv_ext_label_parity')}
                        </label>
                        <SelectPopover
                          value={serialParity}
                          onChange={(v) => setSerialParity(v as 'none' | 'odd' | 'even' | 'mark' | 'space')}
                          options={getSerialParityOptions({ none: t('srv_ext_parity_none'), odd: t('srv_ext_parity_odd'), even: t('srv_ext_parity_even') })}
                          className="h-7 flex-1"
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                          {t('srv_ext_label_flow_control')}
                        </label>
                        <SelectPopover
                          value={serialFlowControl}
                          onChange={(v) => setSerialFlowControl(v as 'none' | 'software' | 'hardware')}
                          options={[
                            { value: "none", label: t('srv_ext_parity_none') },
                            { value: "hardware", label: "RTS/CTS" },
                            { value: "software", label: "XON/XOFF" },
                          ]}
                          className="h-7 flex-1"
                        />
                      </div>
                    </div>

                    {/* 备注 */}
                    <div className="flex items-start gap-3">
                      <label className="text-xs font-normal text-foreground w-16 text-right shrink-0 pt-1">
                        {t('srv_ext_label_notes')}
                      </label>
                      <div className="flex-1 space-y-1">
                        <textarea
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          maxLength={1000}
                          rows={2}
                          placeholder={t('srv_ext_notes_placeholder')}
                          className="w-full text-xs p-2 rounded border border-input bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-primary resize-none"
                          spellCheck={false}
                        />
                        <div className="text-[10px] text-right text-muted-foreground/70 pr-0.5">
                          {notes.length}/1000
                        </div>
                      </div>
                    </div>

                    {/* 所属分组 */}
                    <div className="flex items-center gap-3">
                      <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                        {t('srv_ext_label_group')}
                      </label>
                      <GroupTreeSelect
                        groups={serverGroups}
                        value={groupId || null}
                        onChange={(id) => setGroupId(id ?? '')}
                        ungroupedLabel={t('srv_ext_group_host')}
                        className="flex-1"
                      />
                    </div>

                    {/* 标签 */}
                    <div className="flex items-start gap-3">
                      <label className="text-xs font-normal text-foreground w-16 text-right shrink-0 pt-1">
                        {t('srv_ext_label_tags')}
                      </label>
                      <ServerTagInput
                        tags={tags}
                        allTags={allTags}
                        onAddTag={handleAddTag}
                        onRemoveTag={handleRemoveTag}
                      />
                    </div>
                  </fieldset>

                  {/* 串口高级参数 (编码 / 换行 / 延时 / Break / DTR / RTS) */}
                  <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-2.5 bg-card/20 shadow-2xs">
                    <legend className="px-1.5 text-xs font-medium text-foreground">{t('srv_ext_serial_advanced_legend')}</legend>

                    <div className="grid grid-cols-2 gap-3">
                      {/* 字符集编码 */}
                      <div className="flex items-center gap-2">
                        <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                          {t('srv_ext_label_encoding')}
                        </label>
                        <SelectPopover
                          value={serialEncoding}
                          onChange={(v) => setSerialEncoding(v ?? 'utf-8')}
                          options={[
                            { value: "utf-8", label: "UTF-8" },
                            { value: "gbk", label: `GBK (${t('srv_ext_serial_gbk_desc')})` },
                            { value: "ascii", label: "ASCII" },
                          ]}
                          className="h-7 flex-1"
                        />
                      </div>

                      {/* 换行符智能转换 */}
                      <div className="flex items-center gap-2">
                        <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                          {t('srv_ext_label_newline_mode')}
                        </label>
                        <SelectPopover
                          value={serialNewlineMode}
                          onChange={(v) => setSerialNewlineMode(v as 'auto' | 'crlf' | 'lf' | 'cr' | 'raw')}
                          options={[
                            { value: "auto", label: `${t('srv_ext_newline_auto')} (Auto)` },
                            { value: "crlf", label: `${t('srv_ext_newline_crlf')} CRLF (\\r\\n)` },
                            { value: "lf", label: `UNIX LF (\\n)` },
                            { value: "cr", label: `${t('srv_ext_newline_cr')} CR (\\r)` },
                            { value: "raw", label: `${t('srv_ext_newline_raw')} (Raw)` },
                          ]}
                          className="h-7 flex-1"
                        />
                      </div>

                      {/* 行发送延时 (防止刷脚本溢出) */}
                      <div className="flex items-center gap-2">
                        <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                          {t('srv_ext_label_line_delay')}
                        </label>
                        <div className="flex-1 flex items-center gap-1">
                          <Input
                            type="number"
                            min={0}
                            max={5000}
                            value={serialLineDelay}
                            onChange={(e) => setSerialLineDelay(e.target.value)}
                            maxLength={4}
                            placeholder="0"
                            className="h-7 text-xs font-mono flex-1 bg-background"
                          />
                          <span className="text-[11px] text-muted-foreground shrink-0">ms</span>
                        </div>
                      </div>

                      {/* 默认 Break 信号时长 */}
                      <div className="flex items-center gap-2">
                        <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                          {t('srv_ext_label_break_duration')}
                        </label>
                        <SelectPopover
                          value={serialBreakDuration}
                          onChange={(v) => setSerialBreakDuration(v ?? '250')}
                          options={[
                            { value: "100", label: "100 ms" },
                            { value: "250", label: `250 ms (${t('srv_ext_default_paren')})` },
                            { value: "500", label: "500 ms" },
                            { value: "1000", label: "1000 ms" },
                            { value: "3000", label: "3000 ms" },
                          ]}
                          className="h-7 flex-1"
                        />
                      </div>

                      {/* 字符发送延时 */}
                      <div className="flex items-center gap-2">
                        <label className="text-xs font-normal text-foreground w-16 text-right shrink-0">
                          {t('srv_ext_label_char_delay')}
                        </label>
                        <div className="flex-1 flex items-center gap-1">
                          <Input
                            type="number"
                            min={0}
                            max={1000}
                            value={serialCharDelay}
                            onChange={(e) => setSerialCharDelay(e.target.value)}
                            maxLength={4}
                            placeholder="0"
                            className="h-7 text-xs font-mono flex-1 bg-background"
                          />
                          <span className="text-[11px] text-muted-foreground shrink-0">ms</span>
                        </div>
                      </div>
                    </div>

                    {/* 硬件控制信号初始状态 */}
                    <div className="flex items-center gap-6 pt-1 pl-16">
                      <label className="flex items-center gap-1.5 text-xs text-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={serialLocalEcho}
                          onChange={(e) => setSerialLocalEcho(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-input text-primary focus:ring-primary cursor-pointer"
                        />
                        {t('srv_ext_serial_local_echo')}
                      </label>
                      <label className="flex items-center gap-1.5 text-xs text-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={serialDtr}
                          onChange={(e) => setSerialDtr(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-input text-primary focus:ring-primary cursor-pointer"
                        />
                        {t('srv_ext_serial_initial_high')} DTR (Data Terminal Ready)
                      </label>
                      <label className="flex items-center gap-1.5 text-xs text-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={serialRts}
                          onChange={(e) => setSerialRts(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-input text-primary focus:ring-primary cursor-pointer"
                        />
                        {t('srv_ext_serial_initial_high')} RTS (Request to Send)
                      </label>
                    </div>
                  </fieldset>
                </>
              )}

              {/* ======================= 本地终端 Local Shell 面板 ======================= */}
              {activeCategory === 'connection' && targetType === 'local' && (
                <>
                  <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-2.5 bg-card/20 shadow-2xs">
                    <legend className="px-1.5 text-xs font-medium text-foreground">{t('srv_ext_general_settings')}</legend>

                    {/* 名称 */}
                    <div className="flex items-center gap-3">
                      <label className="text-xs font-normal text-foreground w-20 text-right shrink-0">
                        {t('srv_ext_label_name')}
                      </label>
                      <Input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        maxLength={100}
                        placeholder={t('srv_ext_local_name_placeholder')}
                        className="h-7 text-xs flex-1 bg-background"
                        autoFocus={!isEditMode}
                      />
                    </div>

                    {/* Shell 类型 */}
                    <div className="flex items-center gap-3">
                      <label className="text-xs font-normal text-foreground w-20 text-right shrink-0">
                        {t('ls_profile_label')}:
                      </label>
                      <div className="flex-1">
                        <SelectPopover
                          value={localProfileId || '__auto__'}
                          onChange={(v) => setLocalProfileId(!v || v === '__auto__' ? '' : v)}
                          options={[
                            { value: '__auto__', label: t('ls_default_auto') },
                            ...availableLocalProfiles.map((p) => ({
                              value: p.id,
                              label: p.isDefault ? `${p.label} (${t('ls_default_auto')})` : p.label,
                            })),
                          ]}
                          className="h-7 w-full"
                          ariaLabel={t('ls_profile_label')}
                        />
                      </div>
                    </div>

                    {/* 起始工作目录 */}
                    <div className="flex items-center gap-3">
                      <label className="text-xs font-normal text-foreground w-20 text-right shrink-0">
                        {t('ls_cwd_label')}:
                      </label>
                      <div className="flex-1 flex gap-1.5 items-center">
                        <Input
                          value={localCwd}
                          onChange={(e) => setLocalCwd(e.target.value)}
                          placeholder={t('ls_cwd_placeholder')}
                          className="h-7 text-xs font-mono flex-1 bg-background"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs shrink-0 cursor-pointer"
                          onClick={async () => {
                            const selected = await openDialog({
                              directory: true,
                              multiple: false,
                              title: t('ls_cwd_label'),
                            })
                            if (typeof selected === 'string' && selected) {
                              setLocalCwd(selected)
                            }
                          }}
                        >
                          {t('srv_ext_select_btn')}
                        </Button>
                      </div>
                    </div>

                    {/* 所属分组 */}
                    <div className="flex items-center gap-3">
                      <label className="text-xs font-normal text-foreground w-20 text-right shrink-0">
                        {t('srv_ext_label_group_full')}
                      </label>
                      <div className="flex-1">
                        <GroupTreeSelect
                          groups={serverGroups}
                          value={groupId || null}
                          onChange={(id) => setGroupId(id ?? '')}
                          ungroupedLabel={t('srv_ext_group_host')}
                          className="w-full"
                        />
                      </div>
                    </div>

                    {/* 备注 */}
                    <div className="flex items-start gap-3">
                      <label className="text-xs font-normal text-foreground w-20 text-right shrink-0 pt-1">
                        {t('srv_ext_label_notes')}
                      </label>
                      <Input
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        maxLength={1000}
                        placeholder={t('srv_ext_notes_placeholder')}
                        className="h-7 text-xs flex-1 bg-background"
                      />
                    </div>
                  </fieldset>
                </>
              )}

              {/* ======================= SSH 连接 / 常规面板 ======================= */}
              {activeCategory === 'connection' && targetType !== 'serial' && targetType !== 'local' && (
                <>
                  {/* 常规 GroupBox */}
                  <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-2.5 bg-card/20 shadow-2xs">
                    <legend className="px-1.5 text-xs font-medium text-foreground">{t('srv_ext_general_legend')}</legend>

                    {/* 名称 */}
                    <div className="flex items-center gap-3">
                      <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                        {t('srv_ext_label_name')}
                      </label>
                      <Input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        maxLength={100}
                        placeholder={t('srv_ext_server_name_placeholder')}
                        className="h-7 text-xs flex-1 bg-background"
                        autoFocus={!isEditMode}
                      />
                    </div>

                    {/* 主机与端口：Linux / Windows 统一为「整行主机 + 协议复选框自带端口输入框」 */}
                    {!isWindowsTarget && targetType !== 'linux' ? (
                      <div className="flex items-center gap-3">
                        <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                          {t('srv_ext_label_host')}
                        </label>
                        <Input
                          value={host}
                          onChange={(e) => setHost(e.target.value)}
                          maxLength={253}
                          placeholder="127.0.0.1"
                          className="h-7 text-xs font-mono flex-1 bg-background"
                        />
                        <label className="text-xs font-normal text-foreground shrink-0 whitespace-nowrap">{primaryPortLabel}:</label>
                        <Input
                          value={port}
                          onChange={(e) => {
                            setPort(e.target.value)
                            if (protocol === 'rdp') setRdpPort(e.target.value)
                            if (protocol === 'redfish') setBmcPort(e.target.value)
                          }}
                          maxLength={5}
                          placeholder={String(getProtocolSpec(protocol).defaultPort)}
                          className="h-7 text-xs font-mono w-16 text-center bg-background shrink-0"
                        />
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                            {t('srv_ext_label_host')}
                          </label>
                          <Input
                            value={host}
                            onChange={(e) => setHost(e.target.value)}
                            maxLength={253}
                            placeholder="127.0.0.1"
                            className="h-7 text-xs font-mono flex-1 bg-background"
                          />
                        </div>
                        <div className="flex items-center gap-3 pt-1">
                          <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                            {t('srv_ext_label_protocol')}
                          </label>
                          <div className="flex flex-wrap items-center gap-5 flex-1">
                            {isWindowsTarget && (
                              <div className="flex items-center gap-2">
                                <label className="flex items-center gap-1.5 text-xs text-foreground cursor-pointer select-none font-medium whitespace-nowrap">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(rdpPort.trim())}
                                    onChange={(e) => {
                                      setRdpPort(e.target.checked ? '3389' : '')
                                      setDisabledProtocols((prev) => prev.filter((x) => x !== 'rdp'))
                                    }}
                                    className="h-3.5 w-3.5 rounded border-input text-primary focus:ring-primary cursor-pointer"
                                  />
                                  {t('srv_ext_rdp_desktop')}
                                </label>
                                <Input
                                  value={rdpPort}
                                  onChange={(e) => {
                                    setRdpPort(e.target.value)
                                    setDisabledProtocols((prev) => prev.filter((x) => x !== 'rdp'))
                                  }}
                                  maxLength={5}
                                  placeholder="3389"
                                  disabled={!rdpPort.trim()}
                                  className="h-7 text-xs font-mono w-16 text-center bg-background shrink-0 disabled:opacity-45"
                                />
                              </div>
                            )}
                            <div className="flex items-center gap-2">
                              <label className="flex items-center gap-1.5 text-xs text-foreground cursor-pointer select-none font-medium whitespace-nowrap">
                                <input
                                  type="checkbox"
                                  checked={Boolean(port.trim())}
                                  onChange={(e) => {
                                    setPort(e.target.checked ? '22' : '')
                                    if (!e.target.checked) setAuthType('password')
                                    setDisabledProtocols((prev) => prev.filter((x) => x !== 'ssh'))
                                  }}
                                  className="h-3.5 w-3.5 rounded border-input text-primary focus:ring-primary cursor-pointer"
                                />
                                {t('srv_ext_ssh_terminal')}
                              </label>
                              <Input
                                value={port}
                                onChange={(e) => {
                                  setPort(e.target.value)
                                  if (!e.target.value.trim()) setAuthType('password')
                                  setDisabledProtocols((prev) => prev.filter((x) => x !== 'ssh'))
                                }}
                                maxLength={5}
                                placeholder="22"
                                disabled={!port.trim()}
                                className="h-7 text-xs font-mono w-16 text-center bg-background shrink-0 disabled:opacity-45"
                              />
                            </div>
                            <div className="flex items-center gap-2">
                              <label
                                className="flex items-center gap-1.5 text-xs text-foreground cursor-pointer select-none font-medium whitespace-nowrap"
                                title={t('srv_ext_vnc_desktop_title')}
                              >
                                <input
                                  type="checkbox"
                                  checked={Boolean(vncPort.trim())}
                                  onChange={(e) => {
                                    setVncPort(e.target.checked ? '5900' : '')
                                    setDisabledProtocols((prev) => prev.filter((x) => x !== 'vnc'))
                                  }}
                                  className="h-3.5 w-3.5 rounded border-input text-primary focus:ring-primary cursor-pointer"
                                />
                                {t('srv_ext_vnc_desktop')}
                              </label>
                              <Input
                                value={vncPort}
                                onChange={(e) => {
                                  setVncPort(e.target.value)
                                  setDisabledProtocols((prev) => prev.filter((x) => x !== 'vnc'))
                                }}
                                maxLength={5}
                                placeholder="5900"
                                disabled={!vncPort.trim()}
                                className="h-7 text-xs font-mono w-16 text-center bg-background shrink-0 disabled:opacity-45"
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* 其他非 Linux / 非 Windows 设备显示协议下拉 */}
                    {!isWindowsTarget && targetType !== 'linux' && (
                      <div className="flex items-center gap-3">
                        <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                          {t('srv_ext_label_protocol')}
                        </label>
                        <SelectPopover
                          value={protocol}
                          onChange={(v) => handleProtocolChange(v ?? '')}
                          options={getTargetTypeSpec(targetType).supportedProtocols.map((id) => ({ value: id, label: t(getProtocolSpec(id).labelKey) }))}
                          className="h-7 flex-1"
                        />
                        <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                          {protocol === 'ssh' ? 'SSH' : protocol.toUpperCase()}
                        </span>
                      </div>
                    )}

                    {getTargetCapabilities(targetType, protocol).tlsCertOverride && (
                      <label className="flex items-start gap-2 text-xs text-foreground cursor-pointer select-none pt-1">
                        <input
                          type="checkbox"
                          checked={bmcAllowInvalidCerts}
                          onChange={(e) => setBmcAllowInvalidCerts(e.target.checked)}
                          className="mt-0.5 h-3.5 w-3.5 rounded border-input text-primary focus:ring-primary cursor-pointer"
                        />
                        <span>
                          <span className="block">{t('srv_ext_allow_invalid_tls')}</span>
                          <span className="block text-[10px] text-amber-500/90">{t('srv_ext_allow_invalid_tls_hint')}</span>
                        </span>
                      </label>
                    )}

                    {/* 备注 */}
                    <div className="flex items-start gap-3">
                      <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 pt-1 whitespace-nowrap">
                        {t('srv_ext_label_notes')}
                      </label>
                      <div className="flex-1 space-y-1">
                        <textarea
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          maxLength={1000}
                          rows={2}
                          placeholder={t('srv_ext_notes_placeholder')}
                          className="w-full text-xs p-2 rounded border border-input bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-primary resize-none"
                          spellCheck={false}
                        />
                        <div className="text-[10px] text-right text-muted-foreground/70 pr-0.5">
                          {notes.length}/1000
                        </div>
                      </div>
                    </div>

                    {/* 所属分组 */}
                    <div className="flex items-center gap-3">
                      <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                        {t('srv_ext_label_group')}
                      </label>
                      <GroupTreeSelect
                        groups={serverGroups}
                        value={groupId || null}
                        onChange={(id) => setGroupId(id ?? '')}
                        ungroupedLabel={t('srv_ext_group_host')}
                        className="flex-1"
                      />
                    </div>

                    {/* 标签 */}
                    <div className="flex items-start gap-3">
                      <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 pt-1 whitespace-nowrap">
                        {t('srv_ext_label_tags')}
                      </label>
                      <ServerTagInput
                        tags={tags}
                        allTags={allTags}
                        onAddTag={handleAddTag}
                        onRemoveTag={handleRemoveTag}
                      />
                    </div>
                  </fieldset>

                  {/* 认证 GroupBox */}
                  <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-2.5 bg-card/20 shadow-2xs">
                    <legend className="px-1.5 text-xs font-medium text-foreground">{t('srv_ext_auth_legend')}</legend>

                    {/* 仅当启用了 SSH / RDP（或非纯 VNC 目标）时才显示系统用户名与主认证方式；纯 VNC 无需用户名，仅需 VNC 密码 */}
                    {!((targetType === 'linux' || targetType === 'windows') && !port.trim() && (targetType !== 'windows' || !rdpPort.trim()) && Boolean(vncPort.trim())) && (
                      <>
                        {/* 全局身份凭证绑定：支持 SSH 与 Windows RDP 连接 */}
                        {((!isWindowsTarget && protocol === 'ssh') || (isWindowsTarget && (Boolean(port.trim()) || Boolean(rdpPort.trim())))) && (
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-2">
                              <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                                {t('srv_ext_label_auth_profile')}
                              </label>
                              <SelectPopover
                                value={authProfileId}
                                onChange={(v) => setAuthProfileId(v ?? '')}
                                options={[
                                  { value: '', label: t('srv_ext_auth_profile_custom') },
                                  ...authProfiles.map((p) => ({
                                    value: p.id,
                                    label: `${p.name}${p.username ? ` (${p.username})` : ''}`,
                                  })),
                                ]}
                                className="h-7 flex-1 min-w-0"
                              />
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => useSettingsDialogStore.getState().openSettings('auth_profiles')}
                                className="h-7 px-2 text-[11px] shrink-0"
                              >
                                {t('srv_ext_manage_profiles')}
                              </Button>
                            </div>
                            {authProfileId && (() => {
                              const bound = authProfiles.find((p) => p.id === authProfileId)
                              const authTypeLabel =
                                bound?.authType === 'password'
                                  ? t('auth_type_password')
                                  : bound?.authType === 'privateKey'
                                    ? t('auth_type_private_key')
                                    : bound?.authType === 'certificate'
                                      ? t('auth_type_certificate')
                                      : bound?.authType === 'sshAgent'
                                        ? t('auth_type_ssh_agent')
                                        : bound?.authType === 'keyboardInteractive'
                                          ? t('auth_type_keyboard_interactive')
                                          : bound?.authType === 'pkcs11'
                                            ? t('auth_type_pkcs11')
                                            : bound?.authType === 'gssapi'
                                              ? t('auth_type_gssapi')
                                              : bound?.authType || ''
                              const isPureRdpWithKeyProfile =
                                isWindowsTarget && !port.trim() && Boolean(rdpPort.trim()) && bound && bound.authType !== 'password'
                              return (
                                <div className="ml-[4.25rem] space-y-1">
                                  <div className="rounded border border-primary/25 bg-primary/5 px-2.5 py-1.5 text-[11px] text-foreground flex items-center justify-between gap-2">
                                    <span className="truncate">
                                      {bound
                                        ? t('srv_ext_bound_profile_detail', {
                                            name: bound.name,
                                            username: bound.username || t('srv_ext_default_user'),
                                            authType: authTypeLabel,
                                          })
                                        : t('srv_ext_bound_profile_id', { id: authProfileId })}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setAuthProfileId('')}
                                      className="text-[11px] text-primary hover:underline shrink-0 cursor-pointer"
                                    >
                                      {t('srv_ext_unlink_profile')}
                                    </button>
                                  </div>
                                  {isPureRdpWithKeyProfile && (
                                    <p className="text-[11px] text-amber-600 dark:text-amber-400">
                                      {t('srv_ext_pure_rdp_profile_hint')}
                                    </p>
                                  )}
                                </div>
                              )
                            })()}
                          </div>
                        )}

                        {!authProfileId && (
                        <>
                        {/* 方法：单认证方式直接显示静态文本，多认证方式显示下拉选择 */}
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                            {t('srv_ext_label_auth_method')}
                          </label>
                          {(!isWindowsTarget && protocol !== 'ssh') || (isWindowsTarget && !port.trim()) ? (
                            <div className="h-7 px-2.5 flex items-center text-xs text-muted-foreground bg-muted/30 border border-border/40 rounded flex-1 select-none font-medium">
                              {targetType === 'kubernetes' ? 'Bearer Token' : t('srv_ext_auth_password')}
                            </div>
                          ) : (
                            <SelectPopover
                              value={authType}
                              onChange={(v) => setAuthType(v as 'password' | 'privateKey' | 'sshAgent' | 'certificate' | 'keyboardInteractive' | 'pkcs11' | 'gssapi')}
                              options={[
                                { value: "password", label: t('srv_ext_auth_password') },
                                { value: "privateKey", label: t('srv_ext_auth_private_key') },
                                { value: "certificate", label: t('srv_ext_auth_certificate') },
                                { value: "sshAgent", label: "SSH Agent" },
                                { value: "keyboardInteractive", label: t('srv_ext_auth_keyboard_interactive') },
                                { value: "pkcs11", label: t('srv_ext_auth_pkcs11') },
                                { value: "gssapi", label: "Kerberos / GSSAPI" },
                              ]}
                              className="h-7 flex-1"
                            />
                          )}
                        </div>

                        {/* 用户名（Kubernetes 使用 Bearer Token 认证，无需用户名） */}
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                            {t('srv_ext_label_username')}
                          </label>
                          <Input
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            maxLength={100}
                            placeholder={targetType === 'kubernetes' ? t('srv_ext_k8s_username_placeholder') : 'root'}
                            className="h-7 text-xs font-mono flex-1 bg-background"
                          />
                        </div>

                        {/* 密码输入框：在密码认证模式下显示，或 Windows 同时启用了 RDP + SSH(非密码认证) 时供 RDP 使用 */}
                        {(authType === 'password' || (isWindowsTarget && Boolean(rdpPort.trim()))) && (
                          <div className="flex items-center gap-3">
                            <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                              {targetType === 'kubernetes'
                                ? 'Token:'
                                : authType !== 'password' && isWindowsTarget && Boolean(rdpPort.trim())
                                  ? t('srv_ext_label_rdp_pwd')
                                  : t('srv_ext_label_password')}
                            </label>
                            <div className="relative flex-1">
                              <Input
                                type={showPassword ? 'text' : 'password'}
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                maxLength={targetType === 'kubernetes' ? 8192 : 256}
                                placeholder={
                                  authType !== 'password' && isWindowsTarget && Boolean(rdpPort.trim())
                                    ? (isEditMode ? t('srv_ext_rdp_pwd_keep') : t('srv_ext_rdp_pwd_optional'))
                                    : isEditMode
                                      ? (targetType === 'kubernetes' ? t('srv_ext_token_keep') : t('srv_ext_pwd_keep'))
                                      : (targetType === 'kubernetes' ? t('srv_ext_enter_bearer_token') : t('srv_ext_enter_password'))
                                }
                                className="h-7 text-xs pr-8 font-mono bg-background"
                                autoComplete="new-password"
                                spellCheck={false}
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                tabIndex={-1}
                                onClick={() => setShowPassword((v) => !v)}
                                className="absolute right-1 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground hover:text-foreground"
                              >
                                {showPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                              </Button>
                            </div>
                          </div>
                        )}
                        </>
                        )}
                      </>
                    )}

                    {/* 独立的 VNC 密码输入框：仅在勾选启用 VNC 协议时按需显示 */}
                    {(targetType === 'linux' || targetType === 'windows') && Boolean(vncPort.trim()) && (
                      <div className="flex items-center gap-3">
                        <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap" title={t('srv_ext_vnc_pwd_title')}>
                          {t('srv_ext_label_vnc_pwd')}
                        </label>
                        <div className="relative flex-1">
                          <Input
                            type={showVncPassword ? 'text' : 'password'}
                            value={vncPassword}
                            onChange={(e) => setVncPassword(e.target.value)}
                            maxLength={64}
                            placeholder={
                              isEditMode && existingServer?.vncPassword
                                ? t('srv_ext_vnc_pwd_keep')
                                : (!port.trim() && (targetType !== 'windows' || !rdpPort.trim()))
                                  ? t('srv_ext_vnc_pwd_enter')
                                  : t('srv_ext_vnc_pwd_fallback')
                            }
                            className="h-7 text-xs pr-8 font-mono bg-background"
                            autoComplete="new-password"
                            spellCheck={false}
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            tabIndex={-1}
                            onClick={() => setShowVncPassword((v) => !v)}
                            className="absolute right-1 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground hover:text-foreground"
                          >
                            {showVncPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                          </Button>
                        </div>
                      </div>
                    )}

                    {/* 私钥选择（展示私钥 + 浏览按钮打开选择私钥弹窗） */}
                    {!authProfileId && (authType === 'privateKey' || authType === 'certificate') && (
                      <>
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                            {t('srv_ext_label_private_key')}
                          </label>
                          <div className="flex-1 flex gap-2 items-center">
                            <Input
                              readOnly
                              value={
                                activeKeyEntry
                                  ? `${activeKeyEntry.name} ${
                                      activeKeyEntry.privateKeyPath
                                        ? `(${maskPath(activeKeyEntry.privateKeyPath)})`
                                        : ''
                                    }`
                                  : privateKeyPath
                                  ? maskPath(privateKeyPath)
                                  : ''
                              }
                              placeholder={t('srv_ext_select_private_key')}
                              className="h-7 text-xs font-mono flex-1 bg-muted/20 cursor-pointer"
                              onClick={handleOpenSelectKeyDialog}
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={handleOpenSelectKeyDialog}
                              className="h-7 px-3 text-xs shrink-0"
                            >
                              {t('srv_ext_browse')}
                            </Button>
                          </div>
                        </div>
                      </>
                    )}

                    {/* PKCS#11 智能卡 / 硬件令牌配置 */}
                    {!authProfileId && authType === 'pkcs11' && (
                      <>
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                            {t('srv_ext_label_pkcs11_lib')}
                          </label>
                          <div className="flex-1 flex gap-2 items-center">
                            <Input
                              value={privateKeyPath}
                              onChange={(e) => setPrivateKeyPath(e.target.value)}
                              placeholder={t('srv_ext_pkcs11_lib_placeholder')}
                              className="h-7 text-xs font-mono flex-1 bg-background"
                              spellCheck={false}
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={async () => {
                                const selected = await openDialog({ multiple: false })
                                if (typeof selected === 'string' && selected) {
                                  setPrivateKeyPath(selected)
                                }
                              }}
                              className="h-7 px-3 text-xs shrink-0"
                            >
                              {t('srv_ext_browse')}
                            </Button>
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                            PIN:
                          </label>
                          <Input
                            type="password"
                            value={privateKeyPassphrase}
                            onChange={(e) => setPrivateKeyPassphrase(e.target.value)}
                            placeholder={t('srv_ext_pkcs11_pin_placeholder')}
                            className="h-7 text-xs font-mono flex-1 bg-background"
                            autoComplete="new-password"
                          />
                        </div>
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                            {t('srv_ext_label_key_label')}
                          </label>
                          <Input
                            value={agentIdentity}
                            onChange={(e) => setAgentIdentity(e.target.value)}
                            placeholder={t('srv_ext_pkcs11_label_placeholder')}
                            className="h-7 text-xs font-mono flex-1 bg-background"
                            spellCheck={false}
                          />
                        </div>
                      </>
                    )}

                    {!authProfileId && authType === 'pkcs11' && (
                      <div className="pl-[68px]">
                        <Pkcs11IdentityPicker
                          libraryPath={privateKeyPath}
                          pin={privateKeyPassphrase}
                          selectedValue={agentIdentity}
                          onSelect={setAgentIdentity}
                          tr={(zh, en) => (language.startsWith('zh') ? zh : en)}
                        />
                      </div>
                    )}

                    {/* Kerberos / GSSAPI 单点登录配置 */}
                    {!authProfileId && authType === 'gssapi' && (
                      <>
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                            SPN:
                          </label>
                          <Input
                            value={gssapiSpn}
                            onChange={(e) => setGssapiSpn(e.target.value)}
                            placeholder={t('srv_ext_gssapi_spn_placeholder')}
                            className="h-7 text-xs font-mono flex-1 bg-background"
                            spellCheck={false}
                          />
                        </div>
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                            {t('srv_ext_label_principal')}
                          </label>
                          <Input
                            value={gssapiPrincipal}
                            onChange={(e) => setGssapiPrincipal(e.target.value)}
                            placeholder={t('srv_ext_gssapi_principal_placeholder')}
                            className="h-7 text-xs font-mono flex-1 bg-background"
                            spellCheck={false}
                          />
                        </div>
                        {gssapiPrincipal.trim() && (
                          <div className="flex items-center gap-3">
                            <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                              {t('srv_ext_label_domain_secret')}
                            </label>
                            <Input
                              type="password"
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              placeholder={existingServer?.password ? t('srv_ext_gssapi_pwd_saved') : t('srv_ext_gssapi_pwd_enter')}
                              className="h-7 text-xs flex-1 bg-background"
                              autoComplete="new-password"
                            />
                          </div>
                        )}
                        <div className="flex items-center gap-3">
                          <span className="w-14 shrink-0" />
                          <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={gssapiDelegate}
                              onChange={(e) => setGssapiDelegate(e.target.checked)}
                              className="rounded border-border"
                            />
                            <span>
                              {t('srv_ext_gssapi_delegate')}
                            </span>
                          </label>
                        </div>
                      </>
                    )}

                    {/* SSH Agent 身份选择 */}
                    {!authProfileId && authType === 'sshAgent' && (
                      <div className="flex items-center gap-3">
                        <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                          Agent:
                        </label>
                        <div className="flex-1 flex gap-2 items-center">
                          <SelectPopover
                            value={agentIdentity}
                            onChange={(v) => setAgentIdentity(v ?? '')}
                            options={[
                              { value: '', label: t('srv_ext_agent_first_default') },
                              ...agentIdentities.map((id, idx) => ({ value: id.publicKeyBase64, label: `${id.algorithm} (${id.fingerprint || `Identity ${idx + 1}`})` })),
                            ]}
                            className="h-7 flex-1 font-mono"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={loadAgentIdentities}
                            disabled={loadingAgent}
                            className="h-7 text-xs px-2 shrink-0"
                          >
                            {loadingAgent ? <Loader2 className="h-3 w-3 animate-spin" /> : t('srv_ext_refresh')}
                          </Button>
                        </div>
                      </div>
                    )}
                  </fieldset>
                </>
              )}

              {/* ======================= 文件传输面板 (SFTP / FTP / FTPS) ======================= */}
              {activeCategory === 'fileTransfer' && (targetType === 'linux' || targetType === 'windows') && (
                <div className="space-y-3.5">
                  <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-3 bg-card/20 shadow-2xs">
                    <legend className="px-1.5 text-xs font-medium text-foreground">{t('srv_ext_ft_legend')}</legend>
                    
                    {/* 协议选择 */}
                    <div className="flex items-start gap-3">
                      <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap pt-0.5">
                        {t('srv_ext_label_protocol')}
                      </label>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="radio"
                            name="ftProtocol"
                            value="auto"
                            checked={ftProtocol === 'auto'}
                            onChange={() => setFtProtocol('auto')}
                            className="rounded text-primary focus:ring-primary"
                          />
                          <span>{t('srv_ext_ft_auto')}</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="radio"
                            name="ftProtocol"
                            value="sftp"
                            checked={ftProtocol === 'sftp'}
                            onChange={() => setFtProtocol('sftp')}
                            className="rounded text-primary focus:ring-primary"
                          />
                          <span>{t('srv_ext_ft_sftp_only')}</span>
                        </label>
                        <label
                          className={cn(
                            'inline-flex items-center gap-1.5',
                            targetType === 'windows' ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer',
                          )}
                          title={
                            targetType === 'windows'
                              ? t('srv_ext_ft_win_scp_disabled_title')
                              : undefined
                          }
                        >
                          <input
                            type="radio"
                            name="ftProtocol"
                            value="scp"
                            checked={ftProtocol === 'scp'}
                            disabled={targetType === 'windows'}
                            onChange={() => {
                              if (targetType !== 'windows') setFtProtocol('scp')
                            }}
                            className="rounded text-primary focus:ring-primary"
                          />
                          <span>SCP ({t('srv_ext_ft_scp_desc')})</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="radio"
                            name="ftProtocol"
                            value="ftp"
                            checked={ftProtocol === 'ftp'}
                            onChange={() => {
                              setFtProtocol('ftp')
                              if (!ftPort || ftPort === '22' || ftPort === '990') setFtPort('21')
                            }}
                            className="rounded text-primary focus:ring-primary"
                          />
                          <span>FTP ({t('srv_ext_ft_ftp_desc')})</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="radio"
                            name="ftProtocol"
                            value="ftps"
                            checked={ftProtocol === 'ftps'}
                            onChange={() => {
                              setFtProtocol('ftps')
                              if (!ftPort || ftPort === '22') setFtPort(ftTlsMode === 'implicit' ? '990' : '21')
                            }}
                            className="rounded text-primary focus:ring-primary"
                          />
                          <span>FTPS ({t('srv_ext_ft_ftps_desc')})</span>
                        </label>
                      </div>
                    </div>

                    {/* Windows 主机禁用 SCP 显式提示 */}
                    {targetType === 'windows' && (
                      <div className="flex items-start gap-2 text-xs text-amber-600 dark:text-amber-400 bg-amber-500/10 p-2.5 rounded border border-amber-500/30">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        <span>
                          {ftProtocol === 'scp'
                            ? t('srv_ext_ft_win_scp_fallback')
                            : t('srv_ext_ft_win_scp_disabled_msg')}
                        </span>
                      </div>
                    )}

                    {/* SFTP / SCP 模式提示 */}
                    {(ftProtocol === 'sftp' || ftProtocol === 'auto' || ftProtocol === 'scp') && (
                      <div className="text-xs text-muted-foreground bg-muted/40 p-2.5 rounded border border-border/40">
                        {ftProtocol === 'scp'
                          ? t('srv_ext_ft_scp_hint')
                          : ftProtocol === 'auto'
                            ? t('srv_ext_ft_auto_hint')
                            : t('srv_ext_ft_sftp_hint')}
                      </div>
                    )}

                    {/* FTP / FTPS 独立配置 */}
                    {(ftProtocol === 'ftp' || ftProtocol === 'ftps') && (
                      <>
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                            {t('srv_ext_label_port')}
                          </label>
                          <Input
                            type="number"
                            value={ftPort}
                            onChange={(e) => setFtPort(e.target.value)}
                            placeholder={ftProtocol === 'ftps' && ftTlsMode === 'implicit' ? '990' : '21'}
                            className="h-7 text-xs font-mono w-24 bg-background"
                          />
                          {ftProtocol === 'ftps' && (
                            <div className="flex items-center gap-3 ml-4 text-xs">
                              <span className="text-muted-foreground">{t('srv_ext_label_tls_mode')}</span>
                              <label className="inline-flex items-center gap-1 cursor-pointer">
                                <input
                                  type="radio"
                                  name="ftTlsMode"
                                  value="explicit"
                                  checked={ftTlsMode === 'explicit'}
                                  onChange={() => {
                                    setFtTlsMode('explicit')
                                    if (ftPort === '990') setFtPort('21')
                                  }}
                                  className="text-primary focus:ring-primary"
                                />
                                <span>{t('srv_ext_ftps_explicit')}</span>
                              </label>
                              <label className="inline-flex items-center gap-1 cursor-pointer">
                                <input
                                  type="radio"
                                  name="ftTlsMode"
                                  value="implicit"
                                  checked={ftTlsMode === 'implicit'}
                                  onChange={() => {
                                    setFtTlsMode('implicit')
                                    if (ftPort === '21') setFtPort('990')
                                  }}
                                  className="text-primary focus:ring-primary"
                                />
                                <span>{t('srv_ext_ftps_implicit')}</span>
                              </label>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </fieldset>

                  {/* 文件名字符编码（SFTP / Auto / FTP / FTPS 通用） */}
                  {(ftProtocol === 'auto' || ftProtocol === 'sftp' || ftProtocol === 'ftp' || ftProtocol === 'ftps') && (
                    <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-2 bg-card/20 shadow-2xs">
                      <legend className="px-1.5 text-xs font-medium text-foreground">
                        {t('srv_ext_filename_encoding')}
                      </legend>
                      <div className="flex items-start gap-3">
                        <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap pt-1">
                          {t('srv_ext_label_encoding')}
                        </label>
                        <div className="space-y-1 flex-1">
                          <select
                            aria-label={t('srv_ext_filename_encoding')}
                            value={ftEncoding}
                            onChange={(e) => setFtEncoding(e.target.value as FileTransferEncoding)}
                            className="h-7 text-xs bg-background border border-input rounded px-2"
                          >
                            <option value="utf-8">{t('srv_ext_enc_utf8')}</option>
                            <option value="auto">{t('srv_ext_enc_auto')}</option>
                            <option value="gbk">{t('srv_ext_enc_gbk')}</option>
                            <option value="gb18030">{t('srv_ext_enc_gb18030')}</option>
                          </select>
                          <p className="text-[11px] text-muted-foreground">
                            {t('srv_ext_filename_encoding_hint')}
                          </p>
                        </div>
                      </div>
                    </fieldset>
                  )}

                  {/* FTP / FTPS 认证与传输选项 */}
                  {(ftProtocol === 'ftp' || ftProtocol === 'ftps') && (
                    <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-3 bg-card/20 shadow-2xs">
                      <legend className="px-1.5 text-xs font-medium text-foreground">{t('srv_ext_ft_auth_legend')}</legend>
                      
                      {/* 复用凭据 / 匿名登录勾选框 */}
                      <div className="flex items-center gap-6 text-xs">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={ftUseServerCredentials}
                            onChange={(e) => {
                              setFtUseServerCredentials(e.target.checked)
                              if (e.target.checked) setFtAnonymous(false)
                            }}
                            className="rounded text-primary focus:ring-primary"
                          />
                          <span className="font-medium text-foreground">{t('srv_ext_ft_reuse_creds')}</span>
                        </label>
                        {!ftUseServerCredentials && (
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={ftAnonymous}
                              onChange={(e) => setFtAnonymous(e.target.checked)}
                              className="rounded text-primary focus:ring-primary"
                            />
                            <span>{t('srv_ext_ft_anonymous')}</span>
                          </label>
                        )}
                      </div>

                      {/* 独立用户名密码 */}
                      {!ftUseServerCredentials && !ftAnonymous && (
                        <div className="space-y-2 pt-1 border-t border-border/40">
                          <div className="flex items-center gap-3">
                            <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                              {t('srv_ext_ft_user_label')}
                            </label>
                            <Input
                              value={ftUsername}
                              onChange={(e) => setFtUsername(e.target.value)}
                              placeholder={t('srv_ext_ftp_user_placeholder')}
                              className="h-7 text-xs flex-1 bg-background"
                            />
                          </div>
                          <div className="flex items-center gap-3">
                            <label className="text-xs font-normal text-foreground w-14 text-right shrink-0 whitespace-nowrap">
                              {t('srv_ext_label_password')}
                            </label>
                            <div className="relative flex-1">
                              <Input
                                type={showFtPassword ? 'text' : 'password'}
                                value={ftPassword}
                                onChange={(e) => setFtPassword(e.target.value)}
                                placeholder={isEditMode ? t('srv_ext_ft_pwd_keep') : t('srv_ext_ftp_pwd_enter')}
                                className="h-7 text-xs pr-8 font-mono bg-background"
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                tabIndex={-1}
                                onClick={() => setShowFtPassword((v) => !v)}
                                className="absolute right-1 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground hover:text-foreground"
                              >
                                {showFtPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                              </Button>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* 高级传输模式与编码 */}
                      <div className="pt-2 border-t border-border/40 space-y-2">
                        <div className="flex items-center gap-6 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="text-muted-foreground">{t('srv_ext_ft_data_mode')}</span>
                            <label className="inline-flex items-center gap-1 cursor-pointer">
                              <input
                                type="radio"
                                name="ftTransferMode"
                                value="passive"
                                checked={ftTransferMode === 'passive'}
                                onChange={() => setFtTransferMode('passive')}
                                className="text-primary focus:ring-primary"
                              />
                              <span>{t('srv_ext_ft_pasv')}</span>
                            </label>
                            <label className="inline-flex items-center gap-1 cursor-pointer">
                              <input
                                type="radio"
                                name="ftTransferMode"
                                value="active"
                                checked={ftTransferMode === 'active'}
                                onChange={() => setFtTransferMode('active')}
                                className="text-primary focus:ring-primary"
                              />
                              <span>{t('srv_ext_ft_port')}</span>
                            </label>
                          </div>

                        </div>

                        {ftProtocol === 'ftps' && (
                          <div className="flex items-center gap-1.5 text-xs">
                            <label className="inline-flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={ftAllowInvalidCerts}
                                onChange={(e) => setFtAllowInvalidCerts(e.target.checked)}
                                className="rounded text-primary focus:ring-primary"
                              />
                              <span className="text-muted-foreground">{t('srv_ext_ft_allow_invalid_certs')}</span>
                            </label>
                          </div>
                        )}
                      </div>
                    </fieldset>
                  )}
                </div>
              )}

              {/* ======================= 代理服务器面板 ======================= */}
              {activeCategory === 'proxy' && canConfigureSshRouting && (
                <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-3 bg-card/20 shadow-2xs">
                  <legend className="px-1.5 text-xs font-medium text-foreground">{t('srv_ext_nav_proxy')}</legend>
                  <InlineProxyEditor value={proxyConfig} onChange={setProxyConfig} authKeys={authKeys} onAuthKeysChange={setAuthKeys} />
                </fieldset>
              )}

              {/* ======================= 隧道面板 ======================= */}
              {activeCategory === 'tunnels' && canConfigureSshRouting && (
                <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-3 bg-card/20 shadow-2xs">
                  <legend className="px-1.5 text-xs font-medium text-foreground">{t('srv_ext_tunnels_legend')}</legend>
                  <InlineTunnelEditor value={tunnelsConfig} onChange={setTunnelsConfig} />
                </fieldset>
              )}

              {/* ======================= 登录脚本面板 ======================= */}
              {activeCategory === 'logonScripts' && (
                <LogonScriptsTab
                  config={logonScriptsConfig}
                  onChange={setLogonScriptsConfig}
                  tr={(zh, en) => (language.startsWith('zh') ? zh : en)}
                />
              )}

              {/* ======================= 高级设置面板 ======================= */}
              {activeCategory === 'advanced' && (
                <div className="space-y-4">
                  <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-3 bg-card/20 shadow-2xs">
                    <legend className="px-1.5 text-xs font-medium text-foreground">{t('srv_ext_basic_advanced_legend')}</legend>
                    {/* 连接超时 */}
                    <div className="flex items-center gap-3 pt-2">
                      <label className="text-xs font-normal text-foreground shrink-0">
                        {t('srv_ext_conn_timeout')}
                      </label>
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="number"
                          value={connectionTimeout}
                          onChange={(e) => setConnectionTimeout(e.target.value)}
                          maxLength={4}
                          placeholder="30"
                          className="h-7 text-xs font-mono w-20 bg-background text-center"
                        />
                        <span className="text-xs text-muted-foreground">{t('srv_ext_seconds_unit')}</span>
                      </div>
                    </div>

                    {/* 终端类型 (TERM) */}
                    {(targetType === 'local' || protocol === 'ssh' || protocol === 'telnet' || inferredProtocols.includes('ssh')) && (
                      <div className="flex items-center gap-3 pt-1">
                        <label className="text-xs font-normal text-foreground shrink-0">
                          {t('srv_ext_term_type_label')}
                        </label>
                        <SelectPopover
                          value={terminalType}
                          onChange={(v) => setTerminalType(v ?? '')}
                          options={[
                            { value: '', label: t('srv_ext_term_type_inherit') },
                            { value: 'xterm-256color', label: 'xterm-256color' },
                            { value: 'xterm', label: 'xterm' },
                            { value: 'vt100', label: 'vt100' },
                            { value: 'vt220', label: 'vt220' },
                            { value: 'vt320', label: 'vt320' },
                            { value: 'linux', label: 'linux' },
                            { value: 'ansi', label: 'ansi' },
                            { value: 'scoansi', label: 'scoansi' },
                          ]}
                          className="h-7 w-60"
                        />
                      </div>
                    )}

                    {/* 自定义会话图标 */}
                    <div className="flex items-start gap-3 pt-1">
                      <label className="text-xs font-normal text-foreground shrink-0 pt-1">
                        {t('srv_ext_session_icon_label')}
                      </label>
                      <div className="flex flex-col gap-1.5 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Input
                            value={sessionIcon}
                            onChange={(e) => setSessionIcon(e.target.value)}
                            placeholder={t('srv_ext_session_icon_placeholder')}
                            maxLength={8}
                            className="h-7 text-xs w-40 bg-background"
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            onClick={() => setSessionIcon('')}
                          >
                            {t('srv_ext_clear')}
                          </Button>
                        </div>
                        <div className="flex flex-wrap gap-0.5 max-w-[260px]">
                          {SESSION_ICON_PRESETS.map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => setSessionIcon(emoji)}
                              className={cn(
                                'h-6 w-6 rounded text-sm leading-none hover:bg-accent transition-colors',
                                sessionIcon === emoji && 'bg-accent ring-1 ring-primary',
                              )}
                              title={emoji}
                            >
                              {emoji}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* SSH Agent Forwarding */}
                    {targetType !== 'local' && (protocol === 'ssh' || inferredProtocols.includes('ssh')) && (() => {
                      const boundProfile = authProfileId ? authProfiles.find((p) => p.id === authProfileId) : undefined
                      const effectiveForwardAgent = boundProfile ? boundProfile.forwardAgent : forwardAgent
                      return (
                        <div className="pt-2 border-t border-border/40 space-y-1.5">
                          <div className="flex items-center justify-between gap-3">
                            <div className="space-y-0.5">
                              <span className="text-xs font-medium text-foreground">
                                {t('srv_ext_agent_fwd_title')}
                              </span>
                              <p className="text-[11px] text-muted-foreground">
                                {boundProfile
                                  ? t('srv_ext_agent_fwd_profile_desc', {
                                      name: boundProfile.name,
                                      status: boundProfile.forwardAgent ? t('srv_ext_status_enabled') : t('srv_ext_status_disabled'),
                                    })
                                  : t('srv_ext_agent_fwd_desc')}
                              </p>
                            </div>
                            <Switch
                              checked={effectiveForwardAgent}
                              disabled={Boolean(authProfileId)}
                              onCheckedChange={setForwardAgent}
                            />
                          </div>
                          {effectiveForwardAgent && (
                            <p className="text-[11px] text-amber-600 dark:text-amber-400">
                              {t('srv_ext_agent_fwd_warning')}
                            </p>
                          )}
                        </div>
                      )
                    })()}

                    {/* SSH X11 图形转发 (X11 Forwarding) */}
                    {targetType !== 'local' && (protocol === 'ssh' || inferredProtocols.includes('ssh')) && (
                      <div className="pt-2 border-t border-border/40 space-y-2">
                        <div className="flex items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <span className="text-xs font-medium text-foreground">
                              {t('srv_ext_x11_fwd_title')}
                            </span>
                            <p className="text-[11px] text-muted-foreground">
                              {t('srv_ext_x11_fwd_desc')}
                            </p>
                          </div>
                          <Switch
                            checked={x11Forwarding}
                            onCheckedChange={async (checked) => {
                              setX11Forwarding(checked)
                              if (checked && !x11Probe && backend?.ssh?.probeX11Environment) {
                                setProbingX11(true)
                                try {
                                  const res = await backend.ssh.probeX11Environment()
                                  setX11Probe(res)
                                } catch {
                                  // ignore probe errors
                                } finally {
                                  setProbingX11(false)
                                }
                              }
                            }}
                          />
                        </div>
                        {x11Forwarding && (
                          <div className="rounded border border-border/50 bg-muted/20 p-2 space-y-1.5 text-[11px]">
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-6 px-2 text-[11px]"
                                disabled={probingX11}
                                onClick={async () => {
                                  const probeFn = backend?.ssh?.probeX11Environment
                                  if (!probeFn) return
                                  setProbingX11(true)
                                  try {
                                    const res = await probeFn()
                                    setX11Probe(res)
                                  } catch (err) {
                                    toast.error(err instanceof Error ? err.message : String(err))
                                  } finally {
                                    setProbingX11(false)
                                  }
                                }}
                              >
                                {probingX11 ? (
                                  <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                                ) : (
                                  <RefreshCw className="h-3 w-3 mr-1" />
                                )}
                                {t('srv_ext_x11_probe')}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-6 px-2 text-[11px]"
                                disabled={importingX11Addon}
                                onClick={async () => {
                                  const importFn = backend?.ssh?.importX11Addon
                                  if (!importFn) return
                                  const selected = await openDialog({
                                    multiple: false,
                                    filters: [
                                      {
                                        name: t('srv_ext_x11_addon_name'),
                                        extensions: ['zip', 'exe'],
                                      },
                                    ],
                                  })
                                  if (!selected || typeof selected !== 'string') return
                                  setImportingX11Addon(true)
                                  try {
                                    const res = await importFn(selected)
                                    setX11Probe(res)
                                    toast.success(t('srv_ext_x11_addon_imported'))
                                  } catch (err) {
                                    toast.error(err instanceof Error ? err.message : String(err))
                                  } finally {
                                    setImportingX11Addon(false)
                                  }
                                }}
                              >
                                {importingX11Addon && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}
                                {t('srv_ext_x11_import_addon')}
                              </Button>
                            </div>
                            {x11Probe && (
                              <div className="space-y-0.5 text-muted-foreground">
                                <p className={x11Probe.reachabilityOk ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                                  {x11Probe.message}
                                </p>
                                {x11Probe.executablePath && (
                                  <p className="font-mono text-[10px] truncate" title={x11Probe.executablePath}>
                                    {x11Probe.detectedServer}: {x11Probe.executablePath}
                                  </p>
                                )}
                                <p className="font-mono text-[10px] truncate text-muted-foreground/70" title={x11Probe.addonDir}>
                                  {t('srv_ext_x11_addon_dir')}: {x11Probe.addonDir}
                                </p>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </fieldset>

                  {/* 会话日志自动落盘 */}
                  <fieldset className="border border-border/70 rounded-md p-3.5 pt-1 space-y-3 bg-card/20 shadow-2xs">
                    <legend className="px-1.5 text-xs font-medium text-foreground">{t('srv_ext_session_log_legend')}</legend>
                    <div className="flex items-center justify-between pt-1">
                      <div className="space-y-0.5">
                        <span className="text-xs font-medium text-foreground">
                          {t('srv_ext_session_log_enable')}
                        </span>
                        <p className="text-[11px] text-muted-foreground">
                          {t('srv_ext_session_log_desc')}
                        </p>
                      </div>
                      <Switch
                        checked={sessionLoggingEnabled}
                        onCheckedChange={setSessionLoggingEnabled}
                      />
                    </div>

                    {sessionLoggingEnabled && (
                      <div className="space-y-3 pt-2 border-t border-border/40 text-xs animate-in fade-in">
                        {/* 日志格式选择 */}
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground shrink-0">{t('srv_ext_session_log_format')}</span>
                          <div className="flex items-center gap-1 bg-background border border-border rounded-md p-0.5">
                            <button
                              type="button"
                              onClick={() => setSessionLoggingFormat('plain')}
                              className={cn(
                                "px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer",
                                sessionLoggingFormat === 'plain'
                                  ? "bg-primary text-primary-foreground font-medium shadow-xs"
                                  : "text-muted-foreground hover:text-foreground"
                              )}
                            >
                              {t('srv_ext_session_log_plain')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setSessionLoggingFormat('timestamped')}
                              className={cn(
                                "px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer",
                                sessionLoggingFormat === 'timestamped'
                                  ? "bg-primary text-primary-foreground font-medium shadow-xs"
                                  : "text-muted-foreground hover:text-foreground"
                              )}
                            >
                              {t('srv_ext_session_log_timestamped')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setSessionLoggingFormat('raw')}
                              className={cn(
                                "px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer",
                                sessionLoggingFormat === 'raw'
                                  ? "bg-primary text-primary-foreground font-medium shadow-xs"
                                  : "text-muted-foreground hover:text-foreground"
                              )}
                            >
                              {t('srv_ext_session_log_raw')}
                            </button>
                          </div>
                        </div>

                        {/* 自定义保存目录 */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="text-muted-foreground">{t('srv_ext_session_log_dir_label')}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <Input
                              value={sessionLoggingDir}
                              onChange={(e) => setSessionLoggingDir(e.target.value)}
                              placeholder={t('srv_ext_session_log_dir_placeholder')}
                              className="h-7 text-xs font-mono flex-1 bg-background"
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 text-xs shrink-0 cursor-pointer"
                              onClick={async () => {
                                const selected = await openDialog({
                                  directory: true,
                                  multiple: false,
                                  title: t('srv_ext_session_log_dir_title'),
                                })
                                if (typeof selected === 'string' && selected) {
                                  setSessionLoggingDir(selected)
                                }
                              }}
                            >
                              {t('srv_ext_select_btn')}
                            </Button>
                          </div>
                        </div>

                        {/* 自定义文件名模版 */}
                        <div className="space-y-1">
                          <span className="text-muted-foreground">{t('srv_ext_session_log_pattern_label')}</span>
                          <Input
                            value={sessionLoggingPattern}
                            onChange={(e) => setSessionLoggingPattern(e.target.value)}
                            placeholder="%n_%h_%d_%t.log"
                            className="h-7 text-xs font-mono bg-background"
                          />
                          <p className="text-[10px] text-muted-foreground/80">
                            {t('srv_ext_session_log_macros')}
                          </p>
                        </div>
                      </div>
                    )}
                  </fieldset>
                </div>
              )}
            </div>
          </div>

          {/* 底部操作按钮栏（确定 / 取消 / 测试） */}
          <div className="px-5 py-2.5 border-t border-border/60 bg-muted/20 flex items-center justify-between flex-shrink-0">
            {/* 左侧：测试连接 */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleTestConnection}
              disabled={
                testing ||
                targetType === 'local' ||
                (targetType === 'serial'
                  ? !serialPortName.trim()
                  : activeCategory === 'fileTransfer' && (ftProtocol === 'ftp' || ftProtocol === 'ftps')
                  ? !host.trim()
                  : (!host.trim() || (
                    !authProfileId
                    && targetType !== 'kubernetes'
                    && !((targetType === 'linux' || targetType === 'windows') && !port.trim() && (targetType !== 'windows' || !rdpPort.trim()) && Boolean(vncPort.trim()))
                    && !username.trim()
                  )))
              }
              className="h-7 gap-1 px-3 text-xs cursor-pointer"
            >
              {testing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3 text-amber-500" />}
              {testing ? t('srv_ext_testing') : t('srv_ext_test_btn')}
            </Button>

            {/* 右侧：确定、取消 */}
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                onClick={handleSave}
                disabled={
                  saving ||
                  !name.trim() ||
                  (targetType === 'local'
                    ? false
                    : targetType === 'serial'
                    ? !serialPortName.trim()
                    : (!host.trim() || (
                      !authProfileId
                      && targetType !== 'kubernetes'
                      && !((targetType === 'linux' || targetType === 'windows') && !port.trim() && (targetType !== 'windows' || !rdpPort.trim()) && Boolean(vncPort.trim()))
                      && !username.trim()
                    )))
                }
                className="h-7 px-5 text-xs font-semibold cursor-pointer"
              >
                {saving ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                {t('srv_ext_ok_btn')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onClose}
                className="h-7 px-4 text-xs cursor-pointer"
              >
                {t('srv_ext_cancel_btn')}
              </Button>
            </div>
          </div>
        </DialogContent>
      {/* 选私钥 / 导入私钥 弹框嵌套进外层 Dialog 内（而非兄弟节点），
          让 Radix 的 DismissableLayer 共享同一作用域，正确协调层栈：
          关闭内层弹框时不会误关外层（修复「关一个全关」问题）。 */}
      {/* 选私钥 / 导入私钥 弹框嵌套进外层 Dialog 内（而非兄弟节点），
          让 Radix 的 DismissableLayer 共享同一作用域，正确协调层栈：
          关闭内层弹框时不会误关外层（修复「关一个全关」问题）。 */}
      <SelectKeyDialog
        open={selectKeyModalOpen}
        onOpenChange={setSelectKeyModalOpen}
        authKeys={authKeys}
        onAuthKeysChange={setAuthKeys}
        selectedKeyId={selectedKeyIdInModal}
        authType={authType === 'certificate' ? 'certificate' : 'privateKey'}
        onConfirm={(target) => {
          setActiveKeyId(target.id)
          setSelectedKeyIdInModal(target.id)
          setPrivateKeyPath(target.privateKeyPath || '')
          setPrivateKeyPassphrase(target.passphrase || '')
          // 仅全局密钥库条目的 id 是 ssh_keys 表主键；本地自建条目的 id 不可作为 sshKeyId
          setSshKeyId(target.isGlobal ? target.id : '')
          if (target.certificatePath) setCertificatePath(target.certificatePath)
        }}
      />
      {/* 外层 Dialog 闭合（选私钥/导入私钥已嵌套于其内部） */}
      </Dialog>
    </>
  )
}
