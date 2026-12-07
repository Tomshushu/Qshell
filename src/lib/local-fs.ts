import { invoke } from '@tauri-apps/api/core'
export {
  readAppTextFile,
  readAppBinaryFile,
  writeAppTextFile,
  writeAppBinaryFile,
} from '@/lib/app-paths'

export interface LocalFileStat {
  isFile: boolean
  isDirectory: boolean
  size: number
}

function toLocalFsError(err: unknown): Error {
  if (err instanceof Error) return err
  const message = typeof err === 'string' ? err : String(err)
  return new Error(message, { cause: err })
}

export async function mkdirLocal(
  path: string,
  options?: { recursive?: boolean },
): Promise<void> {
  try {
    await invoke<void>('files_local_mkdir', {
      path,
      recursive: Boolean(options?.recursive),
    })
  } catch (err) {
    throw toLocalFsError(err)
  }
}

export async function renameLocal(oldPath: string, newPath: string): Promise<void> {
  try {
    await invoke<void>('files_local_rename', { oldPath, newPath })
  } catch (err) {
    throw toLocalFsError(err)
  }
}

export async function removeLocal(
  path: string,
  options?: { recursive?: boolean },
): Promise<void> {
  try {
    await invoke<void>('files_local_remove', {
      path,
      recursive: Boolean(options?.recursive),
    })
  } catch (err) {
    throw toLocalFsError(err)
  }
}

export async function readLocalFileChunk(
  path: string,
  offset: number,
  len: number,
): Promise<Uint8Array> {
  try {
    const buf = await invoke<ArrayBuffer>('files_local_read_chunk', {
      path,
      offset,
      len,
    })
    return new Uint8Array(buf)
  } catch (err) {
    throw toLocalFsError(err)
  }
}

export async function statLocalFile(path: string): Promise<LocalFileStat> {
  try {
    return await invoke<LocalFileStat>('files_local_stat', { path })
  } catch (err) {
    throw toLocalFsError(err)
  }
}
