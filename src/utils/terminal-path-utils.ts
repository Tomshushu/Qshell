/**
 * src/utils/terminal-path-utils.ts
 *
 * 终端路径解析与关联工具：
 * 1. 从 Shell 窗口标题 (OSC 0 / OSC 2) 中精准提取当前工作目录路径；
 * 2. 处理终端 `cd` 相对与绝对路径拼接规范化；
 * 3. 兼容常见 Linux/Unix 发行版（Ubuntu, Debian, CentOS, RHEL, Arch, macOS 等）的默认 PS1 标题输出。
 */

/**
 * 校验路径是否为合法的绝对路径（Linux/Unix 绝对路径或 Windows 盘符路径）
 */
export function isAbsolutePath(path?: string | null): boolean {
  if (!path) return false
  const trimmed = path.trim()
  return trimmed.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(trimmed)
}

/**
 * 规范化相对路径解析
 * @param base 当前基准绝对路径（如 /var/log）
 * @param relative 相对路径或目标路径（如 nginx, .., ../../etc, /tmp）
 */
export function resolveRelativePath(base: string, relative: string): string {
  if (!relative || relative === '.') return base
  const trimmed = relative.trim()
  // 如果本身就是绝对路径，直接返回
  if (isAbsolutePath(trimmed)) {
    return trimmed.replace(/\\/g, '/')
  }

  // `~` 基准（home 尚未解析为绝对路径时的占位）：`~` 当作普通段拼接，保留 `~` 前缀。
  // 例：'~' + 'deploy' → '~/deploy'；'~/deploy' + 'iot-gateway' → '~/deploy/iot-gateway'。
  // 补全侧 toShellPath 会把 `~/x` 转成 "$HOME/x" 交给远端 shell 展开。
  const isTildeBase = base === '~' || base.startsWith('~/')
  const isWindows = /^[a-zA-Z]:[\\/]/.test(base)
  const normalizedBase = base.replace(/\\/g, '/')
  const baseParts = normalizedBase.split('/').filter(Boolean)
  const relParts = trimmed.replace(/\\/g, '/').split('/').filter(Boolean)

  for (const part of relParts) {
    if (part === '.') continue
    if (part === '..') {
      // `~` 段不可被 `../..` 越界（cd 到 home 之上仍停在 ~）
      if (baseParts.length > (isTildeBase ? 1 : 0)) {
        baseParts.pop()
      }
    } else {
      baseParts.push(part)
    }
  }

  if (isWindows) {
    const driveMatch = base.match(/^([a-zA-Z]:)/)
    const drive = driveMatch ? driveMatch[1] : 'C:'
    return `${drive}\\${baseParts.slice(1).join('\\')}`
  }

  if (isTildeBase) {
    return baseParts.length > 0 ? baseParts.join('/') : '~'
  }
  return '/' + baseParts.join('/')
}

/**
 * 清理路径末尾由 prompt 格式附带的标点符号（如 `]`、`$`、`#`、`>` 等）
 */
function cleanPathTrailingPunctuation(rawPath: string): string {
  return rawPath.replace(/[\])$#>]+$/, '').trim()
}

/**
 * 从 Shell 窗口标题 (OSC 0 / OSC 2 / xterm title) 提取当前工作目录
 *
 * 常见 Linux 提示符标题示例：
 * - `ubuntu@ip-172-31-0-1: /var/log/nginx`
 * - `root@server:/etc/nginx`
 * - `user@host: ~/projects/qshell`
 * - `user@host: ~`
 * - `[root@prod /data/mysql]`
 * - `/var/log/syslog`
 * - `Ming: /usr/local/bin`
 *
 * @param title 终端标题字符串
 * @param homeDir 用户主目录（用于将 ~ 展开为绝对路径，如 /home/user）
 */
export function extractPathFromShellTitle(title?: string | null, homeDir = ''): string | null {
  if (!title) return null
  const trimmed = title.trim()
  if (!trimmed) return null

  const cleanHome = homeDir ? homeDir.replace(/\/+$/, '') : ''

  // 1. 优先匹配中括号括起的路径，如 `[root@prod /data/mysql]` 或 `[ubuntu@box: /opt/app]$`
  const bracketMatch = trimmed.match(
    /\[(?:[a-zA-Z0-9_.-]+@[a-zA-Z0-9_.-]+[:\s]+|[a-zA-Z0-9_.-]+[:\s]+)?((?:~|\/)[^\]]+)\]/
  )
  if (bracketMatch && bracketMatch[1]) {
    let p = cleanPathTrailingPunctuation(bracketMatch[1])
    if (p.startsWith('~')) {
      if (cleanHome) {
        p = p.replace(/^~/, cleanHome)
      } else {
        return null
      }
    }
    if (isAbsolutePath(p)) {
      return p
    }
  }

  // 2. 匹配典型的 `user@host: path` 或 `hostname: path` 模式
  // 例如: `ubuntu@server: /var/log`, `root@node1:/etc/nginx`, `user@host: ~/app`
  const userHostMatch = trimmed.match(
    /(?:^|[\s[])(?:[a-zA-Z0-9_.-]+@[a-zA-Z0-9_.-]+|[a-zA-Z0-9_.-]+)\s*[:]\s*(~(?:\/[^\s;]*)?|\/[^\s;]*)/
  )
  if (userHostMatch && userHostMatch[1]) {
    let p = cleanPathTrailingPunctuation(userHostMatch[1])
    if (p.startsWith('~')) {
      if (cleanHome) {
        p = p.replace(/^~/, cleanHome)
      } else {
        return null // 未知 home 时避免返回未展开的 ~
      }
    }
    if (isAbsolutePath(p)) {
      return p
    }
  }

  // 3. 匹配标题直接以绝对路径开头的情况，如 `/var/log/nginx` 或 `/home/user/app`
  const directPathMatch = trimmed.match(/^(\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\/?)/)
  if (directPathMatch && directPathMatch[1]) {
    return cleanPathTrailingPunctuation(directPathMatch[1])
  }

  // 4. 匹配以 ~ 开头的独立路径，如 `~/projects/web`
  const tildeMatch = trimmed.match(/^(~(?:\/[a-zA-Z0-9_.-]+)*\/?)/)
  if (tildeMatch && tildeMatch[1]) {
    if (cleanHome) {
      return cleanPathTrailingPunctuation(tildeMatch[1].replace(/^~/, cleanHome))
    }
  }

  return null
}

/**
 * 若路径以 `~` 或 `~/` 开头，使用已知主目录展开为绝对路径
 */
export function expandTildePath(path?: string | null, homeDir = ''): string | null {
  if (!path) return null
  const trimmed = path.trim()
  if (!trimmed) return null
  if (trimmed === '~' || trimmed.startsWith('~/')) {
    const cleanHome = homeDir ? homeDir.replace(/\/+$/, '') : ''
    if (!cleanHome) return null
    return trimmed === '~' ? cleanHome : `${cleanHome}/${trimmed.slice(2)}`
  }
  return trimmed
}

const PROMPT_COMMAND_MARKERS = ['$ ', '# ', '> ', '% ', '❯ ', '➜ ', '❯', '➜']

/**
 * 从终端缓冲区的当前输入行文本中剥离 Shell 提示符，提取完整命令行（支持 Tab 补全与 ↑ 历史回显）
 */
export function extractCommandFromPromptLine(lineText?: string | null): string {
  if (!lineText) return ''
  let lastIdx = -1
  let markerLen = 0
  for (const mk of PROMPT_COMMAND_MARKERS) {
    const idx = lineText.lastIndexOf(mk)
    if (idx > lastIdx) {
      lastIdx = idx
      markerLen = mk.length
    }
  }
  if (lastIdx >= 0) {
    return lineText.slice(lastIdx + markerLen).trim()
  }
  return /[$#>%❯➜]\s*$/.test(lineText) ? '' : lineText.trim()
}

/**
 * 综合键入跟踪与终端缓冲区整行内容，得出回车时真正提交给 Shell 的命令（消除 Tab/↑ 历史回显偏差）
 */
export function resolveSubmittedCommand(
  bufferLineText: string | null | undefined,
  typedCommand: string,
  preferBuffer: boolean,
): string {
  const typed = typedCommand.trim()
  const bufferCmd = extractCommandFromPromptLine(bufferLineText)
  if (bufferCmd && (!typed || preferBuffer || bufferCmd.startsWith(typed))) {
    return bufferCmd
  }
  return typed
}

/**
 * 从终端屏幕当前光标所在提示符行提取工作目录（兜底未开启 OSC 7 / 标题同步的 SSH 会话）
 *
 * 示例：
 * - `ubuntu@server:/var/log/nginx$ ls` -> `/var/log/nginx`
 * - `root@host:~/deploy# ` -> `${homeDir}/deploy`
 * - `[root@prod /opt/app]#` -> `/opt/app`
 * - `(venv) user@box:/srv/api$` -> `/srv/api`
 * - `PS C:\Users\dev\repo>` -> `C:\Users\dev\repo`
 */
export function extractPathFromPromptLine(lineText?: string | null, homeDir = ''): string | null {
  if (!lineText) return null
  const trimmed = lineText.trimEnd()
  if (!trimmed) return null

  const cleanHome = homeDir ? homeDir.replace(/\/+$/, '') : ''

  // 提取到最后一个提示符边界之前的内容（去掉用户当前正在输入的命令）
  let promptHead = ''
  const markerMatch = trimmed.match(/^(.*?(?:[$#>%❯➜]))(?:\s.*)?$/)
  if (markerMatch && markerMatch[1]) {
    promptHead = markerMatch[1].trim()
  } else {
    return null
  }

  // 1. PowerShell / CMD prompt: `PS C:\path>` 或 `C:\path>`
  const winMatch = promptHead.match(/(?:^|\s)(?:PS\s+)?([a-zA-Z]:\\[^>\r\n]*|\/[a-zA-Z]:\/[^>\r\n]*)\s*>$/)
  if (winMatch && winMatch[1]) {
    return winMatch[1].trim()
  }

  // 2. 中括号形式: `[user@host /abs/path]#` 或 `[user@host ~/sub]$`
  const bracketPrompt = promptHead.match(/\[[^\]]*?[:\s]+((?:~|\/)[^\]$#>%]*)\]\s*[$#>%❯➜]$/)
  if (bracketPrompt && bracketPrompt[1]) {
    const raw = cleanPathTrailingPunctuation(bracketPrompt[1])
    if (raw === '~' || raw.startsWith('~/')) {
      return cleanHome ? expandTildePath(raw, cleanHome) : null
    }
    if (isAbsolutePath(raw)) return raw
  }

  // 3. 标准 `user@host:/path$` 或 `host:~/path#`
  const colonPrompt = promptHead.match(/(?:^|[\s(])(?:[a-zA-Z0-9_.-]+@[a-zA-Z0-9_.-]+|[a-zA-Z0-9_.-]+)\s*:\s*((?:~|\/)[^$#>%\]\s]*)\s*[$#>%❯➜]$/)
  if (colonPrompt && colonPrompt[1]) {
    const raw = cleanPathTrailingPunctuation(colonPrompt[1])
    if (raw === '~' || raw.startsWith('~/')) {
      return cleanHome ? expandTildePath(raw, cleanHome) : null
    }
    if (isAbsolutePath(raw)) return raw
  }

  // 4. 纯路径提示符，如 `/var/log/nginx >` 或 `~/projects ❯`
  const barePrompt = promptHead.match(/^((?:~|\/)[^\s$#>%❯➜]*)\s*[$#>%❯➜]$/)
  if (barePrompt && barePrompt[1]) {
    const raw = cleanPathTrailingPunctuation(barePrompt[1])
    if (raw === '~' || raw.startsWith('~/')) {
      return cleanHome ? expandTildePath(raw, cleanHome) : null
    }
    if (isAbsolutePath(raw)) return raw
  }

  return null
}
