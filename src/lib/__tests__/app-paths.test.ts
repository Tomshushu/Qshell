import { beforeEach, describe, expect, it, vi } from 'vitest'

interface AppPathsMockState {
  isTauri: boolean
  appDataDir: string
  resolveSubdirMock: ReturnType<typeof vi.fn<(subdir: string, ensureExists?: boolean) => Promise<string>>>
  ensureDirMock: ReturnType<typeof vi.fn<(dir: string) => Promise<string>>>
  writeTextFileMock: ReturnType<typeof vi.fn<(path: string, content: string, append?: boolean) => Promise<void>>>
  readTextFileMock: ReturnType<typeof vi.fn<(path: string) => Promise<string>>>
}

const mockState: AppPathsMockState = vi.hoisted(() => {
  const state: AppPathsMockState = {
    isTauri: true,
    appDataDir: 'C:\\Users\\demo\\AppData\\Roaming\\com.qshell.app',
    resolveSubdirMock: vi.fn(async (subdir: string): Promise<string> => {
      const sep = state.appDataDir.includes('\\') ? '\\' : '/'
      return `${state.appDataDir.replace(/[\\/]+$/, '')}${sep}${subdir}`
    }),
    ensureDirMock: vi.fn(async (dir: string): Promise<string> => dir),
    writeTextFileMock: vi.fn(async (): Promise<void> => {}),
    readTextFileMock: vi.fn(async (): Promise<string> => ''),
  }
  return state
})

vi.mock('@/services/api', () => ({
  get isTauri() {
    return mockState.isTauri
  },
  backend: {
    appPaths: {
      resolveSubdir: (subdir: string, ensureExists?: boolean) =>
        mockState.resolveSubdirMock(subdir, ensureExists),
      ensureDir: (path: string) => mockState.ensureDirMock(path),
      writeTextFile: (path: string, content: string, append?: boolean) =>
        mockState.writeTextFileMock(path, content, append),
      writeBinaryFile: vi.fn(async () => {}),
      readTextFile: (path: string) => mockState.readTextFileMock(path),
      readBinaryFile: vi.fn(async () => new Uint8Array()),
    },
  },
}))

import {
  DEFAULT_EXPORTS_SUBDIR,
  DEFAULT_RECORDINGS_SUBDIR,
  buildDefaultSavePath,
  resolveAppDataSubdir,
  resolveRecordingDirectory,
  writeAppTextFile,
  readAppTextFile,
} from '../app-paths'

describe('app-paths', () => {
  beforeEach(() => {
    mockState.isTauri = true
    mockState.appDataDir = 'C:\\Users\\demo\\AppData\\Roaming\\com.qshell.app'
    mockState.resolveSubdirMock.mockClear()
    mockState.ensureDirMock.mockClear()
    mockState.writeTextFileMock.mockClear()
    mockState.readTextFileMock.mockClear()
  })

  it('defaults recordings directory to appDataDir/recordings via Rust backend', async () => {
    const dir = await resolveRecordingDirectory('')
    expect(dir).toBe(`C:\\Users\\demo\\AppData\\Roaming\\com.qshell.app\\${DEFAULT_RECORDINGS_SUBDIR}`)
    expect(mockState.resolveSubdirMock).toHaveBeenCalledWith(DEFAULT_RECORDINGS_SUBDIR, true)
  })

  it('handles POSIX appDataDir paths on macOS/Linux', async () => {
    mockState.appDataDir = '/home/demo/.local/share/com.qshell.desktop'
    const dir = await resolveAppDataSubdir(DEFAULT_RECORDINGS_SUBDIR)
    expect(dir).toBe('/home/demo/.local/share/com.qshell.desktop/recordings')
    const savePath = await buildDefaultSavePath('session.log', {
      fallbackSubdir: DEFAULT_EXPORTS_SUBDIR,
    })
    expect(savePath).toBe('/home/demo/.local/share/com.qshell.desktop/exports/session.log')
  })

  it('prefers configured directory over default appDataDir and ensures it exists', async () => {
    const dir = await resolveRecordingDirectory('D:\\Logs\\Qshell')
    expect(dir).toBe('D:\\Logs\\Qshell')
    expect(mockState.ensureDirMock).toHaveBeenCalledWith('D:\\Logs\\Qshell')
  })

  it('returns empty/bare filename outside Tauri', async () => {
    mockState.isTauri = false
    expect(await resolveRecordingDirectory('')).toBe('')
    expect(await buildDefaultSavePath('audit.log')).toBe('audit.log')
  })

  it('routes local text read/write helpers through Rust appPaths backend', async () => {
    mockState.readTextFileMock.mockResolvedValueOnce('hello')
    await writeAppTextFile('/tmp/test.log', 'abc', { append: true })
    expect(mockState.writeTextFileMock).toHaveBeenCalledWith('/tmp/test.log', 'abc', true)
    expect(await readAppTextFile('/tmp/test.log')).toBe('hello')
  })
})
