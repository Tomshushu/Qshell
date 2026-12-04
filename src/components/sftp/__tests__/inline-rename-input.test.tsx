import '@testing-library/jest-dom/vitest'
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { InlineRenameInput } from '../inline-rename-input'

describe('InlineRenameInput', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    cleanup()
  })

  it('focuses input, ignores premature blur before timer tick, and re-focuses on deferred tick', () => {
    const onCancel = vi.fn()
    const onCommit = vi.fn()

    render(
      <InlineRenameInput
        value="report.txt"
        onChange={vi.fn()}
        onCommit={onCommit}
        onCancel={onCancel}
      />,
    )

    const input = screen.getByDisplayValue('report.txt') as HTMLInputElement
    expect(document.activeElement).toBe(input)

    // Simulated blur caused by parent ContextMenu closing immediately on mount
    fireEvent.blur(input)
    expect(onCancel).not.toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()

    // Deferred tick restores focus and selects stem ("report")
    act(() => {
      vi.advanceTimersByTime(0)
    })
    expect(document.activeElement).toBe(input)
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(6)
  })

  it('commits changed value on Enter (ignoring IME composing) and cancels on Escape', () => {
    const onChange = vi.fn()
    const onCommit = vi.fn()
    const onCancel = vi.fn()

    const { rerender } = render(
      <InlineRenameInput
        value="notes.md"
        onChange={onChange}
        onCommit={onCommit}
        onCancel={onCancel}
      />,
    )

    const input = screen.getByDisplayValue('notes.md')
    fireEvent.change(input, { target: { value: 'readme.md' } })
    expect(onChange).toHaveBeenCalledWith('readme.md')

    rerender(
      <InlineRenameInput
        value="readme.md"
        onChange={onChange}
        onCommit={onCommit}
        onCancel={onCancel}
      />,
    )

    // IME composition Enter must not commit
    fireEvent.keyDown(screen.getByDisplayValue('readme.md'), { key: 'Enter', isComposing: true })
    expect(onCommit).not.toHaveBeenCalled()

    // Non-composing Enter commits
    fireEvent.keyDown(screen.getByDisplayValue('readme.md'), { key: 'Enter', isComposing: false })
    expect(onCommit).toHaveBeenCalledTimes(1)

    // Fresh instance cancels on Escape
    cleanup()
    const onCancel2 = vi.fn()
    render(
      <InlineRenameInput
        value="notes.md"
        onChange={vi.fn()}
        onCommit={vi.fn()}
        onCancel={onCancel2}
      />,
    )
    fireEvent.keyDown(screen.getByDisplayValue('notes.md'), { key: 'Escape' })
    expect(onCancel2).toHaveBeenCalledTimes(1)
  })
})
