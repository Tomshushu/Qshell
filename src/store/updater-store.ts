import { create } from 'zustand'
import { isTauri } from '@/services/api'
import { translate } from '@/i18n'
import type { Update, DownloadEvent } from '@tauri-apps/plugin-updater'

const AUTO_CHECK_STORAGE_KEY = 'qshell_updater_auto_check'
const SKIPPED_VERSION_STORAGE_KEY = 'qshell_updater_skipped_version'
const PREFERRED_MIRROR_STORAGE_KEY = 'qshell_updater_preferred_mirror'

export interface MirrorProbeResult {
  name: 'gitee' | 'github'
  label: string
  url: string
  available: boolean
  latencyMs: number | null
  error?: string | null
}

export interface UpdaterMirrorsReport {
  preferred: 'gitee' | 'github'
  gitee: MirrorProbeResult
  github: MirrorProbeResult
}

export type PreferredMirror = 'auto' | 'gitee' | 'github'

interface RawUpdateMetadata {
  rid: number
  currentVersion: string
  version: string
  date?: string
  body?: string
  rawJson: Record<string, unknown>
  downloadUrl?: string
}

interface CheckUpdateWithMirrorResponse {
  update: RawUpdateMetadata | null
  report: UpdaterMirrorsReport
  activeChannel?: 'gitee' | 'github'
}

export function isVersionNewer(newVer: string, baseVer: string): boolean {
  if (!newVer || !baseVer) return false
  const p1 = newVer.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  const p2 = baseVer.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  const maxLen = Math.max(p1.length, p2.length)
  for (let i = 0; i < maxLen; i++) {
    const num1 = p1[i] ?? 0
    const num2 = p2[i] ?? 0
    if (num1 > num2) return true
    if (num1 < num2) return false
  }
  return false
}

export interface UpdateInfo {
  version: string
  currentVersion: string
  date?: string
  body?: string
  downloadUrl?: string
}

export interface UpdaterState {
  isChecking: boolean
  updateAvailable: boolean
  updateInfo: UpdateInfo | null
  isDownloading: boolean
  downloadProgress: {
    downloaded: number
    total: number
    percentage: number
  }
  isReadyToRelaunch: boolean
  errorMessage: string | null
  isDialogOpen: boolean
  autoCheckOnStartup: boolean
  skippedVersion: string | null
  lastCheckedTime: number | null
  preferredMirror: PreferredMirror
  mirrorReport: UpdaterMirrorsReport | null
  activeChannel: 'gitee' | 'github' | null
  isProbing: boolean

  // 方法
  openDialog: () => void
  closeDialog: () => void
  checkForUpdates: (silent?: boolean) => Promise<boolean>
  downloadAndInstall: () => Promise<void>
  relaunchApp: () => Promise<void>
  setAutoCheckOnStartup: (enabled: boolean) => void
  skipVersion: (version: string) => void
  resetSkippedVersion: () => void
  setPreferredMirror: (mirror: PreferredMirror) => void
  probeMirrors: () => Promise<UpdaterMirrorsReport | null>
}

let activeUpdate: Update | null = null

export const useUpdaterStore = create<UpdaterState>((set, get) => {
  // 从 localStorage 恢复是否自动检查更新配置（默认 true）及已跳过版本、优选镜像
  let initialAutoCheck = true
  let initialSkippedVersion: string | null = null
  let initialPreferredMirror: PreferredMirror = 'auto'
  try {
    const savedAutoCheck = localStorage.getItem(AUTO_CHECK_STORAGE_KEY)
    if (savedAutoCheck !== null) {
      initialAutoCheck = savedAutoCheck === 'true'
    }
    initialSkippedVersion = localStorage.getItem(SKIPPED_VERSION_STORAGE_KEY)
    const savedMirror = localStorage.getItem(PREFERRED_MIRROR_STORAGE_KEY)
    if (savedMirror === 'gitee' || savedMirror === 'github' || savedMirror === 'auto') {
      initialPreferredMirror = savedMirror
    }
  } catch {
    /* ignore localStorage errors */
  }

  return {
    isChecking: false,
    updateAvailable: false,
    updateInfo: null,
    isDownloading: false,
    downloadProgress: {
      downloaded: 0,
      total: 0,
      percentage: 0,
    },
    isReadyToRelaunch: false,
    errorMessage: null,
    isDialogOpen: false,
    autoCheckOnStartup: initialAutoCheck,
    skippedVersion: initialSkippedVersion,
    lastCheckedTime: null,
    preferredMirror: initialPreferredMirror,
    mirrorReport: null,
    activeChannel: null,
    isProbing: false,

    openDialog: () => set({ isDialogOpen: true }),
    closeDialog: () => set({ isDialogOpen: false }),

    setAutoCheckOnStartup: (enabled: boolean) => {
      try {
        localStorage.setItem(AUTO_CHECK_STORAGE_KEY, String(enabled))
      } catch {
        /* ignore */
      }
      set({ autoCheckOnStartup: enabled })
    },

    skipVersion: (version: string) => {
      try {
        localStorage.setItem(SKIPPED_VERSION_STORAGE_KEY, version)
      } catch {
        /* ignore */
      }
      set({ skippedVersion: version, isDialogOpen: false })
    },

    resetSkippedVersion: () => {
      try {
        localStorage.removeItem(SKIPPED_VERSION_STORAGE_KEY)
      } catch {
        /* ignore */
      }
      set({ skippedVersion: null })
    },

    setPreferredMirror: (mirror: PreferredMirror) => {
      try {
        localStorage.setItem(PREFERRED_MIRROR_STORAGE_KEY, mirror)
      } catch {
        /* ignore */
      }
      set({ preferredMirror: mirror })
    },

    probeMirrors: async () => {
      if (!isTauri) return null
      set({ isProbing: true })
      try {
        const { invoke } = await import('@tauri-apps/api/core')
        const report = await invoke<UpdaterMirrorsReport>('probe_updater_mirrors')
        set({ mirrorReport: report, isProbing: false })
        return report
      } catch (e) {
        console.warn('[Updater] Probe failed:', e)
        set({ isProbing: false })
        return null
      }
    },

    checkForUpdates: async (silent = false) => {
      if (!isTauri) {
        if (!silent) {
          set({
            errorMessage: translate('upd_err_desktop_only'),
            isChecking: false,
            isDialogOpen: true,
          })
        }
        return false
      }

      set({ isChecking: true, errorMessage: null, isReadyToRelaunch: false })

      try {
        let update: Update | null = null
        let report: UpdaterMirrorsReport | null = null
        let activeChannel: 'gitee' | 'github' | null = null
        let downloadUrl: string | undefined

        // 1. 优先调用后端智能测速探测与端点重排命令 check_update_with_mirror
        try {
          const { invoke } = await import('@tauri-apps/api/core')
          const { Update: TauriUpdate } = await import('@tauri-apps/plugin-updater')
          const res = await invoke<CheckUpdateWithMirrorResponse>('check_update_with_mirror', {
            preferredChannel: get().preferredMirror,
          })
          report = res.report
          activeChannel = res.activeChannel ?? res.report.preferred
          if (res.update) {
            downloadUrl = res.update.downloadUrl
            update = new TauriUpdate(res.update)
          }
        } catch (mirrorErr) {
          // 即使更新清单拉取失败，也先刷新一次双源延迟探测，方便用户在弹窗中看到 GitHub/Gitee 延迟并手动切换
          await get().probeMirrors()
          if (get().preferredMirror !== 'auto') {
            throw mirrorErr
          }
          console.warn('[Updater] check_update_with_mirror failed, fallback to standard check:', mirrorErr)
          const { check } = await import('@tauri-apps/plugin-updater')
          update = await check({ timeout: 8000 })
        }

        if (report) {
          set({ mirrorReport: report, activeChannel })
        } else if (activeChannel) {
          set({ activeChannel })
        }

        if (update) {
          activeUpdate = update
          const currentSkipped = get().skippedVersion
          // 判定逻辑:
          // 1. 若当前发现的版本严格高于已跳过的版本，则说明有更新的版本发布了，自动清空旧的跳过标记并展示
          // 2. 若当前版本 <= 已跳过版本，在后台静默检测 (silent = true) 时不弹窗；在用户主动手动点击 (silent = false) 时依然弹窗
          const hasNewerThanSkipped = !currentSkipped || isVersionNewer(update.version, currentSkipped)
          const shouldOpen = !silent || hasNewerThanSkipped

          if (currentSkipped && hasNewerThanSkipped) {
            get().resetSkippedVersion()
          }

          set({
            isChecking: false,
            updateAvailable: true,
            updateInfo: {
              version: update.version,
              currentVersion: update.currentVersion,
              date: update.date,
              body: update.body,
              downloadUrl,
            },
            isDialogOpen: shouldOpen,
            lastCheckedTime: Date.now(),
          })
          return true
        } else {
          // 清空旧的更新对象
          if (activeUpdate) {
            try {
              await activeUpdate.close()
            } catch {
              /* ignore */
            }
            activeUpdate = null
          }

          set({
            isChecking: false,
            updateAvailable: false,
            updateInfo: null,
            lastCheckedTime: Date.now(),
          })
          // 已是最新版本时不弹窗打扰用户，调用方将在当前页面内联提示“已是最新版本”
          return false
        }
      } catch (err: unknown) {
        const rawMsg = err instanceof Error ? err.message : String(err)
        console.warn('[Updater] Check failed:', rawMsg)

        let friendlyMsg = rawMsg
        if (rawMsg.includes('None of the fallback platforms')) {
          friendlyMsg = translate('upd_err_no_platform')
        } else if (
          rawMsg.includes('error sending request') ||
          rawMsg.includes('connection') ||
          rawMsg.includes('handshake') ||
          rawMsg.includes('timed out') ||
          rawMsg.includes('dns')
        ) {
          friendlyMsg = translate('upd_err_network', { error: rawMsg })
        } else if (
          rawMsg.includes('signature') ||
          rawMsg.includes('minisign') ||
          rawMsg.includes('verify')
        ) {
          friendlyMsg = translate('upd_err_signature')
        }

        set({
          isChecking: false,
          errorMessage: friendlyMsg,
          lastCheckedTime: Date.now(),
        })
        if (!silent) {
          set({ isDialogOpen: true })
        }
        return false
      }
    },

    downloadAndInstall: async () => {
      if (!activeUpdate) {
        set({ errorMessage: translate('upd_err_no_package') })
        return
      }
      if (get().isDownloading) {
        return
      }

      set({
        isDownloading: true,
        errorMessage: null,
        downloadProgress: { downloaded: 0, total: 0, percentage: 0 },
      })

      try {
        let totalBytes = 0
        let downloadedBytes = 0

        await activeUpdate.downloadAndInstall((event: DownloadEvent) => {
          if (event.event === 'Started') {
            totalBytes = event.data.contentLength ?? 0
            set({
              downloadProgress: {
                downloaded: 0,
                total: totalBytes,
                percentage: 0,
              },
            })
          } else if (event.event === 'Progress') {
            downloadedBytes += event.data.chunkLength
            const percentage =
              totalBytes > 0
                ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
                : 0
            set({
              downloadProgress: {
                downloaded: downloadedBytes,
                total: totalBytes,
                percentage,
              },
            })
          } else if (event.event === 'Finished') {
            set({
              downloadProgress: {
                downloaded: totalBytes || downloadedBytes,
                total: totalBytes || downloadedBytes,
                percentage: 100,
              },
            })
          }
        })

        // 在部分平台（如 macOS/Linux），需用户确认后手动调用 relaunchApp
        // 在 Windows 上，downloadAndInstall 通常已自动拉起静默安装包
        set({
          isDownloading: false,
          isReadyToRelaunch: true,
        })
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error('[Updater] Download & install failed:', msg)
        set({
          isDownloading: false,
          errorMessage: translate('upd_err_download_failed', { error: msg }),
        })
      }
    },

    relaunchApp: async () => {
      try {
        const { relaunch } = await import('@tauri-apps/plugin-process')
        await relaunch()
      } catch (err: unknown) {
        console.error('[Updater] Relaunch failed:', err)
      }
    },
  }
})
