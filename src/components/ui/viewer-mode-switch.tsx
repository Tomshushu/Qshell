import { Binary, Eye } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/i18n'
import {
  BINARY_EXT_SET,
  isLogFileName,
  isUniversalPreviewSupported,
  TEXT_EXT_SET,
} from '@/components/workspace/modules/local-file-picker-utils'

export type UniversalViewerMode = 'preview' | 'hex'

export function resolveUniversalViewerMode(options: {
  fileName: string
  data?: Uint8Array | ArrayBuffer | Blob | string | null
  initialMode?: 'auto' | 'preview' | 'hex'
  hasChunkedSource?: boolean
}): UniversalViewerMode {
  const { fileName, data, initialMode = 'auto', hasChunkedSource = false } = options
  if (hasChunkedSource || initialMode === 'hex') return 'hex'
  if (initialMode === 'preview') return 'preview'
  const ext = fileName.split('.').pop()?.toLowerCase() || ''
  const isText = isLogFileName(fileName) || TEXT_EXT_SET.has(ext)
  const isBinaryInput = data instanceof Uint8Array || data instanceof ArrayBuffer
  if (!isText && !isUniversalPreviewSupported(fileName) && (isBinaryInput || BINARY_EXT_SET.has(ext))) {
    return 'hex'
  }
  return 'preview'
}

export function ViewerModeSwitch({
  mode,
  onChange,
  className,
}: {
  mode: UniversalViewerMode
  onChange: (mode: UniversalViewerMode) => void
  className?: string
}) {
  const { t } = useTranslation()

  return (
    <div
      className={cn(
        'inline-flex h-7 items-center rounded-md border border-border/60 bg-background p-0.5 shrink-0',
        className,
      )}
      role="group"
      aria-label={t('viewer_preview_mode_switch')}
    >
      <button
        type="button"
        onClick={() => onChange('preview')}
        aria-pressed={mode === 'preview'}
        className={cn(
          'inline-flex h-full items-center gap-1 rounded px-2 text-xs font-medium transition-colors cursor-pointer',
          mode === 'preview'
            ? 'bg-primary text-primary-foreground shadow-2xs'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <Eye className="h-3 w-3" />
        <span>{t('viewer_preview')}</span>
      </button>
      <button
        type="button"
        onClick={() => onChange('hex')}
        aria-pressed={mode === 'hex'}
        className={cn(
          'inline-flex h-full items-center gap-1 rounded px-2 text-xs font-medium transition-colors cursor-pointer',
          mode === 'hex'
            ? 'bg-primary text-primary-foreground shadow-2xs'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <Binary className="h-3 w-3" />
        <span>Hex</span>
      </button>
    </div>
  )
}
