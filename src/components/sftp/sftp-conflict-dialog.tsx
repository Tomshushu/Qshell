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
import type { ConflictAction } from "./sftp-types"

export interface SftpConflictDialogProps {
  /** 仅需 name/location 用于展示；解析动作由 onResolve 回调负责 */
  pendingConflict: { name: string; location: string } | null
  conflictApplyToAll: boolean
  onApplyToAllChange: (apply: boolean) => void
  onResolve: (action: ConflictAction) => void
  t: (key: string) => string
}

export function SftpConflictDialog({
  pendingConflict,
  conflictApplyToAll,
  onApplyToAllChange,
  onResolve,
  t,
}: SftpConflictDialogProps) {
  return (
    <Dialog
      open={!!pendingConflict}
      onOpenChange={(open) => {
        if (!open) onResolve("skip")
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
                {t("sftp_conflict_title")}
              </DialogTitle>
              <DialogDescription className="max-h-[40vh] overflow-y-auto overflow-x-hidden text-sm text-muted-foreground leading-relaxed break-words [overflow-wrap:anywhere]">
                {pendingConflict
                  ? t("sftp_conflict_desc")
                      .replace("{name}", pendingConflict.name)
                      .replace("{location}", pendingConflict.location)
                  : ""}
              </DialogDescription>
            </DialogHeader>
          </div>
        </div>

        <label
          htmlFor="conflict-apply-all"
          className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer select-none w-fit"
        >
          <input
            type="checkbox"
            id="conflict-apply-all"
            checked={conflictApplyToAll}
            onChange={(e) => onApplyToAllChange(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-border accent-primary cursor-pointer"
          />
          {t("sftp_conflict_apply_all")}
        </label>

        <DialogFooter className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2 pt-2 sm:justify-end">
          <Button
            variant="outline"
            size="sm"
            className="h-8 rounded-lg text-xs"
            onClick={() => onResolve("stop")}
          >
            {t("sftp_conflict_stop")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 rounded-lg text-xs text-foreground hover:bg-muted"
            onClick={() => onResolve("skip")}
          >
            {t("sftp_conflict_skip")}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="h-8 rounded-lg text-xs"
            onClick={() => onResolve("replace")}
          >
            {t("sftp_conflict_replace")}
          </Button>
          <Button
            size="sm"
            className="h-8 px-4 rounded-lg text-xs font-medium shadow-xs"
            onClick={() => onResolve("duplicate")}
          >
            {t("sftp_conflict_duplicate")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
