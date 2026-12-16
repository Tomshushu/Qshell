import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { FileContextMenu } from './file-context-menu'
import type { FileEntry } from '@/types'

describe('FileContextMenu', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('clamps archive submenu upward when folder context menu sits near bottom of viewport', () => {
    const origInnerHeight = window.innerHeight
    Object.defineProperty(window, 'innerHeight', {
      value: 600,
      configurable: true,
      writable: true,
    })

    const dirEntry: FileEntry = {
      name: 'logs',
      path: '/var/logs',
      isDirectory: true,
      size: 0,
      modifiedTime: '2026-11-14T00:00:00Z',
      permissions: 'drwxr-xr-x',
    }

    try {
      const ctxMenuRef = React.createRef<HTMLDivElement>()
      render(
        <FileContextMenu
          ctxMenu={{ x: 120, y: 200, file: dirEntry }}
          ctxMenuRef={ctxMenuRef}
          currentPath="/var"
          selectedFiles={[]}
          transferLoading={null}
          isWindows={false}
          onClose={vi.fn()}
          onNewItem={vi.fn()}
          onDownloadMultiple={vi.fn()}
          onPreview={vi.fn()}
          onNavigateTo={vi.fn()}
          onOpenEditor={vi.fn()}
          onStartRename={vi.fn()}
          onDownload={vi.fn()}
          onDownloadArchive={vi.fn()}
          onChangePermissions={vi.fn()}
          onShowProperties={vi.fn()}
          onDelete={vi.fn()}
          t={(k) => k}
        />,
      )

      const archiveTriggerBtn = screen.getByTestId('file-menu-archive-trigger')
      const triggerWrap = archiveTriggerBtn.parentElement as HTMLElement | null
      expect(triggerWrap).not.toBeNull()

      vi.spyOn(triggerWrap!, 'getBoundingClientRect').mockReturnValue({
        x: 120,
        y: 510,
        top: 510,
        left: 120,
        bottom: 540,
        right: 340,
        width: 220,
        height: 30,
        toJSON: () => ({}),
      })

      fireEvent.mouseEnter(triggerWrap!)

      const wrapper = screen.getByTestId('file-submenu-wrapper')
      const topPx = parseFloat(wrapper.style.top)
      expect(Number.isFinite(topPx)).toBe(true)
      // trigger top=510, estimatedHeight=200, vh=600, pad=6 => clampedTop=394 => offsetTop=-116
      expect(topPx).toBeLessThan(-6)
      expect(510 + topPx + 200).toBeLessThanOrEqual(600 - 6)
    } finally {
      Object.defineProperty(window, 'innerHeight', {
        value: origInnerHeight,
        configurable: true,
        writable: true,
      })
    }
  })

  it('hides archive download and extract archive actions when isFtp is true', () => {
    const dirEntry: FileEntry = {
      name: 'logs',
      path: '/var/logs',
      isDirectory: true,
      size: 0,
      modifiedTime: '2026-11-14T00:00:00Z',
      permissions: 'drwxr-xr-x',
    }
    const archiveEntry: FileEntry = {
      name: 'backup.tar.gz',
      path: '/var/backup.tar.gz',
      isDirectory: false,
      size: 1024,
      modifiedTime: '2026-11-14T00:00:00Z',
      permissions: '-rw-r--r--',
    }
    const ctxMenuRef = React.createRef<HTMLDivElement>()
    const commonProps = {
      ctxMenuRef,
      currentPath: '/var',
      selectedFiles: [],
      transferLoading: null,
      isWindows: false,
      isFtp: true,
      onClose: vi.fn(),
      onNewItem: vi.fn(),
      onDownloadMultiple: vi.fn(),
      onPreview: vi.fn(),
      onNavigateTo: vi.fn(),
      onOpenEditor: vi.fn(),
      onStartRename: vi.fn(),
      onDownload: vi.fn(),
      onDownloadArchive: vi.fn(),
      onExtractArchive: vi.fn(),
      onChangePermissions: vi.fn(),
      onShowProperties: vi.fn(),
      onDelete: vi.fn(),
      t: (k: string) => k,
    }

    const { rerender } = render(
      <FileContextMenu ctxMenu={{ x: 100, y: 100, file: dirEntry }} {...commonProps} />,
    )
    expect(screen.queryByTestId('file-menu-archive-trigger')).toBeNull()

    rerender(
      <FileContextMenu ctxMenu={{ x: 100, y: 100, file: archiveEntry }} {...commonProps} />,
    )
    expect(screen.queryByText('sftp_extract_archive')).toBeNull()
  })

  it('clears copy-path timeout on unmount without throwing', () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const fileEntry: FileEntry = {
      name: 'note.txt',
      path: '/var/note.txt',
      isDirectory: false,
      size: 12,
      modifiedTime: '2026-11-14T00:00:00Z',
      permissions: '-rw-r--r--',
    }
    const ctxMenuRef = React.createRef<HTMLDivElement>()
    const { unmount } = render(
      <FileContextMenu
        ctxMenu={{ x: 100, y: 100, file: fileEntry }}
        ctxMenuRef={ctxMenuRef}
        currentPath="/var"
        selectedFiles={[]}
        transferLoading={null}
        isWindows={false}
        onClose={vi.fn()}
          onNewItem={vi.fn()}
          onDownloadMultiple={vi.fn()}
        onPreview={vi.fn()}
        onNavigateTo={vi.fn()}
        onOpenEditor={vi.fn()}
        onStartRename={vi.fn()}
        onDownload={vi.fn()}
        onDownloadArchive={vi.fn()}
        onChangePermissions={vi.fn()}
        onShowProperties={vi.fn()}
        onDelete={vi.fn()}
        t={(k) => k}
      />,
    )

    fireEvent.click(screen.getByText('fs_copy_path'))
    expect(writeText).toHaveBeenCalledWith('/var/note.txt')
    unmount()
    vi.advanceTimersByTime(2000)
    vi.useRealTimers()
  })

  it('bookmarks the current path from the blank-area context menu', () => {
    const onRemoveBookmark = vi.fn()
    const ctxMenuRef = React.createRef<HTMLDivElement>()
    render(
      <FileContextMenu
        ctxMenu={{ x: 100, y: 100, file: null }}
        ctxMenuRef={ctxMenuRef}
        currentPath="/var"
        selectedFiles={[]}
        bookmarks={['/var']}
        onAddBookmark={vi.fn()}
        onRemoveBookmark={onRemoveBookmark}
        transferLoading={null}
        isWindows={false}
        onClose={vi.fn()}
        onNewItem={vi.fn()}
        onDownloadMultiple={vi.fn()}
        onPreview={vi.fn()}
        onNavigateTo={vi.fn()}
        onOpenEditor={vi.fn()}
        onStartRename={vi.fn()}
        onDownload={vi.fn()}
        onDownloadArchive={vi.fn()}
        onChangePermissions={vi.fn()}
        onShowProperties={vi.fn()}
        onDelete={vi.fn()}
        t={(k) => k}
      />,
    )

    fireEvent.click(screen.getByText('sftp_remove_current_bookmark'))
    expect(onRemoveBookmark).toHaveBeenCalledWith('/var')
  })

  it('orders menu items by user workflow priority for single file, directory, multi-select, and blank area', () => {
    const ctxMenuRef = React.createRef<HTMLDivElement>()
    const onRefresh = vi.fn()
    const fileEntry: FileEntry = {
      name: 'app.log',
      path: '/var/app.log',
      isDirectory: false,
      size: 120,
      modifiedTime: '2026-11-14T00:00:00Z',
      permissions: '-rw-r--r--',
    }
    const dirEntry: FileEntry = {
      name: 'logs',
      path: '/var/logs',
      isDirectory: true,
      size: 0,
      modifiedTime: '2026-11-14T00:00:00Z',
      permissions: 'drwxr-xr-x',
    }
    const baseProps = {
      ctxMenuRef,
      currentPath: '/var',
      selectedFiles: [] as string[],
      bookmarks: [] as string[],
      onAddBookmark: vi.fn(),
      onRemoveBookmark: vi.fn(),
      transferLoading: null,
      isWindows: false,
      onClose: vi.fn(),
      onRefresh,
      onNewItem: vi.fn(),
      onDownloadMultiple: vi.fn(),
      onBatchRename: vi.fn(),
      onStartExternalEdit: vi.fn(),
      onPreview: vi.fn(),
      onNavigateTo: vi.fn(),
      onOpenEditor: vi.fn(),
      onStartRename: vi.fn(),
      onDownload: vi.fn(),
      onDownloadArchive: vi.fn(),
      onChangePermissions: vi.fn(),
      onShowProperties: vi.fn(),
      onDelete: vi.fn(),
      t: (k: string) => k,
    }

    const readTopLevelLabels = () => {
      const container = ctxMenuRef.current!
      const buttons = Array.from(container.children)
        .map((el) => {
          if (el.tagName === 'BUTTON') return el
          // FileSubmenu wraps its trigger button in a direct child div
          if (el.tagName === 'DIV' && el.firstElementChild?.tagName === 'BUTTON') {
            return el.firstElementChild
          }
          return null
        })
        .filter((b): b is Element => b !== null)
      return buttons.map((b) => b.querySelector('span')?.textContent?.trim() || b.textContent?.trim() || '')
    }

    // 1. Single file: primary view/edit actions first, copy path with metadata, delete last
    const { rerender } = render(
      <FileContextMenu ctxMenu={{ x: 100, y: 100, file: fileEntry }} {...baseProps} />,
    )
    expect(readTopLevelLabels()).toEqual([
      'fs_preview',
      'fs_edit_file',
      'files_ui_open_external_editor',
      'fs_download_local',
      'fs_rename',
      'fs_copy_path',
      'fs_change_perm',
      'fs_properties',
      'fs_refresh',
      'fs_new',
      'fs_delete',
    ])

    // 2. Single directory: enter dir first, download/pack/rename, metadata, refresh/new, delete last
    rerender(
      <FileContextMenu ctxMenu={{ x: 100, y: 100, file: dirEntry }} {...baseProps} />,
    )
    expect(readTopLevelLabels()).toEqual([
      'fs_enter_dir',
      'fs_download_dir',
      'fs_pack_download',
      'fs_rename',
      'fs_copy_path',
      'fs_change_perm',
      'sftp_add_bookmark',
      'fs_properties',
      'fs_refresh',
      'fs_new',
      'fs_delete',
    ])

    // 3. Multi-select: bulk download & batch rename before copy path, delete last
    rerender(
      <FileContextMenu
        ctxMenu={{ x: 100, y: 100, file: fileEntry }}
        {...baseProps}
        selectedFiles={['/var/app.log', '/var/other.log']}
        batchRenameCount={2}
      />,
    )
    expect(readTopLevelLabels()).toEqual([
      'fs_download_local',
      'batch_rename_title',
      'fs_copy_path',
      'fs_delete_n',
    ])

    // 4. Blank area: refresh -> new -> bookmark -> copy current path
    rerender(<FileContextMenu ctxMenu={{ x: 100, y: 100, file: null }} {...baseProps} />)
    expect(readTopLevelLabels()).toEqual([
      'fs_refresh',
      'fs_new',
      'sftp_add_bookmark',
      'fs_copy_path',
    ])
    fireEvent.click(screen.getByText('fs_refresh'))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })
})
