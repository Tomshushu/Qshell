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
import type { PendingExtractConflict } from "./sftp-types"

export interface SftpExtractConflictDialogProps {
  pendingExtractConflict: PendingExtractConflict | null
  onResolve: (action: "overwrite" | "keep" | "cancel") => void
  t: (key: string) => string
}

export function SftpExtractConflictDialog({
  pendingExtractConflict,
  onResolve,
  t,
}: SftpExtractConflictDialogProps) {
  return (
    <Dialog
      open={!!pendingExtractConflict}
      onOpenChange={(open) => {
        if (!open) onResolve("cancel")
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
                {t("sftp_extract_conflict_title")}
              </DialogTitle>
              <DialogDescription className="max-h-[40vh] overflow-y-auto overflow-x-hidden text-sm text-muted-foreground leading-relaxed break-words [overflow-wrap:anywhere]">
                {t("sftp_extract_conflict_description")}
              </DialogDescription>
            </DialogHeader>
          </div>
        </div>

        <div
          className="min-w-0 max-w-full truncate rounded-lg border border-border/50 bg-muted/25 px-3 py-2 font-mono text-xs text-muted-foreground"
          title={pendingExtractConflict?.destination}
        >
          {pendingExtractConflict?.destination}
        </div>

        <DialogFooter className="flex min-w-0 max-w-full flex-wrap justify-end gap-2 pt-2 sm:justify-end">
          <Button
            variant="outline"
            size="sm"
            className="h-8 rounded-lg text-xs"
            onClick={() => onResolve("cancel")}
          >
            {t("sftp_cancel")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="h-8 rounded-lg text-xs"
            onClick={() => onResolve("keep")}
          >
            {t("sftp_extract_keep")}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="h-8 rounded-lg text-xs font-medium shadow-xs"
            onClick={() => onResolve("overwrite")}
          >
            {t("sftp_overwrite")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
