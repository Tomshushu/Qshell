import '@testing-library/jest-dom/vitest'
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render as rtlRender, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { I18nProvider } from '@/i18n/i18n-provider'
import { ConfirmDialog } from '../confirm-dialog'
import { Input } from '../input'

vi.mock('@/lib/sound', () => ({
  playSound: vi.fn(),
  SoundType: {
    Warn: 'warn',
    Confirm: 'confirm',
  },
}))

const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: I18nProvider })

describe('ConfirmDialog', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    cleanup()
  })

  it('focuses child text Input instead of Cancel button and keeps focus after timer', () => {
    render(
      <ConfirmDialog
        open={true}
        variant="default"
        title="New Folder"
        description="Enter folder name"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      >
        <Input data-testid="folder-input" placeholder="folder name" autoFocus />
      </ConfirmDialog>,
    )

    const input = screen.getByTestId('folder-input')
    expect(document.activeElement).toBe(input)

    act(() => {
      vi.advanceTimersByTime(100)
    })

    expect(document.activeElement).toBe(input)
  })

  it('re-focuses child text Input at 60ms if another element stole focus after mount', () => {
    render(
      <ConfirmDialog
        open={true}
        variant="default"
        title="New File"
        description="Enter file name"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      >
        <Input data-testid="file-input" placeholder="file name" autoFocus />
      </ConfirmDialog>,
    )

    const input = screen.getByTestId('file-input')
    const cancelBtn = screen.getByRole('button', { name: /取消|Cancel/i })
    cancelBtn.focus()
    expect(document.activeElement).toBe(cancelBtn)

    act(() => {
      vi.advanceTimersByTime(70)
    })

    expect(document.activeElement).toBe(input)
  })

  it('submits on Enter inside single-line Input unless IME composing or pending', () => {
    const onConfirm = vi.fn()
    const { rerender } = render(
      <ConfirmDialog
        open={true}
        variant="default"
        title="New Folder"
        description="Enter folder name"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      >
        <Input data-testid="folder-input" autoFocus />
      </ConfirmDialog>,
    )

    const input = screen.getByTestId('folder-input')

    // Ignore IME composition Enter
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(onConfirm).not.toHaveBeenCalled()

    // Normal Enter submits
    fireEvent.keyDown(input, { key: 'Enter', isComposing: false })
    expect(onConfirm).toHaveBeenCalledTimes(1)

    // Pending state blocks Enter submission
    rerender(
      <ConfirmDialog
        open={true}
        variant="default"
        title="New Folder"
        description="Enter folder name"
        pending={true}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      >
        <Input data-testid="folder-input" autoFocus />
      </ConfirmDialog>,
    )

    fireEvent.keyDown(screen.getByTestId('folder-input'), { key: 'Enter', isComposing: false })
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('does not steal focus on ArrowLeft/ArrowRight when editing inside Input', () => {
    render(
      <ConfirmDialog
        open={true}
        variant="default"
        title="Rename"
        description="Edit name"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      >
        <Input data-testid="rename-input" defaultValue="hello" autoFocus />
      </ConfirmDialog>,
    )

    const input = screen.getByTestId('rename-input')
    expect(document.activeElement).toBe(input)

    fireEvent.keyDown(input, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(input)

    fireEvent.keyDown(input, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(input)
  })

  it('focuses Cancel button for plain or checkbox-only ConfirmDialog', () => {
    render(
      <ConfirmDialog
        open={true}
        title="Confirm"
        description="Delete item?"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      >
        <label>
          <input type="checkbox" data-testid="only-checkbox" />
          Also delete volumes
        </label>
      </ConfirmDialog>,
    )

    act(() => {
      vi.advanceTimersByTime(70)
    })

    const cancelBtn = screen.getByRole('button', { name: /取消|Cancel/i })
    expect(document.activeElement).toBe(cancelBtn)
  })

  it('does not clip child Input focus ring with overflow-hidden', () => {
    render(
      <ConfirmDialog
        open={true}
        variant="default"
        title="New Folder"
        description="Enter folder name"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      >
        <Input data-testid="ring-input" autoFocus />
      </ConfirmDialog>,
    )

    const input = screen.getByTestId('ring-input')
    expect(input.className).toContain('focus-visible:border-ring')
    expect(input.className).toContain('focus-visible:ring-ring/25')
    expect(input.parentElement?.className).toContain('overflow-visible')
    expect(input.parentElement?.className).not.toContain('overflow-hidden')
  })

  it('constrains long unbroken filenames inside the dialog grid so footer buttons stay visible', () => {
    const longBatchDesc = [
      '"SystemPrivateConfig.config.bak.20261214161058"',
      '"SystemPrivateConfig.config.bak.20261215093328"',
      '"SystemPrivateConfig.config.bak.20261215145019"',
    ].join('、') + ' 等共 7 个文件'

    render(
      <ConfirmDialog
        open={true}
        variant="destructive"
        title="确认删除"
        description={longBatchDesc}
        confirmText="删除"
        cancelText="取消"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    const dialog = screen.getByRole('dialog')
    const desc = screen.getByText(longBatchDesc)
    const headerWrapper = desc.closest('.flex')
    const cancelBtn = screen.getByRole('button', { name: '取消' })
    const deleteBtn = screen.getByRole('button', { name: '删除' })

    expect(dialog.className).toContain('grid-cols-[minmax(0,1fr)]')
    expect(dialog.className).toContain('max-w-[420px]')
    expect(headerWrapper?.className).toContain('min-w-0')
    expect(desc.className).toContain('[overflow-wrap:anywhere]')
    expect(desc.className).toContain('overflow-x-hidden')
    expect(cancelBtn).toBeInTheDocument()
    expect(deleteBtn).toBeInTheDocument()
  })
})
