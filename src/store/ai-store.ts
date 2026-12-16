/**
 * src/store/ai-store.ts
 *
 * Qshell AIOps & Terminal Copilot 状态管理 Store
 * 支持本地持久化设置，连接测试，错误诊断与自然语言指令生成
 */

import { create } from 'zustand'
import type {
  AIProvider,
  AIProtocol,
  AISettings,
  ConfiguredProvider,
  AIDiagnosisResult,
  AIPromptContext,
  CommandRiskAnalysis,
  AIAssistantMode,
  AIAssistantMessage,
  AIAssistantSession,
  AIMascotMood,
  AIExecutionMode,
  AIAssistantExecutionCard,
  ShellPipelineExplainResult,
} from '@/types/ai'
import { AI_PROVIDER_PRESETS } from '@/types/ai'
import {
  testConnection,
  fetchProviderModels,
  diagnoseTerminalError,
  generateCommand,
  sendAssistantChat,
  extractCommandsFromContent,
  isLikelyShellCommand,
} from '@/services/ai/ai-client'
import { isEphemeralVirtualServerId } from '@/services/connection-targets'
import { useAppStore } from '@/store'
import {
  getSecret,
  setSecret,
  deleteSecret,
  VAULT_KEY_AI_SETTINGS_API_KEY,
  aiProviderVaultKey,
} from '@/lib/secret-vault'
import { emitAutoSync } from '@/lib/auto-sync-bus'
import { translate } from '@/i18n'
import { backend } from '@/services/api'
import {
  resolveProbePlan,
  executeSafeProbe,
  formatProbeReportForAI,
  buildServerInventory,
  findActiveConnectionId,
} from '@/services/ai/server-probe-service'
import {
  evaluateCommandForExecution,
  wrapSafeInspectionCommand,
  generateExecutionSummary,
  recordAudit,
  sanitize,
} from '@/services/ai/command-guard'
import {
  executeWithAdaptiveRetry,
  type CommandExecResult,
} from '@/services/ai/adaptive-command-executor'
import {
  explainShellCommand,
  detectUserIntent,
} from '@/services/ai/shell-explainer'
import {
  buildDockerDiagnosisPrompt,
  generateOfflineDockerDiagnosis,
  type DockerDiagnosisParams,
} from '@/services/ai/docker-diagnoser'

const AI_SETTINGS_STORAGE_KEY = 'qshell_ai_settings_v1'
const AI_MODELS_CACHE_STORAGE_KEY = 'qshell_ai_models_cache_v1'
const AI_CONFIGURED_PROVIDERS_KEY = 'qshell_ai_configured_providers_v1'
const AI_SHOW_FLOATING_MASCOT_KEY = 'qshell_ai_show_floating_mascot_v1'
const AI_MASCOT_MINIMIZED_KEY = 'qshell_ai_mascot_minimized_v1'
const AI_MASCOT_PEEK_Y_KEY = 'qshell_ai_mascot_peek_y_v1'
const AI_MASTER_ENABLED_KEY = 'qshell_ai_master_enabled_v1'
const AI_ASSISTANT_SESSIONS_KEY = 'qshell_ai_assistant_sessions_v1'

export const DEFAULT_MAX_ASSISTANT_SESSIONS = 30
export const DEFAULT_MAX_MESSAGES_PER_SESSION = 50
export const MAX_EXECUTION_CARD_OUTPUT_LENGTH = 8192 // 8KB: 单次命令采样输出上限，超长截断防撑爆本地存储

/** 首页/全局作用域在打开状态记忆中的 key */
const AI_SCOPE_GLOBAL_KEY = '__global__'

/** 将作用域（标签页 id 或 null=首页）映射为打开状态记忆的 key */
function assistantScopeKey(tabId: string | null): string {
  return tabId ? `tab:${tabId}` : AI_SCOPE_GLOBAL_KEY
}

/**
 * 裁剪单个消息，防止过大的回显/输出撑爆本地存储空间 (如几万行的日志输出)
 */
export function sanitizeMessageForStorage(msg: AIAssistantMessage): AIAssistantMessage {
  if (!msg.executionCard || !msg.executionCard.output) return msg
  if (msg.executionCard.output.length > MAX_EXECUTION_CARD_OUTPUT_LENGTH) {
    return {
      ...msg,
      executionCard: {
        ...msg.executionCard,
        output:
          msg.executionCard.output.slice(0, MAX_EXECUTION_CARD_OUTPUT_LENGTH) +
          '\n\n' +
          translate('ai_ui_output_truncated_8kb'),
      },
    }
  }
  return msg
}

/**
 * 滚动修剪会话与问答记录：
 * 1. 确保每个会话内部的消息数不超过 maxMessagesPerSession（FIFO 滚动淘汰最旧的消息，保留最近的问答）
 * 2. 裁剪超大命令输出，避免单条庞大回显直接把 localStorage 填满
 * 3. 确保总会话数不超过 maxSessions（按 updatedAt 降序排序，超出上限时淘汰最久未活跃的旧会话）
 */
export function pruneAssistantSessions(
  sessions: AIAssistantSession[],
  maxSessions: number = DEFAULT_MAX_ASSISTANT_SESSIONS,
  maxMessagesPerSession: number = DEFAULT_MAX_MESSAGES_PER_SESSION,
): AIAssistantSession[] {
  if (!Array.isArray(sessions)) return []

  const safeMaxSessions = Math.max(1, maxSessions)
  const safeMaxMessages = Math.max(1, maxMessagesPerSession)

  // 1. 修剪每个会话内部的消息数量与超大输出
  const prunedPerSession = sessions.map((s) => {
    let msgs = s.messages || []
    if (msgs.length > safeMaxMessages) {
      // 保留最新的 safeMaxMessages 条记录 (滑动窗口滚动淘汰最旧消息)
      msgs = msgs.slice(-safeMaxMessages)
    }
    msgs = msgs.map(sanitizeMessageForStorage)
    return {
      ...s,
      messages: msgs,
    }
  })

  // 2. 按最近更新时间 (updatedAt || createdAt) 从新到旧排序
  const sorted = [...prunedPerSession].sort(
    (a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0),
  )

  // 3. 截取最大保留数量 (滚动淘汰超出上限的最旧会话)
  if (sorted.length > safeMaxSessions) {
    return sorted.slice(0, safeMaxSessions)
  }
  return sorted
}

/**
 * 计算当前 AI 问答历史记录占用的会话数、消息总数与近似存储体积
 */
export function getAssistantStorageStats(sessions: AIAssistantSession[]): {
  sessionCount: number
  messageCount: number
  approxBytes: number
  approxFormatted: string
} {
  const sessionCount = sessions.length
  let messageCount = 0
  for (const s of sessions) {
    messageCount += s.messages ? s.messages.length : 0
  }
  let approxBytes = 0
  try {
    const raw = localStorage.getItem(AI_ASSISTANT_SESSIONS_KEY)
    if (raw) {
      approxBytes = new Blob([raw]).size
    } else if (sessions.length > 0) {
      approxBytes = JSON.stringify(sessions).length
    }
  } catch {
    approxBytes = JSON.stringify(sessions).length
  }

  let approxFormatted = `${approxBytes} B`
  if (approxBytes > 1024 * 1024) {
    approxFormatted = `${(approxBytes / (1024 * 1024)).toFixed(2)} MB`
  } else if (approxBytes > 1024) {
    approxFormatted = `${(approxBytes / 1024).toFixed(1)} KB`
  }

  return { sessionCount, messageCount, approxBytes, approxFormatted }
}

export function loadSavedAssistantSessions(
  maxSessions: number = DEFAULT_MAX_ASSISTANT_SESSIONS,
  maxMessagesPerSession: number = DEFAULT_MAX_MESSAGES_PER_SESSION,
): AIAssistantSession[] {
  try {
    const raw = localStorage.getItem(AI_ASSISTANT_SESSIONS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        return pruneAssistantSessions(parsed, maxSessions, maxMessagesPerSession)
      }
    }
  } catch {
    /* ignore */
  }
  return []
}

export function saveAssistantSessions(
  sessions: AIAssistantSession[],
  maxSessions: number = DEFAULT_MAX_ASSISTANT_SESSIONS,
  maxMessagesPerSession: number = DEFAULT_MAX_MESSAGES_PER_SESSION,
): void {
  try {
    const pruned = pruneAssistantSessions(sessions, maxSessions, maxMessagesPerSession)
    localStorage.setItem(AI_ASSISTANT_SESSIONS_KEY, JSON.stringify(pruned))
  } catch (err) {
    console.warn('[AIStore] LocalStorage quota warning when saving assistant sessions:', err)
    try {
      const emergencyPruned = pruneAssistantSessions(
        sessions,
        Math.max(5, Math.floor(maxSessions / 2)),
        Math.max(10, Math.floor(maxMessagesPerSession / 2)),
      )
      localStorage.setItem(AI_ASSISTANT_SESSIONS_KEY, JSON.stringify(emergencyPruned))
    } catch {
      /* ignore fatal quota exceeded */
    }
  }
}

export function autoSyncCurrentSession(
  sessions: AIAssistantSession[],
  currentId: string | null,
  messages: AIAssistantMessage[],
  mode: AIAssistantMode,
  maxSessions: number = DEFAULT_MAX_ASSISTANT_SESSIONS,
  maxMessagesPerSession: number = DEFAULT_MAX_MESSAGES_PER_SESSION,
  serverId: string | null = null,
): { updatedSessions: AIAssistantSession[]; activeId: string } {
  if (messages.length === 0) {
    return { updatedSessions: sessions, activeId: currentId || '' }
  }
  const firstUserMsg = messages.find((m) => m.role === 'user')
  const title = (firstUserMsg?.content.trim().slice(0, 36) || translate('ai_ui_new_session_title')).replace(/\n+/g, ' ')
  const now = Date.now()

  let activeId = currentId
  let updatedSessions = [...sessions]

  let safeMessages = messages
  if (safeMessages.length > maxMessagesPerSession) {
    safeMessages = safeMessages.slice(-maxMessagesPerSession)
  }
  safeMessages = safeMessages.map(sanitizeMessageForStorage)

  if (activeId && updatedSessions.some((s) => s.id === activeId)) {
    updatedSessions = updatedSessions.map((s) => {
      if (s.id === activeId) {
        return {
          ...s,
          title: s.title || title,
          messages: safeMessages,
          updatedAt: now,
          mode,
        }
      }
      return s
    })
  } else {
    activeId = `session_${now}_${Math.random().toString(36).slice(2, 7)}`
    const newSession: AIAssistantSession = {
      id: activeId,
      title,
      messages: safeMessages,
      createdAt: now,
      updatedAt: now,
      mode,
      serverId,
    }
    updatedSessions = [newSession, ...updatedSessions]
  }

  const prunedSessions = pruneAssistantSessions(updatedSessions, maxSessions, maxMessagesPerSession)
  saveAssistantSessions(prunedSessions, maxSessions, maxMessagesPerSession)
  return { updatedSessions: prunedSessions, activeId }
}

function loadSavedEnableAiGlobal(): boolean {
  try {
    const raw = localStorage.getItem(AI_MASTER_ENABLED_KEY)
    if (raw !== null) {
      return raw === 'true'
    }
  } catch {
    /* ignore */
  }
  return true
}

function saveEnableAiGlobal(val: boolean): void {
  try {
    localStorage.setItem(AI_MASTER_ENABLED_KEY, String(val))
  } catch {
    /* ignore */
  }
}

/**
 * 判断当前是否有效配置并启用了可用的 AI 模型提供商
 */
export function hasActiveAIProvider(
  configuredProviders: ConfiguredProvider[],
  settings: AISettings,
): boolean {
  const activeProv = configuredProviders.find((p) => p.isEnabled)
  if (activeProv) {
    return Boolean(
      activeProv.apiKey?.trim() ||
      activeProv.provider === 'ollama' ||
      activeProv.baseUrl.includes('11434')
    )
  }
  return Boolean(
    settings.apiKey?.trim() ||
    settings.provider === 'ollama' ||
    settings.baseUrl.includes('11434')
  )
}

function loadSavedShowFloatingMascot(): boolean {
  try {
    const raw = localStorage.getItem(AI_SHOW_FLOATING_MASCOT_KEY)
    if (raw !== null) {
      return raw === 'true'
    }
  } catch {
    /* ignore */
  }
  return true
}

function saveShowFloatingMascot(val: boolean): void {
  try {
    localStorage.setItem(AI_SHOW_FLOATING_MASCOT_KEY, String(val))
  } catch {
    /* ignore */
  }
}

function loadSavedMascotMinimized(): boolean {
  try {
    const raw = localStorage.getItem(AI_MASCOT_MINIMIZED_KEY)
    if (raw !== null) {
      return raw === 'true'
    }
  } catch {
    /* ignore */
  }
  // 默认小人隐藏停靠在边上（探头态），点击探头或唤起 AI 时展开
  return true
}

function saveMascotMinimized(val: boolean): void {
  try {
    localStorage.setItem(AI_MASCOT_MINIMIZED_KEY, String(val))
  } catch {
    /* ignore */
  }
}

function loadSavedMascotPeekY(): number {
  try {
    const raw = localStorage.getItem(AI_MASCOT_PEEK_Y_KEY)
    if (raw !== null) {
      const parsed = Number(raw)
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed
      }
    }
  } catch {
    /* ignore */
  }
  return 400
}

function saveMascotPeekY(y: number): void {
  try {
    localStorage.setItem(AI_MASCOT_PEEK_Y_KEY, String(Math.round(y)))
  } catch {
    /* ignore */
  }
}

const DEFAULT_SETTINGS: AISettings = {
  provider: 'deepseek',
  protocol: 'openai',
  baseUrl: AI_PROVIDER_PRESETS.deepseek.defaultBaseUrl,
  apiKey: '',
  model: '',
  temperature: 0.3,
  maxTokens: 8192,
  enableDlp: true,
  maskPrivateIps: false,
  executionMode: 'auto_readonly',
  customBlacklist: [],
  allowWriteMcpTools: false,
  maxAssistantSessions: DEFAULT_MAX_ASSISTANT_SESSIONS,
  maxMessagesPerSession: DEFAULT_MAX_MESSAGES_PER_SESSION,
}

function loadSavedSettings(): AISettings {
  try {
    const raw = localStorage.getItem(AI_SETTINGS_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      const merged: AISettings = { ...DEFAULT_SETTINGS, ...parsed }
      // 防止旧版本或配置损坏写入非法执行模式，导致策略判定出现空档
      if (!['ask', 'auto_readonly', 'disabled'].includes(merged.executionMode || '')) {
        merged.executionMode = DEFAULT_SETTINGS.executionMode
      }
      // 旧版明文 apiKey 立即迁移至安全密库并从 localStorage 脱敏移除
      if (typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) {
        setSecret(VAULT_KEY_AI_SETTINGS_API_KEY, parsed.apiKey.trim())
        localStorage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify({ ...merged, apiKey: '' }))
      }
      merged.apiKey = getSecret(VAULT_KEY_AI_SETTINGS_API_KEY) || ''
      return merged
    }
  } catch {
    /* ignore */
  }
  const vaultKey = getSecret(VAULT_KEY_AI_SETTINGS_API_KEY)
  return vaultKey ? { ...DEFAULT_SETTINGS, apiKey: vaultKey } : DEFAULT_SETTINGS
}

function saveSettings(settings: AISettings): void {
  try {
    setSecret(VAULT_KEY_AI_SETTINGS_API_KEY, settings.apiKey || '')
    localStorage.setItem(
      AI_SETTINGS_STORAGE_KEY,
      JSON.stringify({ ...settings, apiKey: '' }),
    )
  } catch {
    /* ignore */
  }
}

function writeConfiguredProvidersSanitizedJson(providers: ConfiguredProvider[]): void {
  try {
    const sanitized = providers.map((p) => ({ ...p, apiKey: '' }))
    localStorage.setItem(AI_CONFIGURED_PROVIDERS_KEY, JSON.stringify(sanitized))
  } catch {
    /* ignore */
  }
}

function loadSavedConfiguredProviders(fallbackSettings: AISettings): ConfiguredProvider[] {
  try {
    const raw = localStorage.getItem(AI_CONFIGURED_PROVIDERS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.length > 0) {
        // 同一个厂商只保留一条配置（优先保留已启用的那条），兼容历史重复数据
        const byProvider = new Map<string, ConfiguredProvider>()
        for (const p of parsed as ConfiguredProvider[]) {
          if (!p?.provider) continue
          const migratedKey = typeof p.apiKey === 'string' ? p.apiKey.trim() : ''
          if (migratedKey && p.id) {
            setSecret(aiProviderVaultKey(p.id), migratedKey)
          }
          const resolvedKey = (p.id ? getSecret(aiProviderVaultKey(p.id)) : '') || migratedKey
          const hydratedItem: ConfiguredProvider = { ...p, apiKey: resolvedKey }
          const existing = byProvider.get(p.provider)
          if (!existing || (hydratedItem.isEnabled && !existing.isEnabled)) {
            byProvider.set(p.provider, hydratedItem)
          }
        }
        // Enforce single active provider constraint
        let hasActive = false
        const normalized = Array.from(byProvider.values()).map((p) => {
          if (p.isEnabled && !hasActive) {
            hasActive = true
            return { ...p, isEnabled: true }
          }
          return { ...p, isEnabled: false }
        })
        // 加载阶段仅回写脱敏后的 JSON，绝不向密库写空删键，避免冷启动时误擦除 Rust 密库中的 API Key
        writeConfiguredProvidersSanitizedJson(normalized)
        return normalized
      }
    }
  } catch {
    /* ignore */
  }

  // Auto-migration: if old settings has an API key or is Ollama, create initial configured provider
  if (fallbackSettings.apiKey?.trim() || fallbackSettings.provider === 'ollama') {
    const preset = AI_PROVIDER_PRESETS[fallbackSettings.provider]
    const initialProvider: ConfiguredProvider = {
      id: `prov_${fallbackSettings.provider}_${Date.now()}`,
      provider: fallbackSettings.provider,
      name: (preset?.nameKey ? translate(preset.nameKey) : preset?.name) || fallbackSettings.provider,
      protocol: fallbackSettings.protocol || preset?.protocol || 'openai',
      baseUrl: fallbackSettings.baseUrl || preset?.defaultBaseUrl || '',
      apiKey: fallbackSettings.apiKey || '',
      model: fallbackSettings.model || '',
      temperature: fallbackSettings.temperature ?? 0.3,
      maxTokens: fallbackSettings.maxTokens ?? 2048,
      isEnabled: true,
      createdAt: Date.now(),
    }
    saveConfiguredProviders([initialProvider])
    return [initialProvider]
  }

  return []
}

function saveConfiguredProviders(providers: ConfiguredProvider[]): void {
  try {
    for (const p of providers) {
      if (p?.id) {
        setSecret(aiProviderVaultKey(p.id), p.apiKey || '')
      }
    }
    writeConfiguredProvidersSanitizedJson(providers)
  } catch {
    /* ignore */
  }
}

function loadSavedModelsCache(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(AI_MODELS_CACHE_STORAGE_KEY)
    if (raw) return JSON.parse(raw)
  } catch {
    /* ignore */
  }
  return {}
}

function saveModelsCache(cache: Record<string, string[]>): void {
  try {
    localStorage.setItem(AI_MODELS_CACHE_STORAGE_KEY, JSON.stringify(cache))
  } catch {
    /* ignore */
  }
}

export interface AIStoreState {
  settings: AISettings
  isTestingConnection: boolean
  testResult: { success: boolean; latencyMs?: number; error?: string } | null

  // 已配置的提供商列表
  configuredProviders: ConfiguredProvider[]
  testingProviderId: string | null

  // 动态模型拉取状态
  customModelsMap: Record<string, string[]>
  isFetchingModels: boolean
  fetchModelsError: string | null

  // 诊断弹窗状态
  isDiagnosisModalOpen: boolean
  diagnosisSnippet: string
  diagnosisContext: AIPromptContext
  isDiagnosing: boolean
  diagnosisResult: AIDiagnosisResult | null
  diagnosisError: string | null

  // 智能指令生成弹窗状态
  isCommandPaletteOpen: boolean
  commandPaletteContext: AIPromptContext
  isGeneratingCommand: boolean
  generatedCommandResult: {
    command: string
    explanation: string
    risk: CommandRiskAnalysis
  } | null
  commandGenerationError: string | null

  // Actions
  hydrateFromVault: () => void
  updateSettings: (partial: Partial<AISettings>) => void
  selectProvider: (provider: AIProvider) => void
  testConnection: () => Promise<void>
  fetchModels: () => Promise<string[]>

  // 提供商管理 Actions
  saveConfiguredProvider: (
    provider: Partial<ConfiguredProvider> & { provider: AIProvider },
    activate?: boolean,
  ) => string
  removeConfiguredProvider: (id: string) => void
  /** 行内切换模型：只改 model，保留其余配置与启用状态 */
  updateConfiguredProviderModel: (id: string, model: string) => void
  toggleActiveProvider: (id: string) => void
  testConfiguredProvider: (id: string) => Promise<{ success: boolean; latencyMs?: number; error?: string }>
  testProviderConfig: (config: {
    provider: AIProvider
    protocol: AIProtocol
    baseUrl: string
    apiKey: string
    model?: string
  }) => Promise<{ success: boolean; latencyMs?: number; error?: string }>
  fetchModelsForConfig: (config: {
    provider: AIProvider
    protocol: AIProtocol
    baseUrl: string
    apiKey: string
  }) => Promise<string[]>

  openDiagnosis: (snippet: string, context?: AIPromptContext) => void
  openExplainShell: (command: string, context?: AIPromptContext) => void
  openDockerDiagnosis: (params: DockerDiagnosisParams) => void
  closeDiagnosis: () => void
  runDiagnosis: () => Promise<void>
  openCommandPalette: (context?: AIPromptContext) => void
  closeCommandPalette: () => void
  runGenerateCommand: (userIntent: string) => Promise<void>

  // 全局 AI 总开关与悬浮助手状态
  enableAiGlobal: boolean
  setEnableAiGlobal: (enabled: boolean) => void

  showFloatingMascot: boolean
  /** 隐藏态：小人只露一个头趴在右边框，点击或拖动可恢复 */
  isMascotMinimized: boolean
  /** 隐藏态探头停靠的纵向位置（跟随拖到边界时的鼠标 Y） */
  mascotPeekY: number
  isFloatingAssistantOpen: boolean
  assistantMode: AIAssistantMode
  assistantMessages: AIAssistantMessage[]
  assistantSessions: AIAssistantSession[]
  currentAssistantSessionId: string | null
  /** 当前对话会话所属作用域（服务器 id 或 null=全局/首页），用于跨服务器自动切换会话 */
  assistantScopeServerId: string | null
  /** 当前 AI 助手窗口所属的标签页作用域（tab id 或 null=首页），每个标签页互相独立 */
  assistantScopeTabId: string | null
  /** 各标签页/首页作用域的 AI 助手窗口打开状态记忆（key 为 tab:<id> 或 __global__） */
  assistantScopeOpenStates: Record<string, boolean>
  isAssistantResponding: boolean
  assistantInput: string
  assistantMascotMood: AIMascotMood

  setShowFloatingMascot: (show: boolean) => void
  setMascotMinimized: (minimized: boolean, peekY?: number) => void
  openFloatingAssistant: (mode?: AIAssistantMode) => void
  closeFloatingAssistant: () => void
  toggleFloatingAssistant: () => void
  setAssistantMode: (mode: AIAssistantMode) => void
  setAssistantInput: (text: string) => void
  setAssistantMascotMood: (mood: AIMascotMood) => void
  sendAssistantMessage: (text?: string, context?: AIPromptContext) => Promise<void>
  stopAssistantResponding: () => void
  clearAssistantMessages: () => void
  /** 将助手窗口与对话切换到「当前活跃标签页」对应的作用域，必要时自动存档并载入对应会话 */
  syncAssistantScope: () => void
  createNewAssistantSession: () => void
  loadAssistantSession: (sessionId: string) => void
  deleteAssistantSession: (sessionId: string) => void
  clearAllAssistantSessions: () => void
  /** 清空当前作用域（服务器/首页）下的所有会话，不影响其他作用域 */
  clearScopeSessions: () => void
  executeMessageCommand: (messageId: string) => Promise<void>
  rejectMessageCommand: (messageId: string) => void

  // 危险模式：手动开关（仅手动切换模式或关闭时失效，不持久化）
  dangerModeActive: boolean
  activateDangerMode: () => void
  deactivateDangerMode: () => void
  getEffectiveExecutionMode: () => AIExecutionMode
}

let activeAssistantAbortController: AbortController | null = null

const initialSettings = loadSavedSettings()
const initialConfigured = loadSavedConfiguredProviders(initialSettings)
const activeProv = initialConfigured.find((p) => p.isEnabled)
if (activeProv) {
  initialSettings.provider = activeProv.provider
  initialSettings.protocol = activeProv.protocol
  initialSettings.baseUrl = activeProv.baseUrl
  initialSettings.apiKey = activeProv.apiKey
  initialSettings.model = activeProv.model
  if (activeProv.temperature !== undefined) initialSettings.temperature = activeProv.temperature
  if (activeProv.maxTokens !== undefined) initialSettings.maxTokens = activeProv.maxTokens
} else if (initialConfigured.length > 0) {
  initialSettings.apiKey = ''
}

/**
 * 回复里建议的命令是否自动执行：只读自动档与危险模式（会话级提权）均自动执行；
 * 询问确认 / 只读问答档仍生成待确认卡片。抽成纯函数便于回归测试。
 */
export function shouldAutoExecuteSuggestedCommand(
  mode: AIExecutionMode | undefined,
  safeToAutoExecute: boolean,
): boolean {
  if (!safeToAutoExecute) return false
  const effective = mode || 'auto_readonly'
  return effective === 'auto_readonly' || effective === 'danger'
}

async function buildExecutionCard(
  commands: Array<{ command: string; explanation?: string }> | undefined,
  content: string,
  executionMode: AIExecutionMode,
  customBlacklist: string[],
  activeServerId: string | null,
): Promise<AIAssistantExecutionCard | undefined> {
  if (executionMode === 'disabled') return undefined

  const rawCmds = (commands && commands.length > 0 ? commands : extractCommandsFromContent(content))
    .filter((c) => c && c.command && isLikelyShellCommand(c.command))
  if (!rawCmds || rawCmds.length === 0) return undefined

  // 可自动执行的模式（只读自动 / 危险模式）下，多候选命令优先挑可自动执行的一条
  const isDangerMode = executionMode === 'danger'
  const autoExecuteMode = executionMode === 'auto_readonly' || isDangerMode
  let primaryCmd = rawCmds[0]
  if (autoExecuteMode && rawCmds.length > 1) {
    const safeCmd = rawCmds.find((c) => {
      const d = evaluateCommandForExecution(c.command, { customBlacklist, executionMode })
      return d.safeToAutoExecute
    })
    if (safeCmd) {
      primaryCmd = safeCmd
    }
  }

  const decision = evaluateCommandForExecution(primaryCmd.command, {
    customBlacklist,
    executionMode,
  })

  if (shouldAutoExecuteSuggestedCommand(executionMode, decision.safeToAutoExecute)) {
    const safeCmd = wrapSafeInspectionCommand(decision.suggestedSafeCommand || primaryCmd.command)

    // 危险模式：卡片自动执行同样前置写全量审计（命令经 DLP 脱敏后落盘）
    if (isDangerMode) {
      recordAudit({
        ts: Date.now(),
        requestId: `danger_auto_${Date.now()}`,
        transport: 'internal',
        hostId: 'default',
        tool: 'auto_execution_card',
        command: sanitize(safeCmd).text,
        policyLevel: 'danger',
        dangerous: true,
        approvalState: 'ACCEPT',
        durationMs: 0,
        outputBytes: 0,
        truncated: false,
      })
    }

    let autoOutput = ''
    const appState = useAppStore.getState()
    const tabs = (appState.tabs || []).map((t) => ({ id: t.id, serverId: t.serverId }))
    const connectedServers = appState.connectedServers || {}
    let activeConnId = activeServerId ? findActiveConnectionId(activeServerId, tabs, connectedServers) : null

    if (!activeConnId) {
      for (const s of appState.servers || []) {
        const cId = findActiveConnectionId(s.id, tabs, connectedServers)
        if (cId) {
          activeConnId = cId
          break
        }
      }
    }

    if (backend?.ssh?.execute && activeConnId) {
      try {
        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(translate('ai_ui_exec_timeout_10s'))), 10000),
        )
        const autoExecRes = await Promise.race([
          backend.ssh.execute(activeConnId, safeCmd),
          timeoutPromise,
        ])
        autoOutput = (autoExecRes.stdout || autoExecRes.stderr || '').trim()
      } catch (e) {
        autoOutput = (e as Error)?.message || translate('ai_ui_auto_probe_error')
      }
    } else if (backend?.ssh?.batchExecute) {
      // 无终端会话：后端用已保存凭据自动建连采样（多台主机且未指定目标时不盲目猜测）
      const managedServers = appState.servers || []
      const fallbackServerId =
        activeServerId || (managedServers.length === 1 ? managedServers[0].id : null)
      if (fallbackServerId) {
        try {
          const batchRes = await backend.ssh.batchExecute([fallbackServerId], safeCmd, 10)
          const item = batchRes?.items?.[0]
          autoOutput = (item?.stdout || item?.stderr || item?.error || '').trim()
        } catch (e) {
          autoOutput = (e as Error)?.message || translate('ai_ui_auto_probe_error')
        }
      } else {
        autoOutput = isDangerMode
          ? translate('ai_ui_danger_no_ssh_engine')
          : translate('ai_ui_readonly_verified_ready')
      }
    } else {
      autoOutput = translate('ai_ui_readonly_verified_ready')
    }

    const autoSummary = generateExecutionSummary(safeCmd, autoOutput)
    return {
      id: `exec_${Date.now()}`,
      command: safeCmd,
      explanation: primaryCmd.explanation,
      decision,
      status: 'executed',
      output: autoOutput || (isDangerMode
        ? translate('ai_ui_danger_auto_executed')
        : translate('ai_ui_readonly_sampled')),
      summary: autoSummary,
      ...(decision.isDangerous
        ? { dangerPreview: decision.preview, dangerAudited: true }
        : {}),
      executedAt: Date.now(),
    }
  }

  if (decision.riskLevel === 'blocked' || !decision.allowed) {
    return {
      id: `exec_${Date.now()}`,
      command: primaryCmd.command,
      explanation: primaryCmd.explanation,
      decision,
      status: 'blocked',
      error: decision.blockedReason || decision.reason,
    }
  }

  return {
    id: `exec_${Date.now()}`,
    command: decision.suggestedSafeCommand || primaryCmd.command,
    explanation: primaryCmd.explanation,
    decision,
    status: 'pending',
    ...(decision.isDangerous
      ? { dangerPreview: decision.preview, dangerAudited: true }
      : {}),
  }
}

export const useAIStore = create<AIStoreState>((set, get) => ({
  settings: initialSettings,
  isTestingConnection: false,
  testResult: null,

  configuredProviders: initialConfigured,
  testingProviderId: null,

  customModelsMap: loadSavedModelsCache(),
  isFetchingModels: false,
  fetchModelsError: null,

  isDiagnosisModalOpen: false,
  diagnosisSnippet: '',
  diagnosisContext: {},
  isDiagnosing: false,
  diagnosisResult: null,
  diagnosisError: null,

  isCommandPaletteOpen: false,
  commandPaletteContext: {},
  isGeneratingCommand: false,
  generatedCommandResult: null,
  commandGenerationError: null,

  enableAiGlobal: loadSavedEnableAiGlobal(),
  setEnableAiGlobal: (enabled: boolean) => {
    set({ enableAiGlobal: enabled })
    saveEnableAiGlobal(enabled)
    emitAutoSync('ai:enableGlobal')
  },

  showFloatingMascot: loadSavedShowFloatingMascot(),
  isMascotMinimized: loadSavedMascotMinimized(),
  mascotPeekY: loadSavedMascotPeekY(),
  isFloatingAssistantOpen: false,
  assistantMode: 'agent',
  assistantMessages: [],
  assistantSessions: loadSavedAssistantSessions(
    initialSettings.maxAssistantSessions,
    initialSettings.maxMessagesPerSession,
  ),
  currentAssistantSessionId: null,
  assistantScopeServerId: null,
  assistantScopeTabId: null,
  assistantScopeOpenStates: {},
  isAssistantResponding: false,
  assistantInput: '',
  assistantMascotMood: 'idle',
  dangerModeActive: false,

  hydrateFromVault: () => {
    const reloadedSettings = loadSavedSettings()
    const reloadedProviders = loadSavedConfiguredProviders(reloadedSettings)
    const active = reloadedProviders.find((p) => p.isEnabled)
    if (active) {
      reloadedSettings.provider = active.provider
      reloadedSettings.protocol = active.protocol
      reloadedSettings.baseUrl = active.baseUrl
      reloadedSettings.apiKey = active.apiKey
      reloadedSettings.model = active.model
      if (active.temperature !== undefined) reloadedSettings.temperature = active.temperature
      if (active.maxTokens !== undefined) reloadedSettings.maxTokens = active.maxTokens
    } else if (reloadedProviders.length > 0) {
      reloadedSettings.apiKey = ''
    }
    set({
      settings: reloadedSettings,
      configuredProviders: reloadedProviders,
    })
  },

  updateSettings: (partial) => {
    const current = get().settings
    const updated = { ...current, ...partial }
    let nextSessions = get().assistantSessions
    if (
      (partial.maxAssistantSessions !== undefined && partial.maxAssistantSessions !== current.maxAssistantSessions) ||
      (partial.maxMessagesPerSession !== undefined && partial.maxMessagesPerSession !== current.maxMessagesPerSession)
    ) {
      nextSessions = pruneAssistantSessions(
        nextSessions,
        updated.maxAssistantSessions || DEFAULT_MAX_ASSISTANT_SESSIONS,
        updated.maxMessagesPerSession || DEFAULT_MAX_MESSAGES_PER_SESSION,
      )
      saveAssistantSessions(
        nextSessions,
        updated.maxAssistantSessions || DEFAULT_MAX_ASSISTANT_SESSIONS,
        updated.maxMessagesPerSession || DEFAULT_MAX_MESSAGES_PER_SESSION,
      )
    }
    set({ settings: updated, assistantSessions: nextSessions, testResult: null })
    saveSettings(updated)
    emitAutoSync('ai:updateSettings')
  },

  selectProvider: (provider) => {
    const preset = AI_PROVIDER_PRESETS[provider]
    if (!preset) return

    const current = get().settings
    const cachedModels = get().customModelsMap[provider]
    // 模型只来自实际拉取到的列表；未拉取过则留空，由用户拉取或手动填写
    const initialModel = cachedModels && cachedModels.length > 0 ? cachedModels[0] : ''

    const updated: AISettings = {
      ...current,
      provider,
      protocol: preset.protocol,
      baseUrl: preset.defaultBaseUrl,
      model: initialModel,
    }
    set({ settings: updated, testResult: null, fetchModelsError: null })
    saveSettings(updated)
  },

  testConnection: async () => {
    const { settings } = get()
    set({ isTestingConnection: true, testResult: null })
    const res = await testConnection(settings)
    set({ isTestingConnection: false, testResult: res })
  },

  fetchModels: async () => {
    const { settings, customModelsMap } = get()
    set({ isFetchingModels: true, fetchModelsError: null })
    try {
      const models = await fetchProviderModels(settings)
      if (models.length > 0) {
        const nextMap = { ...customModelsMap, [settings.provider]: models }
        set({
          customModelsMap: nextMap,
          isFetchingModels: false,
          fetchModelsError: null,
        })
        saveModelsCache(nextMap)
        if (!settings.model) {
          get().updateSettings({ model: models[0] })
        }
      } else {
        set({ isFetchingModels: false })
      }
      return models
    } catch (err: unknown) {
      const msg = (err as Error)?.message || translate('ai_fetch_models_failed')
      set({ isFetchingModels: false, fetchModelsError: msg })
      throw err
    }
  },

  saveConfiguredProvider: (providerData, activate = true) => {
    const providers = get().configuredProviders
    // 同一个厂商只保留一条：新增时若该厂商已有配置，直接覆盖而不是追加
    const byIdIdx = providerData.id
      ? providers.findIndex((p) => p.id === providerData.id)
      : -1
    const sameProviderIdx = byIdIdx >= 0
      ? byIdIdx
      : providers.findIndex((p) => p.provider === providerData.provider)
    const targetId =
      providerData.id ||
      (sameProviderIdx >= 0 ? providers[sameProviderIdx].id : '') ||
      `prov_${providerData.provider}_${Date.now()}`
    const existingIdx = providers.findIndex((p) => p.id === targetId)

    const preset = AI_PROVIDER_PRESETS[providerData.provider]
    const newEntry: ConfiguredProvider = {
      id: targetId,
      provider: providerData.provider,
      name:
        providerData.name?.trim() ||
        (preset?.nameKey ? translate(preset.nameKey) : preset?.name) ||
        providerData.provider,
      protocol: providerData.protocol || preset?.protocol || 'openai',
      baseUrl: providerData.baseUrl ?? (preset?.defaultBaseUrl || ''),
      apiKey: providerData.apiKey ?? '',
      model: providerData.model || '',
      temperature: providerData.temperature ?? 0.3,
      maxTokens: providerData.maxTokens ?? 2048,
      isEnabled: activate || (existingIdx >= 0 ? providers[existingIdx].isEnabled : providers.length === 0),
      lastTestedAt: providerData.lastTestedAt,
      lastLatencyMs: providerData.lastLatencyMs,
      lastTestStatus: providerData.lastTestStatus,
      lastTestError: providerData.lastTestError,
      createdAt: providerData.createdAt || Date.now(),
    }

    let updated: ConfiguredProvider[]
    if (newEntry.isEnabled) {
      // Ensure all others are disabled
      updated = [
        newEntry,
        ...providers.filter((p) => p.id !== targetId).map((p) => ({ ...p, isEnabled: false })),
      ]
    } else {
      if (existingIdx >= 0) {
        updated = providers.map((p) => (p.id === targetId ? newEntry : p))
      } else {
        updated = [...providers, newEntry]
      }
    }

    const currentSettings = get().settings
    let nextSettings = { ...currentSettings }
    if (newEntry.isEnabled) {
      nextSettings = {
        ...nextSettings,
        provider: newEntry.provider,
        protocol: newEntry.protocol,
        baseUrl: newEntry.baseUrl,
        apiKey: newEntry.apiKey,
        model: newEntry.model,
        temperature: newEntry.temperature ?? currentSettings.temperature,
        maxTokens: newEntry.maxTokens ?? currentSettings.maxTokens,
      }
    }

    set({ configuredProviders: updated, settings: nextSettings, testResult: null })
    saveConfiguredProviders(updated)
    saveSettings(nextSettings)
    emitAutoSync('ai:saveConfiguredProvider')
    return targetId
  },

  updateConfiguredProviderModel: (id: string, model: string) => {
    const providers = get().configuredProviders
    const target = providers.find((p) => p.id === id)
    if (!target || !model || target.model === model) return

    // 只改 model，保留 apiKey / baseUrl / 健康检测结果 / 启用状态
    const updated = providers.map((p) => (p.id === id ? { ...p, model } : p))
    set({ configuredProviders: updated })
    saveConfiguredProviders(updated)

    if (target.isEnabled) {
      const nextSettings = { ...get().settings, model }
      set({ settings: nextSettings })
      saveSettings(nextSettings)
    }
    emitAutoSync('ai:updateProviderModel')
  },

  removeConfiguredProvider: (id: string) => {
    const providers = get().configuredProviders
    const target = providers.find((p) => p.id === id)
    // 同一个厂商只应有一条配置：删除时一并清掉历史重复记录及其密库 API Key
    const vendor = target?.provider
    const removed = vendor
      ? providers.filter((p) => p.provider === vendor)
      : providers.filter((p) => p.id === id)
    for (const item of removed) {
      if (item?.id) {
        deleteSecret(aiProviderVaultKey(item.id))
      }
    }
    const updated = vendor
      ? providers.filter((p) => p.provider !== vendor)
      : providers.filter((p) => p.id !== id)

    const currentSettings = get().settings
    let nextSettings = { ...currentSettings }

    if (target?.isEnabled) {
      if (updated.length > 0) {
        updated[0] = { ...updated[0], isEnabled: true }
        nextSettings = {
          ...nextSettings,
          provider: updated[0].provider,
          protocol: updated[0].protocol,
          baseUrl: updated[0].baseUrl,
          apiKey: updated[0].apiKey,
          model: updated[0].model,
          temperature: updated[0].temperature ?? currentSettings.temperature,
          maxTokens: updated[0].maxTokens ?? currentSettings.maxTokens,
        }
      } else {
        nextSettings = {
          ...nextSettings,
          apiKey: '',
        }
      }
    }

    set({ configuredProviders: updated, settings: nextSettings })
    saveConfiguredProviders(updated)
    saveSettings(nextSettings)
    emitAutoSync('ai:removeConfiguredProvider')
  },

  toggleActiveProvider: (id: string) => {
    const providers = get().configuredProviders
    const target = providers.find((p) => p.id === id)
    if (!target) return

    const willEnable = !target.isEnabled
    const updated = providers.map((p) => {
      if (p.id === id) {
        return { ...p, isEnabled: willEnable }
      }
      return { ...p, isEnabled: false }
    })

    const currentSettings = get().settings
    let nextSettings = { ...currentSettings }
    if (willEnable) {
      nextSettings = {
        ...nextSettings,
        provider: target.provider,
        protocol: target.protocol,
        baseUrl: target.baseUrl,
        apiKey: target.apiKey,
        model: target.model,
        temperature: target.temperature ?? currentSettings.temperature,
        maxTokens: target.maxTokens ?? currentSettings.maxTokens,
      }
    } else {
      nextSettings = {
        ...nextSettings,
        apiKey: '',
      }
    }

    set({ configuredProviders: updated, settings: nextSettings })
    saveConfiguredProviders(updated)
    saveSettings(nextSettings)
    emitAutoSync('ai:toggleActiveProvider')
  },

  testConfiguredProvider: async (id: string) => {
    const providers = get().configuredProviders
    const target = providers.find((p) => p.id === id)
    if (!target) return { success: false, error: translate('ai_cfg_provider_not_found') }

    set({ testingProviderId: id })
    const res = await testConnection({
      provider: target.provider,
      protocol: target.protocol,
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      model: target.model,
      temperature: target.temperature ?? 0.3,
      maxTokens: target.maxTokens ?? 2048,
      enableDlp: false,
      maskPrivateIps: false,
    })

    const updated = get().configuredProviders.map((p) => {
      if (p.id === id) {
        return {
          ...p,
          lastTestedAt: Date.now(),
          lastLatencyMs: res.latencyMs,
          lastTestStatus: (res.success ? 'success' : 'failed') as 'success' | 'failed',
          lastTestError: res.error || null,
        }
      }
      return p
    })

    set({ configuredProviders: updated, testingProviderId: null })
    saveConfiguredProviders(updated)
    return res
  },

  testProviderConfig: async (config) => {
    return await testConnection({
      provider: config.provider,
      protocol: config.protocol,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: config.model || '',
      temperature: 0.3,
      maxTokens: 2048,
      enableDlp: false,
      maskPrivateIps: false,
    })
  },

  fetchModelsForConfig: async (config) => {
    const models = await fetchProviderModels({
      provider: config.provider,
      protocol: config.protocol,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: '',
      temperature: 0.3,
      maxTokens: 2048,
      enableDlp: false,
      maskPrivateIps: false,
    })
    if (models.length > 0) {
      const nextMap = { ...get().customModelsMap, [config.provider]: models }
      set({ customModelsMap: nextMap })
      saveModelsCache(nextMap)
    }
    return models
  },

  openDiagnosis: (snippet, context = {}) => {
    if (!get().enableAiGlobal) return
    const text = snippet?.trim()
    if (!text) {
      get().openFloatingAssistant('agent')
      return
    }

    get().openFloatingAssistant('agent')

    const prompt = translate('ai_ui_diagnose_prompt', { text })
    void get().sendAssistantMessage(prompt, { ...context, selectedText: text })
  },

  openExplainShell: (command, context = {}) => {
    if (!get().enableAiGlobal) return
    const text = command?.trim()
    if (!text) {
      get().openFloatingAssistant('agent')
      return
    }

    get().openFloatingAssistant('agent')

    const prompt = translate('ai_ui_explain_shell_prompt', { text })
    void get().sendAssistantMessage(prompt, {
      ...context,
      selectedText: text,
      isExplainShell: true,
    })
  },

  openDockerDiagnosis: (params) => {
    if (!get().enableAiGlobal) return
    get().openFloatingAssistant('agent')

    const prompt = buildDockerDiagnosisPrompt(params)
    void get().sendAssistantMessage(prompt, {
      activeServerId: params.serverId,
      isDockerDiagnosis: true,
      dockerContext: params,
    })
  },

  closeDiagnosis: () => {
    set({ isDiagnosisModalOpen: false, isDiagnosing: false })
  },

  runDiagnosis: async () => {
    const { settings, diagnosisSnippet, diagnosisContext } = get()
    if (!diagnosisSnippet || !diagnosisSnippet.trim()) return

    if (settings.provider !== 'ollama' && (!settings.apiKey || !settings.apiKey.trim())) {
      set({
        isDiagnosing: false,
        diagnosisError: translate('ai_ui_api_key_missing_err'),
      })
      return
    }

    set({ isDiagnosing: true, diagnosisError: null })
    try {
      const res = await diagnoseTerminalError(settings, diagnosisSnippet, diagnosisContext)
      set({ isDiagnosing: false, diagnosisResult: res })
    } catch (err: unknown) {
      set({
        isDiagnosing: false,
        diagnosisError: (err as Error)?.message || translate('ai_ui_diagnosis_error_fallback'),
      })
    }
  },

  openCommandPalette: (_context = {}) => {
    if (!get().enableAiGlobal) return
    get().openFloatingAssistant('agent')
  },

  closeCommandPalette: () => {
    set({ isCommandPaletteOpen: false, isGeneratingCommand: false })
  },

  runGenerateCommand: async (userIntent) => {
    const { settings, commandPaletteContext } = get()
    if (!userIntent || !userIntent.trim()) return

    if (settings.provider !== 'ollama' && (!settings.apiKey || !settings.apiKey.trim())) {
      set({
        isGeneratingCommand: false,
        commandGenerationError: translate('ai_ui_api_key_missing_err'),
      })
      return
    }

    set({ isGeneratingCommand: true, commandGenerationError: null })
    try {
      const res = await generateCommand(settings, userIntent, commandPaletteContext)
      set({ isGeneratingCommand: false, generatedCommandResult: res })
    } catch (err: unknown) {
      set({
        isGeneratingCommand: false,
        commandGenerationError: (err as Error)?.message || translate('ai_ui_generate_command_failed'),
      })
    }
  },

  setShowFloatingMascot: (show: boolean) => {
    set({ showFloatingMascot: show })
    saveShowFloatingMascot(show)
  },
  setMascotMinimized: (minimized: boolean, peekY?: number) => {
    set({
      isMascotMinimized: minimized,
      ...(peekY !== undefined ? { mascotPeekY: peekY } : {}),
    })
    saveMascotMinimized(minimized)
    if (peekY !== undefined) saveMascotPeekY(peekY)
  },

  openFloatingAssistant: (mode) => {
    if (!get().enableAiGlobal) return
    get().syncAssistantScope()
    const key = assistantScopeKey(get().assistantScopeTabId)
    set({
      isFloatingAssistantOpen: true,
      ...(mode ? { assistantMode: mode } : {}),
      assistantScopeOpenStates: { ...get().assistantScopeOpenStates, [key]: true },
    })
  },
  closeFloatingAssistant: () => {
    const key = assistantScopeKey(get().assistantScopeTabId)
    set({
      isFloatingAssistantOpen: false,
      assistantScopeOpenStates: { ...get().assistantScopeOpenStates, [key]: false },
    })
  },
  toggleFloatingAssistant: () => {
    if (!get().enableAiGlobal) return
    get().syncAssistantScope()
    const nextOpen = !get().isFloatingAssistantOpen
    const key = assistantScopeKey(get().assistantScopeTabId)
    set({
      isFloatingAssistantOpen: nextOpen,
      assistantScopeOpenStates: { ...get().assistantScopeOpenStates, [key]: nextOpen },
    })
  },
  setAssistantMode: (mode) => set({ assistantMode: mode }),
  setAssistantInput: (text) => set({ assistantInput: text }),
  setAssistantMascotMood: (mood) => set({ assistantMascotMood: mood }),

  // 手动开关：只有用户手动切换模式或关闭时退出，时间与会话变化不影响
  activateDangerMode: () => set({ dangerModeActive: true }),
  deactivateDangerMode: () => set({ dangerModeActive: false }),
  getEffectiveExecutionMode: () => {
    const s = get()
    return s.dangerModeActive ? 'danger' : (s.settings.executionMode || 'auto_readonly')
  },

  clearAssistantMessages: () =>
    set({ assistantMessages: [], currentAssistantSessionId: null }),

  syncAssistantScope: () => {
    const appState = useAppStore.getState()
    const activeTab = appState.tabs?.find((t) => t.id === appState.activeTabId)
    // 窗口打开状态按标签页隔离；首页（无活跃标签）单独用 null 表示
    const targetTabId = activeTab?.id ?? null
    // 对话会话仍按服务器隔离，保证同一台机器的多个标签页共享历史
    const targetServerId = activeTab?.serverId ?? null

    const {
      assistantScopeTabId,
      assistantScopeServerId,
      isFloatingAssistantOpen,
      assistantScopeOpenStates,
    } = get()

    if (targetTabId === assistantScopeTabId && targetServerId === assistantScopeServerId) return

    // 1. 存档旧标签页的打开状态，取出目标标签页各自的打开状态
    const oldKey = assistantScopeKey(assistantScopeTabId)
    const newKey = assistantScopeKey(targetTabId)
    const openStates = { ...assistantScopeOpenStates, [oldKey]: isFloatingAssistantOpen }

    // 2. 同一服务器的标签页之间切换：对话与进行中的响应保持不动，只交换窗口状态
    if (targetServerId === assistantScopeServerId) {
      set({
        assistantScopeTabId: targetTabId,
        assistantScopeOpenStates: openStates,
        isFloatingAssistantOpen: openStates[newKey] ?? false,
      })
      return
    }

    // 3. 服务器/首页作用域变化：中断可能正在进行的响应，避免残留输出写入新作用域
    if (activeAssistantAbortController) {
      activeAssistantAbortController.abort()
      activeAssistantAbortController = null
    }

    const {
      assistantMessages,
      assistantSessions,
      currentAssistantSessionId,
      assistantMode,
      settings,
    } = get()

    // 4. 旧作用域尚有未落盘的对话，先把流式尾巴收敛为 done 再存档回旧作用域会话
    let updatedSessions = assistantSessions
    if (assistantMessages.length > 0) {
      const normalizedMessages = assistantMessages.map((m) =>
        m.role === 'assistant' && m.status === 'streaming'
          ? {
              ...m,
              status: 'done' as const,
              suggestedCommands:
                m.suggestedCommands && m.suggestedCommands.length > 0
                  ? m.suggestedCommands
                  : extractCommandsFromContent(m.content),
            }
          : m,
      )
      const res = autoSyncCurrentSession(
        assistantSessions,
        currentAssistantSessionId,
        normalizedMessages,
        assistantMode,
        settings.maxAssistantSessions,
        settings.maxMessagesPerSession,
        assistantScopeServerId,
      )
      updatedSessions = res.updatedSessions
    }

    // 5. 切到目标作用域最近一次会话（无则进入空会话）
    const latest = updatedSessions
      .filter((s) => (s.serverId ?? null) === targetServerId)
      .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt))[0]

    set({
      assistantScopeTabId: targetTabId,
      assistantScopeServerId: targetServerId,
      assistantSessions: updatedSessions,
      currentAssistantSessionId: latest ? latest.id : null,
      assistantMessages: latest ? latest.messages : [],
      ...(latest ? { assistantMode: latest.mode || 'agent' } : {}),
      assistantInput: '',
      isAssistantResponding: false,
      assistantMascotMood: 'idle',
      assistantScopeOpenStates: openStates,
      isFloatingAssistantOpen: openStates[newKey] ?? false,
    })
  },

  stopAssistantResponding: () => {
    if (activeAssistantAbortController) {
      activeAssistantAbortController.abort()
      activeAssistantAbortController = null
    }
    const { assistantMessages, assistantSessions, currentAssistantSessionId, assistantMode, settings } = get()
    const lastMsg = assistantMessages[assistantMessages.length - 1]
    if (lastMsg && lastMsg.role === 'assistant' && lastMsg.status === 'streaming') {
      const finalMsg: AIAssistantMessage = {
        ...lastMsg,
        status: 'done',
        suggestedCommands: extractCommandsFromContent(lastMsg.content),
      }
      const finalMsgs = assistantMessages.map((m) => (m.id === finalMsg.id ? finalMsg : m))
      const { updatedSessions, activeId } = autoSyncCurrentSession(
        assistantSessions,
        currentAssistantSessionId,
        finalMsgs,
        assistantMode,
        settings.maxAssistantSessions,
        settings.maxMessagesPerSession,
        get().assistantScopeServerId,
      )
      set({
        assistantMessages: finalMsgs,
        assistantSessions: updatedSessions,
        currentAssistantSessionId: activeId,
        isAssistantResponding: false,
        assistantMascotMood: 'idle',
      })
      return
    }

    set({
      isAssistantResponding: false,
      assistantMascotMood: 'idle',
    })
  },

  createNewAssistantSession: () => {
    if (activeAssistantAbortController) {
      activeAssistantAbortController.abort()
      activeAssistantAbortController = null
    }
    const { assistantMessages, currentAssistantSessionId, assistantSessions, assistantMode, settings } = get()
    let updatedSessions = assistantSessions
    if (assistantMessages.length > 0) {
      const res = autoSyncCurrentSession(
        assistantSessions,
        currentAssistantSessionId,
        assistantMessages,
        assistantMode,
        settings.maxAssistantSessions,
        settings.maxMessagesPerSession,
        get().assistantScopeServerId,
      )
      updatedSessions = res.updatedSessions
    }
    set({
      assistantSessions: updatedSessions,
      currentAssistantSessionId: null,
      assistantMessages: [],
      assistantInput: '',
      assistantMascotMood: 'idle',
      isAssistantResponding: false,
    })
  },

  loadAssistantSession: (sessionId: string) => {
    if (activeAssistantAbortController) {
      activeAssistantAbortController.abort()
      activeAssistantAbortController = null
    }
    const { assistantMessages, currentAssistantSessionId, assistantSessions, assistantMode, settings } = get()
    let currentSessions = assistantSessions
    if (assistantMessages.length > 0) {
      const res = autoSyncCurrentSession(
        assistantSessions,
        currentAssistantSessionId,
        assistantMessages,
        assistantMode,
        settings.maxAssistantSessions,
        settings.maxMessagesPerSession,
        get().assistantScopeServerId,
      )
      currentSessions = res.updatedSessions
    }
    const target = currentSessions.find((s) => s.id === sessionId)
    if (target) {
      set({
        assistantSessions: currentSessions,
        currentAssistantSessionId: target.id,
        assistantMessages: target.messages,
        assistantScopeServerId: target.serverId ?? null,
        assistantMode: target.mode || 'agent',
        assistantInput: '',
        assistantMascotMood: 'idle',
        isAssistantResponding: false,
      })
    }
  },

  deleteAssistantSession: (sessionId: string) => {
    const { assistantSessions, currentAssistantSessionId, settings } = get()
    const updated = assistantSessions.filter((s) => s.id !== sessionId)
    saveAssistantSessions(updated, settings.maxAssistantSessions, settings.maxMessagesPerSession)
    if (currentAssistantSessionId === sessionId || updated.length === 0) {
      if (activeAssistantAbortController) {
        activeAssistantAbortController.abort()
        activeAssistantAbortController = null
      }
      set({
        assistantSessions: updated,
        currentAssistantSessionId: null,
        assistantMessages: [],
        isAssistantResponding: false,
        assistantMascotMood: 'idle',
      })
    } else {
      set({ assistantSessions: updated })
    }
  },

  clearAllAssistantSessions: () => {
    if (activeAssistantAbortController) {
      activeAssistantAbortController.abort()
      activeAssistantAbortController = null
    }
    saveAssistantSessions([])
    set({
      assistantSessions: [],
      currentAssistantSessionId: null,
      assistantMessages: [],
      isAssistantResponding: false,
      assistantMascotMood: 'idle',
    })
  },

  clearScopeSessions: () => {
    if (activeAssistantAbortController) {
      activeAssistantAbortController.abort()
      activeAssistantAbortController = null
    }
    const { assistantSessions, assistantScopeServerId, settings } = get()
    const remaining = assistantSessions.filter(
      (s) => (s.serverId ?? null) !== assistantScopeServerId,
    )
    saveAssistantSessions(remaining, settings.maxAssistantSessions, settings.maxMessagesPerSession)
    set({
      assistantSessions: remaining,
      currentAssistantSessionId: null,
      assistantMessages: [],
      isAssistantResponding: false,
      assistantMascotMood: 'idle',
    })
  },

  sendAssistantMessage: async (text?: string, context?: AIPromptContext) => {
    // 确保对话属于当前活跃标签页对应的作用域（服务器/首页）
    get().syncAssistantScope()
    const { assistantInput, assistantMessages, assistantMode, settings, configuredProviders } = get()
    const content = (text !== undefined ? text : assistantInput).trim()
    if (!content) return

    if (activeAssistantAbortController) {
      activeAssistantAbortController.abort()
      activeAssistantAbortController = null
    }
    const abortController = new AbortController()
    activeAssistantAbortController = abortController

    const userMsg: AIAssistantMessage = {
      id: `msg_u_${Date.now()}`,
      role: 'user',
      content,
      createdAt: Date.now(),
      mode: assistantMode,
      status: 'done',
    }

    const nextMessages = [...assistantMessages, userMsg]
    set({
      assistantMessages: nextMessages,
      assistantInput: '',
      isAssistantResponding: true,
      assistantMascotMood: 'thinking',
    })

    const finalizeMessages = (finalMsgs: AIAssistantMessage[], mood: AIMascotMood = 'happy') => {
      const { assistantSessions, currentAssistantSessionId, assistantMode: curMode, settings: curSettings } = get()
      const { updatedSessions, activeId } = autoSyncCurrentSession(
        assistantSessions,
        currentAssistantSessionId,
        finalMsgs,
        curMode,
        curSettings.maxAssistantSessions,
        curSettings.maxMessagesPerSession,
        get().assistantScopeServerId,
      )
      let safeFinalMsgs = finalMsgs
      const maxMsgs = curSettings.maxMessagesPerSession || DEFAULT_MAX_MESSAGES_PER_SESSION
      if (safeFinalMsgs.length > maxMsgs) {
        safeFinalMsgs = safeFinalMsgs.slice(-maxMsgs)
      }
      set({
        assistantMessages: safeFinalMsgs,
        assistantSessions: updatedSessions,
        currentAssistantSessionId: activeId,
        isAssistantResponding: false,
        assistantMascotMood: mood,
      })
      setTimeout(() => {
        if (get().assistantMascotMood === 'happy') {
          set({ assistantMascotMood: 'idle' })
        }
      }, 4000)
    }

    // 0. 智能意图嗅探与指令拆解准备 (Shell Explainer)
    const intentRes = detectUserIntent(content)
    const isExplainShellIntent = Boolean(context?.isExplainShell || intentRes.intent === 'explain_shell')
    const commandCandidate = context?.selectedText || intentRes.commandCandidate || content
    let pipelineExplainResult: ShellPipelineExplainResult | undefined
    if (isExplainShellIntent && commandCandidate) {
      try {
        pipelineExplainResult = explainShellCommand(commandCandidate)
      } catch {
        // ignore
      }
    }

    const assistantMsgId = `msg_a_${Date.now()}`

    const onChunk = (_chunk: string, accumulated: string) => {
      if (abortController.signal.aborted || activeAssistantAbortController !== abortController) {
        return
      }
      set((state) => {
        const exists = state.assistantMessages.some((m) => m.id === assistantMsgId)
        const curMsgs = exists
          ? state.assistantMessages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: accumulated,
                    status: 'streaming' as const,
                    pipelineExplain: pipelineExplainResult,
                  }
                : m,
            )
          : [
              ...state.assistantMessages,
              {
                id: assistantMsgId,
                role: 'assistant' as const,
                content: accumulated,
                createdAt: Date.now(),
                mode: assistantMode,
                status: 'streaming' as const,
                pipelineExplain: pipelineExplainResult,
              },
            ]
        return {
          assistantMessages: curMsgs,
        }
      })
    }

    // 1. 获取已存服务器资产与当前活跃会话
    const appState = useAppStore.getState()
    const servers = appState.servers || []
    const serverGroups = appState.serverGroups || []
    const activeTab = appState.tabs?.find((t) => t.id === appState.activeTabId)
    const activeServerId = activeTab?.serverId || null
    const activeServer = activeServerId ? servers.find((s) => s.id === activeServerId) : null

    // 2. 构造紧凑资产拓扑，注入 System Prompt
    // 作用域隔离：普通终端只注入当前这一台；首页与本地/串口临时工作台仍注入全部服务器概览
    const isEphemeralTarget = isEphemeralVirtualServerId(activeServerId)
    const scopeServers =
      activeServerId && !isEphemeralTarget
        ? servers.filter((s) => s.id === activeServerId)
        : servers
    const serverInventory = buildServerInventory(scopeServers, serverGroups)
    const enrichedContext: AIPromptContext = {
      ...context,
      isExplainShell: isExplainShellIntent,
      isDockerDiagnosis: context?.isDockerDiagnosis,
      dockerContext: context?.dockerContext,
      serverInventory,
      servers,
      serverGroups,
      activeServerId,
      osType: context?.osType || activeServer?.osType || activeServer?.targetType || undefined,
      osDistro: context?.osDistro || activeServer?.osInfo || undefined,
      serverName: context?.serverName || activeServer?.name || undefined,
      serverHost: context?.serverHost || activeServer?.host || undefined,
    }

    const activeProv = configuredProviders.find((p) => p.isEnabled)
    const effectiveSettings: AISettings = activeProv
      ? {
          provider: activeProv.provider,
          protocol: activeProv.protocol,
          baseUrl: activeProv.baseUrl,
          apiKey: activeProv.apiKey,
          model: activeProv.model,
          temperature: activeProv.temperature ?? settings.temperature ?? 0.3,
          maxTokens: activeProv.maxTokens ?? settings.maxTokens ?? 8192,
          enableDlp: settings.enableDlp,
          maskPrivateIps: settings.maskPrivateIps,
          executionMode: get().getEffectiveExecutionMode(),
          customBlacklist: settings.customBlacklist ?? [],
          allowWriteMcpTools: settings.allowWriteMcpTools === true,
        }
      : { ...settings, executionMode: get().getEffectiveExecutionMode() }

    const hasApiKeyOrOllama =
      Boolean(effectiveSettings.apiKey?.trim()) ||
      effectiveSettings.provider === 'ollama' ||
      effectiveSettings.baseUrl.includes('11434')

    if (hasApiKeyOrOllama) {
      try {
        const historyForApi = nextMessages.map((m) => ({
          role: m.role,
          content: m.content,
        }))
        const res = await sendAssistantChat(
          effectiveSettings,
          historyForApi,
          assistantMode,
          enrichedContext,
          abortController.signal,
          onChunk,
        )
        if (abortController.signal.aborted || activeAssistantAbortController !== abortController) {
          return
        }
        activeAssistantAbortController = null

        const currentExecMode = effectiveSettings.executionMode || settings.executionMode || 'auto_readonly'
        const currentBlacklist = effectiveSettings.customBlacklist || settings.customBlacklist || []

        let executionCard: AIAssistantExecutionCard | undefined

        // 若 Agent 在 ReAct 循环阶段已执行只读工具探针/排障指令，直接将真实执行记录装配为执行卡片
        const toolsList =
          res.executedTools && res.executedTools.length > 0
            ? res.executedTools
            : res.executedTool
              ? [res.executedTool]
              : []

        // 只读自动执行与危险模式（会话级提权）下，Agent 已执行工具可装配成 executed 卡片
        if (toolsList.length > 0 && (currentExecMode === 'auto_readonly' || currentExecMode === 'danger')) {
          const combinedCommand = toolsList.map((t) => t.command).join(' && ')
          const combinedOutput =
            toolsList.length === 1
              ? toolsList[0].output
              : toolsList
                  .map(
                    (t, idx) =>
                      translate('ai_ui_agent_probe_step_header', {
                        step: idx + 1,
                        command: t.command,
                        output: t.output,
                      }),
                  )
                  .join('\n\n')

          const primaryTool = toolsList[toolsList.length - 1]
          const decision = evaluateCommandForExecution(combinedCommand, {
            customBlacklist: currentBlacklist,
            executionMode: currentExecMode,
          })
          const autoSummary = generateExecutionSummary(combinedCommand, combinedOutput)
          executionCard = {
            id: `exec_${Date.now()}`,
            command: combinedCommand,
            explanation:
              primaryTool.explanation ||
              translate('ai_ui_agent_auto_probed_summary', { count: toolsList.length }),
            decision,
            status: 'executed',
            output: combinedOutput || translate('ai_ui_readonly_sampled'),
            summary: autoSummary,
            ...(decision.isDangerous
              ? { dangerPreview: decision.preview, dangerAudited: true }
              : {}),
            executedAt: Date.now(),
          }
        } else {
          executionCard = await buildExecutionCard(
            res.commands,
            res.content,
            currentExecMode,
            currentBlacklist,
            activeServerId,
          )
        }
        if (abortController.signal.aborted) return

        const assistantMsg: AIAssistantMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: res.content,
          createdAt: Date.now(),
          mode: assistantMode,
          status: 'done',
          suggestedCommands: res.commands,
          executionCard,
          pipelineExplain: pipelineExplainResult
            ? { ...pipelineExplainResult, aiExplanation: res.content }
            : undefined,
        }
        finalizeMessages(
          [
            ...nextMessages.filter((m) => m.id !== assistantMsgId),
            assistantMsg,
          ],
          'happy',
        )
      } catch (err: unknown) {
        if (abortController.signal.aborted || (err as Error)?.name === 'AbortError') {
          if (activeAssistantAbortController === abortController) {
            activeAssistantAbortController = null
            set({
              isAssistantResponding: false,
              assistantMascotMood: 'idle',
            })
          }
          return
        }
        if (activeAssistantAbortController === abortController) {
          activeAssistantAbortController = null
        }
        if (abortController.signal.aborted) return
        const errorMsg: AIAssistantMessage = {
          id: `msg_err_${Date.now()}`,
          role: 'assistant',
          content: translate('ai_ui_response_error_msg', {
            error: (err as Error)?.message || translate('ai_ui_connect_model_failed'),
          }),
          createdAt: Date.now(),
          mode: assistantMode,
          status: 'error',
        }
        finalizeMessages([...nextMessages, errorMsg], 'idle')
      }
    } else {
      // 模拟离线智能应答（具备极佳的运维演示体验与流式输出体验）
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => resolve(), 250)
          abortController.signal.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      } catch {
        if (abortController.signal.aborted) {
          if (activeAssistantAbortController === abortController) {
            activeAssistantAbortController = null
            set({
              isAssistantResponding: false,
              assistantMascotMood: 'idle',
            })
          }
          return
        }
      }
      if (abortController.signal.aborted) return

      // 若为指令拆解意图，直接装配离线乐高积木流转卡片
      if (isExplainShellIntent && pipelineExplainResult) {
        const replyContent = translate('ai_ui_offline_explain_reply', {
          count: pipelineExplainResult.steps.length,
          summary: pipelineExplainResult.summary,
          risk: pipelineExplainResult.hasDestructiveRisk
            ? translate('ai_ui_offline_explain_risk_destructive')
            : translate('ai_ui_offline_explain_risk_safe'),
        })

        const assistantMsg: AIAssistantMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: replyContent,
          createdAt: Date.now(),
          mode: assistantMode,
          status: 'done',
          pipelineExplain: pipelineExplainResult,
        }
        finalizeMessages(
          [
            ...nextMessages.filter((m) => m.id !== assistantMsgId),
            assistantMsg,
          ],
          'happy',
        )
        return
      }

      // 若为 Docker 容器异常退出诊断意图，直接装配高水准离线即时归因报告
      if (context?.isDockerDiagnosis && context?.dockerContext) {
        const replyContent = generateOfflineDockerDiagnosis(context.dockerContext)
        const assistantMsg: AIAssistantMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: replyContent,
          createdAt: Date.now(),
          mode: assistantMode,
          status: 'done',
        }
        finalizeMessages(
          [
            ...nextMessages.filter((m) => m.id !== assistantMsgId),
            assistantMsg,
          ],
          'happy',
        )
        return
      }

      const probePlan = resolveProbePlan(content, servers, serverGroups, activeServerId)

      let replyContent = ''
      let commands: Array<{ command: string; explanation?: string; risk: CommandRiskAnalysis }> = []

      if (probePlan.shouldProbe && probePlan.targetServers.length > 0) {
        if (backend?.ssh?.batchExecute) {
          try {
            const probeRes = await executeSafeProbe(probePlan.targetServers, probePlan.metric, abortController.signal)
            replyContent = formatProbeReportForAI(probeRes, probePlan.targetExplanation)
          } catch (e) {
            replyContent = translate('ai_ui_offline_probe_error', {
              error: (e as Error)?.message || translate('ai_ui_unknown_error'),
            })
          }
        } else {
          replyContent = translate('ai_ui_offline_probe_no_ssh', {
            target: probePlan.targetExplanation || translate('ai_ui_specified_server_fallback'),
          })
        }
        commands = []
      } else if (
        content.includes('连接') ||
        content.includes('超时') ||
        /timeout|connect/i.test(content)
      ) {
        const targetIpPlaceholder = translate('ai_ui_target_ip_placeholder')
        const pingCmd = `ping -c 4 ${targetIpPlaceholder}`
        const ncCmd = `nc -zv -w 3 ${targetIpPlaceholder} 22`
        replyContent = translate('ai_ui_offline_ssh_timeout_reply')
        commands = [
          {
            command: pingCmd,
            explanation: translate('ai_ui_offline_ping_expl'),
            risk: { level: 'safe', command: pingCmd, reasons: [], isBlocked: false },
          },
          {
            command: ncCmd,
            explanation: translate('ai_ui_offline_nc_expl'),
            risk: { level: 'safe', command: ncCmd, reasons: [], isBlocked: false },
          },
          {
            command: 'sudo systemctl status sshd',
            explanation: translate('ai_ui_offline_sshd_expl'),
            risk: { level: 'safe', command: 'sudo systemctl status sshd', reasons: [], isBlocked: false },
          },
        ]
      } else if (
        content.includes('磁盘') ||
        content.includes('空间') ||
        content.includes('清理') ||
        /disk|space|clean/i.test(content)
      ) {
        replyContent = translate('ai_ui_offline_disk_reply')
        commands = [
          {
            command: 'df -hT',
            explanation: translate('ai_ui_offline_df_expl'),
            risk: { level: 'safe', command: 'df -hT', reasons: [], isBlocked: false },
          },
          {
            command: 'du -h --max-depth=1 /var/log 2>/dev/null | sort -rh | head -n 10',
            explanation: translate('ai_ui_offline_du_expl'),
            risk: { level: 'safe', command: 'du -h --max-depth=1 /var/log 2>/dev/null | sort -rh | head -n 10', reasons: [], isBlocked: false },
          },
          {
            command: 'sudo journalctl --vacuum-size=200M',
            explanation: translate('ai_ui_offline_journal_expl'),
            risk: {
              level: 'notice',
              command: 'sudo journalctl --vacuum-size=200M',
              reasons: [translate('ai_ui_offline_journal_reason')],
              isBlocked: false,
            },
          },
        ]
      } else if (
        content.includes('端口') ||
        content.includes('占用') ||
        /\bport\b|listen/i.test(content)
      ) {
        replyContent = translate('ai_ui_offline_port_reply')
        commands = [
          {
            command: 'sudo lsof -i :8080',
            explanation: translate('ai_ui_offline_lsof_expl'),
            risk: { level: 'safe', command: 'sudo lsof -i :8080', reasons: [], isBlocked: false },
          },
          {
            command: 'sudo ss -tulpn | grep :8080',
            explanation: translate('ai_ui_offline_ss_expl'),
            risk: { level: 'safe', command: 'sudo ss -tulpn | grep :8080', reasons: [], isBlocked: false },
          },
        ]
      } else if (
        content.includes('诊断') ||
        content.includes('报错') ||
        /diagnos|error|failed/i.test(content)
      ) {
        replyContent = translate('ai_ui_offline_diag_reply')
        commands = [
          {
            command: 'journalctl -xe --no-pager | tail -n 40',
            explanation: translate('ai_ui_offline_journalctl_expl'),
            risk: { level: 'safe', command: 'journalctl -xe --no-pager | tail -n 40', reasons: [], isBlocked: false },
          },
          {
            command: 'dmesg -T --level=err,warn | tail -n 20',
            explanation: translate('ai_ui_offline_dmesg_expl'),
            risk: { level: 'safe', command: 'dmesg -T --level=err,warn | tail -n 20', reasons: [], isBlocked: false },
          },
        ]
      } else {
        replyContent = translate('ai_ui_offline_default_reply', { content })
        commands = []
      }

      // 离线模拟流式逐字输出
      const chunks = replyContent.match(/[\s\S]{1,4}/g) || [replyContent]
      let simAccumulated = ''
      for (const piece of chunks) {
        if (abortController.signal.aborted) break
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 20)
          abortController.signal.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }).catch(() => {})
        if (abortController.signal.aborted) break
        simAccumulated += piece
        onChunk(piece, simAccumulated)
      }

      if (abortController.signal.aborted) {
        activeAssistantAbortController = null
        return
      }
      activeAssistantAbortController = null

      const currentExecMode = effectiveSettings.executionMode || settings.executionMode || 'auto_readonly'
      const currentBlacklist = effectiveSettings.customBlacklist || settings.customBlacklist || []

      const executionCard = await buildExecutionCard(
        commands,
        replyContent,
        currentExecMode,
        currentBlacklist,
        activeServerId,
      )
      if (abortController.signal.aborted) return

      const simAssistantMsg: AIAssistantMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: replyContent,
        createdAt: Date.now(),
        mode: assistantMode,
        status: 'done',
        suggestedCommands: commands,
        executionCard,
      }
      finalizeMessages(
        [
          ...nextMessages.filter((m) => m.id !== assistantMsgId),
          simAssistantMsg,
        ],
        'happy',
      )
    }
  },

  executeMessageCommand: async (messageId: string) => {
    const {
      assistantMessages,
      assistantSessions,
      currentAssistantSessionId,
      assistantMode,
      assistantScopeServerId: originScopeServerId,
      settings: originSettings,
    } = get()
    const targetMsg = assistantMessages.find((m) => m.id === messageId)
    if (!targetMsg || !targetMsg.executionCard) return

    const card = targetMsg.executionCard
    if (card.status !== 'pending') return

    // 按「当前」执行模式复核：历史待确认卡片不能绕过后来收紧的策略或新增黑名单
    const currentMode = get().getEffectiveExecutionMode()
    if (currentMode === 'disabled') {
      const rejectedCard: AIAssistantExecutionCard = {
        ...card,
        status: 'rejected',
        error: translate('ai_ui_exec_disabled_err'),
      }
      set({
        assistantMessages: assistantMessages.map((m) =>
          m.id === messageId ? { ...m, executionCard: rejectedCard } : m,
        ),
        assistantMascotMood: 'idle',
      })
      return
    }

    const recheck = evaluateCommandForExecution(card.command, {
      customBlacklist: get().settings.customBlacklist || [],
      executionMode: currentMode,
    })
    if (!recheck.allowed) {
      const blockedCard: AIAssistantExecutionCard = {
        ...card,
        status: 'blocked',
        decision: recheck,
        error: recheck.blockedReason || recheck.reason,
      }
      set({
        assistantMessages: assistantMessages.map((m) =>
          m.id === messageId ? { ...m, executionCard: blockedCard } : m,
        ),
        assistantMascotMood: 'idle',
      })
      return
    }

    // 危险模式：执行前置预览 + 全量审计标记（命令经 DLP 脱敏后落审计）
    if (recheck.isDangerous) {
      recordAudit({
        ts: Date.now(),
        requestId: `danger_${Date.now()}_${messageId}`,
        transport: 'internal',
        hostId: 'default',
        tool: 'execute_message_command',
        command: sanitize(card.command).text,
        policyLevel: 'danger',
        dangerous: true,
        approvalState: 'ACCEPT',
        durationMs: 0,
        outputBytes: 0,
        truncated: false,
      })
    }

    // 1. 设置执行中状态
    const executingCard: AIAssistantExecutionCard = {
      ...card,
      status: 'executing',
      ...(recheck.isDangerous
        ? { dangerPreview: recheck.preview, dangerAudited: true }
        : {}),
    }
    const updatedMessages = assistantMessages.map((m) =>
      m.id === messageId ? { ...m, executionCard: executingCard } : m,
    )
    const syncedExecuting = autoSyncCurrentSession(
      assistantSessions,
      currentAssistantSessionId,
      updatedMessages,
      assistantMode,
      originSettings.maxAssistantSessions,
      originSettings.maxMessagesPerSession,
      originScopeServerId,
    )
    const originSessionId = syncedExecuting.activeId
    set({
      assistantMessages: updatedMessages,
      assistantSessions: syncedExecuting.updatedSessions,
      currentAssistantSessionId: originSessionId,
      assistantMascotMood: 'thinking',
    })

    const rawCmd = card.command
    let safeCmd = wrapSafeInspectionCommand(rawCmd)

    // 2. 查找当前活跃工作区连接
    const appState = useAppStore.getState()
    const tabs = (appState.tabs || []).map((t) => ({ id: t.id, serverId: t.serverId }))
    const connectedServers = appState.connectedServers || {}
    const activeTab = appState.tabs?.find((t) => t.id === appState.activeTabId)
    const activeServerId = activeTab?.serverId || null

    let activeConnId: string | null = null
    if (activeServerId) {
      activeConnId = findActiveConnectionId(activeServerId, tabs, connectedServers)
    }
    if (!activeConnId) {
      for (const s of appState.servers || []) {
        const connId = findActiveConnectionId(s.id, tabs, connectedServers)
        if (connId) {
          activeConnId = connId
          break
        }
      }
    }

    let stdout = ''
    let stderr = ''
    let isError = false
    let notice: string | undefined

    // 单次下发：优先复用活跃会话，无会话时用已保存凭据自动建连
    const runOnce = async (cmd: string, hardTimeoutMs: number): Promise<CommandExecResult> => {
      const timeoutSecs = Math.max(5, Math.round(hardTimeoutMs / 1000))

      // 纯前端/无桌面引擎时保留原有的轻量模拟输出
      if (!backend?.ssh?.execute && !backend?.ssh?.batchExecute) {
        await new Promise((r) => setTimeout(r, 50))
        return { stdout: translate('ai_ui_mock_readonly_exec', { cmd }), stderr: '', exitCode: 0 }
      }

      if (backend?.ssh?.execute && activeConnId) {
        const timeoutPromise = new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error(translate('ai_ui_exec_timeout_secs', { seconds: timeoutSecs }))), hardTimeoutMs)
        })
        const cmdRes = await Promise.race([
          backend.ssh.execute(activeConnId, cmd),
          timeoutPromise,
        ])
        return {
          stdout: cmdRes.stdout || '',
          stderr: cmdRes.stderr || '',
          exitCode: cmdRes.exitCode,
        }
      }

      const managedServers = appState.servers || []
      const fallbackServerId =
        activeServerId || (managedServers.length === 1 ? managedServers[0].id : null)
      if (!fallbackServerId || !backend?.ssh?.batchExecute) {
        throw new Error(
          fallbackServerId
            ? translate('ai_ui_no_desktop_ssh_engine')
            : translate('ai_ui_multi_host_no_target'),
        )
      }

      const batchRes = await backend.ssh.batchExecute([fallbackServerId], cmd, timeoutSecs)
      const item = batchRes?.items?.[0]
      const batchStdout = item?.stdout || ''
      return {
        stdout: batchStdout,
        stderr: item?.stderr || item?.error || '',
        exitCode: item?.error ? -1 : (item?.success || batchStdout.trim().length > 0 ? 0 : -1),
        error: item?.error,
      }
    }

    // 带深度的 find 若在 4s 内未返回，自动改用 -maxdepth 1 重试，不中断问答
    try {
      const result = await executeWithAdaptiveRetry(safeCmd, card.decision.adaptiveRetry, runOnce)
      stdout = result.stdout
      stderr = result.stderr
      notice = result.notice
      isError = result.exitCode !== 0 && !stdout && Boolean(stderr)
      if (result.usedFallback && card.decision.adaptiveRetry?.command) {
        safeCmd = card.decision.adaptiveRetry.command
      }
    } catch (err: unknown) {
      stderr = (err as Error)?.message || translate('ai_ui_exec_exception')
      isError = true
    }

    const outputText = (stdout || stderr || translate('ai_ui_exec_empty_stdout')).trim()
    const finalOutput = notice ? `${notice}\n\n${outputText}` : outputText
    const summary = generateExecutionSummary(safeCmd, outputText)
    const executedCard: AIAssistantExecutionCard = {
      ...card,
      command: safeCmd,
      status: 'executed',
      output: finalOutput,
      summary,
      error: isError ? stderr : undefined,
      executedAt: Date.now(),
    }

    const stateAfterExec = get()
    const isSameScopeAndSession =
      stateAfterExec.assistantScopeServerId === originScopeServerId &&
      stateAfterExec.currentAssistantSessionId === originSessionId

    if (isSameScopeAndSession) {
      const finalMessages = stateAfterExec.assistantMessages.map((m) =>
        m.id === messageId ? { ...m, executionCard: executedCard } : m,
      )
      const { updatedSessions, activeId } = autoSyncCurrentSession(
        stateAfterExec.assistantSessions,
        stateAfterExec.currentAssistantSessionId,
        finalMessages,
        stateAfterExec.assistantMode,
        stateAfterExec.settings.maxAssistantSessions,
        stateAfterExec.settings.maxMessagesPerSession,
        stateAfterExec.assistantScopeServerId,
      )
      set({
        assistantMessages: finalMessages,
        assistantSessions: updatedSessions,
        currentAssistantSessionId: activeId,
        assistantMascotMood: isError ? 'blink' : 'happy',
      })
    } else {
      // 用户在命令执行期间切换了标签页或会话：仅原地更新原会话记录，绝不污染新作用域消息列表
      const updatedOriginSessions = stateAfterExec.assistantSessions.map((session) =>
        session.id === originSessionId
          ? {
              ...session,
              messages: session.messages.map((m) =>
                m.id === messageId ? { ...m, executionCard: executedCard } : m,
              ),
              updatedAt: Date.now(),
            }
          : session,
      )
      saveAssistantSessions(updatedOriginSessions)
      set({ assistantSessions: updatedOriginSessions })
    }
  },

  rejectMessageCommand: (messageId: string) => {
    const { assistantMessages, assistantSessions, currentAssistantSessionId, assistantMode, settings } = get()
    const targetMsg = assistantMessages.find((m) => m.id === messageId)
    if (!targetMsg || !targetMsg.executionCard) return

    const rejectedCard: AIAssistantExecutionCard = {
      ...targetMsg.executionCard,
      status: 'rejected',
    }
    const finalMessages = assistantMessages.map((m) =>
      m.id === messageId ? { ...m, executionCard: rejectedCard } : m,
    )
    const { updatedSessions, activeId } = autoSyncCurrentSession(
      assistantSessions,
      currentAssistantSessionId,
      finalMessages,
      assistantMode,
      settings.maxAssistantSessions,
      settings.maxMessagesPerSession,
      get().assistantScopeServerId,
    )
    set({
      assistantMessages: finalMessages,
      assistantSessions: updatedSessions,
      currentAssistantSessionId: activeId,
      assistantMascotMood: 'idle',
    })
  },
}))
