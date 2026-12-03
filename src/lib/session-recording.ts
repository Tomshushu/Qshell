export type SessionEventType =
  | 'session_start'
  | 'session_end'
  | 'output'
  | 'command'
  | 'command_start'
  | 'command_end'
  | 'cwd'
  | 'title'
  | 'part'
  | 'resize'

export interface SessionRecordingEvent {
  v: 1
  type: SessionEventType
  atMs: number
  [key: string]: unknown
}

const SECRET_PATTERNS: RegExp[] = [
  /((?:--?(?:password|passwd|token|secret|api[-_]?key)|\b(?:password|passwd|token|secret|api[-_]?key)=)\s*[=:]?\s*)([^\s"']+)/gi,
  /(https?:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi,
  /(Authorization:\s*(?:Bearer|Basic)\s+)(\S+)/gi,
]

/** Best-effort redaction for session indexes. The readable terminal log remains unchanged. */
export function redactCommandForSession(command: string): string {
  return SECRET_PATTERNS.reduce((value, pattern) => value.replace(pattern, (_match, prefix, _secret, suffix) => {
    return `${prefix}••••••${suffix ?? ''}`
  }), command)
}

export const MAX_RECORDING_BATCH_CHARS = 512 * 1024

/**
 * 从录制分片桶中取出不超过 maxChars 的一个批次（避免超长文本在单次批处理中阻塞或破坏 UTF-16 代理对）。
 */
export function takeRecordingBatch(
  bucket: string[],
  maxChars = MAX_RECORDING_BATCH_CHARS,
): string {
  if (bucket.length === 0) return ''
  const first = bucket[0]
  if (first.length > maxChars) {
    let splitAt = maxChars
    if (splitAt > 0 && splitAt < first.length) {
      const code = first.charCodeAt(splitAt - 1)
      if (code >= 0xd800 && code <= 0xdbff) {
        splitAt -= 1
      }
    }
    if (splitAt <= 0) {
      const firstCode = first.charCodeAt(0)
      splitAt = firstCode >= 0xd800 && firstCode <= 0xdbff && first.length > 1 ? 2 : 1
    }
    const head = first.slice(0, splitAt)
    bucket[0] = first.slice(splitAt)
    return head
  }

  let total = first.length
  let count = 1
  while (count < bucket.length && total + bucket[count].length <= maxChars) {
    total += bucket[count].length
    count += 1
  }
  const taken = count === bucket.length ? bucket.splice(0) : bucket.splice(0, count)
  return taken.length === 1 ? taken[0] : taken.join('')
}

export function serializeSessionEvent(
  startedAt: number,
  type: SessionEventType,
  payload: Record<string, unknown> = {},
): string {
  const event: SessionRecordingEvent = {
    v: 1,
    type,
    atMs: Math.max(0, Date.now() - startedAt),
    ...payload,
  }
  return `${JSON.stringify(event)}\n`
}

