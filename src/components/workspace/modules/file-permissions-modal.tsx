import { useState, useMemo, useCallback } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { sshService } from '@/services/ssh-service'
import { useTranslation } from '@/i18n'
import { friendlyError } from '@/lib/error-messages'
import { Settings2, Save, Loader2 } from 'lucide-react'

interface FilePermissionsModalProps {
  open: boolean
  onClose: () => void
  serverId: string
  filePath: string
  currentPermissions: string
  isDirectory?: boolean
}

interface PermissionSet {
  read: boolean
  write: boolean
  execute: boolean
}

function parsePermissionsString(permStr: string): { type: string; owner: PermissionSet; group: PermissionSet; other: PermissionSet } {
  const clean = permStr.replace(/^\s+|\s+$/g, '')
  let typeChar = '-'
  let permPart = clean

  if (clean.length === 10) {
    typeChar = clean[0]
    permPart = clean.slice(1)
  } else if (clean.length === 9) {
    permPart = clean
  }

  const parse = (r: boolean, w: boolean, x: boolean): PermissionSet => ({ read: r, write: w, execute: x })

  return {
    type: typeChar,
    owner: parse(permPart[0] === 'r', permPart[1] === 'w', permPart[2] === 'x'),
    group: parse(permPart[3] === 'r', permPart[4] === 'w', permPart[5] === 'x'),
    other: parse(permPart[6] === 'r', permPart[7] === 'w', permPart[8] === 'x'),
  }
}

function permissionsToOctal(owner: PermissionSet, group: PermissionSet, other: PermissionSet): string {
  const toDigit = (p: PermissionSet) =>
    (p.read ? 4 : 0) + (p.write ? 2 : 0) + (p.execute ? 1 : 0)
  return `${toDigit(owner)}${toDigit(group)}${toDigit(other)}`
}

function permissionsToString(type: string, owner: PermissionSet, group: PermissionSet, other: PermissionSet): string {
  const toStr = (p: PermissionSet) =>
    `${p.read ? 'r' : '-'}${p.write ? 'w' : '-'}${p.execute ? 'x' : '-'}`
  return `${type}${toStr(owner)}${toStr(group)}${toStr(other)}`
}

export function FilePermissionsModal({
  open,
  onClose,
  serverId,
  filePath,
  currentPermissions,
  isDirectory = false,
}: FilePermissionsModalProps) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [recursive, setRecursive] = useState(false)
  const { t } = useTranslation()

  const parsed = useMemo(() => parsePermissionsString(currentPermissions), [currentPermissions])
  const [owner, setOwner] = useState<PermissionSet>(parsed.owner)
  const [group, setGroup] = useState<PermissionSet>(parsed.group)
  const [other, setOther] = useState<PermissionSet>(parsed.other)
  const [fileType, setFileType] = useState(parsed.type)

  // Sync state when modal reopens or target file/permissions props change
  // 采用渲染期「props 变化时调整 state」模式，避免在 effect 内同步 setState
  const [prevOpen, setPrevOpen] = useState(open)
  const [prevFilePath, setPrevFilePath] = useState(filePath)
  const [prevPermissions, setPrevPermissions] = useState(currentPermissions)
  if (open !== prevOpen || filePath !== prevFilePath || currentPermissions !== prevPermissions) {
    setPrevOpen(open)
    setPrevFilePath(filePath)
    setPrevPermissions(currentPermissions)
    if (open) {
      setOwner(parsed.owner)
      setGroup(parsed.group)
      setOther(parsed.other)
      setFileType(parsed.type)
      setRecursive(false)
      setError(null)
      setSaving(false)
    }
  }

  const octalMode = permissionsToOctal(owner, group, other)
  const permString = permissionsToString(fileType, owner, group, other)

  const handleSave = useCallback(async () => {
    setSaving(true)
    setError(null)
    try {
      const result = await sshService.setPermissions(serverId, filePath, octalMode, isDirectory && recursive)
      if (result.exitCode !== 0 && result.stderr) {
        setError(result.stderr)
      } else {
        onClose()
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('fperm_err_failed')
      setError(message)
    } finally {
      setSaving(false)
    }
  }, [serverId, filePath, octalMode, onClose, isDirectory, recursive, t])

  const renderCheckbox = (
    label: string,
    checked: boolean,
    onChange: (checked: boolean) => void,
  ) => (
    <label className="flex items-center justify-center cursor-pointer">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-border accent-primary"
      />
      <span className="sr-only">{label}</span>
    </label>
  )

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onClose() }}>
      <DialogContent className="max-w-[420px] gap-4 overflow-y-auto">
        <div className="flex items-start gap-3.5 pr-4">
          <div className="shrink-0 flex h-10 w-10 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
            <Settings2 className="h-5 w-5" />
          </div>
          <div className="flex-1 min-w-0 pt-0.5">
            <DialogHeader className="p-0 text-left sm:text-left space-y-1">
              <DialogTitle className="text-base font-semibold text-foreground tracking-tight">
                {t('fperm_title')}
              </DialogTitle>
              <div>
                <p className="text-xs text-muted-foreground">{t('fperm_path')}</p>
                <DialogDescription className="mt-0.5 font-mono text-xs text-foreground/80 break-all">
                  {filePath}
                </DialogDescription>
              </div>
            </DialogHeader>
          </div>
        </div>

        <div className="flex items-center gap-4 rounded-lg border border-border/50 bg-muted/30 px-3 py-2.5">
          <div>
            <p className="text-xs text-muted-foreground">{t('fperm_perm_string')}</p>
            <p className="text-lg font-mono font-bold">{permString}</p>
          </div>
          <div className="border-l border-border pl-4">
            <p className="text-xs text-muted-foreground">{t('fperm_octal')}</p>
            <p className="text-lg font-mono font-bold">{octalMode}</p>
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-border/60">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/50">
                <th className="px-4 py-2 text-left font-medium w-20"></th>
                <th className="px-4 py-2 text-center font-medium">{t('fperm_read')} (r)</th>
                <th className="px-4 py-2 text-center font-medium">{t('fperm_write')} (w)</th>
                <th className="px-4 py-2 text-center font-medium">{t('fperm_exec')} (x)</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t">
                <td className="px-4 py-3 font-medium">{t('fperm_owner')}</td>
                <td className="px-4 py-3 text-center">
                  {renderCheckbox(`${t('fperm_owner')}${t('fperm_read')}`, owner.read, (v) => setOwner({ ...owner, read: v }))}
                </td>
                <td className="px-4 py-3 text-center">
                  {renderCheckbox(`${t('fperm_owner')}${t('fperm_write')}`, owner.write, (v) => setOwner({ ...owner, write: v }))}
                </td>
                <td className="px-4 py-3 text-center">
                  {renderCheckbox(`${t('fperm_owner')}${t('fperm_exec')}`, owner.execute, (v) => setOwner({ ...owner, execute: v }))}
                </td>
              </tr>
              <tr className="border-t">
                <td className="px-4 py-3 font-medium">{t('fperm_group')}</td>
                <td className="px-4 py-3 text-center">
                  {renderCheckbox(`${t('fperm_group')}${t('fperm_read')}`, group.read, (v) => setGroup({ ...group, read: v }))}
                </td>
                <td className="px-4 py-3 text-center">
                  {renderCheckbox(`${t('fperm_group')}${t('fperm_write')}`, group.write, (v) => setGroup({ ...group, write: v }))}
                </td>
                <td className="px-4 py-3 text-center">
                  {renderCheckbox(`${t('fperm_group')}${t('fperm_exec')}`, group.execute, (v) => setGroup({ ...group, execute: v }))}
                </td>
              </tr>
              <tr className="border-t">
                <td className="px-4 py-3 font-medium">{t('fperm_other')}</td>
                <td className="px-4 py-3 text-center">
                  {renderCheckbox(`${t('fperm_other')}${t('fperm_read')}`, other.read, (v) => setOther({ ...other, read: v }))}
                </td>
                <td className="px-4 py-3 text-center">
                  {renderCheckbox(`${t('fperm_other')}${t('fperm_write')}`, other.write, (v) => setOther({ ...other, write: v }))}
                </td>
                <td className="px-4 py-3 text-center">
                  {renderCheckbox(`${t('fperm_other')}${t('fperm_exec')}`, other.execute, (v) => setOther({ ...other, execute: v }))}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {isDirectory && (
          <label className="flex items-center gap-2 cursor-pointer rounded-lg p-2 hover:bg-accent/50">
            <input
              type="checkbox"
              checked={recursive}
              onChange={(e) => setRecursive(e.target.checked)}
              className="h-4 w-4 rounded border-border accent-primary"
            />
            <span className="text-sm">
              {t('fperm_recursive')}
              <span className="text-muted-foreground ml-1 font-mono">(chmod -R)</span>
            </span>
          </label>
        )}

        {error && (
          <div className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
            {friendlyError(error).message}
          </div>
        )}

        <DialogFooter className="flex justify-end gap-2 pt-2 sm:justify-end">
          <Button
            variant="outline"
            size="sm"
            className="h-8 rounded-lg text-xs"
            onClick={onClose}
          >
            {t('common_cancel')}
          </Button>
          <Button
            size="sm"
            className="h-8 rounded-lg text-xs"
            onClick={handleSave}
            disabled={saving}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
            {t('fperm_save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
