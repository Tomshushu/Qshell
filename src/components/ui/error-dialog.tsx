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
  onClose: () => void
}

export function ErrorDialog({
  open,
  title,
  message,
  onClose,
}: ErrorDialogProps) {
  const { t } = useTranslation()
  // 只向用户展示一句友好概括，底层技术信息不再暴露
  const { message: friendlyMessage } = friendlyError(message)
  // 错误对话框弹出时播放 Error 音，关闭时不响（避免干扰）
  useEffect(() => {
    if (open) playSound(SoundType.Error)
  }, [open])
  return (
    <Dialog open={open} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="max-w-[420px] gap-4 overflow-hidden">
        <div className="flex items-start gap-3.5 pr-4">
          <div className="shrink-0 flex items-center justify-center h-10 w-10 rounded-xl border border-destructive/20 bg-destructive/10 text-destructive">
            <XCircle className="h-5 w-5" />
          </div>
          <div className="flex-1 min-w-0 pt-0.5">
            <DialogHeader className="p-0 text-left sm:text-left space-y-1">
              <DialogTitle className="text-base font-semibold text-foreground tracking-tight">
                {title ?? t('ed_default_title')}
              </DialogTitle>
            </DialogHeader>
            <DialogDescription className="mt-2 max-h-[40vh] overflow-y-auto rounded-lg border border-destructive/15 bg-destructive/5 px-3 py-2.5 text-xs leading-relaxed text-foreground/80 break-words whitespace-pre-wrap">
              {friendlyMessage}
            </DialogDescription>
          </div>
        </div>

        <DialogFooter className="flex justify-end pt-2 sm:justify-end">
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
