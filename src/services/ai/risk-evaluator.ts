/**
 * src/services/ai/risk-evaluator.ts
 *
 * Qshell Shell 命令三级风险评级与毁灭性黑名单硬阻断引擎
 * 在前端端侧做静态分析，任何由 AI 生成或推荐的命令必须先过此安全护栏
 */

import type { CommandRiskAnalysis } from '@/types/ai'
import { translate } from '@/i18n'

// 绝对毁灭性黑名单：无论 AI 如何包装，一律硬阻断（isBlocked: true）
const HARD_BLOCK_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  {
    regex: /rm\s+-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)\s+(?:\/\s*$|\/\*|\/\.\*)/,
    get reason() { return translate('ai_svc_risk_block_rm_root') },
  },
  {
    regex: /:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:/,
    get reason() { return translate('ai_svc_risk_block_fork_bomb') },
  },
  {
    regex: />\s*\/dev\/sd[a-z0-9]/,
    get reason() { return translate('ai_svc_risk_block_raw_disk_write') },
  },
  {
    regex: /dd\s+if=[^ \t\r\n]+\s+of=\/dev\/sd[a-z0-9]/,
    get reason() { return translate('ai_svc_risk_block_dd_disk') },
  },
  {
    regex: /chmod\s+-[a-zA-Z]*R[a-zA-Z]*\s+777\s+\/\s*$/,
    get reason() { return translate('ai_svc_risk_block_chmod_777_root') },
  },
]

// 高危 / 破坏性操作 (Level 3: dangerous)
const DANGEROUS_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /\brm\s+-[a-zA-Z]*r/, get reason() { return translate('ai_svc_risk_danger_rm_r') } },
  { regex: /\bmkfs(?:\.[a-z0-9]+)?\b/, get reason() { return translate('ai_svc_risk_danger_mkfs') } },
  { regex: /\bfdisk\b|\bparted\b/, get reason() { return translate('ai_svc_risk_danger_fdisk') } },
  { regex: /\bkill\s+-9\b|\bkillall\b|\bpkill\b/, get reason() { return translate('ai_svc_risk_danger_kill') } },
  { regex: /\breboot\b|\bshutdown\b|\bpoweroff\b|\binit\s+0\b/, get reason() { return translate('ai_svc_risk_danger_reboot') } },
  { regex: /\biptables\s+-F\b|\bufw\s+reset\b/, get reason() { return translate('ai_svc_risk_danger_firewall_flush') } },
  { regex: /curl\s+[^|\n]+\|\s*(?:ba)?sh\b|wget\s+[^|\n]+\|\s*(?:ba)?sh\b/, get reason() { return translate('ai_svc_risk_danger_curl_pipe_sh') } },
]

// 中风险变更操作 (Level 2: notice)
const NOTICE_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /\b(?:apt(?:-get)?|yum|dnf|pacman|apk)\s+(?:install|remove|purge|update|upgrade)\b/, get reason() { return translate('ai_svc_risk_notice_pkg') } },
  { regex: /\bsystemctl\s+(?:restart|stop|reload|enable|disable)\b/, get reason() { return translate('ai_svc_risk_notice_service') } },
  { regex: /\bdocker\s+(?:restart|stop|rm|rmi|kill)\b/, get reason() { return translate('ai_svc_risk_notice_docker') } },
  { regex: /\bchmod\b|\bchown\b/, get reason() { return translate('ai_svc_risk_notice_chmod') } },
  { regex: /\bmv\b|\bcp\b/, get reason() { return translate('ai_svc_risk_notice_mv_cp') } },
  { regex: /\bgit\s+(?:push|reset|clean|checkout)\b/, get reason() { return translate('ai_svc_risk_notice_git') } },
]

/**
 * 分析单条或多条命令的安全风险
 */
export function evaluateCommandRisk(command: string): CommandRiskAnalysis {
  const trimmed = command?.trim() || ''
  if (!trimmed) {
    return {
      level: 'safe',
      command: '',
      reasons: [],
      isBlocked: false,
    }
  }

  // 1. 检查硬阻断黑名单
  for (const block of HARD_BLOCK_PATTERNS) {
    if (block.regex.test(trimmed)) {
      return {
        level: 'blocked',
        command: trimmed,
        reasons: [block.reason],
        isBlocked: true,
      }
    }
  }

  // 2. 检查高危/破坏性
  const dangerousReasons: string[] = []
  for (const item of DANGEROUS_PATTERNS) {
    if (item.regex.test(trimmed)) {
      dangerousReasons.push(item.reason)
    }
  }
  if (dangerousReasons.length > 0) {
    return {
      level: 'dangerous',
      command: trimmed,
      reasons: dangerousReasons,
      isBlocked: false,
    }
  }

  // 3. 检查中风险变更
  const noticeReasons: string[] = []
  for (const item of NOTICE_PATTERNS) {
    if (item.regex.test(trimmed)) {
      noticeReasons.push(item.reason)
    }
  }
  if (noticeReasons.length > 0) {
    return {
      level: 'notice',
      command: trimmed,
      reasons: noticeReasons,
      isBlocked: false,
    }
  }

  // 4. 默认只读查询 / 安全命令 (Level 1)
  return {
    level: 'safe',
    command: trimmed,
    reasons: [translate('ai_svc_risk_safe_default')],
    isBlocked: false,
  }
}
