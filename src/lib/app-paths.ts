import { backend, isTauri } from '@/services/api'

export const DEFAULT_RECORDINGS_SUBDIR = 'recordings'
export const DEFAULT_EXPORTS_SUBDIR = 'exports'

function joinDirAndFile(dir: string, fileName: string): string {
  if (!dir) return fileName
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
  const cleanDir = dir.replace(/[\\/]+$/, '')
  const cleanFile = fileName.replace(/^[\\/]+/, '')
  return cleanFile ? `${cleanDir}${sep}${cleanFile}` : cleanDir
}

/**
 * 解析应用数据目录下的子目录（经 Rust 后端解析 `<appDataDir>/<subdir>`，自动适配 Windows / macOS / Linux，
 * 并避免 Linux 下 frontend plugin-fs 被 deny-webview-data-linux 误拦）。
 * 非 Tauri 环境返回空字符串。
 */
export async function resolveAppDataSubdir(
  subdir: string,
  ensureExists = true,
): Promise<string> {
  if (!isTauri || !backend?.appPaths) return ''
  return backend.appPaths.resolveSubdir(subdir, ensureExists)
}

/**
 * 解析终端录制/日志保存目录：
 * - 若用户或服务器配置了非空目录，则优先使用该目录；
 * - 否则默认落盘到 `<appDataDir>/recordings`。
 */
export async function resolveRecordingDirectory(
  configuredDir?: string | null,
  ensureExists = true,
): Promise<string> {
  const trimmed = configuredDir?.trim()
  if (trimmed) {
    if (ensureExists && isTauri && backend?.appPaths) {
      try {
        await backend.appPaths.ensureDir(trimmed)
      } catch {
        // 自定义路径可能无权限提前创建，交由实际写入阶段报错处理
      }
    }
    return trimmed
  }
  return resolveAppDataSubdir(DEFAULT_RECORDINGS_SUBDIR, ensureExists)
}

/**
 * 构造位于默认目录（或用户指定目录）下的跨平台默认保存路径。
 */
export async function buildDefaultSavePath(
  fileName: string,
  options?: {
    preferredDir?: string | null
    fallbackSubdir?: string
    ensureExists?: boolean
  },
): Promise<string> {
  const ensureExists = options?.ensureExists ?? true
  const trimmedDir = options?.preferredDir?.trim()
  const dir = trimmedDir
    ? await resolveRecordingDirectory(trimmedDir, ensureExists)
    : await resolveAppDataSubdir(
        options?.fallbackSubdir ?? DEFAULT_EXPORTS_SUBDIR,
        ensureExists,
      )
  if (!dir) return fileName
  return joinDirAndFile(dir, fileName)
}

/** 写入或追加本地 UTF-8 文本文件（通过 Rust 后端执行，跨平台稳定绕开 Linux $APPLOCALDATA scope 限制） */
export async function writeAppTextFile(
  path: string,
  content: string,
  options?: { append?: boolean },
): Promise<void> {
  if (!isTauri || !backend?.appPaths) {
    throw new Error('Local file write requires desktop environment')
  }
  await backend.appPaths.writeTextFile(path, content, options?.append ?? false)
}

/** 写入本地二进制文件（通过 Rust 后端执行） */
export async function writeAppBinaryFile(
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  if (!isTauri || !backend?.appPaths) {
    throw new Error('Local file write requires desktop environment')
  }
  await backend.appPaths.writeBinaryFile(path, bytes)
}

/** 读取本地 UTF-8 文本文件（通过 Rust 后端执行） */
export async function readAppTextFile(path: string): Promise<string> {
  if (!isTauri || !backend?.appPaths) {
    throw new Error('Local file read requires desktop environment')
  }
  return backend.appPaths.readTextFile(path)
}

/** 读取本地二进制文件（通过 Rust 后端执行） */
export async function readAppBinaryFile(path: string): Promise<Uint8Array> {
  if (!isTauri || !backend?.appPaths) {
    throw new Error('Local file read requires desktop environment')
  }
  return backend.appPaths.readBinaryFile(path)
}
