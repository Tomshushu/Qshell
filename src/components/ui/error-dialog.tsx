import { useEffect } from 'react'
import { XCircle } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './dialog'
import { Button } from './button'
import { useTranslation } from '@/i18n'
import { playSound, SoundType } from '@/lib/sound'
import { friendlyError } from '@/lib/error-messages'

interface ErrorDialogProps {
  open: boolean
  title?: string
  message: string
  /** 是否已经过上层（如 formatSftpError）友好化处理；为 true 时跳过二次友好化以保留逐条路径明细 */
  preformatted?: boolean
  onClose: () => void
}

export function ErrorDialog({
  open,
  title,
  message,
  preformatted = false,
  onClose,
}: ErrorDialogProps) {
  const { t } = useTranslation()
  // 未预先格式化的原始技术错误只展示友好概括；已经 formatSftpError 处理的多行业务错误则保留明细
  const friendlyMessage = preformatted ? message : friendlyError(message).message
  // 错误对话框弹出时播放 Error 音，关闭时不响（避免干扰）
  useEffect(() => {
    if (open) playSound(SoundType.Error)
  }, [open])
  return (
    <Dialog open={open} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        className="max-w-[420px] gap-4 overflow-hidden"
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        <div className="flex min-w-0 max-w-full items-start gap-3.5 pr-4">
          <div className="shrink-0 flex items-center justify-center h-10 w-10 rounded-xl border border-destructive/20 bg-destructive/10 text-destructive">
            <XCircle className="h-5 w-5" />
          </div>
          <div className="flex-1 min-w-0 pt-0.5">
            <DialogHeader className="p-0 text-left sm:text-left space-y-1">
              <DialogTitle className="text-base font-semibold text-foreground tracking-tight">
                {title ?? t('ed_default_title')}
              </DialogTitle>
            </DialogHeader>
            <DialogDescription className="mt-2 max-h-[40vh] overflow-y-auto overflow-x-hidden rounded-lg border border-destructive/15 bg-destructive/5 px-3 py-2.5 text-xs leading-relaxed text-foreground/80 break-words [overflow-wrap:anywhere] whitespace-pre-wrap">
              {friendlyMessage}
            </DialogDescription>
          </div>
        </div>

        <DialogFooter className="flex min-w-0 max-w-full flex-wrap justify-end pt-2 sm:justify-end">
          <Button
            onClick={onClose}
            size="sm"
            className="h-8 px-4 rounded-lg text-xs font-medium shadow-xs"
          >
            {t('ed_ok')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
