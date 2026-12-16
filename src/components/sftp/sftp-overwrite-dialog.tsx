import { AlertTriangle } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"

export interface SftpOverwriteDialogProps {
  /** 仅需 title/description 用于展示；确认/取消由 onConfirm/onCancel 回调负责 */
  pendingOverwrite: { title?: string; description?: string } | null
  onConfirm: () => void
  onCancel: () => void
  t: (key: string) => string
}

export function SftpOverwriteDialog({
  pendingOverwrite,
  onConfirm,
  onCancel,
  t,
}: SftpOverwriteDialogProps) {
  return (
    <Dialog
      open={!!pendingOverwrite}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <DialogContent
        className="max-w-[420px] gap-4 overflow-hidden"
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        <div className="flex min-w-0 max-w-full items-start gap-3.5 pr-4">
          <div className="shrink-0 flex h-10 w-10 items-center justify-center rounded-xl border border-warning/20 bg-warning/10 text-warning">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="flex-1 min-w-0 pt-0.5">
            <DialogHeader className="p-0 text-left sm:text-left space-y-1">
              <DialogTitle className="text-base font-semibold text-foreground tracking-tight">
                {pendingOverwrite?.title ?? t("sftp_rename_overwrite_title")}
              </DialogTitle>
              <DialogDescription className="max-h-[40vh] overflow-y-auto overflow-x-hidden text-sm text-muted-foreground leading-relaxed break-words [overflow-wrap:anywhere]">
                {pendingOverwrite?.description ?? ""}
              </DialogDescription>
            </DialogHeader>
          </div>
        </div>

        <DialogFooter className="flex min-w-0 max-w-full flex-wrap justify-end gap-2 pt-2 sm:justify-end">
          <Button
            variant="outline"
            size="sm"
            className="h-8 rounded-lg text-xs"
            onClick={onCancel}
          >
            {t("sftp_cancel")}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="h-8 px-4 rounded-lg text-xs font-medium shadow-xs"
            onClick={onConfirm}
          >
            {t("sftp_overwrite")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
