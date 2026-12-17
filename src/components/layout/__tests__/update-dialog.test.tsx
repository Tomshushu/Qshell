import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, act } from '@testing-library/react'
import { UpdateDialog } from '../update-dialog'
import { I18nProvider } from '@/i18n/i18n-provider'
import { useUpdaterStore } from '@/store/updater-store'

const initialUpdaterState = useUpdaterStore.getState()

describe('UpdateDialog changelog Markdown rendering', () => {
  afterEach(() => {
    cleanup()
    useUpdaterStore.setState(initialUpdaterState, true)
    vi.restoreAllMocks()
  })

  it('renders release notes body as parsed compact Markdown instead of raw syntax', () => {
    useUpdaterStore.setState({
      isDialogOpen: true,
      isChecking: false,
      errorMessage: null,
      updateAvailable: true,
      isDownloading: false,
      isReadyToRelaunch: false,
      preferredMirror: 'gitee',
      activeChannel: 'gitee',
      mirrorReport: {
        preferred: 'gitee',
        gitee: { name: 'gitee', label: 'Gitee Mirror', url: 'https://gitee.com/Tom-shushu/qshell', available: true, latencyMs: 429 },
        github: { name: 'github', label: 'GitHub Official', url: 'https://github.com/Tomshushu/Qshell', available: false, latencyMs: null },
      },
      updateInfo: {
        currentVersion: '1.0.26',
        version: '1.0.27',
        body: [
          '### 功能优化与缺陷修复',
          '- **文件管理与传输体验优化**：',
          '  - 支持工作台多选与 `Ctrl+A` 全选。',
          '  - 查看详情 [Release Notes](https://example.com/releases)',
        ].join('\n'),
      },
    })

    const { container } = render(
      <I18nProvider>
        <UpdateDialog />
      </I18nProvider>,
    )

    const markdownRoot = document.body.querySelector('.markdown-preview-body.markdown-preview-compact')
    expect(markdownRoot).not.toBeNull()

    const h3 = markdownRoot?.querySelector('h3')
    expect(h3?.textContent).toBe('功能优化与缺陷修复')

    const strong = markdownRoot?.querySelector('strong')
    expect(strong?.textContent).toBe('文件管理与传输体验优化')

    const inlineCode = markdownRoot?.querySelector('code')
    expect(inlineCode?.textContent).toBe('Ctrl+A')

    const nestedListItem = markdownRoot?.querySelector('ul ul li')
    expect(nestedListItem?.textContent).toContain('支持工作台多选')

    expect(container.ownerDocument.body.textContent).not.toContain('### ')
    expect(container.ownerDocument.body.textContent).not.toContain('**文件管理与传输体验优化**')
    expect(container.ownerDocument.body.textContent).not.toContain('Gitee')
    expect(container.ownerDocument.body.textContent).not.toContain('GitHub')

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const link = markdownRoot?.querySelector('a') as HTMLAnchorElement | null
    expect(link).not.toBeNull()
    fireEvent.click(link!)
    expect(openSpy).toHaveBeenCalledWith(
      'https://example.com/releases',
      '_blank',
    )
  })

  it('sanitizes unsafe HTML and falls back when body is empty', () => {
    useUpdaterStore.setState({
      isDialogOpen: true,
      isChecking: false,
      errorMessage: null,
      updateAvailable: true,
      updateInfo: {
        currentVersion: '1.0.26',
        version: '1.0.27',
        body: '<script>alert(1)</script><a href="javascript:alert(2)">xss</a>',
      },
    })

    render(
      <I18nProvider>
        <UpdateDialog />
      </I18nProvider>,
    )
    const markdownRoot = document.body.querySelector('.markdown-preview-body.markdown-preview-compact')
    expect(markdownRoot?.innerHTML).not.toContain('<script')
    expect(markdownRoot?.innerHTML).not.toContain('javascript:')

    act(() => {
      useUpdaterStore.setState({
        updateInfo: {
          currentVersion: '1.0.26',
          version: '1.0.27',
          body: '   ',
        },
      })
    })

    const fallbackRoot = document.body.querySelector('.markdown-preview-body.markdown-preview-compact')
    expect(fallbackRoot?.textContent?.trim().length).toBeGreaterThan(0)
  })
})
