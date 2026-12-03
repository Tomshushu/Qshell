/**
 * src/services/ai/shell-explainer.ts
 *
 * 复杂管道与天书指令解析引擎 (Explain Shell Engine)
 *
 * 核心功能：
 * 1. 词法状态机切分：正确识别顶层管道符 `|`，避免单引号/双引号/转义符中的 `|` 误切分；
 * 2. 常见天书指令参数字典：覆盖 awk, sed, find, sort, uniq, grep, xargs, cut, tr 等高频运维工具；
 * 3. 意图嗅探 (Intent Detection)：精准区分用户是想要「指令拆解」还是「故障排查」；
 * 4. 零信任安全分级联动：标注每个步骤是否有破坏性/修改风险。
 */

import { evaluateCommandForExecution } from './command-guard'
import { translate } from '@/i18n'
import type {
  CommandRiskLevel,
  ShellPipelineStep,
  ShellPipelineExplainResult,
} from '@/types/ai'

/**
 * 判断短参数集合是否包含某字母 (支持短选项合并，例如 -nr 中包含 n 和 r)
 */
export function hasShortFlag(args: string[], char: string): boolean {
  return args.some(
    (a) => a.startsWith('-') && !a.startsWith('--') && a.includes(char),
  )
}

/**
 * 常见天书 Linux 指令与其高频参数字典
 */
export interface ToolFlagDefinition {
  flag: string
  match: (args: string[], segment: string) => boolean
  meaning: string
}

export interface ToolDefinition {
  name: string
  title: string
  action: (args: string[]) => string
  flags: ToolFlagDefinition[]
}

export const SHELL_TOOL_DICTIONARY: Record<string, ToolDefinition> = {
  awk: {
    name: 'awk',
    get title() { return translate('ai_svc_shell_awk_title') },
    action: (args) => {
      const full = args.join(' ')
      if (full.includes('$1') && !full.includes('$2')) return translate('ai_svc_shell_awk_act_col1')
      if (full.includes('$2')) return translate('ai_svc_shell_awk_act_col2')
      if (full.includes('END')) return translate('ai_svc_shell_awk_act_end')
      return translate('ai_svc_shell_awk_act_default')
    },
    flags: [
      { flag: "-F '...'", match: (args, seg) => hasShortFlag(args, 'F') || /-F\s*['"]?/.test(seg), get meaning() { return translate('ai_svc_shell_awk_flag_f') } },
      { flag: 'print $1', match: (_, seg) => /print\s+\$1\b/.test(seg), get meaning() { return translate('ai_svc_shell_awk_flag_p1') } },
      { flag: 'print $2', match: (_, seg) => /print\s+\$2\b/.test(seg), get meaning() { return translate('ai_svc_shell_awk_flag_p2') } },
      { flag: 'print $NF', match: (_, seg) => /print\s+\$NF\b/.test(seg), get meaning() { return translate('ai_svc_shell_awk_flag_pnf') } },
      { flag: 'NR', match: (_, seg) => /\bNR\b/.test(seg), get meaning() { return translate('ai_svc_shell_awk_flag_nr') } },
      { flag: 'NF', match: (_, seg) => /\bNF\b/.test(seg), get meaning() { return translate('ai_svc_shell_awk_flag_nf') } },
    ],
  },
  sed: {
    name: 'sed',
    get title() { return translate('ai_svc_shell_sed_title') },
    action: (args) => {
      const full = args.join(' ')
      if (full.includes('s/') || full.includes('s#') || full.includes('s|')) return translate('ai_svc_shell_sed_act_subst')
      if (full.includes('/d') || full.endsWith('d')) return translate('ai_svc_shell_sed_act_del')
      return translate('ai_svc_shell_sed_act_default')
    },
    flags: [
      { flag: 's/old/new/g', match: (_, seg) => /s[/|#](.*?)[/|#]/.test(seg), get meaning() { return translate('ai_svc_shell_sed_flag_s') } },
      { flag: '-i', match: (args) => hasShortFlag(args, 'i'), get meaning() { return translate('ai_svc_shell_sed_flag_i') } },
      { flag: '-e', match: (args) => hasShortFlag(args, 'e'), get meaning() { return translate('ai_svc_shell_sed_flag_e') } },
      { flag: '-n', match: (args) => hasShortFlag(args, 'n'), get meaning() { return translate('ai_svc_shell_sed_flag_n') } },
    ],
  },
  find: {
    name: 'find',
    get title() { return translate('ai_svc_shell_find_title') },
    action: (args) => {
      const full = args.join(' ')
      if (full.includes('-exec') && (full.includes('rm') || full.includes('delete'))) {
        return translate('ai_svc_shell_find_act_exec_del')
      }
      if (full.includes('-exec')) return translate('ai_svc_shell_find_act_exec')
      return translate('ai_svc_shell_find_act_default')
    },
    flags: [
      { flag: '-name', match: (args) => args.includes('-name'), get meaning() { return translate('ai_svc_shell_find_flag_name') } },
      { flag: '-type f', match: (_, seg) => /-type\s+f\b/.test(seg), get meaning() { return translate('ai_svc_shell_find_flag_type_f') } },
      { flag: '-type d', match: (_, seg) => /-type\s+d\b/.test(seg), get meaning() { return translate('ai_svc_shell_find_flag_type_d') } },
      { flag: '-mtime +N', match: (args) => args.some((a) => a.startsWith('-mtime')), get meaning() { return translate('ai_svc_shell_find_flag_mtime') } },
      { flag: '-size +N', match: (args) => args.some((a) => a.startsWith('-size')), get meaning() { return translate('ai_svc_shell_find_flag_size') } },
      { flag: '-exec ... {} \\;', match: (_, seg) => /-exec\b/.test(seg), get meaning() { return translate('ai_svc_shell_find_flag_exec') } },
      { flag: '-maxdepth N', match: (_, seg) => /-maxdepth\b/.test(seg), get meaning() { return translate('ai_svc_shell_find_flag_maxdepth') } },
      { flag: '-delete', match: (args) => args.includes('-delete'), get meaning() { return translate('ai_svc_shell_find_flag_delete') } },
    ],
  },
  sort: {
    name: 'sort',
    get title() { return translate('ai_svc_shell_sort_title') },
    action: (args) => {
      const isNum = hasShortFlag(args, 'n') || args.includes('--numeric-sort')
      const isRev = hasShortFlag(args, 'r') || args.includes('--reverse')
      if (isNum && isRev) return translate('ai_svc_shell_sort_act_num_rev')
      if (isRev) return translate('ai_svc_shell_sort_act_rev')
      if (isNum) return translate('ai_svc_shell_sort_act_num')
      return translate('ai_svc_shell_sort_act_default')
    },
    flags: [
      { flag: '-n', match: (args) => hasShortFlag(args, 'n') || args.includes('--numeric-sort'), get meaning() { return translate('ai_svc_shell_sort_flag_n') } },
      { flag: '-r', match: (args) => hasShortFlag(args, 'r') || args.includes('--reverse'), get meaning() { return translate('ai_svc_shell_sort_flag_r') } },
      { flag: '-k', match: (args, seg) => hasShortFlag(args, 'k') || /-k\s*\d+/.test(seg), get meaning() { return translate('ai_svc_shell_sort_flag_k') } },
      { flag: '-u', match: (args) => hasShortFlag(args, 'u') || args.includes('--unique'), get meaning() { return translate('ai_svc_shell_sort_flag_u') } },
      { flag: '-t', match: (args, seg) => hasShortFlag(args, 't') || /-t\s*['"]?/.test(seg), get meaning() { return translate('ai_svc_shell_sort_flag_t') } },
    ],
  },
  uniq: {
    name: 'uniq',
    get title() { return translate('ai_svc_shell_uniq_title') },
    action: (args) => {
      if (hasShortFlag(args, 'c') || args.includes('--count')) return translate('ai_svc_shell_uniq_act_c')
      if (hasShortFlag(args, 'd') || args.includes('--repeated')) return translate('ai_svc_shell_uniq_act_d')
      if (hasShortFlag(args, 'u') || args.includes('--unique')) return translate('ai_svc_shell_uniq_act_u')
      return translate('ai_svc_shell_uniq_act_default')
    },
    flags: [
      { flag: '-c', match: (args) => hasShortFlag(args, 'c') || args.includes('--count'), get meaning() { return translate('ai_svc_shell_uniq_flag_c') } },
      { flag: '-d', match: (args) => hasShortFlag(args, 'd') || args.includes('--repeated'), get meaning() { return translate('ai_svc_shell_uniq_flag_d') } },
      { flag: '-u', match: (args) => hasShortFlag(args, 'u') || args.includes('--unique'), get meaning() { return translate('ai_svc_shell_uniq_flag_u') } },
      { flag: '-i', match: (args) => hasShortFlag(args, 'i') || args.includes('--ignore-case'), get meaning() { return translate('ai_svc_shell_uniq_flag_i') } },
    ],
  },
  grep: {
    name: 'grep',
    get title() { return translate('ai_svc_shell_grep_title') },
    action: (args) => {
      if (hasShortFlag(args, 'v') || args.includes('--invert-match')) return translate('ai_svc_shell_grep_act_v')
      if (hasShortFlag(args, 'c') || args.includes('--count')) return translate('ai_svc_shell_grep_act_c')
      return translate('ai_svc_shell_grep_act_default')
    },
    flags: [
      { flag: '-v', match: (args) => hasShortFlag(args, 'v') || args.includes('--invert-match'), get meaning() { return translate('ai_svc_shell_grep_flag_v') } },
      { flag: '-i', match: (args) => hasShortFlag(args, 'i') || args.includes('--ignore-case'), get meaning() { return translate('ai_svc_shell_grep_flag_i') } },
      { flag: '-E', match: (args) => hasShortFlag(args, 'E') || args.includes('--extended-regexp'), get meaning() { return translate('ai_svc_shell_grep_flag_e') } },
      { flag: '-r / -R', match: (args) => hasShortFlag(args, 'r') || hasShortFlag(args, 'R'), get meaning() { return translate('ai_svc_shell_grep_flag_r') } },
      { flag: '-n', match: (args) => hasShortFlag(args, 'n') || args.includes('--line-number'), get meaning() { return translate('ai_svc_shell_grep_flag_n') } },
      { flag: '-C N', match: (args, seg) => hasShortFlag(args, 'C') || /-C\s*\d+/.test(seg), get meaning() { return translate('ai_svc_shell_grep_flag_c') } },
    ],
  },
  xargs: {
    name: 'xargs',
    get title() { return translate('ai_svc_shell_xargs_title') },
    action: () => translate('ai_svc_shell_xargs_act_default'),
    flags: [
      { flag: '-I {}', match: (_, seg) => /-I\s*\S+/.test(seg), get meaning() { return translate('ai_svc_shell_xargs_flag_i') } },
      { flag: '-n N', match: (args, seg) => hasShortFlag(args, 'n') || /-n\s*\d+/.test(seg), get meaning() { return translate('ai_svc_shell_xargs_flag_n') } },
      { flag: '-P N', match: (args, seg) => hasShortFlag(args, 'P') || /-P\s*\d+/.test(seg), get meaning() { return translate('ai_svc_shell_xargs_flag_p') } },
      { flag: '-0', match: (args) => args.includes('-0'), get meaning() { return translate('ai_svc_shell_xargs_flag_0') } },
    ],
  },
  head: {
    name: 'head',
    get title() { return translate('ai_svc_shell_head_title') },
    action: (args) => {
      const match = args.join(' ').match(/-n\s*(\d+)/)
      const count = match ? match[1] : '10'
      return translate('ai_svc_shell_head_act_default', { count })
    },
    flags: [
      { flag: '-n N', match: (args, seg) => hasShortFlag(args, 'n') || /-n\s*\d+/.test(seg), get meaning() { return translate('ai_svc_shell_head_flag_n') } },
    ],
  },
  tail: {
    name: 'tail',
    get title() { return translate('ai_svc_shell_tail_title') },
    action: (args) => {
      if (hasShortFlag(args, 'f') || args.includes('--follow')) return translate('ai_svc_shell_tail_act_follow')
      const match = args.join(' ').match(/-n\s*(\d+)/)
      const count = match ? match[1] : '10'
      return translate('ai_svc_shell_tail_act_default', { count })
    },
    flags: [
      { flag: '-f', match: (args) => hasShortFlag(args, 'f') || args.includes('--follow'), get meaning() { return translate('ai_svc_shell_tail_flag_f') } },
      { flag: '-n N', match: (args, seg) => hasShortFlag(args, 'n') || /-n\s*\d+/.test(seg), get meaning() { return translate('ai_svc_shell_tail_flag_n') } },
    ],
  },
  cat: {
    name: 'cat',
    get title() { return translate('ai_svc_shell_cat_title') },
    action: (args) => {
      const file = args.find((a) => !a.startsWith('-'))
      return file ? translate('ai_svc_shell_cat_act_file', { file }) : translate('ai_svc_shell_cat_act_default')
    },
    flags: [
      { flag: '-n', match: (args) => hasShortFlag(args, 'n'), get meaning() { return translate('ai_svc_shell_cat_flag_n') } },
    ],
  },
  cut: {
    name: 'cut',
    get title() { return translate('ai_svc_shell_cut_title') },
    action: () => translate('ai_svc_shell_cut_act_default'),
    flags: [
      { flag: '-d', match: (args, seg) => hasShortFlag(args, 'd') || /-d\s*['"]?/.test(seg), get meaning() { return translate('ai_svc_shell_cut_flag_d') } },
      { flag: '-f', match: (args, seg) => hasShortFlag(args, 'f') || /-f\s*[0-9,-]+/.test(seg), get meaning() { return translate('ai_svc_shell_cut_flag_f') } },
    ],
  },
  tr: {
    name: 'tr',
    get title() { return translate('ai_svc_shell_tr_title') },
    action: (args) => {
      if (hasShortFlag(args, 'd')) return translate('ai_svc_shell_tr_act_d')
      if (hasShortFlag(args, 's')) return translate('ai_svc_shell_tr_act_s')
      return translate('ai_svc_shell_tr_act_default')
    },
    flags: [
      { flag: '-d', match: (args) => hasShortFlag(args, 'd'), get meaning() { return translate('ai_svc_shell_tr_flag_d') } },
      { flag: '-s', match: (args) => hasShortFlag(args, 's'), get meaning() { return translate('ai_svc_shell_tr_flag_s') } },
    ],
  },
  wc: {
    name: 'wc',
    get title() { return translate('ai_svc_shell_wc_title') },
    action: (args) => {
      if (hasShortFlag(args, 'l')) return translate('ai_svc_shell_wc_act_l')
      return translate('ai_svc_shell_wc_act_default')
    },
    flags: [
      { flag: '-l', match: (args) => hasShortFlag(args, 'l'), get meaning() { return translate('ai_svc_shell_wc_flag_l') } },
      { flag: '-w', match: (args) => hasShortFlag(args, 'w'), get meaning() { return translate('ai_svc_shell_wc_flag_w') } },
      { flag: '-c', match: (args) => hasShortFlag(args, 'c'), get meaning() { return translate('ai_svc_shell_wc_flag_c') } },
    ],
  },
}

/**
 * 管道切分状态机：安全跳过引号与转义符
 */
export function splitPipelineSegments(rawCommand: string): string[] {
  const trimmed = rawCommand.trim()
  if (!trimmed) return []

  const segments: string[] = []
  let current = ''
  let inSingleQuote = false
  let inDoubleQuote = false
  let isEscaped = false

  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i]

    if (isEscaped) {
      current += char
      isEscaped = false
      continue
    }

    if (char === '\\') {
      current += char
      isEscaped = true
      continue
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote
      current += char
      continue
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote
      current += char
      continue
    }

    // 只有在非引号包裹时，| 才是真正的 Shell 管道符
    if (char === '|' && !inSingleQuote && !inDoubleQuote) {
      // 避免 || 逻辑或操作符
      if (trimmed[i + 1] === '|') {
        current += '||'
        i++
        continue
      }
      segments.push(current.trim())
      current = ''
      continue
    }

    current += char
  }

  if (current.trim()) {
    segments.push(current.trim())
  }

  return segments.filter(Boolean)
}

/**
 * 命令行参数简单分词器
 */
export function tokenizeCommandLine(cmdSegment: string): { program: string; args: string[] } {
  const tokens: string[] = []
  let current = ''
  let inSingle = false
  let inDouble = false
  let escaped = false

  for (let i = 0; i < cmdSegment.length; i++) {
    const char = cmdSegment[i]
    if (escaped) {
      current += char
      escaped = false
      continue
    }
    if (char === '\\') {
      current += char
      escaped = true
      continue
    }
    if (char === "'" && !inDouble) {
      inSingle = !inSingle
      current += char
      continue
    }
    if (char === '"' && !inSingle) {
      inDouble = !inDouble
      current += char
      continue
    }
    if (/\s/.test(char) && !inSingle && !inDouble) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += char
  }
  if (current) tokens.push(current)

  if (tokens.length === 0) {
    return { program: '', args: [] }
  }

  // 处理可能的前缀环境变量赋值 (如 LC_ALL=C sort)
  let programIdx = 0
  while (programIdx < tokens.length && tokens[programIdx].includes('=') && !tokens[programIdx].startsWith('-')) {
    programIdx++
  }
  if (programIdx >= tokens.length) programIdx = 0

  const program = tokens[programIdx] || ''
  const args = [...tokens.slice(0, programIdx), ...tokens.slice(programIdx + 1)]
  return { program, args }
}

/**
 * 本地规则库解析单个管道步骤
 */
export function explainSingleStep(
  segment: string,
  stepIndex: number,
  totalSteps: number,
): ShellPipelineStep {
  const { program, args } = tokenizeCommandLine(segment)
  const baseProgram = program.toLowerCase().replace(/^.*\//, '')
  const toolDef = SHELL_TOOL_DICTIONARY[baseProgram]

  // 1. 安全评级检测
  const guardDecision = evaluateCommandForExecution(segment)
  const riskLevel: CommandRiskLevel = guardDecision.riskLevel
  const riskReason = guardDecision.reason

  // 2. 提取参数说明
  const flagsExplanation: Array<{ flag: string; meaning: string }> = []
  if (toolDef) {
    for (const flagDef of toolDef.flags) {
      if (flagDef.match(args, segment)) {
        flagsExplanation.push({ flag: flagDef.flag, meaning: flagDef.meaning })
      }
    }
  }

  // 3. 通俗动作解析
  let actionDescription = ''
  if (toolDef) {
    actionDescription = toolDef.action(args)
  } else if (segment.includes('>') && !segment.includes('>>')) {
    actionDescription = translate('ai_svc_shell_act_redirect_overwrite')
  } else if (segment.includes('>>')) {
    actionDescription = translate('ai_svc_shell_act_redirect_append')
  } else {
    actionDescription = translate('ai_svc_shell_act_generic_tool', { program })
  }

  // 4. 数据流转说明
  let dataFlowDescription = ''
  if (stepIndex === 1) {
    dataFlowDescription = translate('ai_svc_shell_flow_input')
  } else if (stepIndex === totalSteps) {
    dataFlowDescription = translate('ai_svc_shell_flow_output')
  } else {
    dataFlowDescription = translate('ai_svc_shell_flow_pipe', { prev: stepIndex - 1, next: stepIndex })
  }

  return {
    stepIndex,
    rawCommand: segment,
    program,
    args,
    actionDescription,
    flagsExplanation,
    dataFlowDescription,
    riskLevel,
    riskReason: riskLevel !== 'safe' ? riskReason : undefined,
  }
}

/**
 * 完整指令解析引擎入口 (支持单命令与多段管道)
 */
export function explainShellCommand(rawCommand: string): ShellPipelineExplainResult {
  const trimmed = rawCommand.trim()
  const segments = splitPipelineSegments(trimmed)
  const isPipeline = segments.length > 1

  const steps: ShellPipelineStep[] = segments.map((seg, idx) =>
    explainSingleStep(seg, idx + 1, segments.length),
  )

  const hasDestructiveRisk = steps.some(
    (s) => s.riskLevel === 'dangerous' || s.riskLevel === 'blocked',
  )

  // 综合业务总结
  let summary = ''
  if (isPipeline) {
    const firstProg = steps[0]?.program || translate('ai_svc_shell_data_source')
    const lastProg = steps[steps.length - 1]?.program || translate('ai_svc_shell_terminal')
    summary = translate('ai_svc_shell_summary_pipeline', { count: steps.length, first: firstProg, last: lastProg })
    if (trimmed.includes('uniq -c') && trimmed.includes('sort')) {
      summary = translate('ai_svc_shell_summary_freq', { count: steps.length })
    } else if (trimmed.includes('find') && (trimmed.includes('-exec') || trimmed.includes('-delete'))) {
      summary = translate('ai_svc_shell_summary_find_batch', { count: steps.length })
    }
  } else {
    summary = steps[0]?.actionDescription || translate('ai_svc_shell_summary_single')
  }

  return {
    fullCommand: trimmed,
    summary,
    isPipeline,
    hasDestructiveRisk,
    steps,
  }
}

/**
 * 意图嗅探器 (Intent Detector)
 * 精准区分用户的输入是想要「指令拆解 (Explain)」还是「故障诊断排查 (Diagnose)」
 */
export type DetectedIntentType = 'explain_shell' | 'diagnose' | 'general'

export interface IntentDetectionResult {
  intent: DetectedIntentType
  confidence: number // 0 ~ 1
  commandCandidate?: string
  reason: string
}

const EXPLAIN_KEYWORDS = [
  '解释',
  '拆解',
  '解析',
  '什么意思',
  '怎么理解',
  '看不懂',
  'explain',
  'how it works',
  'parse',
  '/explain',
  '/parse',
  '/拆解',
]

const DIAGNOSE_KEYWORDS = [
  '报错',
  '排查',
  '诊断',
  '定位',
  '为什么失败',
  '挂了',
  '死机',
  '内存爆了',
  'cpu飙高',
  '连接超时',
  'timeout',
  'error',
  'failed',
  'exception',
  'crash',
]

const LOG_FINGERPRINT_REGEX =
  /(?:Traceback\s+\(most\s+recent\s+call\s+last\)|\bException:\b|\bError:\s+|\bfailed\s+with\s+exit\s+code\b|\[emerg\]|\[crit\]|\[error\]|\bstatus\s+5\d{2}\b|\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2})/i

const SHELL_COMMAND_PREFIXES = [
  'cat',
  'awk',
  'sed',
  'grep',
  'egrep',
  'rg',
  'find',
  'sort',
  'uniq',
  'xargs',
  'head',
  'tail',
  'cut',
  'tr',
  'wc',
  'tar',
  'curl',
  'wget',
  'ps',
  'netstat',
  'ss',
  'lsof',
  'systemctl',
  'docker',
  'kubectl',
  'iptables',
  'journalctl',
]

export function isLikelyCommandCandidate(rawCandidate: string): boolean {
  if (!rawCandidate) return false
  const trimmed = rawCandidate.trim()
  if (!trimmed || trimmed.length > 500) return false

  // 1. 若包含较多汉字，绝非可执行 Shell 命令行
  const chineseChars = trimmed.match(/[\u4e00-\u9fa5]/g)
  if (chineseChars && chineseChars.length > 4) return false

  // 2. 若命中日志/报错堆栈/时间戳特征，绝非纯命令
  if (LOG_FINGERPRINT_REGEX.test(trimmed)) return false

  // 3. 检查是否为复合管道 (包含未转义管道符 |)
  const segments = splitPipelineSegments(trimmed)
  if (segments.length > 1) {
    const firstProg = segments[0].split(/\s+/)[0]?.toLowerCase().replace(/^.*\//, '') || ''
    if (SHELL_COMMAND_PREFIXES.includes(firstProg) || /^[a-zA-Z0-9_.-]+$/.test(firstProg)) {
      return true
    }
  }

  // 4. 检查单条命令是否以知名 Linux 工具开头
  const firstWord = trimmed.split(/\s+/)[0]?.toLowerCase().replace(/^.*\//, '') || ''
  if (SHELL_COMMAND_PREFIXES.includes(firstWord)) {
    return true
  }

  // 5. 检查是否包含经典命令行 Flag 参数 (如 -rf, -type f, --help 等)
  if (/^[a-zA-Z0-9_.-]+\s+-[a-zA-Z0-9-]/.test(trimmed)) {
    return true
  }

  return false
}

export function detectUserIntent(inputText: string): IntentDetectionResult {
  const text = inputText.trim()
  if (!text) {
    return { intent: 'general', confidence: 0, reason: translate('ai_svc_shell_intent_empty') }
  }

  const lower = text.toLowerCase()

  // 1. 显式 Slash 指令最高优先级
  if (text.startsWith('/explain ') || text.startsWith('/拆解 ') || text.startsWith('/parse ')) {
    const cmd = text.replace(/^\/(?:explain|拆解|parse)\s+/, '').trim()
    return {
      intent: 'explain_shell',
      confidence: 1.0,
      commandCandidate: cmd,
      reason: translate('ai_svc_shell_intent_explicit_prefix'),
    }
  }

  // 2. 故障诊断与报错特征最高优先级拦截 (哪怕用户问"这是什么意思"，只要关于报错/日志，一律进排查)
  const hasDiagnoseKeyword = DIAGNOSE_KEYWORDS.some((kw) => lower.includes(kw))
  const hasLogFingerprint = LOG_FINGERPRINT_REGEX.test(text)

  if (hasDiagnoseKeyword || hasLogFingerprint) {
    return {
      intent: 'diagnose',
      confidence: 0.95,
      reason: translate('ai_svc_shell_intent_diagnose'),
    }
  }

  // 3. 提取潜在命令候选 (优先从代码块、引号或冒号后截取)
  const codeBlockMatch = text.match(/```(?:bash|sh|shell)?\s*([\s\S]*?)```/)
  const candidateFromCode = codeBlockMatch ? codeBlockMatch[1].trim() : ''
  const candidate = candidateFromCode || extractLikelyCommand(text)

  // 4. 指令拆解意图匹配：必须同时满足「动词意图」且「候选内容真实符合 Shell 命令行形态」
  const hasExplainKeyword = EXPLAIN_KEYWORDS.some((kw) => lower.includes(kw))
  const isCommandValid = isLikelyCommandCandidate(candidate)

  if (hasExplainKeyword && isCommandValid) {
    return {
      intent: 'explain_shell',
      confidence: 0.95,
      commandCandidate: candidate,
      reason: translate('ai_svc_shell_intent_explain_kw'),
    }
  }

  // 5. 纯命令直接粘贴 (无任何自然语言修饰的裸管道命令)
  const isDirectPipedCommand = isLikelyCommandCandidate(text) && splitPipelineSegments(text).length > 1
  if (isDirectPipedCommand) {
    return {
      intent: 'explain_shell',
      confidence: 0.9,
      commandCandidate: text,
      reason: translate('ai_svc_shell_intent_raw_pipe'),
    }
  }

  return {
    intent: 'general',
    confidence: 0.5,
    reason: translate('ai_svc_shell_intent_general'),
  }
}

/**
 * 从可能包含自然语言提问的文本中抽离真实的 Shell 命令
 */
function extractLikelyCommand(text: string): string {
  // 如果有冒号后跟命令，例如 "请解释命令: awk '{print $1}' ..."
  const colonMatch = text.match(/[:：]\s*([\w./-]+[\s\S]*)$/)
  if (colonMatch && colonMatch[1]) {
    return colonMatch[1].trim()
  }
  // 提取单引号或双引号包裹的长命令
  const quoteMatch = text.match(/`([^`]+)`/)
  if (quoteMatch && quoteMatch[1]) {
    return quoteMatch[1].trim()
  }
  return text
}
