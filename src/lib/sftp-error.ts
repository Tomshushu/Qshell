/**
 * SFTP/SSH 错误信息友好化处理
 *
 * 将后端返回的技术性错误信息（英文）转换为用户友好的中文提示。
 * 处理逻辑：
 * 1. 去除冗余的技术前缀（如 "SFTP remove_file failed: "）
 * 2. 去除重复的错误描述（如 "Permission denied: Permission denied"）
 * 3. 翻译常见 SFTP/SSH 错误模式为中文
 * 4. 根据操作类型推断对话框标题
 */

import { translate } from '@/i18n'

export interface FormattedError {
  /** 对话框标题 */
  title: string
  /** 友好的错误详情 */
  message: string
}

/**
 * 格式化 SFTP/SSH 错误信息
 */
export function formatSftpError(rawMessage: string): FormattedError {
  if (!rawMessage || !rawMessage.trim()) {
    return { title: translate('sftp_err_op_failed'), message: translate('sftp_err_unknown') }
  }

  const title = inferTitle(rawMessage)
  const message = formatMessageBody(rawMessage)

  return { title, message }
}

// ─── 标题推断 ──────────────────────────────────────────────────

function inferTitle(msg: string): string {
  const lower = msg.toLowerCase()

  // 已包含操作摘要
  if (msg.includes('部分文件删除失败') || lower.includes('some files failed to delete')) return translate('sftp_err_partial_delete_failed')
  if (msg.includes('部分文件下载失败') || lower.includes('some files failed to download')) return translate('sftp_err_partial_download_failed')
  if (msg.includes('部分文件上传失败') || lower.includes('some files failed to upload')) return translate('sftp_err_partial_upload_failed')
  if (msg.includes('全部上传失败') || lower.includes('all uploads failed')) return translate('sftp_err_upload_failed')
  if (msg.includes('部分文件传输失败') || msg.includes('部分完成')) return translate('sftp_err_partial_transfer_failed')

  // 工作台 Files 模块使用中文前缀，需与 SFTP 的技术错误推断保持一致
  if (msg.includes('删除失败')) return translate('sftp_err_delete_failed')
  if (msg.includes('重命名失败')) return translate('sftp_err_rename_failed')
  if (msg.includes('创建目录/文件失败') || msg.includes('创建目录失败')) return translate('sftp_err_mkdir_failed')
  if (msg.includes('创建文件失败') || msg.includes('保存失败')) return translate('sftp_err_write_failed')
  if (msg.includes('上传失败')) return translate('sftp_err_upload_failed')
  if (msg.includes('下载失败')) return translate('sftp_err_download_failed')
  if (msg.includes('解压失败')) return translate('sftp_extract_failed')
  if (msg.includes('权限不足')) return translate('sftp_err_permission_denied')

  // 从技术错误关键词推断
  if (lower.includes('delete') || lower.includes('remove_file') || lower.includes('remove_recursive')) return translate('sftp_err_delete_failed')
  if (/\brename(?:d|s|ing)?\b|\bmv\b|failed to move/i.test(msg)) return translate('sftp_err_rename_failed')
  if (lower.includes('extract') || lower.includes('archive') || lower.includes('unzip') || lower.includes('bsdtar')) return translate('sftp_extract_failed')
  if (lower.includes('mkdir') || lower.includes('create directory') || lower.includes('create_folder')) return translate('sftp_err_mkdir_failed')
  if (lower.includes('upload')) return translate('sftp_err_upload_failed')
  if (lower.includes('download')) return translate('sftp_err_download_failed')
  if (lower.includes('read') && lower.includes('file')) return translate('sftp_err_read_failed')
  if (lower.includes('write') && lower.includes('file')) return translate('sftp_err_write_failed')
  if (lower.includes('permission denied')) return translate('sftp_err_permission_denied')
  if (lower.includes('no such file')) return translate('sftp_err_file_not_found')
  if (lower.includes('connection') && (lower.includes('reset') || lower.includes('closed') || lower.includes('refused'))) return translate('sftp_err_conn_disconnected')
  if (lower.includes('disconnected')) return translate('sftp_err_conn_disconnected')
  if (lower.includes('timed out') || lower.includes('timeout')) return translate('sftp_err_conn_timeout')

  return translate('sftp_err_op_failed')
}

// ─── 消息体清理 ────────────────────────────────────────────────

function formatMessageBody(msg: string): string {
  // 处理多行错误（部分失败场景）
  // 格式：<摘要>\n<path>: <error>\n<path>: <error>...
  const lines = msg.split('\n')
  if (lines.length > 1) {
    return lines
      .map(line => cleanSingleLine(line))
      .filter(line => line.trim())
      .join('\n')
  }

  return cleanSingleLine(msg)
}

function cleanSingleLine(line: string): string {
  let result = line

  // 去除 SFTP/SSH 技术前缀
  // 例: "SFTP remove_file failed: Permission denied" → "Permission denied"
  result = result.replace(/SFTP\s+[\w_]+\s+failed:\s*/gi, '')
  result = result.replace(/SSH\s+[\w_]+\s+failed:\s*/gi, '')
  result = result.replace(/SFTP\s+metadata\s+failed:\s*/gi, '')

  // 去重重复的错误短语
  // 例: "Permission denied: Permission denied" → "Permission denied"
  result = deduplicateError(result)

  // 翻译常见错误模式
  result = translateErrorPatterns(result)

  return result.trim()
}

/**
 * 去除重复的错误描述
 * 例如 "Permission denied: Permission denied" → "Permission denied"
 */
function deduplicateError(msg: string): string {
  // 匹配 "X: X" 模式并简化为 "X"
  return msg.replace(/([^:]+)(?::\s*\1)+/gi, '$1')
}

/**
 * 翻译常见 SFTP/SSH 英文错误为中文
 */
function translateErrorPatterns(msg: string): string {
  const translations: Array<[RegExp, string]> = [
    // 权限相关
    [/Permission denied/gi, 'sftp_ui_err_permission_denied'],
    [/Operation not permitted/gi, 'sftp_ui_err_op_not_permitted'],
    [/Access denied/gi, 'sftp_ui_err_access_denied'],
    [/Auth(?:entication)?(?:\s+)?failed/gi, 'sftp_ui_err_auth_failed'],

    // 文件/目录相关
    [/No such file(?:\s+or\s+directory)?/gi, 'sftp_ui_err_no_such_file'],
    [/File (?:already\s+)?exists/gi, 'sftp_ui_err_file_exists'],
    [/Directory not empty/gi, 'sftp_ui_err_dir_not_empty'],
    [/Not a directory/gi, 'sftp_ui_err_not_directory'],
    [/Not a regular file/gi, 'sftp_ui_err_not_regular_file'],
    [/File name too long/gi, 'sftp_ui_err_name_too_long'],
    [/Read-only file system/gi, 'sftp_ui_err_read_only_fs'],

    // 连接相关
    [/Connection\s+reset(?:\s+by\s+peer)?/gi, 'sftp_ui_err_conn_reset'],
    [/Connection\s+(?:closed|refused)/gi, 'sftp_ui_err_conn_refused'],
    [/Disconnected/gi, 'sftp_ui_err_disconnected'],
    [/(?:Connection\s+)?[Tt]imed?\s*out/gi, 'sftp_ui_err_conn_timeout'],
    [/Network unreachable/gi, 'sftp_ui_err_net_unreachable'],
    [/Host key mismatch/gi, 'sftp_ui_err_host_key_mismatch'],

    // 磁盘/资源相关
    [/No space left on device/gi, 'sftp_ui_err_no_space'],
    [/Quota exceeded/gi, 'sftp_ui_err_quota_exceeded'],
    [/Too many (?:open files|links)/gi, 'sftp_ui_err_too_many_files'],

    // 解压相关
    [/ZIP extraction requires unzip, bsdtar, or python3/gi, 'sftp_ui_err_missing_zip_tool'],
    [/TAR extraction requires tar, bsdtar, or python3/gi, 'sftp_ui_err_missing_tar_tool'],
    [/7z extraction requires 7z, 7zz, or bsdtar/gi, 'sftp_ui_err_missing_7z_tool'],
    [/RAR extraction requires unrar, 7z, 7zz, or bsdtar/gi, 'sftp_ui_err_missing_rar_tool'],
    [/(?:Required extraction tool is unavailable|Archive validation failed)/gi, 'sftp_ui_err_archive_validation'],
    [/Extraction failed/gi, 'sftp_ui_err_extraction_failed'],
    [/DAV file is not a standard ZIP archive; it may be a device-specific firmware container/gi, 'sftp_ui_err_dav_not_zip'],
    [/Archive extension does not match the actual file format/gi, 'sftp_ui_err_archive_ext_mismatch'],
    [/Administrator privileges are required to install extraction tools/gi, 'sftp_ui_err_install_tool_admin'],
    [/No supported package manager was found/gi, 'sftp_ui_err_no_pkg_manager'],
    [/Tool installation failed/gi, 'sftp_ui_err_tool_install_failed'],

    // 通用
    [/\bFailure\b/gi, 'sftp_ui_err_failure'],
    [/Invalid argument/gi, 'sftp_ui_err_invalid_arg'],
  ]

  let result = msg
  for (const [pattern, key] of translations) {
    result = result.replace(pattern, () => translate(key))
  }

  return result
}

/**
 * 判断错误信息是否属于网络断开、超时、无法连接等连接级异常。
 * 该类异常在 SFTP 面板中已通过常驻的断线重连横幅及按钮提示用户，
 * 避免弹出模态 ErrorDialog 阻断用户操作。
 */
export function isSftpConnectionError(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false
  const lower = raw.toLowerCase()
  const patterns = [
    'timed out', 'timeout', 'etimedout', '连接超时', '操作超时', '加载目录超时', 'directory load timeout',
    'disconnected', 'connection closed', 'broken pipe', 'econnreset',
    'reset by peer', 'not connected', 'connection lost', 'session closed',
    '连接已断开', '连接断开', '未连接',
    'connection refused', 'econnrefused', '连接被拒绝', '拒绝连接',
    'network is unreachable', 'network unreachable', 'hostunreach', 'netunreach', 'network is down',
    'enetworkunreach', 'ehostunreach', '网络不可达',
    'connection failed', 'failed to connect', 'ssh connection failed',
  ]
  return patterns.some(p => lower.includes(p))
}
