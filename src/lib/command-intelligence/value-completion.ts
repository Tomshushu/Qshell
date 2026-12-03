/**
 * 参数值智能补全（静态）
 *
 * 对某些命令，其位置参数或参数值有「高频取值」可静态枚举。
 * 例如 chmod <MODE> → 755 / 644 / 777 / +x 等。
 *
 * 与动态 Provider 的区别：动态 Provider 实时查询服务器资源（容器名、分支名），
 * 而本模块提供的是命令本身的固有常用取值，无需联网。
 *
 * 引擎在「位置参数」或「参数值」阶段调用 getStaticValues，命中则直接展示。
 */

import { translate } from '@/i18n'

export interface ValueSuggestion {
  /** 补全插入文本 */
  insertText: string
  /** 说明 */
  desc: string
}

function createValueSuggestion(insertText: string, descKey: string): ValueSuggestion {
  return {
    insertText,
    get desc() {
      return translate(descKey)
    },
  }
}

/**
 * 静态值表。
 *
 * key 规则：优先用「命令链前两段」（如 'git config'），其次用「根命令」（如 'chmod'）。
 * value：该位置参数/参数值的高频取值列表。
 */
export const STATIC_VALUES: Record<string, ValueSuggestion[]> = {
  // chmod 权限模式
  chmod: [
    createValueSuggestion('755', 'ci_ext_val_chmod_755'),
    createValueSuggestion('644', 'ci_ext_val_chmod_644'),
    createValueSuggestion('600', 'ci_ext_val_chmod_600'),
    createValueSuggestion('700', 'ci_ext_val_chmod_700'),
    createValueSuggestion('640', 'ci_ext_val_chmod_640'),
    createValueSuggestion('775', 'ci_ext_val_chmod_775'),
    createValueSuggestion('664', 'ci_ext_val_chmod_664'),
    createValueSuggestion('777', 'ci_ext_val_chmod_777'),
    createValueSuggestion('+x', 'ci_ext_val_chmod_plus_x'),
    createValueSuggestion('u+x', 'ci_ext_val_chmod_u_plus_x'),
    createValueSuggestion('g+w', 'ci_ext_val_chmod_g_plus_w'),
    createValueSuggestion('o-r', 'ci_ext_val_chmod_o_minus_r'),
    createValueSuggestion('a+r', 'ci_ext_val_chmod_a_plus_r'),
    createValueSuggestion('a-w', 'ci_ext_val_chmod_a_minus_w'),
  ],
  // umask 掩码
  umask: [
    createValueSuggestion('022', 'ci_ext_val_umask_022'),
    createValueSuggestion('077', 'ci_ext_val_umask_077'),
    createValueSuggestion('002', 'ci_ext_val_umask_002'),
    createValueSuggestion('007', 'ci_ext_val_umask_007'),
  ],
}

/**
 * 参数值快捷补全（针对 --since/--until 这类「时间参数」的值）。
 *
 * key 规则：`命令链 参数名`，如 'docker logs --since'、'journalctl --until'。
 * value：该时间参数的快捷取值（无需用户手敲精确时间戳）。
 */
export const PARAM_STATIC_VALUES: Record<string, ValueSuggestion[]> = {
  // docker logs 的 --since/--until：Go duration 语法（h/m/s，不支持 d）
  'docker logs --since': [
    createValueSuggestion('1h', 'ci_ext_val_last_1h'),
    createValueSuggestion('6h', 'ci_ext_val_last_6h'),
    createValueSuggestion('12h', 'ci_ext_val_last_12h'),
    createValueSuggestion('24h', 'ci_ext_val_last_24h'),
    createValueSuggestion('72h', 'ci_ext_val_last_3d'),
    createValueSuggestion('168h', 'ci_ext_val_last_7d'),
  ],
  'docker logs --until': [
    createValueSuggestion('1h', 'ci_ext_val_until_1h'),
    createValueSuggestion('24h', 'ci_ext_val_until_24h'),
    createValueSuggestion('72h', 'ci_ext_val_until_3d'),
    createValueSuggestion('168h', 'ci_ext_val_until_7d'),
  ],
  // journalctl 的 --since/--until：systemd time 语法（today/yesterday/相对时间）
  'journalctl --since': [
    createValueSuggestion('today', 'ci_ext_val_since_today'),
    createValueSuggestion('yesterday', 'ci_ext_val_since_yesterday'),
    createValueSuggestion('-1h', 'ci_ext_val_last_1h'),
    createValueSuggestion('-24h', 'ci_ext_val_last_24h'),
    createValueSuggestion('-7d', 'ci_ext_val_last_7d'),
    createValueSuggestion('-30d', 'ci_ext_val_last_30d'),
  ],
  'journalctl --until': [
    createValueSuggestion('today', 'ci_ext_val_until_today'),
    createValueSuggestion('yesterday', 'ci_ext_val_until_yesterday'),
    createValueSuggestion('-24h', 'ci_ext_val_until_24h'),
    createValueSuggestion('-7d', 'ci_ext_val_until_7d'),
  ],
  // kill -s 的信号名（kill -s TERM <pid>）
  'kill -s': [
    createValueSuggestion('TERM', 'ci_ext_val_sig_term'),
    createValueSuggestion('KILL', 'ci_ext_val_sig_kill'),
    createValueSuggestion('HUP', 'ci_ext_val_sig_hup'),
    createValueSuggestion('INT', 'ci_ext_val_sig_int'),
    createValueSuggestion('QUIT', 'ci_ext_val_sig_quit'),
    createValueSuggestion('USR1', 'ci_ext_val_sig_usr1'),
    createValueSuggestion('USR2', 'ci_ext_val_sig_usr2'),
    createValueSuggestion('STOP', 'ci_ext_val_sig_stop'),
    createValueSuggestion('CONT', 'ci_ext_val_sig_cont'),
  ],
}

/**
 * 取「参数值阶段」的静态快捷值（如 --since 的快捷时间）。
 *
 * 判定：当前输入的前一个 token 是已知时间参数（如 --since / --until）。
 *
 * @param chainNames 命令链（如 ['docker','logs']）
 * @param tokens 完整输入 tokens（含尾部空串，用于取「上一个 token」）
 * @param currentToken 当前正在输入的 token（用于前缀过滤，空串则返回全部）
 */
export function getParamStaticValues(
  chainNames: string[],
  tokens: string[],
  currentToken: string,
): ValueSuggestion[] | null {
  if (tokens.length < 3) return null
  const prev = tokens[tokens.length - 2]
  if (!prev || !prev.startsWith('-')) return null
  const key = `${chainNames.join(' ')} ${prev}`
  const vals = PARAM_STATIC_VALUES[key]
  if (!vals) return null
  const lower = currentToken.toLowerCase()
  return lower
    ? vals.filter((v) => v.insertText.toLowerCase().startsWith(lower))
    : vals
}

/**
 * 取命令链对应的静态值补全。
 *
 * @param cmdChain 命令链（如 ['chmod'] 或 ['git','config']）
 * @returns 取值列表或 null
 */
export function getStaticValues(cmdChain: string[]): ValueSuggestion[] | null {
  if (cmdChain.length === 0) return null
  // 优先匹配「根命令 + 子命令」
  if (cmdChain.length >= 2) {
    const key2 = `${cmdChain[0]} ${cmdChain[1]}`
    if (STATIC_VALUES[key2]) return STATIC_VALUES[key2]
  }
  // 回退到根命令
  if (STATIC_VALUES[cmdChain[0]]) return STATIC_VALUES[cmdChain[0]]
  return null
}
