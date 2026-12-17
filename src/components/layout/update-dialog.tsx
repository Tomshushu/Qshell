import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { QshellLoader } from '@/components/ui/qshell-loader'
import { MarkdownViewer } from '@/components/ui/markdown-viewer'
import { useUpdaterStore } from '@/store/updater-store'
import { isTauri } from '@/services/api'

const openExternalUrl = async (url: string) => {
  try {
    if (isTauri) {
      const { open } = await import('@tauri-apps/plugin-shell')
      await open(url)
    } else {
      window.open(url, '_blank')
    }
  } catch {
    window.open(url, '_blank')
  }
}
import {
  Sparkles,
  Download,
  RotateCw,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  ArrowRight,
} from 'lucide-react'
import { useTranslation } from '@/i18n'

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  const decimals = i >= 2 ? 2 : 1
  return `${(bytes / Math.pow(k, i)).toFixed(decimals)} ${sizes[i]}`
}

export function UpdateDialog() {
  const { t } = useTranslation()
  const {
    isDialogOpen,
    closeDialog,
    isChecking,
    updateAvailable,
    updateInfo,
    isDownloading,
    downloadProgress,
    isReadyToRelaunch,
    errorMessage,
    checkForUpdates,
    downloadAndInstall,
    relaunchApp,
    skipVersion,
  } = useUpdaterStore()

  return (
    <Dialog open={isDialogOpen} onOpenChange={(open) => !open && closeDialog()}>
      <DialogContent className="max-w-[440px] max-h-[min(90vh,660px)] flex flex-col p-0 overflow-hidden bg-card/98 backdrop-blur-2xl border border-border/70 rounded-2xl shadow-2xl">
        <div className="p-5 space-y-4 overflow-y-auto max-h-[min(90vh,660px)] [scrollbar-gutter:stable] min-w-0">
          {/* 弹窗头部 */}
          <DialogHeader className="text-left space-y-1">
            <div className="flex items-center gap-2.5 pr-6">
              <div className="h-8 w-8 rounded-lg bg-primary/10 border border-primary/20 text-primary flex items-center justify-center shrink-0">
                {isReadyToRelaunch ? (
                  <CheckCircle2 className="h-4.5 w-4.5 text-emerald-500" />
                ) : errorMessage ? (
                  <AlertCircle className="h-4.5 w-4.5 text-destructive" />
                ) : updateAvailable ? (
                  <Sparkles className="h-4.5 w-4.5 text-primary" />
                ) : (
                  <RotateCw className={`h-4.5 w-4.5 ${isChecking ? 'animate-spin' : ''}`} />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <DialogTitle className="text-sm font-bold text-foreground truncate">
                    {isReadyToRelaunch
                      ? t('ota_ready_relaunch_title')
                      : errorMessage
                        ? (updateAvailable ? t('ota_download_error_title') : t('ota_check_error_title'))
                        : updateAvailable
                          ? t('ota_found_new_version', { version: updateInfo?.version ?? '' })
                          : isChecking
                            ? t('ota_checking_title')
                            : t('ota_latest_title')}
                  </DialogTitle>
                  {updateAvailable && !errorMessage && !isChecking && (
                    <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400 font-medium shrink-0">
                      <ShieldCheck className="h-3 w-3" />
                      <span>{t('ota_signed_badge')}</span>
                    </span>
                  )}
                </div>
                <DialogDescription className="text-xs text-muted-foreground flex items-center gap-1.5">
                  {updateAvailable && !errorMessage && !isChecking && updateInfo ? (
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                      <span>v{updateInfo.currentVersion}</span>
                      <ArrowRight className="h-3 w-3 text-muted-foreground/70" />
                      <span className="font-semibold text-primary">v{updateInfo.version}</span>
                    </span>
                  ) : isReadyToRelaunch ? (
                    t('ota_ready_desc')
                  ) : errorMessage ? (
                    updateAvailable ? t('ota_download_failed_desc') : t('ota_check_failed_desc')
                  ) : isChecking ? (
                    t('ota_connecting_desc')
                  ) : (
                    t('ota_latest_desc')
                  )}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          {/* 状态 1: 正在检查 */}
          {isChecking && (
            <div className="py-7 text-center">
              <QshellLoader size="md" text={t('ota_checking_signatures')} />
            </div>
          )}

          {/* 状态 2: 遇到错误 */}
          {!isChecking && errorMessage && (
            <div className="space-y-3">
              <div className="p-3 rounded-xl border border-destructive/20 bg-destructive/10 text-xs space-y-1.5">
                <p className="font-semibold text-destructive">
                  {updateAvailable ? t('ota_download_error_title') : t('ota_check_failed')}
                </p>
                <div className="max-h-32 overflow-y-auto rounded-lg bg-background/60 p-2 border border-destructive/15">
                  <p className="text-muted-foreground text-[11px] leading-relaxed font-mono break-all [overflow-wrap:anywhere] whitespace-pre-wrap select-text">
                    {errorMessage}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button variant="outline" size="sm" className="text-xs h-8" onClick={closeDialog}>
                  {t('common_close')}
                </Button>
                <Button
                  size="sm"
                  className="text-xs h-8 gap-1.5"
                  onClick={() => {
                    if (updateAvailable) {
                      void downloadAndInstall()
                    } else {
                      void checkForUpdates(false)
                    }
                  }}
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  {t('common_retry')}
                </Button>
              </div>
            </div>
          )}

          {/* 状态 3: 已是最新版本 */}
          {!isChecking && !errorMessage && !updateAvailable && (
            <div className="space-y-3.5">
              <div className="p-3.5 rounded-xl border border-emerald-500/20 bg-emerald-500/8 flex items-center gap-3">
                <CheckCircle2 className="h-6 w-6 text-emerald-500 shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-foreground">{t('ota_up_to_date_title')}</p>
                  <p className="text-[11px] text-muted-foreground">{t('ota_up_to_date_desc')}</p>
                </div>
              </div>

              <div className="flex justify-end">
                <Button size="sm" className="text-xs h-8 px-4" onClick={closeDialog}>
                  {t('ota_got_it')}
                </Button>
              </div>
            </div>
          )}

          {/* 状态 4: 发现新版本 */}
          {!isChecking && !errorMessage && updateAvailable && updateInfo && (
            <div className="space-y-3.5">
              {/* 更新日志详情 */}
              <div
                className="max-h-60 overflow-y-auto p-3 rounded-xl border border-border/60 bg-muted/20"
                onClick={(e) => {
                  const anchor = (e.target as HTMLElement | null)?.closest('a')
                  if (!anchor) return
                  const href = anchor.getAttribute('href')
                  if (!href) return
                  e.preventDefault()
                  if (/^https?:\/\//i.test(href)) {
                    void openExternalUrl(href)
                  }
                }}
              >
                <MarkdownViewer
                  content={updateInfo.body?.trim() || t('ota_default_changelog')}
                  className="markdown-preview-compact p-0 max-w-none text-xs text-foreground/90 leading-relaxed font-sans"
                />
              </div>

              {/* 下载中进度 */}
              {isDownloading && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground font-medium flex items-center gap-1.5">
                      <Download className="h-3.5 w-3.5 text-primary animate-bounce" />
                      {t('ota_downloading')}
                    </span>
                    <span className="font-mono font-semibold text-foreground">
                      {downloadProgress.percentage}%
                    </span>
                  </div>
                  <Progress value={downloadProgress.percentage} className="h-1.5 rounded-full" />
                  <div className="flex justify-between text-[10px] text-muted-foreground font-mono">
                    <span>{formatBytes(downloadProgress.downloaded)}</span>
                    <span>{formatBytes(downloadProgress.total)}</span>
                  </div>
                </div>
              )}

              {/* 更新已就绪提示 */}
              {isReadyToRelaunch && (
                <div className="p-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/10 text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-2 font-medium">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>{t('ota_ready_notice')}</span>
                </div>
              )}

              {/* 操作按钮区 */}
              <div className="flex items-center justify-between gap-2 pt-1">
                {!isReadyToRelaunch ? (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-xs h-8 text-muted-foreground hover:text-destructive px-2 font-normal"
                      disabled={isDownloading}
                      onClick={() => {
                        if (updateInfo?.version) {
                          skipVersion(updateInfo.version)
                        } else {
                          closeDialog()
                        }
                      }}
                    >
                      {t('ota_skip_version')}
                    </Button>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-xs h-8 text-muted-foreground hover:text-foreground"
                        disabled={isDownloading}
                        onClick={closeDialog}
                      >
                        {t('ota_remind_later')}
                      </Button>
                      <Button
                        size="sm"
                        className="text-xs h-8 px-4 font-semibold gap-1.5 shadow-sm bg-primary text-primary-foreground hover:bg-primary/95"
                        disabled={isDownloading}
                        onClick={() => void downloadAndInstall()}
                      >
                        {isDownloading ? (
                          <>
                            <RotateCw className="h-3.5 w-3.5 animate-spin" />
                            {t('ota_downloading_pct', { percentage: downloadProgress.percentage })}
                          </>
                        ) : (
                          <>
                            <Download className="h-3.5 w-3.5" />
                            {t('ota_update_now')}
                          </>
                        )}
                      </Button>
                    </div>
                  </>
                ) : (
                  <Button
                    size="sm"
                    className="w-full text-xs h-9 font-semibold gap-1.5 shadow-sm bg-emerald-500 hover:bg-emerald-600 text-white"
                    onClick={() => void relaunchApp()}
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                    {t('ota_restart_now')}
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
