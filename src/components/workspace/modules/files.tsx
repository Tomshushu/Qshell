import { useState, useEffect, useCallback, useRef, useMemo, useDeferredValue } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { getServerConnectionFlags, hasFtpFileTransfer, getServerFileTransferProtocol } from '@/services/connection-targets'
import { useMarqueeSelection } from '@/hooks/use-marquee-selection'
import { MarqueeRect } from '@/components/ui/marquee-rect'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  FolderOpen,
  RefreshCw,
  Search,
  Eye,
  Pencil,
  Save,
  Shield,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Loader2,
  UploadCloud,
  Braces,
  ExternalLink,
  Code,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { QshellLoader } from '@/components/ui/qshell-loader'
import { friendlyError } from '@/lib/error-messages'
import { FileSkeletonList } from '@/components/sftp/file-skeleton-list'
import {
  renderFileIcon,
  type LocalFile,
  BINARY_EXT_SET,
  DOCX_EXT_SET,
  DOC_LEGACY_EXT_SET,
  SPREADSHEET_EXT_SET,
  TEXT_EXT_SET,
  UNIVERSAL_PREVIEW_EXTS,
  isUniversalPreviewSupported,
  isLogFileName,
  isBinaryContent,
  getFileTypeLabel,
} from './local-file-picker-utils'
import { UniversalFileViewer } from '@/components/ui/universal-file-viewer'
import {
  ViewerModeSwitch,
  resolveUniversalViewerMode,
  type UniversalViewerMode,
} from '@/components/ui/viewer-mode-switch'
import { ResizablePreviewDialog } from '@/components/ui/resizable-preview-dialog'
import { Z_LAYER } from '@/lib/z-layer'
import { useShortcutStore } from '@/store/shortcut-store'
import { CodeEditor } from '@/components/ui/code-editor'
import { sshService } from '@/services/ssh-service'
import { backend, isTauri } from '@/services/api'
import { ErrorDialog } from '@/components/ui/error-dialog'
import { formatSftpError, isSftpConnectionError } from '@/lib/sftp-error'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { PackProgressDialog } from '@/components/ui/pack-progress-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  BatchRenameDialog,
  type BatchRenameResult,
  type BatchRenameTarget,
} from '@/components/sftp/batch-rename-dialog'
import { FileDiffDialog, type FileDiffCandidate } from '@/components/sftp/file-diff-dialog'
import type { BinaryChunkedSourceInput } from '@/components/terminal/tools/diff/SideBySideDiffViewer'
import { readClipboardPath } from '@/lib/clipboard-path'
import type { FileEntry } from '@/types'
import type { FileStatInfo } from '@/services/api'
import { useTranslation } from '@/i18n'
import { useFileExplorerPreferences } from '@/hooks/use-file-explorer-preferences'
import { useToast } from '@/components/ui/toast'
import { FileThumbnailIcon } from '@/components/sftp/file-thumbnail-icon'
import { useAppStore } from '@/store'
import {
  useTransferQueueStore,
  acquireTransferQueueListeners,
  registerTransferMeta,
  type RegisteredTransferMeta,
} from '@/store/transfer-queue-store'
import { extractBaseServerId } from '@/services/ssh-connection-state'
import type { FilesModuleProps, TreeNode, SortField, SortDirection } from './files/types'
import { isAbsolutePath, resolveRelativePath } from '@/utils/terminal-path-utils'
import {
  decodeTextFile,
  decodeTextWithEncoding,
  encodeTextFile,
  normalizeEol,
  bytesToBase64,
  base64ToBytes,
  getSupportedEncodings,
  eolLabel,
  type TextEol,
} from '@/utils/text-file-codec'
import { PermissionBadge } from './files/permission-badge'
import { FilePropertiesDialog } from './files/file-properties-dialog'
import { FileContextMenu } from './files/file-context-menu'
import { FileDirectoryTree } from './files/file-directory-tree'
import { FileToolbar } from './files/file-toolbar'
import { InlineRenameInput } from '@/components/sftp/inline-rename-input'
import { SftpDeleteDialog } from '@/components/sftp/sftp-delete-dialog'
import { SftpPermissionsDialog } from '@/components/sftp/sftp-permissions-dialog'
import { SftpExtractionProgressDialog } from '@/components/sftp/sftp-extraction-progress-dialog'
import { SftpExtractConflictDialog } from '@/components/sftp/sftp-extract-conflict-dialog'
import { SftpOverwriteDialog } from '@/components/sftp/sftp-overwrite-dialog'
import type {
  DeleteProgressState,
  PendingExtractConflict,
  PermissionsState,
} from '@/components/sftp/sftp-types'
import {
  validateFileName,
  resolveEntryNameConflict,
  getDefaultNewFileName,
  getIconSizeClass,
  parsePermissions,
  getOctalMode,
} from '@/components/sftp/sftp-utils'

function findTreeNode(root: TreeNode, path: string): TreeNode | null {
  if (root.path === path) return root
  for (const child of root.children) {
    const found = findTreeNode(child, path)
    if (found) return found
  }
  return null
}

function updateTreeNode(root: TreeNode, path: string, updater: (node: TreeNode) => TreeNode): TreeNode {
  if (root.path === path) return updater(root)
  // 路径前缀不匹配的子树直接短路返回原引用，避免整树深拷贝（性能优化）
  // 例如 path=/home/user 时，/var 子树完全不需要遍历
  if (!path.startsWith(root.path === '/' ? '/' : root.path + '/')) return root
  let changed = false
  const newChildren = root.children.map(c => {
    const newC = updateTreeNode(c, path, updater)
    if (newC !== c) changed = true
    return newC
  })
  return changed ? { ...root, children: newChildren } : root
}

// E7: 并发数控制工具 - 限制同时执行的异步任务数量
// 避免批量下载/上传时一次性 Promise.all 导致 SSH 通道拥堵或后端资源耗尽
const FILE_TRANSFER_CONCURRENCY = 3 // 与 SFTP 模块默认值一致
async function runWithConcurrency<T>(
  tasks: (() => Promise<T>)[],
  concurrency: number
): Promise<T[]> {
  const results: T[] = new Array(tasks.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (true) {
      if (sshService.isExiting()) break
      const i = nextIndex++
      if (i >= tasks.length) break
      results[i] = await tasks[i]()
    }
  })
  await Promise.all(workers)
  return results
}

// D1: 将可见的目录树扁平化为 {node, depth} 列表,便于虚拟化/限制节点数
function flattenTree(root: TreeNode, expandedPaths: Set<string>): { node: TreeNode; depth: number }[] {
  const result: { node: TreeNode; depth: number }[] = []
  const walk = (node: TreeNode, depth: number) => {
    result.push({ node, depth })
    if (expandedPaths.has(node.path) && node.loaded) {
      node.children.forEach(c => walk(c, depth + 1))
    }
  }
  walk(root, 0)
  return result
}

// 目录树最大显示节点数,超过时显示提示,避免深目录展开后 DOM 节点激增
const MAX_TREE_NODES = 500

function fileEntriesToTreeNodes(data: FileEntry[]): TreeNode[] {
  return data
    .filter(f => f.isDirectory && f.name !== '.' && f.name !== '..')
    .map(d => ({
      path: d.path,
      name: d.name,
      children: [],
      loaded: false,
      loading: false,
    }))
}

function toIconFile(file: Pick<FileEntry, 'name' | 'path' | 'isDirectory' | 'size' | 'modifiedTime'>): LocalFile {
  return {
    name: file.name,
    path: file.path,
    isDirectory: file.isDirectory,
    size: file.size,
    modified: file.modifiedTime,
  }
}

// B4: 危险根路径黑名单,删除这些路径可能导致系统损坏
const DANGEROUS_ROOTS = ['/', '/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/dev', '/proc', '/sys', '/var', '/home', '/root', '/opt']
const isDangerousPath = (p: string) => DANGEROUS_ROOTS.includes(p) || p.split('/').filter(Boolean).length <= 1

/**
 * 判断错误是否为「用户取消」。
 * 后端文案随版本/语言变化（"User canceled" / "Transfer canceled by user" 等），
 * 不能再用中文字面量精确比较（永远匹配不上），统一做大小写无关的包含匹配。
 */
const isUserCanceledError = (error?: string | null): boolean => {
  if (!error) return false
  const s = error.toLowerCase()
  return s.includes('cancel') || error.includes('用户取消') || error.includes('已取消')
}

/** 获取文件类型图标和颜色 */
// 文件图标统一使用 local-file-picker-utils 中的 renderFileIcon/getFileIconMeta
// 与 SFTP 模块共用同一套图标和配色（图片/视频/音频/代码/表格/归档/文档/文件夹）

const INLINE_EDIT_MAX_BYTES = 5 * 1024 * 1024 // 5MB
const CHUNKED_HEX_THRESHOLD_BYTES = 10 * 1024 * 1024 // 10MB

/** 判断文件预览类型：text 进文本编辑器，universal 进通用预览器，binary 进 Hex / 分块十六进制查看器 */
function getFileKind(name: string):
  | 'text'
  | 'universal'
  | 'binary' {
  if (isLogFileName(name)) return 'text'
  const ext = name.split('.').pop()?.toLowerCase() || ''
  if (TEXT_EXT_SET.has(ext)) return 'text'
  if (
    isUniversalPreviewSupported(name) ||
    UNIVERSAL_PREVIEW_EXTS.has(ext) ||
    DOCX_EXT_SET.has(ext) ||
    DOC_LEGACY_EXT_SET.has(ext) ||
    SPREADSHEET_EXT_SET.has(ext)
  ) {
    return 'universal'
  }
  return 'binary'
}



export function FilesModule({
  serverId,
  isConnected = true,
  isActive = true,
  getTerminalCwd,
  subscribeTerminalCwd,
}: FilesModuleProps) {
  const { t } = useTranslation()
  const tRef = useRef(t)
  tRef.current = t
  const { toast } = useToast()
  // ToastProvider 在消息列表变化时会重建 toast 对象。异步文件操作统一通过 ref
  // 读取最新实例，避免 callback 依赖频繁变化导致原生拖拽监听反复注册。
  const toastRef = useRef(toast)
  useEffect(() => { toastRef.current = toast }, [toast])
  const baseServerId = extractBaseServerId(serverId)
  const server = useAppStore((s) => s.servers.find((sv) => sv.id === baseServerId))
  // 用户设置里的 SFTP 并发数（1-8）：本模块此前写死 3，导致设置不生效且内外层并发相乘
  const sftpTransferConcurrency = useAppStore((s) => Number(s.sftpTransferConcurrency) || 3)
  const externalEditMaxSizeMb = useAppStore((s) => s.externalEditMaxSizeMb)
  const sftpExclusionEnabled = useAppStore((s) => s.sftpExclusionEnabled)
  const sftpExclusionPatterns = useAppStore((s) => s.sftpExclusionPatterns)
  const sftpRespectGitignore = useAppStore((s) => s.sftpRespectGitignore)
  const sftpIncludePatterns = useAppStore((s) => s.sftpIncludePatterns)
  const sftpMinSizeKb = useAppStore((s) => s.sftpMinSizeKb)
  const sftpMaxSizeKb = useAppStore((s) => s.sftpMaxSizeKb)
  useEffect(() => {
    useTransferQueueStore.getState().setMaxConcurrent(sftpTransferConcurrency)
  }, [sftpTransferConcurrency])
  const serverFlags = getServerConnectionFlags(server?.targetType, server?.protocol)
  const isWindows = serverFlags.isWindowsServer
  const isTelnet = serverFlags.isTelnetServer
  const isNetwork = serverFlags.isNetworkServer
  const isFtpBackend = hasFtpFileTransfer(server)
  const effectiveConnected = isConnected || isFtpBackend
  const transferProtocol = getServerFileTransferProtocol(server)
  const ftProtocolName = transferProtocol.toUpperCase()
  const queueProtocol: 'sftp' | 'ftp' | 'scp' =
    transferProtocol === 'ftp' || transferProtocol === 'ftps'
      ? 'ftp'
      : transferProtocol === 'scp'
        ? 'scp'
        : 'sftp'
  const serverDisplayName = server?.name || server?.host || baseServerId
  const transferFilterSummary = useMemo(() => {
    const parts: string[] = []
    if (sftpExclusionEnabled && sftpExclusionPatterns.length > 0) {
      parts.push(`exclude:${sftpExclusionPatterns.length}`)
    }
    if (sftpRespectGitignore) parts.push('.gitignore')
    if (sftpIncludePatterns.length > 0) parts.push(`include:${sftpIncludePatterns.length}`)
    if (sftpMinSizeKb != null && sftpMinSizeKb > 0) parts.push(`>=${sftpMinSizeKb}KB`)
    if (sftpMaxSizeKb != null && sftpMaxSizeKb > 0) parts.push(`<=${sftpMaxSizeKb}KB`)
    return parts.length > 0 ? parts.join(', ') : undefined
  }, [sftpExclusionEnabled, sftpExclusionPatterns, sftpRespectGitignore, sftpIncludePatterns, sftpMinSizeKb, sftpMaxSizeKb])
  const [currentPath, setCurrentPath] = useState('')
  const [files, setFiles] = useState<FileEntry[]>([])
  const [selectedFiles, setSelectedFiles] = useState<string[]>([])
  const [searchQuery, setSearchQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 删除失败独立存储：目录刷新会清空通用 error，不能让它吞掉删除结果
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [editContent, setEditContent] = useState('')
  const [editLoading, setEditLoading] = useState(false)
  // 预览对话框的查看模式：编辑在预览弹框内进行（与 SFTP 面板一致），不再有独立编辑器视图
  const [viewerMode, setViewerMode] = useState<'preview' | 'edit'>('preview')
  // 当前预览文件是否可编辑（文本类且不超大小上限；实际为二进制内容时自动降级为不可编辑）
  const [viewerEditable, setViewerEditable] = useState(false)
  // 打开文件的原始编码/换行符/BOM：保存时按原样回写（参照 Notepad++）
  // state 供编辑器工具栏展示，refs 供异步保存逻辑读取最新值
  const [editFileEncoding, setEditFileEncoding] = useState('utf-8')
  const [editFileEol, setEditFileEol] = useState<TextEol>(null)
  const [, setEditFileHasBom] = useState(false)
  const editFileEncodingRef = useRef('utf-8')
  const editFileEolRef = useRef<TextEol>(null)
  const editFileHasBomRef = useRef(false)
  // 编辑器内容是否被用户修改过：切换编码重读磁盘前据此提示，避免未保存内容静默丢失
  const editDirtyRef = useRef(false)
  const [editDirty, setEditDirty] = useState(false)
  const initialEditContentRef = useRef('')
  const lastSelectedIndexRef = useRef(-1)
  const isActiveRef = useRef(isActive)
  isActiveRef.current = isActive
  const pendingTransferMetaRef = useRef<Map<string, Array<RegisteredTransferMeta & { ts: number }>>>(new Map())
  const registeredTransferIdsRef = useRef<Set<string>>(new Set())
  // 待确认的编码切换（dirty 时先弹确认框）
  const [pendingEncodingChange, setPendingEncodingChange] = useState<string | null>(null)
  // 预览/编辑链路请求序号：快速连续打开多个文件时丢弃过期响应，
  // 避免慢请求后到覆盖新文件内容（否则会把 A 的内容保存进 B）
  const viewerReqIdRef = useRef(0)
  // 属性对话框请求序号（同类竞态：连续对两个文件点属性）
  const statReqIdRef = useRef(0)
  // 当前编码是否为「自动检测兜底结果」（非 UTF-8、无 BOM，主要是不确定的 GB18030）
  const autoDetectedEncodingRef = useRef(false)
  // 用户已确认按自动检测编码写回（避免重复弹框）
  const encodingSaveAckRef = useRef(false)
  // 待确认的「按自动检测编码保存」
  const [pendingEncodingSave, setPendingEncodingSave] = useState(false)

  // 切换目录时重置「新建文件/文件夹」输入：避免输入内容残留、在错误目录里创建条目
  useEffect(() => {
    setShowNewItem(false)
    setNewItemName('')
  }, [currentPath])

  // 卸载时清理「再次点击重命名」的延时句柄，避免定时器操作已卸载组件
  useEffect(() => () => {
    if (pendingRenameTimerRef.current !== null) {
      window.clearTimeout(pendingRenameTimerRef.current)
      pendingRenameTimerRef.current = null
    }
  }, [])
  const [newItemName, setNewItemName] = useState('')
  const [showNewItem, setShowNewItem] = useState(false)
  const [newItemType, setNewItemType] = useState<'file' | 'dir'>('file')
  const [transferLoading, setTransferLoading] = useState<string | null>(null)
  const [extractingFile, setExtractingFile] = useState<string | null>(null)
  const [packingTarget, setPackingTarget] = useState<{ name: string; fileCount: number } | null>(null)
  const activeArchivePackingCountRef = useRef(0)
  const [treeRoot, setTreeRoot] = useState<TreeNode>({
    path: '/',
    name: '/',
    children: [],
    loaded: false,
    loading: false,
  })
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set(['/']))
  // 右键菜单
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; file: FileEntry | null } | null>(null)
  const ctxMenuRef = useRef<HTMLDivElement>(null)
  // 重命名
  const [renamingFile, setRenamingFile] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  // 权限与所有权弹框（与 SFTP 面板统一使用 SftpPermissionsDialog）
  const [permissionsTarget, setPermissionsTarget] = useState<FileEntry | null>(null)
  const [perms, setPerms] = useState<PermissionsState>({
    owner: { read: false, write: false, execute: false },
    group: { read: false, write: false, execute: false },
    others: { read: false, write: false, execute: false },
    setuid: false,
    setgid: false,
    sticky: false,
  })
  const [ownerUser, setOwnerUser] = useState('')
  const [ownerGroup, setOwnerGroup] = useState('')
  const [permissionsRecursive, setPermissionsRecursive] = useState(false)
  const [permSaving, setPermSaving] = useState(false)

  // 解压进度与交互确认（与 SFTP 面板统一使用 SftpExtractionProgressDialog / SftpExtractConflictDialog）
  const [extractionProgressOpen, setExtractionProgressOpen] = useState(false)
  const [extractionProgressStatus, setExtractionProgressStatus] = useState<'running' | 'success' | 'failed'>('running')
  const [extractionProgressPhase, setExtractionProgressPhase] = useState('')
  const [extractionProgressPath, setExtractionProgressPath] = useState('')
  const [extractionProgress, setExtractionProgress] = useState(0)
  const extractionAutoCloseTimerRef = useRef<number | null>(null)
  const extractionProgressTimerRef = useRef<number | null>(null)
  const [pendingToolInstall, setPendingToolInstall] = useState<{
    tool: string
    resolve: (confirmed: boolean) => void
  } | null>(null)
  const pendingToolInstallRef = useRef<{
    tool: string
    resolve: (confirmed: boolean) => void
  } | null>(null)
  pendingToolInstallRef.current = pendingToolInstall
  const [pendingExtractConflict, setPendingExtractConflict] = useState<PendingExtractConflict | null>(null)
  const pendingExtractConflictRef = useRef<PendingExtractConflict | null>(null)
  pendingExtractConflictRef.current = pendingExtractConflict

  // 单次覆盖确认：与 SFTP 面板共用 SftpOverwriteDialog，避免新建文件/重命名静默清空目标
  type PendingOverwrite = {
    title: string
    description: string
    resolve: (confirmed: boolean) => void
  }
  const [pendingOverwrite, setPendingOverwrite] = useState<PendingOverwrite | null>(null)
  const pendingOverwriteRef = useRef<PendingOverwrite | null>(null)
  pendingOverwriteRef.current = pendingOverwrite

  const askOverwrite = useCallback((title: string, description: string): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      const item: PendingOverwrite = { title, description, resolve }
      pendingOverwriteRef.current = item
      setPendingOverwrite(item)
    })
  }, [])

  const handleOverwriteConfirm = useCallback(() => {
    const cur = pendingOverwriteRef.current
    if (!cur) return
    pendingOverwriteRef.current = null
    setPendingOverwrite(null)
    cur.resolve(true)
  }, [])

  const handleOverwriteCancel = useCallback(() => {
    const cur = pendingOverwriteRef.current
    if (!cur) return
    pendingOverwriteRef.current = null
    setPendingOverwrite(null)
    cur.resolve(false)
  }, [])

  const treeLoadingRef = useRef(new Set<string>())
  // 目录树节点请求序号：force 重载会绕过 loading 去重，与进行中的同路径请求并发时，
  // 只允许最后一次请求写入，避免旧响应覆盖新树
  const treeReqIdRef = useRef(new Map<string, number>())
  const [openingPath, setOpeningPath] = useState<string | null>(null)
  const lastFetchedPathRef = useRef<string>('')
  // 文件列表请求序号：每次 fetchFiles 自增，过期请求的结果被丢弃，
  // 防止快速切目录时旧响应覆盖新响应（对齐 sftp-panel 的 localDirReqIdRef 范式）
  const fetchFilesReqIdRef = useRef(0)
  // 保活初始化标记：确保根目录加载只在首次连接建立时执行一次，
  // 避免保活模式下切换模块回归时重复发起 SFTP 请求
  const filesInitializedRef = useRef(false)
  // 终端目录跟随：面板激活期间实时探测终端 cwd，变化即跟随。
  // - lastRawTerminalCwdRef：上次探测到的原始 cwd（规范化后）。用于快速通道——
  //   原始值未变则跳过 statInfo 校验，避免轮询每轮都打后端
  // - lastAppliedTerminalDirRef：上次已直达的（经校验/符号链接解析后的）目录。
  //   终端目录没变时保留用户在文件模块内的手动导航，不被轮询拽回
  // - filesInitDone：init 异步流程（根目录树 + home 解析）完成标记，
  //   直达需等 init 完成后再导航，否则会被 init 的 setCurrentPath(home) 覆盖
  const lastRawTerminalCwdRef = useRef<string | null>(null)
  const lastAppliedTerminalDirRef = useRef<string | null>(null)
  const wasActiveForCwdSyncRef = useRef<boolean>(false)
  const [filesInitDone, setFilesInitDone] = useState(false)
  // 同步 currentPath 最新值，供异步直达逻辑读取，避免闭包过期
  const currentPathRef = useRef(currentPath)
  useEffect(() => { currentPathRef.current = currentPath }, [currentPath])
  // 终端 cwd 回调经 ref 读取：init/激活 effect 不因 prop 变化重跑，
  // 同时保证回调内总能拿到最新值
  const getTerminalCwdPropRef = useRef(getTerminalCwd)
  useEffect(() => { getTerminalCwdPropRef.current = getTerminalCwd }, [getTerminalCwd])
  const subscribeTerminalCwdRef = useRef(subscribeTerminalCwd)
  useEffect(() => { subscribeTerminalCwdRef.current = subscribeTerminalCwd }, [subscribeTerminalCwd])
  // 「再次点击重命名」：点击前已选中该文件时，标记待重命名，onClick 延时触发
  const pendingRenameRef = useRef<string | null>(null)
  // 双击标志：用于消歧「再次点击重命名」与「双击进入目录/打开文件」
  const rowDblClickedRef = useRef(false)
  // 「再次点击重命名」的延时句柄：卸载/重复点击时需要清理，避免悬挂定时器操作已卸载组件
  const pendingRenameTimerRef = useRef<number | null>(null)
  // 同步追踪 treeRoot 最新值,供 loadNodeChildren 在 async 上下文中读取,
  // 避免 React 18 并发模式下 setState updater 非同步执行导致的 canLoad 误判。
  const treeRootRef = useRef(treeRoot)
  // B8: 在 useEffect 中同步 ref,避免在 render 期间写 ref 引发并发模式下的副作用问题
  useEffect(() => { treeRootRef.current = treeRoot }, [treeRoot])
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [deleteProgress, setDeleteProgress] = useState<DeleteProgressState | null>(null)

  // === 新增功能状态 ===
  // 拖拽上传
  const [dragOver, setDragOver] = useState(false)
  // 统一偏好与路径收藏（跨端漫游与集中管理）
  const filePrefs = useFileExplorerPreferences({
    scope: 'workspace',
    serverId: baseServerId,
    onToast: {
      success: (msg) => toastRef.current.success(msg),
      info: (msg) => toastRef.current.info(msg),
      warning: (msg) => toastRef.current.warning(msg),
    },
  })

  const sortField = filePrefs.sortField as SortField
  const sortDirection = filePrefs.sortOrder as SortDirection
  const toggleSort = filePrefs.handleSort as (field: SortField) => void
  const viewMode = filePrefs.viewMode
  const setViewMode = filePrefs.setViewMode
  const showHidden = filePrefs.showHidden
  const toggleShowHidden = filePrefs.toggleShowHidden
  const bookmarks = filePrefs.bookmarks

  // 文件属性对话框
  const [propertiesFile, setPropertiesFile] = useState<FileEntry | null>(null)
  const [statInfo, setStatInfo] = useState<FileStatInfo | null>(null)
  const [statLoading, setStatLoading] = useState(false)
  // 文件预览（文本编辑 / 图片/PDF/视频/音频/DOCX/表格/压缩包 / Hex，编辑在弹框内进行）
  const [previewFile, setPreviewFile] = useState<FileEntry | null>(null)
  const [previewRawBytes, setPreviewRawBytes] = useState<Uint8Array | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewChunked, setPreviewChunked] = useState(false)
  const [previewInitialMode, setPreviewInitialMode] = useState<'auto' | 'preview' | 'hex'>('auto')
  const [universalPreviewMode, setUniversalPreviewMode] = useState<UniversalViewerMode>('preview')
  useEffect(() => {
    if (!previewFile) {
      setUniversalPreviewMode('preview')
      return
    }
    setUniversalPreviewMode(
      resolveUniversalViewerMode({
        fileName: previewFile.name,
        data: previewRawBytes,
        initialMode: previewInitialMode,
        hasChunkedSource: previewChunked,
      }),
    )
  }, [previewFile, previewRawBytes, previewInitialMode, previewChunked])
  // 批量重命名 & 文件对比 (P2-17 / P2-15)
  const [batchRenameItems, setBatchRenameItems] = useState<BatchRenameTarget[] | null>(null)
  const [diffPair, setDiffPair] = useState<{ left: FileEntry; right: FileEntry; candidates: FileEntry[] } | null>(null)
  const [activeExternalEdits, setActiveExternalEdits] = useState<Array<{ sessionId: string; fileName: string; remotePath: string }>>([])
  // 目录树宽度（可调整）
  const [treeWidth, setTreeWidth] = useState(240)
  const resizeRef = useRef<{ startX: number; startWidth: number } | null>(null)
  // 保存当前 resize 监听器以便组件卸载时清理
  const resizeHandlersRef = useRef<{ move: ((ev: MouseEvent) => void) | null; up: (() => void) | null }>({ move: null, up: null })
  const isUnmountedRef = useRef(false)

  // 组件卸载时清理 resize 监听器，避免内存泄漏
  useEffect(() => {
    isUnmountedRef.current = false
    return () => {
      isUnmountedRef.current = true
      if (resizeHandlersRef.current.move) {
        document.removeEventListener('mousemove', resizeHandlersRef.current.move)
      }
      if (resizeHandlersRef.current.up) {
        // eslint-disable-next-line react-hooks/exhaustive-deps
        document.removeEventListener('mouseup', resizeHandlersRef.current.up)
      }
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      if (extractionAutoCloseTimerRef.current !== null) {
        window.clearTimeout(extractionAutoCloseTimerRef.current)
        extractionAutoCloseTimerRef.current = null
      }
      if (extractionProgressTimerRef.current !== null) {
        window.clearInterval(extractionProgressTimerRef.current)
        extractionProgressTimerRef.current = null
      }
      // 卸载时兜底结束挂起的交互确认 Promise，避免异步解压/写入流程永久悬空泄漏定时器
      if (pendingToolInstallRef.current) {
        const cur = pendingToolInstallRef.current
        pendingToolInstallRef.current = null
        cur.resolve(false)
      }
      if (pendingExtractConflictRef.current) {
        const cur = pendingExtractConflictRef.current
        pendingExtractConflictRef.current = null
        cur.resolve('cancel')
      }
      if (pendingOverwriteRef.current) {
        const cur = pendingOverwriteRef.current
        pendingOverwriteRef.current = null
        cur.resolve(false)
      }
    }
  }, [])



  // 点击其他地方关闭右键菜单
  // 注意两个坑（本项目其他浮层已踩过）：
  // 1. 文件模块渲染在 WorkspaceModuleModal 内，弹窗主体对 click 做了
  //    stopPropagation，挂 window/document 冒泡阶段的 click 监听永远收不到事件，
  //    必须用 document 捕获阶段；
  // 2. 部分 Radix 下拉 trigger 会在 pointerdown 上 preventDefault，导致后续
  //    click 不派发，因此用 pointerdown 而非 click/mousedown。
  useEffect(() => {
    if (!ctxMenu) return
    const close = (e: Event) => {
      // 右键按下另一个文件时先不关菜单：让 mousedown 的选中逻辑完整执行，
      // 菜单在 contextmenu（抬手）阶段再关闭并由新目标重新打开，符合 Windows 习惯。
      const target = e.target as HTMLElement | null
      const isRightDownOnFile =
        e.type === "pointerdown" &&
        (e as PointerEvent).button === 2 &&
        !!target?.closest?.("[data-file-path]")
      if (isRightDownOnFile) return
      if (ctxMenuRef.current && target && !ctxMenuRef.current.contains(target)) {
        setCtxMenu(null)
      }
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('contextmenu', close, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('contextmenu', close, true)
    }
  }, [ctxMenu])

  // 模块被隐藏（弹窗关闭/切换到其他模块）时收起右键菜单：
  // 菜单经 Portal 挂到 body，不会随模块隐藏而消失，需显式清理
  useEffect(() => {
    if (!isActive) setCtxMenu(null)
  }, [isActive])

  const fetchFiles = useCallback(async (path: string, _options?: { isRefresh?: boolean }) => {
    const reqId = ++fetchFilesReqIdRef.current
    setLoading(true)
    // D3: 切换目录时不立即清空 files,保留旧数据直到新数据到达,避免白屏闪烁
    setError(null)
    // 客户端超时兜底,避免 Rust 端 hang 死时右侧 spinner 永远转
    let timedOut = false
    const clientTimeoutId = window.setTimeout(() => {
      if (reqId !== fetchFilesReqIdRef.current) return // 已被新请求取代
      timedOut = true
      setError(`${t('fs_err_load_dir_timeout')}: ${path}`)
      setLoading(false)
    }, 35_000)
    try {
      const data = await sshService.listFiles(serverId, path)
      // 过期请求丢弃：用户已切换到其他目录
      if (timedOut || reqId !== fetchFilesReqIdRef.current) return
      setFiles(data)
      // 刷新后清理已不存在的选中项（重命名/删除/外部变更），避免对失效路径执行操作
      const present = new Set(data.map(f => f.path))
      setSelectedFiles(prev => (prev.length === 0 ? prev : prev.filter(p => present.has(p))))
      // 性能优化：不在列表加载路径同步更新 treeRoot（会触发整树深拷贝，阻塞渲染）
      // 树节点的子节点只在 loadNodeChildren（用户主动展开或祖先链加载）中更新
      treeLoadingRef.current.delete(path)
      // 异步更新树节点（不阻塞当前渲染帧），仅在节点已存在于树中时更新
      // 用 queueMicrotask 让出主线程，确保文件列表先渲染
      queueMicrotask(() => {
        setTreeRoot(prev => {
          if (!findTreeNode(prev, path)) return prev
          return updateTreeNode(prev, path, n => ({
            ...n,
            children: fileEntriesToTreeNodes(data),
            loaded: true,
            loading: false,
          }))
        })
      })
    } catch (err) {
      if (!timedOut && reqId === fetchFilesReqIdRef.current) {
        setError(err instanceof Error ? err.message : t('fs_err_load_list'))
        treeLoadingRef.current.delete(path)
        setTreeRoot(prev => {
          if (!findTreeNode(prev, path)) return prev
          return updateTreeNode(prev, path, n => ({ ...n, loading: false }))
        })
      }
    } finally {
      window.clearTimeout(clientTimeoutId)
      // 过期请求不重置 loading（新请求会管理自己的 loading 状态）
      if (!timedOut && reqId === fetchFilesReqIdRef.current) {
        setLoading(false)
        setOpeningPath(null)
      }
    }
  }, [serverId, t])

  // 工作台文件面板根容器（用于标识交互边界与协同焦点交接）
  const filesRootRef = useRef<HTMLDivElement>(null)
  // 文件列表滚动容器（虚拟滚动 + 框选共用）
  const scrollContainerRef = useRef<HTMLDivElement>(null)

  // 抽屉展开时接收来自工作台的显式聚焦请求，保证打开后无需二次点击即可 Ctrl+A 全选
  useEffect(() => {
    const onFocusFilesPanel = () => {
      if (!isActiveRef.current) return
      const activeEl = document.activeElement as HTMLElement | null
      if (
        activeEl?.closest?.(
          '[role="dialog"], [role="alertdialog"], [role="menu"]',
        ) ||
        activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement ||
        activeEl instanceof HTMLSelectElement ||
        activeEl?.isContentEditable
      ) {
        if (!activeEl?.classList?.contains('xterm-helper-textarea')) return
      }
      const focusTarget = scrollContainerRef.current ?? filesRootRef.current
      focusTarget?.focus({ preventScroll: true })
    }
    window.addEventListener('qshell:focus-files-panel', onFocusFilesPanel)
    return () => {
      window.removeEventListener('qshell:focus-files-panel', onFocusFilesPanel)
    }
  }, [])

  // 重置文件列表滚动位置（虚拟滚动必须显式重置，对齐 sftp-panel 的做法）。
  // 根因：模块弹窗隐藏时外层容器被加上 display:none，浏览器会把滚动容器的
  // scrollTop 静默归零且不派发 scroll 事件，而 virtualizer 内部的 scrollOffset
  // 仍是旧值；恢复显示后 virtualizer 按旧 offset 计算可见范围，会把第一个
  // 可见项的 start 渲染成顶部 spacer，导致首行上方出现大片空白、整体行被推下去，
  // 且因没有 scroll 事件产生，该错位不会自愈。
  // 恢复显示时上一份内容仍在 DOM 中（保活渲染），容器可滚动，此时先挪开 1px
  // 再于下一帧归零，强制产生真实的 scroll 事件，把内部 offset 同步回 0。
  // 注意：必须声明在 navigateTo 之前——navigateTo 的依赖数组在渲染时同步求值，
  // 后置声明会触发 TDZ（Cannot access before initialization）。
  const resetListScroll = useCallback((forceSync = false) => {
    const el = scrollContainerRef.current
    if (!el) return
    if (el.scrollTop !== 0) {
      el.scrollTo({ top: 0 })
      return
    }
    if (forceSync && el.scrollHeight > el.clientHeight + 1) {
      el.scrollTo({ top: 1 })
      requestAnimationFrame(() => {
        scrollContainerRef.current?.scrollTo({ top: 0 })
      })
    }
  }, [])

  // 乐观导航：0ms 立即更新目标路径并开始拉取，消除 React 生命周期等待与感官延迟
  const navigateTo = useCallback((targetPath: string) => {
    if (!targetPath) return
    setOpeningPath(targetPath)
    lastFetchedPathRef.current = targetPath
    setCurrentPath(targetPath)
    // 切换目录必须清空选中集：否则在 A 目录选中的文件会残留到 B 目录，
    // 按 Delete / 右键删除时会删掉上一目录的文件（误删远端数据的直接来源）
    setSelectedFiles([])
    lastSelectedIndexRef.current = -1
    // 切换目录后回到顶部：否则新目录会保留上一目录的滚动偏移
    // （旧内容此刻仍在 DOM 中，scrollTo 能产生 scroll 事件同步 virtualizer 内部状态）
    resetListScroll()
    void fetchFiles(targetPath)
  }, [fetchFiles, resetListScroll])

  // 读取终端上报的当前工作目录并做路径规范化（不含存在性校验）。
  // 解析链路（terminal.tsx 侧）：OSC 7 > Shell 标题(OSC 0/2)路径提取 > cd 命令推导 > home。
  // 与 resolveTerminalDir 拆分：本函数开销小，供实时跟随轮询做「目录是否变化」快速判断，
  // 避免每次轮询都发起 statInfo。
  const getTerminalCwdCandidate = useCallback(async (): Promise<string | null> => {
    let candidate: string | null = null
    try {
      const asyncCwd = await getTerminalCwdPropRef.current?.()
      if (typeof asyncCwd === 'string' && asyncCwd.trim()) candidate = asyncCwd.trim()
    } catch {
      // 探测异常静默回退
    }
    if (!candidate || !isAbsolutePath(candidate)) return null

    // Windows 目标：终端上报原生盘符路径（C:\Users\foo），文件模块使用
    // POSIX 风格（/C:/Users/foo，后端会再转回 Windows 路径），需对齐
    if (isWindows && /^[a-zA-Z]:[\\/]/.test(candidate)) {
      candidate = `/${candidate.replace(/\\/g, '/')}`
    }
    // 去掉末尾斜杠（根目录除外），与目录树/列表路径表示保持一致
    if (candidate.length > 1 && candidate.endsWith('/')) {
      candidate = candidate.replace(/\/+$/, '')
    }
    return candidate
  }, [isWindows])

  // 完整解析终端目录：候选路径经 statInfo 校验（含符号链接解析），失败返回 null（回退 home）。
  const resolveTerminalDir = useCallback(async (): Promise<string | null> => {
    const candidate = await getTerminalCwdCandidate()
    if (!candidate) return null

    // 校验目录真实存在且为目录，避免把终端标题解析误差导航过去；
    // 符号链接目录解析为绝对目标后再用（cd 进入软链目录的常见场景）
    try {
      const info = await sshService.statInfo(serverId, candidate)
      if (info?.type === 'directory') return candidate
      if (info?.type === 'symbolic link' && info.symlinkTarget) {
        const target = info.symlinkTarget.trim()
        if (!target) return null
        const parent = candidate.slice(0, candidate.lastIndexOf('/')) || '/'
        const resolved = isAbsolutePath(target)
          ? target
          : resolveRelativePath(parent, target)
        const verify = await sshService.statInfo(serverId, resolved).catch(() => null)
        if (verify?.type === 'directory') return resolved
      }
    } catch {
      // stat 失败（路径不存在/无权限）静默回退 home
    }
    return null
  }, [serverId, getTerminalCwdCandidate])

  const loadNodeChildren = useCallback(async (nodePath: string, force = false) => {
    if (treeLoadingRef.current.has(nodePath) && !force) return

    // 从 ref 同步读取最新树状态,不依赖 setState updater 的副作用
    // (React 18 并发模式下 updater 在下次渲染才执行,canLoad 不会被同步设置)
    const currentRoot = treeRootRef.current
    const node = findTreeNode(currentRoot, nodePath)
    if (!node || node.loading) return
    if (node.loaded && !force) return

    // 请求序号：force 重载与进行中的同路径请求并发时，只允许最后一次响应写入树
    const reqId = (treeReqIdRef.current.get(nodePath) || 0) + 1
    treeReqIdRef.current.set(nodePath, reqId)

    treeLoadingRef.current.add(nodePath)
    setTreeRoot(prev => {
      const n = findTreeNode(prev, nodePath)
      if (!n) return prev
      return updateTreeNode(prev, nodePath, x => ({ ...x, loading: true }))
    })

    // 客户端超时兜底:Rust 端 `execute` 虽然包了 30s timeout,
    // 但若 SSH 半死不活(网络分区/russh 内部未检测断连)导致 Promise 永不 settle,
    // 前端也强制清状态,避免左侧 spinner 永远转。
    let timedOut = false
    const clientTimeoutId = window.setTimeout(() => {
      timedOut = true
      treeLoadingRef.current.delete(nodePath)
      setTreeRoot(prev => {
        const n = findTreeNode(prev, nodePath)
        if (!n) return prev
        return updateTreeNode(prev, nodePath, x => ({
          ...x,
          loaded: true,
          loading: false,
        }))
      })
      setError(`${t('fs_err_load_dir_timeout')}: ${nodePath}`)
    }, 35_000)

    let children: TreeNode[] = []
    try {
      const data = await sshService.listFiles(serverId, nodePath)
      if (timedOut || treeReqIdRef.current.get(nodePath) !== reqId) return
      children = fileEntriesToTreeNodes(data)
    } catch (err) {
      if (!timedOut && treeReqIdRef.current.get(nodePath) === reqId) {
        setError(err instanceof Error ? err.message : t('fs_err_load_tree'))
      }
    } finally {
      window.clearTimeout(clientTimeoutId)
      if (!timedOut && treeReqIdRef.current.get(nodePath) === reqId) {
        treeLoadingRef.current.delete(nodePath)
        setTreeRoot(prev => {
          const n = findTreeNode(prev, nodePath)
          if (!n) return prev
          return updateTreeNode(prev, nodePath, x => ({
            ...x,
            children,
            loaded: true,
            loading: false,
          }))
        })
      }
    }
  }, [serverId, t])

  // 初始化：加载根目录 + 解析用户主目录 + 顺序展开祖先节点
  // 保活模式下：等待 isConnected 变为 true 后才执行首次加载
  // 注意：cleanup 中重置 filesInitializedRef，确保 React StrictMode 双执行时
  // 第二次 effect 能正常重新初始化（否则第一次 init 被 cancelled、第二次被 ref 拦截，
  // 导致 currentPath 永不设置、右侧文件列表不刷新）
  useEffect(() => {
    if (!effectiveConnected || isTelnet || isNetwork) return
    // 惰性加载：非 SFTP 协议（独立 FTP/FTPS）只有当用户真正展开/激活文件面板时才建立连接与加载，避免打扰纯终端会话
    if (isFtpBackend && !isActive) return
    if (filesInitializedRef.current) return
    filesInitializedRef.current = true
    // 新会话重置终端目录跟随标记：重连后允许重新跟随新 shell 的目录
    lastRawTerminalCwdRef.current = null
    lastAppliedTerminalDirRef.current = null
    setFilesInitDone(false)
    let cancelled = false
    // 重置状态
    setExpandedPaths(new Set(['/']))
    treeLoadingRef.current.clear()
    setTreeRoot({ path: '/', name: '/', children: [], loaded: false, loading: true })

    const init = async () => {
      // 1. 先加载根目录树
      try {
        const rootData = await sshService.listFiles(serverId, '/')
        if (cancelled) return
        setTreeRoot({
          path: '/',
          name: '/',
          children: fileEntriesToTreeNodes(rootData),
          loaded: true,
          loading: false,
        })
        // 同步更新 ref,使后续 loadNodeChildren 能立即读到最新树状态
        treeRootRef.current = {
          path: '/',
          name: '/',
          children: fileEntriesToTreeNodes(rootData),
          loaded: true,
          loading: false,
        }
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : t('fs_err_load_root'))
        setTreeRoot(prev => ({ ...prev, loading: false }))
        // 根目录加载失败时，仍然尝试解析 home 并设置 currentPath
      }

      // 2. 解析用户主目录(15s 超时,防止 SSH execute hang 导致 init 卡死；FTP 直接使用 '/')
      let home = '/'
      if (!isFtpBackend) {
        let homeTimeoutId: ReturnType<typeof setTimeout> | undefined
        try {
          const homePromise = sshService.getHomeDirectory(serverId)
          const resolved = await Promise.race([
            homePromise,
            new Promise<string>((_, reject) =>
              { homeTimeoutId = setTimeout(() => reject(new Error('timeout')), 15_000) }
            ),
          ])
          if (cancelled) return
          if (resolved && resolved !== '/') {
            home = resolved
          }
        } catch {
          // 解析失败/超时则使用 /
        } finally {
          if (homeTimeoutId) clearTimeout(homeTimeoutId)
        }
      }

      if (cancelled) return
      setCurrentPath(home)

      // 3. 如果 home 不是根目录,展开所有祖先 + home,并顺序加载
      if (home !== '/') {
        const parts = home.split('/').filter(Boolean)
        const ancestors: string[] = []
        let acc = ''
        for (const part of parts) {
          acc += '/' + part
          ancestors.push(acc)
        }
        setExpandedPaths(prev => {
          const next = new Set(prev)
          ancestors.forEach(p => next.add(p))
          return next
        })
        // 顺序加载每一层祖先,确保父节点先加载完,子节点才存在于树中
        for (const ancestorPath of ancestors) {
          if (cancelled) break
          await loadNodeChildren(ancestorPath)
        }
      }

      // init 完成：通知"激活直达"逻辑可以安全导航。
      // 早于此的导航会被上面的 setCurrentPath(home) 覆盖，必须等这一步
      if (!cancelled) setFilesInitDone(true)
    }
    init()
    return () => {
      cancelled = true
      // 重置初始化标记：
      // 1. React StrictMode 双执行：第一次 effect 被 cleanup 取消（cancelled=true），
      //    重置 ref 让第二次 effect 能正常重新初始化
      // 2. 依赖变化（isConnected 断开→重连）：重置 ref 允许重连后重新加载文件列表
      filesInitializedRef.current = false
    }
  }, [effectiveConnected, isFtpBackend, isActive, serverId, loadNodeChildren, isTelnet, isNetwork, t])

  // 终端目录跟随（与成熟产品一致）：OSC 7 / 标题 / cd 拦截触发即时推送跟随，
  // 800ms 轮询作为兜底（覆盖无 OSC 7 的 shell、漏报等场景）。
  // 1. 触发时机为"面板激活"而非连接建立时——此刻终端已运行良久，OSC 7/标题追踪的
  //    cwd 一定就绪；连接时立即解析大概率只能拿到 home 兜底值；
  // 2. filesInitDone 守卫：init 未完成时导航会被 init 的 setCurrentPath(home) 覆盖，
  //    等 init 置位后本 effect 会因依赖变化自动重跑，补上直达；
  // 3. lastRawTerminalCwdRef / lastAppliedTerminalDirRef 双守卫：
  //    - 终端目录没变时保留用户的手动导航，不被拽回；
  //    - 快速通道只在原始 cwd 变化时才发起 statInfo 校验，避免每轮空转打后端；
  // 4. 重连时 init 重置两个标记，允许重新直达。
  useEffect(() => {
    if (!isActive || !isConnected || isTelnet || isNetwork) {
      if (!isActive) {
        wasActiveForCwdSyncRef.current = false
      }
      return
    }
    if (!filesInitDone) return
    let disposed = false
    let inFlight = false
    const enteringFiles = !wasActiveForCwdSyncRef.current
    wasActiveForCwdSyncRef.current = true

    const followTerminalDir = async (forceSyncOnEntry = false) => {
      if (disposed || inFlight) return
      inFlight = true
      try {
        // 快速通道：仅在后台轮询期间跳过未变化的 cwd，以免干扰用户在文件面板内的手动浏览；
        // 但每次用户从终端切入/展开「文件」面板时，强制与终端当前工作目录对齐
        const candidate = await getTerminalCwdCandidate()
        if (disposed || !candidate) return
        if (!forceSyncOnEntry && candidate === lastRawTerminalCwdRef.current) return
        lastRawTerminalCwdRef.current = candidate

        const dir = await resolveTerminalDir()
        if (disposed || !dir) return
        if (!forceSyncOnEntry && dir === lastAppliedTerminalDirRef.current) return
        lastAppliedTerminalDirRef.current = dir
        if (dir !== currentPathRef.current) {
          navigateTo(dir)
        }
      } catch {
        // 探测异常静默，等待下一轮
      } finally {
        inFlight = false
      }
    }

    void followTerminalDir(enteringFiles) // 进入文件面板时强制同步到当前终端所在目录
    // 主通道：订阅终端 cwd 变化推送，即时跟随
    const unsubscribe = subscribeTerminalCwdRef.current?.(() => {
      void followTerminalDir(false)
    })
    // 兜底：800ms 轮询（覆盖推送漏报的 shell）
    const interval = window.setInterval(() => {
      void followTerminalDir(false)
    }, 800)
    return () => {
      disposed = true
      unsubscribe?.()
      window.clearInterval(interval)
    }
  }, [isActive, isConnected, isTelnet, isNetwork, filesInitDone, getTerminalCwdCandidate, resolveTerminalDir, navigateTo])

  // 当 currentPath 变化时加载文件列表（跳过已由 navigateTo 同步发起的请求）
  useEffect(() => {
    if (currentPath && lastFetchedPathRef.current !== currentPath) {
      lastFetchedPathRef.current = currentPath
      fetchFiles(currentPath)
    }
  }, [currentPath, fetchFiles])

  // 当 currentPath 变化时,顺序展开并加载左侧目录树的祖先节点
  // （用户在右侧进入子目录或初始化打开 home 时,左侧目录树跟随展开）
  // 性能优化：祖先链加载不阻塞右侧文件列表渲染，延迟到下一帧执行
  useEffect(() => {
    if (!treeRoot.loaded) return
    if (!currentPath || currentPath === '/') return
    const parts = currentPath.split('/').filter(Boolean)
    const ancestors: string[] = []
    let acc = ''
    for (const part of parts) {
      acc += '/' + part
      ancestors.push(acc)
    }
    setExpandedPaths(prev => {
      const next = new Set(prev)
      ancestors.forEach(p => next.add(p))
      return next
    })
    let cancelled = false
    const loadAncestorsSequentially = async () => {
      // 顺序加载:每层加载完成后下一层的父节点才存在于树中
      for (const ancestorPath of ancestors) {
        if (cancelled) break
        await loadNodeChildren(ancestorPath)
      }
    }
    // 用 setTimeout(0) 让出当前渲染帧，确保右侧文件列表先渲染再后台加载树
    // 这样用户进入目录时右侧能立即显示，左侧目录树稍后异步更新
    const timer = setTimeout(() => {
      void loadAncestorsSequentially()
    }, 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [currentPath, loadNodeChildren, treeRoot.loaded])

  const recordPendingTransferMeta = useCallback((fileName: string, meta: RegisteredTransferMeta) => {
    if (!fileName) return
    const now = Date.now()
    const map = pendingTransferMetaRef.current
    if (map.size > 64) {
      for (const [key, items] of map) {
        const fresh = items.filter((i) => now - i.ts < 60_000)
        if (fresh.length === 0) map.delete(key)
        else if (fresh.length !== items.length) map.set(key, fresh)
      }
    }
    const list = map.get(fileName) || []
    list.push({ ...meta, ts: now })
    map.set(fileName, list)
  }, [])

  // 监听传输进度与统一队列同步
  useEffect(() => {
    if (!isActive) {
      setPackingTarget(null)
    }
  }, [isActive])

  useEffect(() => {
    const releaseQueue = acquireTransferQueueListeners(sshService)
    const registeredIds = registeredTransferIdsRef.current
    const unsub = sshService.onTransferProgress((data) => {
      if (data.phase !== 'packing' && data.phase !== 'packed' && data.totalType !== 'manifest') {
        if (!registeredIds.has(data.transferId)) {
          const map = pendingTransferMetaRef.current
          const list = map.get(data.fileName)
          if (list && list.length > 0) {
            const meta = list.shift()!
            if (list.length === 0) map.delete(data.fileName)
            if (registeredIds.size >= 500) {
              registeredIds.clear()
            }
            registeredIds.add(data.transferId)
            const { ts: _ts, ...cleanMeta } = meta
            registerTransferMeta(data.transferId, cleanMeta)
          }
        }
      }
      // 文件页只消费当前模块发起归档下载的打包阶段；避免跨标签误弹弹窗。
      if (!isActiveRef.current) return
      if (data.type !== 'download') return
      if (activeArchivePackingCountRef.current <= 0) return
      if (data.phase === 'packing') {
        setPackingTarget({ name: data.fileName || '', fileCount: data.total || 0 })
        return
      }
      if (data.phase === 'packed') {
        setPackingTarget(null)
        return
      }
      if (data.done) {
        setPackingTarget(null)
        return
      }
    })
    // 目录传输部分成功：按 serverId 过滤，避免把 SFTP 面板的传输提示到本模块
    const unsubFailures = sshService.onTransferFailures((data) => {
      if (!isActiveRef.current || data.serverId !== serverId) return
      if (!data.failures || data.failures.length === 0) return
      const first = data.failures[0]
      toastRef.current.error(
        first
          ? tRef.current('files_ui_partial_complete_detail', {
              succeeded: data.succeeded,
              failed: data.failures.length,
              path: first.path,
              error: friendlyError(first.error).message,
            })
          : tRef.current('files_ui_partial_complete', {
              succeeded: data.succeeded,
              failed: data.failures.length,
            }),
        6000,
      )
    })
    return () => {
      releaseQueue()
      unsub?.()
      unsubFailures?.()
    }
  }, [serverId])

  // === 拖拽上传 ===
  const handleUpload = useCallback(async (selectedPaths: string[]) => {
    setTransferLoading('upload')
    // 本模块拿不到后端 transferId，用进出计数让「关闭窗口」能拦截正在进行的传输
    sshService.beginBusyOperation()
    const baseDir = currentPath === '/' ? '' : currentPath.replace(/\/+$/, '')
    for (const localPath of selectedPaths) {
      const name = localPath.split(/[/\\]/).pop() || ''
      if (!name) continue
      recordPendingTransferMeta(name, {
        source: 'workspace',
        serverId,
        serverName: serverDisplayName,
        localPath,
        remotePath: `${baseDir}/${name}`,
        protocol: queueProtocol,
        filterSummary: transferFilterSummary,
        fileName: name,
      })
    }
    try {
      const result = await sshService.uploadFromPaths(
        serverId,
        currentPath,
        selectedPaths,
        undefined,
        sftpTransferConcurrency,
      )
      if (result.success && result.results) {
        const failed = result.results.filter((r) => !r.success)
        const successCount = result.results.filter((r) => r.success).length
        if (failed.length > 0) {
          setError(`${t('fs_err_upload')}: ${failed.map((r) => r.fileName).join(', ')}`)
        } else if (successCount === 0) {
          // 空目录没有任何文件条目，不能报“上传完成”
          toastRef.current.warning(t('files_ui_upload_empty'))
        } else {
          // E6: 上传完成 toast 提示
          toastRef.current.success(t('files_ui_upload_complete_count', { count: successCount }))
        }
        fetchFiles(currentPath, { isRefresh: true })
        if (expandedPaths.has(currentPath)) {
          loadNodeChildren(currentPath, true)
        }
      } else if (!result.success && !isUserCanceledError(result.error)) {
        setError(`${t('fs_err_upload')}: ${result.error || t('common_unknown_error')}`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('fs_err_upload'))
    } finally {
      sshService.endBusyOperation()
      setTransferLoading(null)
    }
  }, [serverId, serverDisplayName, queueProtocol, transferFilterSummary, recordPendingTransferMeta, currentPath, fetchFiles, loadNodeChildren, expandedPaths, t, sftpTransferConcurrency])

  // === 原生文件选择器上传（调用系统自带资源管理器）===
  const handleNativeUpload = useCallback(async (directory: boolean = false) => {
    try {
      const selected = await openDialog({
        multiple: true,
        directory,
        title: directory ? t('fs_select_upload_folder') : t('fs_select_upload_file'),
      })
      if (!selected) return // 用户取消

      const paths = Array.isArray(selected) ? selected : [selected]
      if (paths.length === 0) return

      await handleUpload(paths)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('fs_err_select_file'))
    }
  }, [handleUpload, t])

  useEffect(() => {
    // 保活的隐藏工作台不注册 WebView 全局拖拽事件，避免工作台越多监听器越多。
    if (!isActive) {
      setDragOver(false)
      return
    }
    const webview = getCurrentWebview()
    let disposed = false
    let unlisten: (() => void) | undefined
    void webview.onDragDropEvent((event) => {
      if (event.payload.type === 'enter' || event.payload.type === 'over') {
        setDragOver(true)
      } else if (event.payload.type === 'drop') {
        setDragOver(false)
        const paths = event.payload.paths
        if (paths && paths.length > 0) {
          // Windows + WebView2 拖拽文件夹时会生成 inputFiles.lst 临时文件,
          // 无法获取文件夹真实路径,需过滤并提示用户用"上传文件夹"按钮
          const realPaths = paths.filter(p => !p.toLowerCase().endsWith('inputfiles.lst'))
          if (realPaths.length === 0) {
            setError(t('fs_err_folder_unsupported'))
          } else {
            void handleUpload(realPaths)
          }
        }
      } else if (event.payload.type === 'leave') {
        setDragOver(false)
      }
    }).then((cleanup) => {
      if (disposed) cleanup()
      else unlisten = cleanup
    }).catch((err) => {
      console.error('[FilesModule] Failed to register drag/drop listener:', err)
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [handleUpload, isActive, t])

  // === 列排序 ===
  // D5: 使用 useDeferredValue 对搜索输入做 debounce,避免大量文件时每次按键触发重排卡顿
  const deferredSearch = useDeferredValue(searchQuery)
  const sortedFiles = useMemo(() => {
    const filtered = files.filter(f => {
      if (!showHidden && f.name !== '..' && f.name !== '.' && f.name.startsWith('.')) return false
      if (deferredSearch && !f.name.toLowerCase().includes(deferredSearch.toLowerCase())) return false
      return true
    })
    return [...filtered].sort((a, b) => {
      // 目录始终排在前面
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
      let cmp = 0
      switch (sortField) {
        case 'name': cmp = a.name.localeCompare(b.name); break
        case 'size': cmp = a.size - b.size; break
        case 'modifiedTime': cmp = a.modifiedTime.localeCompare(b.modifiedTime); break
      }
      return sortDirection === 'asc' ? cmp : -cmp
    })
  }, [files, deferredSearch, sortField, sortDirection, showHidden])

  // 关闭显示隐藏文件时，立即剔除选中的隐藏条目（保留 '..' 豁免规则）
  useEffect(() => {
    if (showHidden) return
    setSelectedFiles((prev) => {
      if (prev.length === 0) return prev
      const filtered = prev.filter((p) => {
        const name = p.split('/').pop() || ''
        return name === '..' || name === '.' || !name.startsWith('.')
      })
      return filtered.length === prev.length ? prev : filtered
    })
  }, [showHidden])

// toggleSort provided by useFileExplorerPreferences

  const rowVirtualizer = useVirtualizer({
    count: sortedFiles.length,
    getScrollElement: () => scrollContainerRef.current,
    // 紧凑行高初值（text-sm 20px + py-1×2 8px + 边框 1px ≈ 29px，动态测量会自动校正）
    // 文件列表行固定高度 36px，与 SFTP 面板 h-9 严格对齐
    estimateSize: () => 36,
    overscan: 10,
  })

  // ── 框选（marquee）多选：空白处左键拖动框选文件（Ctrl+拖动追加） ──
  const {
    marquee: fileMarquee,
    onMouseDown: handleFileMarqueeMouseDown,
    consumeMarqueeClick: consumeFileMarqueeClick,
  } = useMarqueeSelection({
    itemSelector: '[data-file-path]',
    dragHandleSelector: '[data-drag-handle="true"]',
    getItemId: (el) => el.dataset.filePath!,
    getSelection: () => new Set(selectedFiles),
    setSelection: (ids) => setSelectedFiles(Array.from(ids)),
    containerRef: scrollContainerRef,
  })

  // 框选拖拽激活时取消悬而未决的“再次点击重命名”，避免拖拽释放误触发重命名
  useEffect(() => {
    if (fileMarquee) pendingRenameRef.current = null
  }, [fileMarquee])

  // 模块重新显示（从终端切回文件/再次打开弹窗）时同步虚拟滚动内部偏移，
  // 避免顶部出现空白 spacer、首行被推下去
  useEffect(() => {
    if (!isActive) return
    resetListScroll(true)
  }, [isActive, resetListScroll])


  // === 目录树宽度调整 ===
  const startResize = (e: React.MouseEvent) => {
    // 只响应左键
    if (e.button !== 0) return
    e.preventDefault()
    resizeRef.current = { startX: e.clientX, startWidth: treeWidth }
    const onMouseMove = (ev: MouseEvent) => {
      if (!resizeRef.current) return
      const delta = ev.clientX - resizeRef.current.startX
      const newWidth = Math.max(160, Math.min(480, resizeRef.current.startWidth + delta))
      setTreeWidth(newWidth)
    }
    const onMouseUp = () => {
      resizeRef.current = null
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
      resizeHandlersRef.current.move = null
      resizeHandlersRef.current.up = null
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    // 保存到 ref 以便组件卸载时清理
    resizeHandlersRef.current.move = onMouseMove
    resizeHandlersRef.current.up = onMouseUp
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  // 展开/折叠目录节点
  const toggleTreeNode = (nodePath: string) => {
    navigateTo(nodePath)
    const node = findTreeNode(treeRoot, nodePath)
    const isExpanded = expandedPaths.has(nodePath)

    if (isExpanded) {
      if (node?.loading) return
      if (node && !node.loaded) {
        void loadNodeChildren(nodePath)
        return
      }
      setExpandedPaths(prev => {
        const next = new Set(prev)
        next.delete(nodePath)
        return next
      })
      return
    }

    setExpandedPaths(prev => new Set(prev).add(nodePath))
    if (!node?.loaded) {
      void loadNodeChildren(nodePath)
    }
  }

  const formatSize = (bytes: number) => {
    if (bytes === 0) return '-'
    if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GB`
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MB`
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${bytes} B`
  }

  const permissionBadge = (perm?: string) => <PermissionBadge perm={perm} />

  // 判断文件是否可在预览弹框内编辑：文本类扩展名且不超 5MB（二进制扩展名拦截，避免加载乱码）
  const isEditableFile = (file: FileEntry): boolean => {
    const ext = file.name.split('.').pop()?.toLowerCase() || ''
    if (BINARY_EXT_SET.has(ext) && !TEXT_EXT_SET.has(ext)) return false
    return file.size <= INLINE_EDIT_MAX_BYTES
  }

  // 分块十六进制按需加载回调（保持引用稳定以保留 HexViewer 页缓存）
  const previewPath = previewFile?.path
  const handleLoadPreviewRange = useCallback(
    async (offset: number, len: number): Promise<Uint8Array> => {
      if (!previewPath) return new Uint8Array(0)
      const chunk = await sshService.readFileChunk(serverId, previewPath, offset, len)
      return base64ToBytes(chunk.dataBase64)
    },
    [serverId, previewPath],
  )

  // 应用解码结果到编辑器状态（refs 供异步保存逻辑读取最新值）
  const applyDecodedText = (text: string, encoding: string, eol: TextEol, hasBom: boolean, autoDetected = false) => {
    editFileEncodingRef.current = encoding
    editFileEolRef.current = eol
    editFileHasBomRef.current = hasBom
    // 自动检测兜底得到的编码（GB18030 等）不可靠，保存前需用户确认
    autoDetectedEncodingRef.current = autoDetected
    encodingSaveAckRef.current = false
    setEditFileEncoding(encoding)
    setEditFileEol(eol)
    setEditFileHasBom(hasBom)
    initialEditContentRef.current = text
    editDirtyRef.current = false
    setEditDirty(false)
    setEditContent(text)
  }

  // 统一的文件查看器：预览 + 编辑一体（与 SFTP 面板一致），支持 Hex / 10MB+ 分块 Hex。
  // mode='edit' 直接进入编辑态（双击/F4/右键编辑）；'preview' 进入预览态（右键预览/大文件降级）。
  const openViewer = async (file: FileEntry, mode: 'preview' | 'edit') => {
    // 请求序号：连续快速打开多个文件时，只允许最后一次请求写入编辑器状态
    const reqId = ++viewerReqIdRef.current
    const kind = getFileKind(file.name)
    const useChunkedHex = kind === 'binary' && file.size > CHUNKED_HEX_THRESHOLD_BYTES
    const maxSize = isFtpBackend || transferProtocol === 'scp' ? 10 * 1024 * 1024 : 100 * 1024 * 1024
    if (!useChunkedHex && file.size > maxSize) {
      toastRef.current.warning(`${t('fs_preview_too_large')} (${t('fs_preview_download_hint')})`)
      return
    }
    // B7: 符号链接的 size 字段并不可信(可能为 0 或指向目标大小),
    // 且编辑符号链接会破坏链接关系,这里直接禁止编辑符号链接
    let editable = kind === 'text' && isEditableFile(file)
    if (file.permissions?.startsWith('l')) {
      if (mode === 'edit') {
        toastRef.current.warning(t('files_ui_edit_symlink_unsupported'))
        return
      }
      editable = false
    }
    if (mode === 'edit' && !editable) {
      // 大文件/二进制扩展名：编辑降级为只读预览
      toastRef.current.warning(
        file.size > INLINE_EDIT_MAX_BYTES
          ? `${t('fs_err_file_too_large')} (${formatSize(file.size)})`
          : t('files_ui_edit_type_unsupported'),
      )
      mode = 'preview'
    }
    initialEditContentRef.current = ''
    editDirtyRef.current = false
    setEditDirty(false)
    setEditContent('')
    if (useChunkedHex) {
      setPreviewFile(file)
      setPreviewChunked(true)
      setPreviewInitialMode('hex')
      setPreviewRawBytes(null)
      setPreviewError(null)
      setPreviewLoading(false)
      setViewerMode('preview')
      setViewerEditable(false)
      return
    }
    setPreviewFile(file)
    setPreviewChunked(false)
    setPreviewInitialMode(kind === 'binary' ? 'hex' : 'auto')
    setPreviewLoading(true)
    setPreviewError(null)
    setPreviewRawBytes(null)
    setViewerMode(mode)
    setViewerEditable(false) // 待文本解码成功后再置位，避免二进制内容闪现编辑态
    try {
      const base64 = await sshService.readBinaryFile(serverId, file.path)
      // 过期响应直接丢弃：用户已打开另一个文件，不能覆盖新文件的编辑内容
      if (reqId !== viewerReqIdRef.current) return
      const bytes = base64ToBytes(base64)
      setPreviewRawBytes(bytes)
      if (editable) {
        // 解码 + 编码检测（自动检测不准时可在弹框内手动切换编码重新打开）
        const decoded = decodeTextFile(bytes)
        if (isBinaryContent(decoded.text)) {
          // 文本扩展名但实际是二进制内容：降级为预览态并切入 Hex 视图
          if (mode === 'edit') {
            toastRef.current.warning(t('files_ui_binary_preview_only'))
          }
          setViewerEditable(false)
          setViewerMode('preview')
          setPreviewInitialMode('hex')
        } else {
          // 仅 GB18030 兜底属于“自动检测猜测”，保存前需用户确认
          applyDecodedText(decoded.text, decoded.encoding, decoded.eol, decoded.hasBom, decoded.encoding === 'gb18030')
          setViewerEditable(true)
          setViewerMode(mode)
          setPreviewInitialMode('auto')
        }
      } else if (kind === 'text') {
        const sample = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 4096))
        if (isBinaryContent(sample)) {
          setPreviewInitialMode('hex')
        }
      }
    } catch (e) {
      if (reqId === viewerReqIdRef.current) {
        setPreviewError((e as Error).message || t('fs_preview_failed'))
      }
    } finally {
      if (reqId === viewerReqIdRef.current) setPreviewLoading(false)
    }
  }

  // 文件预览：不论是文档、多媒体还是文本/日志文件，统一在预览弹框中浏览
  const openPreview = (file: FileEntry) => {
    void openViewer(file, 'preview')
  }

  // 文件编辑：与预览共用同一弹框，直接进入编辑态
  const openEditor = (file: FileEntry) => {
    void openViewer(file, 'edit')
  }

  // 使用外部编辑器打开远程文件并自动回传同步 (P2-25)
  const handleStartExternalEdit = useCallback(
    async (file: FileEntry, editorCmd: string = 'default') => {
      const maxBytes = externalEditMaxSizeMb === 0 ? 0 : externalEditMaxSizeMb * 1024 * 1024
      if (maxBytes > 0 && typeof file.size === 'number' && file.size > maxBytes) {
        const sizeMb = (file.size / (1024 * 1024)).toFixed(2)
        toastRef.current.warning(
          t('sftp_ui_ext_edit_file_too_large', { sizeMb, maxMb: externalEditMaxSizeMb }),
        )
        return
      }
      try {
        toastRef.current.info(t('sftp_ui_ext_edit_starting'))
        const session = await sshService.startExternalEdit(
          serverId,
          file.path,
          editorCmd,
          maxBytes,
        )
        toastRef.current.success(
          t('sftp_ui_ext_edit_opened', { fileName: session.fileName }),
        )
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        toastRef.current.error(t('sftp_ui_ext_edit_start_failed', { error: msg }))
      }
    },
    [serverId, externalEditMaxSizeMb, t],
  )

  // 监听外部编辑器保存同步事件：自动刷新当前目录
  useEffect(() => {
    if (!isActive || !backend?.files?.onExternalFileSynced) return
    const unlisten = backend.files.onExternalFileSynced((payload) => {
      if (payload.serverId !== serverId) return
      toastRef.current.success(tRef.current('sftp_ui_ext_edit_synced', { fileName: payload.fileName }))
      const activeDir = currentPathRef.current
      if (activeDir) {
        void fetchFiles(activeDir, { isRefresh: true })
      }
    })
    return () => {
      unlisten?.()
    }
  }, [isActive, serverId, fetchFiles])

  // 活跃外部编辑会话：监听后端广播的启动/停止事件，支持在本模块内停止 watcher。
  // 这样即便未打开 SFTP 面板，从 Files 启动的外部编辑也不会成为无人管理的孤儿会话。
  useEffect(() => {
    // 非 Tauri 环境（浏览器预览 / Vitest）没有 window.__TAURI_INTERNALS__，
    // @tauri-apps/api/event 的 listen() 会同步抛 TypeError。此处必须在注册前拦截，
    // 否则会产生未处理的 Promise rejection 并污染整个测试进程。
    if (!isTauri) return
    let disposed = false
    let unlistenStarted: (() => void) | undefined
    let unlistenStopped: (() => void) | undefined

    void (async () => {
      // 初始加载当前服务器的活跃会话
      try {
        const list = await backend?.files?.listActiveExternalEdits?.()
        if (disposed || !Array.isArray(list)) return
        setActiveExternalEdits(
          list
            .filter((s) => s && s.serverId === serverId)
            .map((s) => ({ sessionId: s.sessionId, fileName: s.fileName, remotePath: s.remotePath })),
        )
      } catch {
        // 后端暂不可用（启动竞态 / 断连），保持空列表即可，不影响文件模块本身
      }

      try {
        const { listen } = await import('@tauri-apps/api/event')
        if (disposed) return
        const results = await Promise.allSettled([
          listen<{ sessionId: string; fileName: string; remotePath: string; serverId: string }>(
            'files:external-file-started',
            (ev) => {
              if (disposed || ev.payload?.serverId !== serverId) return
              setActiveExternalEdits((prev) => [
                ...prev.filter((s) => s.sessionId !== ev.payload.sessionId),
                { sessionId: ev.payload.sessionId, fileName: ev.payload.fileName, remotePath: ev.payload.remotePath },
              ])
            },
          ),
          listen<{ sessionId: string }>('files:external-file-stopped', (ev) => {
            if (disposed) return
            setActiveExternalEdits((prev) => prev.filter((s) => s.sessionId !== ev.payload?.sessionId))
          }),
        ])
        if (disposed) {
          // cleanup 早于注册完成：拿到句柄后立刻注销，避免监听器泄漏
          for (const r of results) if (r.status === 'fulfilled') r.value()
          return
        }
        if (results[0].status === 'fulfilled') unlistenStarted = results[0].value
        if (results[1].status === 'fulfilled') unlistenStopped = results[1].value
      } catch {
        // WebView 尚未注入 Tauri IPC 时静默降级，下次挂载会重新注册
      }
    })()

    return () => {
      disposed = true
      unlistenStarted?.()
      unlistenStopped?.()
    }
  }, [serverId])

  const handleStopExternalEdit = useCallback(async (sessionId: string) => {
    try {
      await backend?.files?.stopExternalEdit(sessionId)
      setActiveExternalEdits((prev) => prev.filter((s) => s.sessionId !== sessionId))
      toastRef.current.info(tRef.current('sftp_ui_ext_edit_stopped'))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toastRef.current.error(tRef.current('files_ui_ext_edit_stop_failed', { error: msg }))
    }
  }, [])

  // 批量重命名 (P2-17)
  const selectedBatchRenameTargets = useMemo<BatchRenameTarget[]>(
    () =>
      files
        .filter((f) => selectedFiles.includes(f.path) && f.name !== '..')
        .map((f) => ({
          path: f.path,
          name: f.name,
          isDirectory: f.isDirectory,
        })),
    [files, selectedFiles],
  )

  const handleOpenBatchRename = useCallback(() => {
    if (selectedBatchRenameTargets.length < 2) return
    setBatchRenameItems(selectedBatchRenameTargets)
  }, [selectedBatchRenameTargets])

  const handleExecuteBatchRename = useCallback(
    async (renames: Array<{ oldPath: string; newPath: string }>): Promise<BatchRenameResult> => {
      let succeeded = 0
      const failed: Array<{ path: string; error: string }> = []
      for (const { oldPath, newPath } of renames) {
        try {
          const res = await sshService.renameFile(serverId, oldPath, newPath)
          if (res.exitCode === 0) {
            succeeded += 1
          } else {
            failed.push({ path: oldPath, error: res.stderr || t('common_unknown_error') })
          }
        } catch (err) {
          failed.push({ path: oldPath, error: err instanceof Error ? err.message : String(err) })
        }
      }
      if (succeeded > 0) {
        await fetchFiles(currentPathRef.current, { isRefresh: true })
        if (expandedPaths.has(currentPathRef.current)) {
          void loadNodeChildren(currentPathRef.current, true)
        }
        setSelectedFiles([])
      }
      return { succeeded, failed }
    },
    [serverId, fetchFiles, expandedPaths, loadNodeChildren, t],
  )

  // 文件对比 (P2-15)
  const selectedCompareFiles = useMemo(() => {
    const byPath = new Map(files.map((f) => [f.path, f]))
    return selectedFiles
      .map((p) => byPath.get(p))
      .filter((f): f is FileEntry => !!f && !f.isDirectory && f.name !== '..')
  }, [files, selectedFiles])

  const canCompareFiles = selectedCompareFiles.length >= 2

  const handleCompareSelected = useCallback(() => {
    if (selectedCompareFiles.length < 2) return
    setDiffPair({
      left: selectedCompareFiles[0],
      right: selectedCompareFiles[1],
      candidates: selectedCompareFiles,
    })
  }, [selectedCompareFiles])

  const useChunkedDiff = Boolean(
    diffPair &&
      (diffPair.left.size > CHUNKED_HEX_THRESHOLD_BYTES ||
        diffPair.right.size > CHUNKED_HEX_THRESHOLD_BYTES),
  )

  const diffLoadTextPair = useMemo(() => {
    if (!diffPair || useChunkedDiff) return undefined
    const { left, right } = diffPair
    return async () => {
      const [leftB64, rightB64] = await Promise.all([
        sshService.readBinaryFile(serverId, left.path),
        sshService.readBinaryFile(serverId, right.path),
      ])
      return {
        leftText: decodeTextFile(base64ToBytes(leftB64)).text,
        rightText: decodeTextFile(base64ToBytes(rightB64)).text,
      }
    }
  }, [diffPair, useChunkedDiff, serverId])

  const diffLoadBytesPair = useMemo(() => {
    if (!diffPair || useChunkedDiff) return undefined
    const { left, right } = diffPair
    return async () => {
      const [leftB64, rightB64] = await Promise.all([
        sshService.readBinaryFile(serverId, left.path),
        sshService.readBinaryFile(serverId, right.path),
      ])
      return {
        leftBytes: base64ToBytes(leftB64),
        rightBytes: base64ToBytes(rightB64),
      }
    }
  }, [diffPair, useChunkedDiff, serverId])

  const diffLeftBinaryChunked = useMemo<BinaryChunkedSourceInput | undefined>(() => {
    if (!diffPair || !useChunkedDiff) return undefined
    const leftPath = diffPair.left.path
    return {
      totalSize: diffPair.left.size,
      loadRange: async (offset, len) => {
        const res = await sshService.readFileChunk(serverId, leftPath, offset, len)
        return base64ToBytes(res.dataBase64)
      },
    }
  }, [diffPair, useChunkedDiff, serverId])

  const diffRightBinaryChunked = useMemo<BinaryChunkedSourceInput | undefined>(() => {
    if (!diffPair || !useChunkedDiff) return undefined
    const rightPath = diffPair.right.path
    return {
      totalSize: diffPair.right.size,
      loadRange: async (offset, len) => {
        const res = await sshService.readFileChunk(serverId, rightPath, offset, len)
        return base64ToBytes(res.dataBase64)
      },
    }
  }, [diffPair, useChunkedDiff, serverId])

  const diffCandidates = useMemo<FileDiffCandidate[] | undefined>(() => {
    if (!diffPair || diffPair.candidates.length < 2) return undefined
    const sourceTag = t('sftp_remote')
    return diffPair.candidates.map((file) => {
      const exceedChunked = file.size > CHUNKED_HEX_THRESHOLD_BYTES
      return {
        id: file.path,
        label: file.name,
        fileName: file.name,
        sourceTag,
        path: file.path,
        size: file.size,
        loadText: exceedChunked
          ? undefined
          : async () => {
              const b64 = await sshService.readBinaryFile(serverId, file.path)
              return decodeTextFile(base64ToBytes(b64)).text
            },
        loadBytes: exceedChunked
          ? undefined
          : async () => {
              const b64 = await sshService.readBinaryFile(serverId, file.path)
              return base64ToBytes(b64)
            },
        binaryChunked: {
          totalSize: file.size,
          loadRange: async (offset, len) => {
            const res = await sshService.readFileChunk(serverId, file.path, offset, len)
            return base64ToBytes(res.dataBase64)
          },
        },
      }
    })
  }, [diffPair, serverId, t])

  // 剪贴板路径直达 (P2-27)
  const handleClipboardPathJump = useCallback(async () => {
    const rawPath = await readClipboardPath('posix')
    if (!rawPath) {
      toastRef.current.info(t('sftp_clipboard_path_empty'))
      return
    }
    let resolvedPath = rawPath
    if (resolvedPath === '~' || resolvedPath.startsWith('~/')) {
      if (isFtpBackend) {
        resolvedPath = resolvedPath === '~' ? '/' : `/${resolvedPath.slice(2)}`
      } else {
        try {
          const home = await sshService.getHomeDirectory(serverId)
          if (home) {
            resolvedPath =
              resolvedPath === '~'
                ? home
                : `${home.replace(/\/+$/, '')}/${resolvedPath.slice(2)}`
          }
        } catch {
          // 无法获取 home 时保留原始路径
        }
      }
    }
    if (resolvedPath.length > 1 && resolvedPath.endsWith('/')) {
      resolvedPath = resolvedPath.replace(/\/+$/, '')
    }
    let targetDir = resolvedPath
    try {
      const info = await sshService.statInfo(serverId, resolvedPath)
      if (info && info.type !== 'directory' && info.type !== 'symbolic link') {
        targetDir = resolvedPath.slice(0, resolvedPath.lastIndexOf('/')) || '/'
      }
    } catch {
      // stat 失败时直接尝试跳转解析出的路径
    }
    toastRef.current.info(t('sftp_clipboard_path_detected').replace('{path}', targetDir))
    navigateTo(targetDir)
  }, [serverId, navigateTo, t])

  // 手动切换编码重新打开（Notepad++ 式「以 XX 编码打开」）：自动检测不准时的兜底。
  // dirty 时由确认框把关（pendingEncodingChange），此处直接执行重读
  const reopenWithEncoding = async (encoding: string) => {
    if (!previewFile) return
    const reqId = ++viewerReqIdRef.current
    setEditLoading(true)
    try {
      const base64 = await sshService.readBinaryFile(serverId, previewFile.path)
      if (reqId !== viewerReqIdRef.current) return
      const bytes = base64ToBytes(base64)
      const decoded = decodeTextWithEncoding(bytes, encoding)
      if (isBinaryContent(decoded.text)) {
        toastRef.current.warning(t('files_ui_encoding_binary_warning'))
        return
      }
      // 用户显式指定的编码是可信的，保存时无需再确认
      applyDecodedText(decoded.text, encoding, decoded.eol, decoded.hasBom, false)
      // 之前因二进制内容被判为只读的文本文件，显式选对编码后应恢复可编辑
      if (isEditableFile(previewFile)) {
        setViewerEditable(true)
      }
    } catch (err) {
      if (reqId === viewerReqIdRef.current) {
        setError(err instanceof Error ? err.message : t('fs_err_read'))
      }
    } finally {
      if (reqId === viewerReqIdRef.current) setEditLoading(false)
    }
  }

  // 编辑器内容变更入口：除标记 dirty 外与 setEditContent 等价
  const handleEditContentChange = (val: string) => {
    const dirty = val !== initialEditContentRef.current
    editDirtyRef.current = dirty
    setEditDirty(dirty)
    setEditContent(val)
  }

  const handleClosePreview = useCallback(() => {
    viewerReqIdRef.current += 1
    setPreviewFile(null)
    setPreviewRawBytes(null)
    setPreviewError(null)
    setPreviewChunked(false)
    setPreviewInitialMode('auto')
    setViewerMode('preview')
    setViewerEditable(false)
    setEditContent('')
    initialEditContentRef.current = ''
    editDirtyRef.current = false
    setEditDirty(false)
  }, [])

  const handleSave = async () => {
    if (!previewFile || !editDirtyRef.current) return
    const encoding = editFileEncodingRef.current
    // 自动检测兜底编码（GB18030 等）不可靠：首次保存必须显式确认，
    // 否则“打开 → 保存”一次就会把原文件按错误编码不可逆转码
    if (autoDetectedEncodingRef.current && encoding !== 'utf-8' && !encodingSaveAckRef.current) {
      setPendingEncodingSave(true)
      return
    }
    setEditLoading(true)
    try {
      const backupResult = await sshService.backupFile(serverId, previewFile.path)
      if (backupResult.exitCode !== 0) {
        toastRef.current.error(`${t('fs_err_backup')}: ${backupResult.stderr || t('common_unknown_error')}`, 1500)
        return
      }
      // 按原编码/换行符/BOM 回写：UTF-8 无 BOM 直接写文本，其余走 ::base64:: 原始字节写回
      const normalized = normalizeEol(editContent, editFileEolRef.current)
      let contentToWrite: string
      if (encoding === 'utf-8' && !editFileHasBomRef.current) {
        contentToWrite = normalized
      } else {
        const bytes = encodeTextFile(normalized, encoding, editFileHasBomRef.current)
        contentToWrite = `::base64::${bytesToBase64(bytes)}`
      }
      const result = await sshService.writeFile(serverId, previewFile.path, contentToWrite)
      if (result.exitCode !== 0) {
        toastRef.current.error(`${t('fs_err_save')}: ${result.stderr || t('common_unknown_error')}`, 1500)
      } else {
        toastRef.current.success(t('fs_save_success'), 1500)
        initialEditContentRef.current = editContent
        editDirtyRef.current = false
        setEditDirty(false)
        // 刷新文件所在父目录（而非 currentPath）：树状视图编辑深层文件时，
        // currentPath 可能与编辑文件不在同一层级，备份文件需在父目录才能看到
        const parentPath = previewFile.path.includes('/')
          ? previewFile.path.substring(0, previewFile.path.lastIndexOf('/')) || '/'
          : '/'
        // 仅当编辑文件所在目录即当前主列表目录时刷新主列表，避免树状编辑深层文件覆盖主列表状态
        if (parentPath === currentPath) {
          fetchFiles(parentPath)
        }
        if (expandedPaths.has(parentPath)) {
          loadNodeChildren(parentPath, true)
        }
      }
    } catch (err) {
      toastRef.current.error(err instanceof Error ? err.message : t('fs_err_save'), 1500)
    } finally {
      setEditLoading(false)
    }
  }

  const handleBackup = async (path: string) => {
    try {
      const result = await sshService.backupFile(serverId, path)
      if (result.exitCode !== 0) {
        toastRef.current.error(`${t('fs_err_backup')}: ${result.stderr || t('common_unknown_error')}`, 1500)
        return
      }
      // 成功：后端 stdout 返回备份文件完整路径，提示用户备份位置
      toastRef.current.success(`${t('fs_backup_success')}: ${result.stdout}`, 1500)
      // 刷新父目录列表，使备份文件立即可见（无需手动刷新）
      const parentPath = path.includes('/')
        ? path.substring(0, path.lastIndexOf('/')) || '/'
        : '/'
      if (parentPath === currentPath) {
        fetchFiles(currentPath)
      } else if (expandedPaths.has(parentPath)) {
        loadNodeChildren(parentPath, true)
      }
    } catch (err) {
      toastRef.current.error(err instanceof Error ? err.message : t('fs_err_backup'), 1500)
    }
  }

  const handleNewItem = async () => {
    const newName = newItemName.trim()
    if (!newName) return
    const validateErr = validateFileName(newName, t, 'remote')
    if (validateErr) {
      toastRef.current.error(validateErr)
      return
    }
    const isDir = newItemType === 'dir'
    // 区分同名文件与同名文件夹：新建目录遇到任意同名项、新建文件遇到同名文件夹均直接阻止
    const conflict = resolveEntryNameConflict({
      entries: files,
      targetName: newName,
      targetIsDirectory: isDir,
      action: 'create',
      location: currentPath,
      t,
    })
    if (conflict?.blocking) {
      toastRef.current.error(conflict.message)
      return
    }
    if (conflict) {
      const ok = await askOverwrite(conflict.title, conflict.message)
      if (!ok) return
    }
    const fullPath = currentPath === '/' ? `/${newName}` : `${currentPath}/${newName}`
    try {
      if (isDir) {
        const result = await sshService.mkdir(serverId, fullPath)
        if (result.exitCode !== 0) {
          setError(`${t('fs_err_mkdir')}: ${result.stderr || t('common_unknown_error')}`)
          return
        }
      } else {
        const result = await sshService.writeFile(serverId, fullPath, '')
        if (result.exitCode !== 0) {
          // B2: 新建文件分支应使用保存失败的错误码,而非 mkdir
          setError(`${t('common_save_failed')}: ${result.stderr || t('common_unknown_error')}`)
          return
        }
      }
      setShowNewItem(false)
      setNewItemName('')
      fetchFiles(currentPath, { isRefresh: true })
      if (expandedPaths.has(currentPath)) {
        loadNodeChildren(currentPath, true)
      } else if (currentPath === '/') {
        loadNodeChildren('/', true)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('fs_err_mkdir'))
    }
  }

  const handleRename = async (oldPath: string, newName: string) => {
    const trimmed = newName.trim()
    if (!trimmed) {
      setRenamingFile(null)
      setRenameValue('')
      return
    }

    // 校验文件名合法性（与 SFTP 逻辑统一）
    const validateErr = validateFileName(trimmed, t, 'remote')
    if (validateErr) {
      toastRef.current.error(validateErr)
      setRenamingFile(null)
      setRenameValue('')
      return
    }

    const parentPath = oldPath.substring(0, oldPath.lastIndexOf('/')) || '/'
    const oldName = oldPath.substring(oldPath.lastIndexOf('/') + 1)

    // 名称未改变：直接退出重命名，避免无意义且在 Linux 下会报错的 mv 调用
    if (trimmed === oldName) {
      setRenamingFile(null)
      setRenameValue('')
      return
    }

    // 冲突检查：文件↔文件夹跨类型冲突直接阻止，同类型再询问是否覆盖
    const sourceEntry = files.find(f => f.path === oldPath)
    const conflict = resolveEntryNameConflict({
      entries: files,
      targetName: trimmed,
      targetIsDirectory: sourceEntry?.isDirectory ?? false,
      action: 'rename',
      location: parentPath,
      t,
      excludePath: oldPath,
    })
    if (conflict) {
      if (conflict.blocking) {
        toastRef.current.error(conflict.message)
        setRenamingFile(null)
        setRenameValue('')
        return
      }
      const ok = await askOverwrite(conflict.title, conflict.message)
      if (!ok) {
        setRenamingFile(null)
        setRenameValue('')
        return
      }
    }

    const newPath = parentPath === '/' ? `/${trimmed}` : `${parentPath}/${trimmed}`
    try {
      const result = await sshService.renameFile(serverId, oldPath, newPath)
      if (result.exitCode !== 0) {
        const errMsg = result.stderr || t('common_unknown_error')
        setError(`${t('fs_err_rename')}: ${errMsg}`)
      } else {
        await fetchFiles(currentPath, { isRefresh: true })
        if (expandedPaths.has(parentPath)) {
          loadNodeChildren(parentPath, true)
        }
        setSelectedFiles([newPath])
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('fs_err_rename')
      setError(msg)
    } finally {
      setRenamingFile(null)
      setRenameValue('')
    }
  }

  // 进入内联重命名态（预填原文件名），供 F2 / 右键 / 再次点击共用
  const startRename = useCallback((file: { path: string; name: string }) => {
    setRenamingFile(file.path)
    setRenameValue(file.name)
  }, [])

  const handleDelete = useCallback((paths: string[]) => {
    if (paths.length === 0) return
    // 防御：只允许删除当前目录列表中真实存在的条目。
    // 选中集一旦残留上一目录的路径（目录切换/刷新竞态），这里会直接拦截，避免误删远端文件。
    const present = new Set(files.map(f => f.path))
    const valid = paths.filter(p => present.has(p))
    if (valid.length === 0) return
    // 新一轮删除开始时清掉上一次的删除错误
    setDeleteError(null)
    // B4: 客户端预检危险根路径,弹 toast.warning 提示用户
    const hasDangerous = valid.some(p => isDangerousPath(p))
    if (hasDangerous) {
      toastRef.current.warning(t('common_dangerous_path_warn'))
    }
    setPendingDelete(valid)
  }, [files, t])

  const confirmDelete = async () => {
    if (deletePending) return
    const targets = pendingDelete
    if (!targets || targets.length === 0) {
      setPendingDelete(null)
      return
    }

    // 检查当前所在路径（或其父级目录）是否被删除
    const isCurrentPathDeleted = targets.some(targetPath => {
      // B6: 删除根路径时,当前路径必然被影响,startsWith 检查会漏掉 '/' 情况,单独处理
      if (targetPath === '/') return true
      return currentPath === targetPath || currentPath.startsWith(targetPath + '/')
    })

    // 立即清空当前选中项，避免删除过程中对 UI 产生竞态/二次删除
    setSelectedFiles([])
    setDeletePending(true)
    setDeleteProgress({ current: 0, total: targets.length, path: targets[0] })

    const errors: string[] = []
    let completed = 0
    try {
      // E7: 用并发数控制替代 Promise.all，避免批量删除时 SSH 通道拥堵
      const deleteTasks = targets.map((path) => async () => {
        if (!isUnmountedRef.current) {
          setDeleteProgress({ current: completed, total: targets.length, path })
        }
        try {
          const result = await sshService.deleteFile(serverId, path)
          if (result.exitCode !== 0) {
            return { path, error: result.stderr || t('common_unknown_error') }
          }
        } catch (err) {
          return { path, error: err instanceof Error ? err.message : t('fs_err_delete') }
        } finally {
          completed += 1
          if (!isUnmountedRef.current) {
            setDeleteProgress({ current: completed, total: targets.length, path })
          }
        }
        return null
      })
      const results = await runWithConcurrency(deleteTasks, FILE_TRANSFER_CONCURRENCY)

      if (isUnmountedRef.current) return

      results.forEach(res => {
        if (res) {
          errors.push(`${res.path}: ${res.error}`)
        }
      })
    } catch (e) {
      if (isUnmountedRef.current) return
      errors.push(`${t('fs_err_delete')}: ${e instanceof Error ? e.message : t('common_unknown_error')}`)
    } finally {
      if (!isUnmountedRef.current) {
        setDeletePending(false)
        setDeleteProgress(null)
        setPendingDelete(null)
      }
    }

    if (isUnmountedRef.current) return

    if (errors.length > 0) {
      setDeleteError(`${t('fs_err_delete')}\n${errors.join('\n')}`)
    }

    // 计算下一个需要跳转的路径（如果是当前目录被删，回退到其父级目录）
    let nextPath = currentPath
    if (isCurrentPathDeleted) {
      const matchedTarget = targets.find(targetPath => currentPath === targetPath || currentPath.startsWith(targetPath + '/'))
      if (matchedTarget) {
        nextPath = matchedTarget.substring(0, matchedTarget.lastIndexOf('/')) || '/'
      }
      console.log('[ConfirmDelete] Redirecting to parent folder:', nextPath)
      setCurrentPath(nextPath)
    } else {
      // 否则，直接刷新当前目录列表
      console.log('[ConfirmDelete] Refreshing current folder:', currentPath)
      fetchFiles(currentPath, { isRefresh: true })
    }

    // 刷新涉及的父目录（去重）
    const parentPaths = new Set<string>()
    targets.forEach(path => {
      const parentPath = path.substring(0, path.lastIndexOf('/')) || '/'
      parentPaths.add(parentPath)
    })
    console.log('[ConfirmDelete] Refreshing directory tree parent nodes:', Array.from(parentPaths))
    parentPaths.forEach(parentPath => {
      if (expandedPaths.has(parentPath)) {
        console.log('[ConfirmDelete] Reloading tree node children for:', parentPath)
        loadNodeChildren(parentPath, true)
      }
    })
  }

  const handleDownload = async (file: FileEntry) => {
    setTransferLoading(file.path)
    // E6: 下载开始 toast 提示
    toastRef.current.info(t('files_ui_download_starting', { fileName: file.name }))
    sshService.beginBusyOperation()
    recordPendingTransferMeta(file.name, {
      source: 'workspace',
      serverId,
      serverName: serverDisplayName,
      remotePath: file.path,
      protocol: queueProtocol,
      filterSummary: transferFilterSummary,
      isDirectory: file.isDirectory,
      totalType: file.isDirectory ? 'count' : 'bytes',
      fileName: file.name,
    })
    try {
      const result = await sshService.downloadFile(serverId, file.path, undefined, sftpTransferConcurrency)
      if (!result.success && !isUserCanceledError(result.error)) {
        setError(`${t('fs_err_download')}: ${result.error || t('common_unknown_error')}`)
      } else if (result.success) {
        // E6: 下载完成 toast 提示
        toastRef.current.success(t('sftp_ui_download_complete', { fileName: file.name }))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('fs_err_download'))
    } finally {
      sshService.endBusyOperation()
      setTransferLoading(null)
    }
  }

  const handleDownloadMultiple = async (paths: string[]) => {
    try {
      const selected = await openDialog({
        directory: true,
        title: t('files_ui_select_download_dir'),
      })
      if (!selected) return

      const destFolder = Array.isArray(selected) ? selected[0] : selected
      if (!destFolder) return

      setTransferLoading('download')
      // E6: 批量下载开始 toast 提示
      toastRef.current.info(t('files_ui_download_multi_starting', { count: paths.length }))

      const selectedFileEntries = files.filter(f => paths.includes(f.path))
      if (selectedFileEntries.length === 0) {
        // 选中集与当前目录列表不一致（列表已刷新）：不能静默跳过还提示成功
        toastRef.current.warning(t('files_ui_download_none_found'))
        setTransferLoading(null)
        return
      }

      const normalizedDest = destFolder.replace(/[\\/]+$/, '')
      for (const file of selectedFileEntries) {
        recordPendingTransferMeta(file.name, {
          source: 'workspace',
          serverId,
          serverName: serverDisplayName,
          localPath: `${normalizedDest}/${file.name}`,
          remotePath: file.path,
          protocol: queueProtocol,
          filterSummary: transferFilterSummary,
          isDirectory: file.isDirectory,
          totalType: file.isDirectory ? 'count' : 'bytes',
          fileName: file.name,
        })
      }

      // E7: 用并发数控制替代 Promise.all，避免批量下载时 SSH 通道拥堵
      const downloadTasks = selectedFileEntries.map((file) => async () => {
        try {
          return await sshService.downloadFile(serverId, file.path, destFolder, sftpTransferConcurrency)
        } catch (err) {
          return { success: false, error: err instanceof Error ? err.message : String(err) }
        }
      })

      sshService.beginBusyOperation()
      const results = await runWithConcurrency(downloadTasks, sftpTransferConcurrency)
      const failed = results.filter(r => !r.success && !isUserCanceledError(r.error))
      const succeeded = results.filter(r => r.success).length
      if (failed.length > 0) {
        setError(`${t('fs_err_download')}: ${failed.map(r => r.error || t('common_unknown_error')).join(', ')}`)
      } else if (succeeded === 0) {
        toastRef.current.warning(t('files_ui_download_none'))
      } else {
        // E6: 批量下载完成 toast 提示（按实际成功数，而非选中数）
        toastRef.current.success(t('files_ui_download_complete_count', { count: succeeded }))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('fs_err_download'))
    } finally {
      sshService.endBusyOperation()
      setTransferLoading(null)
      setSelectedFiles([])
    }
  }

  const handleDownloadArchive = async (file: FileEntry, format: string = 'tar.gz') => {
    if (isFtpBackend) {
      toastRef.current.warning(t('files_ui_ftp_pack_unsupported'))
      return
    }
    const archiveTransferId = `dl-archive-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    registerTransferMeta(archiveTransferId, {
      source: 'workspace',
      serverId,
      serverName: serverDisplayName,
      remotePath: file.path,
      protocol: queueProtocol,
      filterSummary: transferFilterSummary,
      fileName: `${file.name}.${format}`,
    })
    activeArchivePackingCountRef.current += 1
    setTransferLoading(file.path)
    // E6: 打包下载开始 toast 提示
    toastRef.current.info(t('files_ui_archive_download_starting', { fileName: file.name, format }))
    try {
      const result = await sshService.downloadArchive(serverId, file.path, format, archiveTransferId)
      if (!result.success && !isUserCanceledError(result.error)) {
        setError(`${t('fs_err_pack')}: ${result.error || t('common_unknown_error')}`)
      } else if (result.success) {
        // E6: 打包下载完成 toast 提示
        toastRef.current.success(t('files_ui_archive_download_complete', { fileName: file.name }))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('fs_err_pack'))
    } finally {
      activeArchivePackingCountRef.current = Math.max(0, activeArchivePackingCountRef.current - 1)
      setTransferLoading(null)
      setPackingTarget(null)
    }
  }

  // 打开权限与所有权弹窗（与 SFTP 面板保持一致）
  const handleOpenPermissions = useCallback((file: FileEntry) => {
    setPermissionsTarget(file)
    setPerms(parsePermissions(file.permissions))
    setOwnerUser(file.owner || (file.uid === 0 ? 'root' : (file.uid != null ? String(file.uid) : '')))
    setOwnerGroup(file.group || (file.gid === 0 ? 'root' : (file.gid != null ? String(file.gid) : '')))
    setPermissionsRecursive(false)
  }, [])

  const octalMode = getOctalMode(perms)
  const octalDisplay = octalMode.startsWith('0') ? octalMode.slice(1) : octalMode
  const toPermSym = (p: { read: boolean; write: boolean; execute: boolean }) =>
    `${p.read ? 'r' : '-'}${p.write ? 'w' : '-'}${p.execute ? 'x' : '-'}`
  const permsSymbol = `${permissionsTarget?.permissions?.[0] || '-'}${toPermSym(perms.owner)}${toPermSym(perms.group)}${toPermSym(perms.others)}`

  const handleSavePermissions = useCallback(async () => {
    if (!permissionsTarget) return
    const recursive = isFtpBackend ? false : permissionsRecursive
    setPermSaving(true)
    try {
      const permRes = await sshService.setPermissions(serverId, permissionsTarget.path, octalMode, recursive)
      if (permRes.exitCode !== 0) {
        throw new Error(permRes.stderr || t('fperm_err_failed'))
      }

      const initialOwner =
        permissionsTarget.owner ||
        (permissionsTarget.uid === 0
          ? 'root'
          : permissionsTarget.uid != null
            ? String(permissionsTarget.uid)
            : '')
      const initialGroup =
        permissionsTarget.group ||
        (permissionsTarget.gid === 0
          ? 'root'
          : permissionsTarget.gid != null
            ? String(permissionsTarget.gid)
            : '')
      if (!isFtpBackend && (ownerUser !== initialOwner || ownerGroup !== initialGroup)) {
        const chownRes = await sshService.chownFile(
          serverId,
          permissionsTarget.path,
          ownerUser,
          ownerGroup,
          recursive,
        )
        if (chownRes.exitCode !== 0) {
          throw new Error(`${t('sftp_perm_ok_chown_fail')}: ${chownRes.stderr || t('fperm_err_failed')}`)
        }
      }

      setPermissionsTarget(null)
      fetchFiles(currentPath, { isRefresh: true })
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('fperm_err_failed'))
    } finally {
      setPermSaving(false)
    }
  }, [permissionsTarget, isFtpBackend, permissionsRecursive, serverId, octalMode, ownerUser, ownerGroup, fetchFiles, currentPath, t])

  // 解压归档文件并自动刷新目录（统一复用 SftpExtractionProgressDialog / SftpExtractConflictDialog）
  const handleExtractArchive = async (file: FileEntry) => {
    if (isFtpBackend) {
      toastRef.current.warning(t('files_ui_ftp_extract_unsupported'))
      return
    }
    if (extractingFile) return
    if (extractionAutoCloseTimerRef.current !== null) {
      window.clearTimeout(extractionAutoCloseTimerRef.current)
      extractionAutoCloseTimerRef.current = null
    }
    setExtractingFile(file.path)
    setExtractionProgress(8)
    setExtractionProgressOpen(true)
    setExtractionProgressStatus('running')
    setExtractionProgressPhase(t('sftp_extract_phase_validate'))
    setExtractionProgressPath(file.path)
    const progressTimer = window.setInterval(() => {
      if (isUnmountedRef.current) return
      setExtractionProgress(current => Math.min(88, current + (current < 40 ? 3 : 1)))
    }, 900)
    extractionProgressTimerRef.current = progressTimer
    try {
      setExtractionProgress(22)
      setExtractionProgressPhase(t('sftp_extract_phase_prepare'))
      let result = await sshService.extractArchive(serverId, file.path)
      if (isUnmountedRef.current) return
      if (!result.success && result.error === 'EXTRACT_TOOL_MISSING') {
        const confirmed = await new Promise<boolean>(resolve => {
          const item = { tool: result.message || '', resolve }
          pendingToolInstallRef.current = item
          setPendingToolInstall(item)
        })
        if (isUnmountedRef.current || !confirmed) {
          setExtractionProgressStatus('failed')
          setExtractionProgressPhase(t('sftp_extract_phase_canceled'))
          return
        }
        toastRef.current.info(t('sftp_extract_tool_installing').replace('{tool}', result.message || ''))
        setExtractionProgress(35)
        setExtractionProgressPhase(t('sftp_extract_phase_install').replace('{tool}', result.message || ''))
        const installed = await sshService.installExtractionTool(serverId, file.path)
        if (isUnmountedRef.current) return
        if (!installed.success) {
          const message = installed.error || t('sftp_extract_tool_install_failed')
          setExtractionProgressStatus('failed')
          setExtractionProgressPhase(t('sftp_extract_phase_failed'))
          setError(message)
          return
        }
        setExtractionProgress(52)
        setExtractionProgressPhase(t('sftp_extract_phase_extract'))
        result = await sshService.extractArchive(serverId, file.path)
      }
      if (!result.success && result.error === 'EXTRACT_TARGET_EXISTS') {
        const action = await new Promise<'overwrite' | 'keep' | 'cancel'>(resolve => {
          const item = { destination: result.message || '', resolve }
          pendingExtractConflictRef.current = item
          setPendingExtractConflict(item)
        })
        if (isUnmountedRef.current || action === 'cancel') {
          setExtractionProgressStatus('failed')
          setExtractionProgressPhase(t('sftp_extract_phase_canceled'))
          return
        }
        result = await sshService.extractArchive(serverId, file.path, action)
        if (isUnmountedRef.current) return
      }
      if (!result.success) {
        setExtractionProgressStatus('failed')
        setExtractionProgressPhase(t('sftp_extract_phase_failed'))
        const errMsg = result.error || result.message || t('sftp_extract_failed')
        setError(errMsg)
        return
      }
      toastRef.current.success(result.message || t('sftp_extract_success'))
      setExtractionProgress(100)
      setExtractionProgressStatus('success')
      setExtractionProgressPhase(t('sftp_extract_phase_success'))
      handleRefresh()
      extractionAutoCloseTimerRef.current = window.setTimeout(() => {
        extractionAutoCloseTimerRef.current = null
        if (!isUnmountedRef.current) setExtractionProgressOpen(false)
      }, 900)
    } catch (err) {
      if (isUnmountedRef.current) return
      const errMsg = err instanceof Error ? err.message : t('sftp_extract_failed')
      setExtractionProgressStatus('failed')
      setExtractionProgressPhase(t('sftp_extract_phase_failed'))
      setError(errMsg)
    } finally {
      window.clearInterval(progressTimer)
      if (extractionProgressTimerRef.current === progressTimer) {
        extractionProgressTimerRef.current = null
      }
      if (!isUnmountedRef.current) setExtractingFile(null)
    }
  }

  // 打开文件属性对话框
  const handleShowProperties = async (file: FileEntry) => {
    const reqId = ++statReqIdRef.current
    setPropertiesFile(file)
    setStatInfo(null)
    setStatLoading(true)
    try {
      const info = await sshService.statInfo(serverId, file.path)
      // 丢弃过期响应：连续查看两个文件的属性时不能串数据
      if (reqId !== statReqIdRef.current) return
      setStatInfo(info)
    } catch (err) {
      if (reqId === statReqIdRef.current) {
        setError(err instanceof Error ? err.message : t('fs_err_props'))
      }
    } finally {
      if (reqId === statReqIdRef.current) setStatLoading(false)
    }
  }

  // 书签操作（委托给 useFileExplorerPreferences 统一处理）
  const handleAddBookmark = useCallback((path: string) => {
    filePrefs.addBookmark(path, {
      maxLimitMsg: t('sftp_bookmarks_max_limit'),
      successMsg: t('sftp_bookmark_added'),
    })
  }, [filePrefs, t])

  const handleRemoveBookmark = useCallback((path: string) => {
    filePrefs.removeBookmark(path, {
      infoMsg: t('sftp_bookmark_removed'),
    })
  }, [filePrefs, t])

  const toggleBookmark = useCallback((path?: string) => {
    const target = path || currentPath
    if (!target) return
    filePrefs.toggleBookmark(target, {
      maxLimitMsg: t('sftp_bookmarks_max_limit'),
      successMsg: t('sftp_bookmark_added'),
      infoMsg: t('sftp_bookmark_removed'),
    })
  }, [filePrefs, currentPath, t])

  // 刷新
  const handleRefresh = useCallback(() => {
    fetchFiles(currentPath, { isRefresh: true })
    if (expandedPaths.has(currentPath)) {
      loadNodeChildren(currentPath, true)
    }
  }, [currentPath, fetchFiles, loadNodeChildren, expandedPaths])

  // === 键盘快捷键 ===
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // 工作台模块采用保活隐藏；只有当前可见的文件模块可以响应快捷键，
      // 防止用户在终端/监控页按 F2、Delete 时误操作远程文件。
      if (!isActive) return
      // 在输入框中不触发快捷键
      const target = e.target as HTMLElement | null
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable ||
        target?.closest?.('[role="dialog"], [role="alertdialog"], [role="menu"]')
      ) {
        return
      }
      if (
        previewFile ||
        batchRenameItems ||
        diffPair ||
        pendingDelete ||
        pendingExtractConflict ||
        pendingOverwrite
      ) {
        return
      }

      // Ctrl+A：全选当前列表（排除 '..'），同时兼容 Windows/IME 下的 KeyA code
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key.toLowerCase() === 'a' || e.code === 'KeyA')) {
        e.preventDefault()
        e.stopPropagation()
        setSelectedFiles(sortedFiles.filter((f) => f.name !== '..').map((f) => f.path))
        return
      }

      // Ctrl+Shift+N：新建文件夹
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        setNewItemType('dir')
        setNewItemName('')
        setShowNewItem(true)
        return
      }

      const { matchesAction } = useShortcutStore.getState()

      if (matchesAction(e, 'sftp.refresh')) {
        e.preventDefault()
        handleRefresh()
      }
      // F2 重命名:仅单选时生效,多选时不触发
      if (matchesAction(e, 'sftp.rename') && selectedFiles.length === 1) {
        e.preventDefault()
        const file = files.find(f => f.path === selectedFiles[0] && f.name !== '..')
        if (file) {
          startRename(file)
        }
      }
      if (matchesAction(e, 'sftp.delete') && selectedFiles.length > 0) {
        const valid = selectedFiles.filter((p) => {
          const entry = files.find((f) => f.path === p)
          return entry ? entry.name !== '..' : !p.endsWith('/..') && p !== '..'
        })
        if (valid.length > 0) {
          e.preventDefault()
          handleDelete(valid)
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [selectedFiles, files, sortedFiles, previewFile, batchRenameItems, diffPair, pendingDelete, pendingExtractConflict, pendingOverwrite, handleRefresh, handleDelete, startRename, isActive])

  // D1: 扁平化目录树,限制最大显示节点数,避免深目录展开后 DOM 节点激增
  const flattenedTree = useMemo(
    () => flattenTree(treeRoot, expandedPaths),
    [treeRoot, expandedPaths]
  )
  const visibleTreeNodes = flattenedTree.slice(0, MAX_TREE_NODES)
  const hasMoreTreeNodes = flattenedTree.length > MAX_TREE_NODES

  // 排序图标
  const SortIcon = ({ field }: { field: SortField }) => {
    if (sortField !== field) return <ArrowUpDown className="h-3 w-3 text-muted-foreground/40" />
    return sortDirection === 'asc'
      ? <ArrowUp className="h-3 w-3 text-primary" />
      : <ArrowDown className="h-3 w-3 text-primary" />
  }

  // 格式化错误信息为友好的中文弹框内容（过滤网络连接/超时类错误，此类状态由工作区状态机/重连条承载，避免弹出侵入式全屏模态框）
  // 非激活状态（例如在终端敲命令、文件面板收起在后台时）静默记录错误，绝不弹出侵入式全屏模态框打断用户
  const effectiveError = deleteError ?? error
  const shouldShowDialog = Boolean(effectiveError && isActive && !isSftpConnectionError(effectiveError))
  const formattedError = shouldShowDialog && effectiveError ? formatSftpError(effectiveError) : null

  if (isTelnet || isNetwork) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
        <FolderOpen className="h-16 w-16 mb-4 opacity-30" />
        <p className="text-base font-medium mb-1">
          {isTelnet ? t('files_ui_telnet_unsupported') : t('files_ui_network_unsupported')}
        </p>
        <p className="text-xs text-muted-foreground/70">
          {t('files_ui_cli_device_desc')}
        </p>
      </div>
    )
  }

  return (
    <div
      ref={filesRootRef}
      data-workspace-files-panel="true"
      tabIndex={-1}
      className="flex h-full relative p-1 gap-1 bg-transparent overflow-hidden outline-none"
      onMouseDownCapture={(e) => {
        const target = e.target as HTMLElement | null
        if (!target) return
        if (target.closest('input, textarea, select, [contenteditable="true"], [role="menuitem"]')) {
          return
        }
        const focusTarget = scrollContainerRef.current ?? filesRootRef.current
        const activeEl = document.activeElement as HTMLElement | null
        if (!target.closest('button, a, [role="button"]')) {
          focusTarget?.focus({ preventScroll: true })
        } else if (activeEl?.classList?.contains('xterm-helper-textarea')) {
          // 防止部分平台点击按钮时焦点未离开上方终端的 xterm-helper-textarea
          focusTarget?.focus({ preventScroll: true })
        }
      }}
    >
      {/* 拖拽上传遮罩 */}
      {dragOver && (
        <div className="absolute inset-0 z-50 bg-primary/10 border-2 border-dashed border-primary rounded-lg flex items-center justify-center pointer-events-none">
          <div className="flex flex-col items-center gap-3 text-primary">
            <UploadCloud className="h-16 w-16" />
            <span className="text-lg font-medium">{t('fs_drag_upload_hint')}</span>
            <span className="text-sm text-muted-foreground">{currentPath}</span>
          </div>
        </div>
      )}

      {/* Directory tree */}
      <FileDirectoryTree
        treeWidth={treeWidth}
        treeRoot={treeRoot}
        visibleTreeNodes={visibleTreeNodes}
        hasMoreTreeNodes={hasMoreTreeNodes}
        expandedPaths={expandedPaths}
        currentPath={currentPath}
        onToggleTreeNode={toggleTreeNode}
        onRefreshRoot={() => {
          void loadNodeChildren('/', true)
        }}
        onStartResize={startResize}
        t={t}
      />

      {/* File list */}
      <div className="flex-1 flex flex-col min-w-0 bg-card/95 rounded-xl border border-border/70 shadow-sm overflow-hidden">
        {/* Toolbar & Bookmarks & New Item */}
        <FileToolbar
          currentPath={currentPath}
          onNavigateTo={navigateTo}
          bookmarks={bookmarks}
          onAddBookmark={handleAddBookmark}
          onRemoveBookmark={handleRemoveBookmark}
          onToggleBookmark={toggleBookmark}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          showHidden={showHidden}
          onToggleShowHidden={toggleShowHidden}
          onRefresh={handleRefresh}
          loading={loading}
          transferLoading={transferLoading}
          onNativeUpload={handleNativeUpload}
          onClipboardPathJump={handleClipboardPathJump}
          showTransferPolicy
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          showNewItem={showNewItem}
          newItemType={newItemType}
          newItemName={newItemName}
          setNewItemName={setNewItemName}
          onNewItemConfirm={handleNewItem}
          onNewItemCancel={() => {
            setShowNewItem(false)
            setNewItemName('')
          }}
          activeExternalEdits={activeExternalEdits}
          onStopExternalEdit={handleStopExternalEdit}
          t={t}
        />

        <ErrorDialog
          open={!!formattedError}
          title={formattedError?.title}
          message={formattedError?.message ?? ''}
          preformatted
          onClose={() => {
            setError(null)
            setDeleteError(null)
          }}
        />

        <SftpOverwriteDialog
          pendingOverwrite={pendingOverwrite}
          onConfirm={handleOverwriteConfirm}
          onCancel={handleOverwriteCancel}
          t={t}
        />

        {/* 文件表格 */}
        <div
          ref={scrollContainerRef}
          tabIndex={0}
          className="flex-1 overflow-auto relative outline-none"
          onMouseDown={(e) => {
            const target = e.target as HTMLElement
            // 点击文件列表任意非输入区域时，立即将 DOM 焦点从上方终端（xterm-helper-textarea）
            // 移交到文件列表，确保 Ctrl+A / F2 / Delete 等快捷键可直接生效
            if (!target.closest('input, textarea, select, [contenteditable="true"]')) {
              scrollContainerRef.current?.focus({ preventScroll: true })
            }
            if (e.button === 2) {
              if (target.closest('[data-file-path]')) return
              // Windows 习惯：右键按下即清空选中，菜单等 contextmenu（抬手）再弹
              setSelectedFiles([])
              return
            }
            handleFileMarqueeMouseDown(e)
          }}
          onClick={(e) => {
            // 点击空白清空选中；框选刚结束的 click 与点击文件项（列表行/卡片自身处理选择）不清空
            if (consumeFileMarqueeClick()) return
            if ((e.target as HTMLElement).closest('[data-file-path]')) return
            setSelectedFiles([])
          }}
          onContextMenu={(e) => {
            const target = e.target as HTMLElement
            if (target.closest('[data-file-path]')) return
            e.preventDefault()
            setSelectedFiles([]) // 右键空白处清空选中
            setCtxMenu({ x: e.clientX, y: e.clientY, file: null })
          }}
        >
          {!effectiveConnected && files.length === 0 && !loading ? (
            <div className="flex flex-col items-center justify-center py-20 text-muted-foreground select-none">
              <FolderOpen className="h-12 w-12 mb-3 opacity-20" />
              <p className="text-sm font-medium">{t('ws_not_connected')}</p>
              <p className="text-xs mt-1 text-muted-foreground/70">{t('ws_not_connected_desc')}</p>
            </div>
          ) : loading && files.length === 0 ? (
            <div className="p-3">
              <FileSkeletonList viewMode={viewMode} count={8} />
            </div>
          ) : files.length === 0 && !error ? (
            <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
              <FolderOpen className="h-12 w-12 mb-3 opacity-20" />
              <p className="text-sm font-medium">{t('fs_empty_dir')}</p>
              <p className="text-xs mt-1">{t('fs_upload_hint')}</p>
            </div>
          ) : files.length === 0 && error ? (
            <div className="flex flex-col items-center justify-center py-20 text-muted-foreground select-none">
              <FolderOpen className="h-12 w-12 mb-3 opacity-20 text-destructive" />
              <p className="text-sm font-medium text-foreground mb-1">
                {t('fs_err_load_list') || 'Failed to load directory'}
              </p>
              <p className="text-xs text-muted-foreground max-w-sm text-center mb-3">
                {friendlyError(error).message}
              </p>
              <Button size="sm" variant="outline" onClick={() => fetchFiles(currentPath)}>
                <RefreshCw className="h-3.5 w-3.5 mr-1" />
                {t('common_retry') || 'Retry'}
              </Button>
            </div>
          ) : sortedFiles.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
              <Search className="h-8 w-8 mb-2 opacity-30" />
              <p className="text-sm">{t('fs_no_match')}</p>
            </div>
          ) : viewMode !== 'list' ? (
            <div className="m-2 min-h-[calc(100%-1rem)] rounded-xl border border-border/60 bg-card shadow-sm overflow-hidden relative p-1">
              {loading && (
                <div className="absolute top-0 left-0 right-0 z-10 h-0.5 bg-primary/20 overflow-hidden">
                  <div className="h-full bg-primary animate-pulse w-full" />
                </div>
              )}
              <div className={cn('sftp-icon-grid', `view-${viewMode}`)}>
                {sortedFiles.map((file, index) => {
                  const isSelected = selectedFiles.includes(file.path)
                  const isParent = file.name === '..'
                  const iconSize = getIconSizeClass(viewMode)
                  return (
                    <div
                      key={file.path}
                      data-file-path={isParent ? undefined : file.path}
                      className={cn('sftp-icon-card', isSelected && 'is-selected')}
                      onMouseDown={(e) => {
                        if (e.button === 0) rowDblClickedRef.current = false
                        if (renamingFile === file.path) return
                        if (e.button === 2) {
                          // Windows 习惯：右键按下只选中，菜单等抬手由 contextmenu 弹出
                          if (!selectedFiles.includes(file.path)) {
                            setSelectedFiles([file.path])
                          }
                          return
                        }
                        if (e.button !== 0) return
                        const wasSelected = selectedFiles.includes(file.path)
                        if (e.shiftKey && !isParent && lastSelectedIndexRef.current >= 0) {
                          const start = Math.min(lastSelectedIndexRef.current, index)
                          const end = Math.max(lastSelectedIndexRef.current, index)
                          const rangePaths: string[] = []
                          for (let i = start; i <= end; i++) {
                            const f = sortedFiles[i]
                            if (f && f.name !== '..') rangePaths.push(f.path)
                          }
                          setSelectedFiles((prev) => Array.from(new Set([...prev, ...rangePaths])))
                        } else if (e.ctrlKey || e.metaKey) {
                          if (isParent) return
                          setSelectedFiles((prev) =>
                            prev.includes(file.path)
                              ? prev.filter((p) => p !== file.path)
                              : [...prev, file.path],
                          )
                          lastSelectedIndexRef.current = index
                        } else if (isParent) {
                          setSelectedFiles([])
                        } else {
                          setSelectedFiles([file.path])
                          lastSelectedIndexRef.current = index
                        }
                        if (!isParent && !e.ctrlKey && !e.metaKey && !e.shiftKey && wasSelected) {
                          pendingRenameRef.current = file.path
                        }
                      }}
                      onClick={() => {
                        if (renamingFile === file.path) return
                        const pending = pendingRenameRef.current
                        pendingRenameRef.current = null
                        if (!pending || pending !== file.path) return
                        if (pendingRenameTimerRef.current !== null) {
                          window.clearTimeout(pendingRenameTimerRef.current)
                        }
                        pendingRenameTimerRef.current = window.setTimeout(() => {
                          pendingRenameTimerRef.current = null
                          if (rowDblClickedRef.current) return
                          startRename(file)
                        }, 250)
                      }}
                      onDoubleClick={() => {
                        rowDblClickedRef.current = true
                        pendingRenameRef.current = null
                        if (renamingFile === file.path) return
                        if (file.isDirectory) {
                          navigateTo(file.path)
                        } else {
                          const kind = getFileKind(file.name)
                          if (kind === 'text') {
                            if (file.size > INLINE_EDIT_MAX_BYTES) openPreview(file)
                            else openEditor(file)
                          } else {
                            openPreview(file)
                          }
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        if (!selectedFiles.includes(file.path)) {
                          setSelectedFiles([file.path])
                        }
                        setCtxMenu({ x: e.clientX, y: e.clientY, file })
                      }}
                    >
                      <div
                        data-drag-handle="true"
                        className={cn('flex items-center justify-center shrink-0 relative mt-1', iconSize)}
                      >
                        {openingPath === file.path ? (
                          <Loader2 className="h-6 w-6 animate-spin text-primary shrink-0" />
                        ) : (
                          <FileThumbnailIcon
                            name={file.name}
                            path={file.path}
                            isDirectory={file.isDirectory}
                            size={file.size}
                            modifiedTime={file.modifiedTime}
                            source={{ serverId }}
                            sizeClass={iconSize}
                            fallback={renderFileIcon(toIconFile(file), iconSize)}
                          />
                        )}
                      </div>
                      {renamingFile === file.path ? (
                        <div className="w-full mt-1.5 px-1">
                          <InlineRenameInput
                            value={renameValue}
                            onChange={setRenameValue}
                            onCommit={() => void handleRename(file.path, renameValue)}
                            onCancel={() => {
                              setRenamingFile(null)
                              setRenameValue('')
                            }}
                          />
                        </div>
                      ) : (
                        <span
                          data-drag-handle="true"
                          className={cn(
                            'sftp-icon-card-name',
                            isSelected && 'font-semibold text-foreground',
                            openingPath === file.path && 'text-primary font-medium',
                          )}
                          title={`${file.name}${file.isDirectory ? '' : ` · ${formatSize(file.size)}`}`}
                        >
                          {file.name}
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          ) : (
            <div className="m-2 min-h-[calc(100%-1rem)] rounded-xl border border-border/60 bg-card shadow-sm overflow-hidden relative">
              {loading && (
                <div className="absolute top-0 left-0 right-0 z-10 h-0.5 bg-primary/20 overflow-hidden">
                  <div className="h-full bg-primary animate-pulse w-full" />
                </div>
              )}
            <table className="w-full text-sm">
              <thead className="workspace-table-head">
                <tr className="h-9 border-b border-border/60 bg-muted/30 text-[13px] text-muted-foreground/80 font-semibold tracking-wider text-left select-none">
                  <th
                    className="px-4 py-1.5 font-medium cursor-pointer hover:text-foreground transition-colors select-none"
                    onClick={() => toggleSort('name')}
                  >
                    <div className="flex items-center gap-1.5">
                      <span>{t('fs_th_name')}</span>
                      <SortIcon field="name" />
                    </div>
                  </th>
                  <th
                    className="px-4 py-1.5 font-medium cursor-pointer hover:text-foreground transition-colors select-none w-28 text-right"
                    onClick={() => toggleSort('size')}
                  >
                    <div className="flex items-center justify-end gap-1.5">
                      <span>{t('fs_th_size')}</span>
                      <SortIcon field="size" />
                    </div>
                  </th>
                  <th className="px-4 py-1.5 font-medium select-none w-28 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <span>{t('sftp_col_type') || 'Type'}</span>
                    </div>
                  </th>
                  <th
                    className="px-4 py-1.5 font-medium cursor-pointer hover:text-foreground transition-colors select-none w-44 text-right"
                    onClick={() => toggleSort('modifiedTime')}
                  >
                    <div className="flex items-center justify-end gap-1.5">
                      <span>{t('fs_th_modified')}</span>
                      <SortIcon field="modifiedTime" />
                    </div>
                  </th>
                  <th className="px-4 py-1.5 font-medium select-none w-32 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <span>{t('fs_th_perm')}</span>
                    </div>
                  </th>
                  <th className="px-4 py-1.5 font-medium select-none w-28 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <span>{t('sftp_col_owner') || 'Owner'}</span>
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rowVirtualizer.getVirtualItems().length > 0 && (
                  <tr>
                    <td colSpan={6} style={{ height: `${rowVirtualizer.getVirtualItems()[0].start}px` }} />
                  </tr>
                )}
                {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                  const file = sortedFiles[virtualRow.index]
                  const isParent = file.name === '..'
                  return (
                    <tr
                      key={virtualRow.key}
                      data-index={virtualRow.index}
                      ref={rowVirtualizer.measureElement}
                      data-file-path={isParent ? undefined : file.path}
                      className={cn(
                        'workspace-table-row border-b border-border/40 cursor-pointer select-none h-9',
                        selectedFiles.includes(file.path) && 'is-selected'
                      )}
                      onMouseDown={(e) => {
                        // 每次交互开始时清除双击标志，避免上次双击遗留的 true 误杀本次重命名
                        if (e.button === 0) rowDblClickedRef.current = false
                        // 内联重命名进行中：点击当前行交由输入框处理
                        if (renamingFile === file.path) return
                        if (e.button === 2) {
                          // Windows 习惯：右键按下只选中，菜单等抬手由 contextmenu 弹出
                          if (!selectedFiles.includes(file.path)) {
                            setSelectedFiles([file.path])
                          }
                          return
                        }
                        // 只响应左键，避免右键也触发选择逻辑（右键由 onContextMenu 处理）
                        if (e.button !== 0) return
                        // 记录点击前是否已选中：用于「再次点击重命名」（仅点击前已选中时触发）
                        const wasSelected = selectedFiles.includes(file.path)
                        const currentIndex = virtualRow.index
                        // D4: 移除 flushSync,改为普通 setState,避免阻塞主线程
                        if (e.shiftKey && !isParent && lastSelectedIndexRef.current >= 0) {
                          const start = Math.min(lastSelectedIndexRef.current, currentIndex)
                          const end = Math.max(lastSelectedIndexRef.current, currentIndex)
                          const rangePaths: string[] = []
                          for (let i = start; i <= end; i++) {
                            const f = sortedFiles[i]
                            if (f && f.name !== '..') rangePaths.push(f.path)
                          }
                          setSelectedFiles((prev) => Array.from(new Set([...prev, ...rangePaths])))
                        } else if (e.ctrlKey || e.metaKey) {
                          if (isParent) return
                          // Ctrl/Cmd+click: 切换选中状态
                          setSelectedFiles(prev =>
                            prev.includes(file.path)
                              ? prev.filter(p => p !== file.path)
                              : [...prev, file.path]
                          )
                          lastSelectedIndexRef.current = currentIndex
                        } else if (isParent) {
                          setSelectedFiles([])
                        } else {
                          setSelectedFiles([file.path])
                          lastSelectedIndexRef.current = currentIndex
                        }
                        // 点击前已选中且无修饰键 → 标记待重命名；由 onClick 延时触发，避让双击进入目录/打开文件
                        if (!isParent && !e.ctrlKey && !e.metaKey && !e.shiftKey && wasSelected) {
                          pendingRenameRef.current = file.path
                        }
                      }}
                      onClick={() => {
                        // 内联重命名中：忽略当前行点击，避免重复触发
                        if (renamingFile === file.path) return
                        const pending = pendingRenameRef.current
                        pendingRenameRef.current = null
                        if (!pending || pending !== file.path) return
                        // 延时消歧：双击会在 click 后触发 onDoubleClick（已置 rowDblClickedRef），
                        // 500ms（系统双击判定窗口）内发生双击则不重命名，交由双击进入目录/打开文件
                        if (pendingRenameTimerRef.current !== null) {
                          window.clearTimeout(pendingRenameTimerRef.current)
                        }
                        pendingRenameTimerRef.current = window.setTimeout(() => {
                          pendingRenameTimerRef.current = null
                          if (rowDblClickedRef.current) return
                          startRename(file)
                        }, 250)
                      }}
                      onDoubleClick={() => {
                        // 标记为双击，抑制「再次点击重命名」的延时触发
                        rowDblClickedRef.current = true
                        pendingRenameRef.current = null
                        if (renamingFile === file.path) return
                        if (file.isDirectory) {
                          navigateTo(file.path)
                        } else {
                          const kind = getFileKind(file.name)
                          if (kind === 'text') {
                            // 文本文件：如果超过 5MB（如大 log 文件），自动降级为只读预览，避免编辑器崩溃/报错
                            if (file.size > INLINE_EDIT_MAX_BYTES) {
                              openPreview(file)
                            } else {
                              openEditor(file)
                            }
                          } else {
                            openPreview(file)
                          }
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        // D4: 移除 flushSync,改为普通 setState,避免阻塞主线程
                        // 右键时如果未选中该文件，则选中它
                        if (!selectedFiles.includes(file.path)) {
                          setSelectedFiles([file.path])
                        }
                        setCtxMenu({ x: e.clientX, y: e.clientY, file })
                      }}
                    >
                      <td className="px-4 py-1">
                        <div className="flex items-center max-w-full overflow-hidden pr-2">
                          <div className="inline-flex items-center gap-2 max-w-full overflow-hidden" data-drag-handle="true">
                            {openingPath === file.path ? (
                              <Loader2 className="h-5 w-5 animate-spin text-primary shrink-0" />
                            ) : (
                              renderFileIcon(toIconFile(file), 'h-6 w-6')
                            )}
                            {renamingFile === file.path ? (
                              <InlineRenameInput
                                value={renameValue}
                                onChange={setRenameValue}
                                onCommit={() => void handleRename(file.path, renameValue)}
                                onCancel={() => {
                                  setRenamingFile(null)
                                  setRenameValue('')
                                }}
                              />
                            ) : (
                              <span className={cn(
                                'truncate tracking-tight',
                                file.isDirectory
                                  ? 'font-medium text-foreground'
                                  : !selectedFiles.includes(file.path) && 'text-foreground/80',
                                selectedFiles.includes(file.path) && 'font-semibold text-foreground',
                                openingPath === file.path && 'text-primary font-medium'
                              )}>
                                {file.name}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-1 text-right text-muted-foreground font-mono tabular-nums text-sm">
                        {file.isDirectory ? (
                          <span className="text-xs text-muted-foreground/40 font-sans uppercase">dir</span>
                        ) : (
                          formatSize(file.size)
                        )}
                      </td>
                      <td className="px-4 py-1 text-right text-sm text-muted-foreground font-mono truncate">
                        {t(getFileTypeLabel(file))}
                      </td>
                      <td className="px-4 py-1 text-right text-muted-foreground font-mono text-sm">{file.modifiedTime || '-'}</td>
                      <td className="px-4 py-1 text-right">{permissionBadge(file.permissions)}</td>
                      <td className="px-4 py-1 text-right text-sm text-muted-foreground font-mono truncate">
                        {file.owner || (file.uid === 0 ? 'root' : (file.uid != null ? String(file.uid) : '-'))}
                      </td>
                    </tr>
                  )
                })}
                {rowVirtualizer.getVirtualItems().length > 0 && (
                  <tr>
                    <td colSpan={6} style={{ height: `${rowVirtualizer.getTotalSize() - rowVirtualizer.getVirtualItems()[rowVirtualizer.getVirtualItems().length - 1].end}px` }} />
                  </tr>
                )}
              </tbody>
            </table>
            </div>
          )}
          {/* 框选矩形（client 坐标 fixed 定位，不拦截事件） */}
          <MarqueeRect marquee={fileMarquee} />
        </div>
      </div>

      {/* 权限与所有权编辑弹窗（与 SFTP 面板统一） */}
      <SftpPermissionsDialog
        permissionsTarget={permissionsTarget}
        perms={perms}
        setPerms={setPerms}
        permsSymbol={permsSymbol}
        octalDisplay={octalDisplay}
        ownerUser={ownerUser}
        setOwnerUser={setOwnerUser}
        ownerGroup={ownerGroup}
        setOwnerGroup={setOwnerGroup}
        permissionsRecursive={permissionsRecursive}
        setPermissionsRecursive={setPermissionsRecursive}
        permSaving={permSaving}
        isFtpProtocol={isFtpBackend}
        onClose={() => setPermissionsTarget(null)}
        onSave={handleSavePermissions}
        t={t}
      />

      {/* 文件属性对话框 */}
      <FilePropertiesDialog
        open={!!propertiesFile}
        onOpenChange={(open) => {
          if (!open) {
            statReqIdRef.current += 1
            setPropertiesFile(null)
            setStatInfo(null)
            setStatLoading(false)
          }
        }}
        propertiesFile={propertiesFile}
        statInfo={statInfo}
        statLoading={statLoading}
        formatSize={formatSize}
        t={t}
      />

      {/* 压缩进度弹框 */}
      <PackProgressDialog
        open={packingTarget !== null}
        targetName={packingTarget?.name}
        fileCount={packingTarget?.fileCount}
      />

      {/* 删除确认与删除进度对话框（与 SFTP 面板统一） */}
      {(() => {
        const deleteTargets = pendingDelete ?? []
        const firstPath = deleteTargets[0]
        const firstEntry = firstPath ? files.find(f => f.path === firstPath) : undefined
        const resolvedDeleteTarget: FileEntry | null = firstPath
          ? (firstEntry ?? {
              name: firstPath.split('/').pop() || firstPath,
              path: firstPath,
              size: 0,
              isDirectory: false,
              permissions: '',
              modifiedTime: '',
            })
          : null
        const deleteWarningText = deleteTargets.some(p => isDangerousPath(p))
          ? t('common_dangerous_path_warn')
          : undefined
        return (
          <SftpDeleteDialog
            open={deleteTargets.length > 0 || deletePending}
            deleteTarget={resolvedDeleteTarget}
            deleteMultiPaths={deleteTargets.length > 1 ? deleteTargets : null}
            deletePending={deletePending}
            deleteProgress={deleteProgress}
            warningText={deleteWarningText}
            onClose={() => {
              if (!deletePending) setPendingDelete(null)
            }}
            onConfirm={confirmDelete}
            t={t}
          />
        )
      })()}

      {/* 解压进度动画（与 SFTP 面板统一） */}
      <SftpExtractionProgressDialog
        open={extractionProgressOpen}
        status={extractionProgressStatus}
        phase={extractionProgressPhase}
        path={extractionProgressPath}
        progress={extractionProgress}
        onClose={() => setExtractionProgressOpen(false)}
        t={t}
      />

      {/* 缺少解压工具确认安装（与 SFTP 面板统一） */}
      <ConfirmDialog
        open={!!pendingToolInstall}
        title={t('sftp_extract_tool_install_title')}
        description={t('sftp_extract_tool_install_description').replace('{tool}', pendingToolInstall?.tool || '')}
        confirmLabel={t('sftp_extract_tool_install_confirm')}
        cancelLabel={t('sftp_cancel')}
        variant="default"
        onConfirm={() => {
          pendingToolInstall?.resolve(true)
          setPendingToolInstall(null)
        }}
        onCancel={() => {
          pendingToolInstall?.resolve(false)
          setPendingToolInstall(null)
        }}
      />

      {/* 解压目标目录冲突确认（与 SFTP 面板统一） */}
      <SftpExtractConflictDialog
        pendingExtractConflict={pendingExtractConflict}
        onResolve={(action) => {
          pendingExtractConflict?.resolve(action)
          setPendingExtractConflict(null)
        }}
        t={t}
      />

      {/* 切换编码确认对话框（dirty 时）：重读磁盘会丢弃未保存的修改 */}
      <ConfirmDialog
        open={pendingEncodingChange !== null}
        title={t('sftp_ui_switch_encoding_title')}
        description={t('sftp_ui_switch_encoding_desc')}
        confirmLabel={t('sftp_ui_switch_encoding_confirm')}
        cancelLabel={t('sftp_ui_cancel')}
        variant="destructive"
        onConfirm={() => {
          const enc = pendingEncodingChange
          setPendingEncodingChange(null)
          if (enc) void reopenWithEncoding(enc)
        }}
        onCancel={() => setPendingEncodingChange(null)}
      />

      {/* 自动检测编码保存确认：GB18030 兜底检测不可靠，避免“打开即保存”把原文件不可逆转码 */}
      <ConfirmDialog
        open={pendingEncodingSave}
        title={t('files_ui_save_autodetect_title')}
        description={t('files_ui_save_autodetect_desc', { encoding: editFileEncoding })}
        confirmLabel={t('files_ui_save_autodetect_confirm')}
        cancelLabel={t('sftp_ui_cancel')}
        variant="destructive"
        onConfirm={() => {
          setPendingEncodingSave(false)
          encodingSaveAckRef.current = true
          void handleSave()
        }}
        onCancel={() => setPendingEncodingSave(false)}
      />

      {/* 文件预览可调整大小对话框（预览 + 编辑一体，与 SFTP 面板一致） */}
      <ResizablePreviewDialog
        open={!!previewFile}
        onOpenChange={(open) => {
          if (!open) {
            handleClosePreview()
          }
        }}
        title={previewFile?.name || ''}
        fileSize={previewFile?.size}
        icon={<Eye className="h-4 w-4 text-primary shrink-0" />}
        extraHeaderActions={previewFile ? (() => {
          const ext = previewFile.name.split('.').pop()?.toLowerCase() || ''
          const isJson = ext === 'json'
          const ready = !previewLoading && !previewError
          // 文本类扩展名即使被判为二进制（如 UTF-16 无 BOM），也必须能手动切换编码自救
          const isTextFile = getFileKind(previewFile.name) === 'text'
          return (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {/* 编码选择（Notepad++ 式：手动切换重新打开）+ 换行符徽标。
                  条件不再依赖 viewerEditable：二进制判定（如 UTF-16 无 BOM）后用户仍需入口手动选对编码 */}
              {(viewerEditable || isTextFile) && ready && (
                <>
                  <select
                    value={editFileEncoding}
                    onChange={(e) => {
                      const enc = e.target.value
                      // dirty 时先确认：切换编码会从磁盘重读，未保存内容将丢失
                      if (editDirtyRef.current && enc !== editFileEncoding) {
                        setPendingEncodingChange(enc)
                        return
                      }
                      void reopenWithEncoding(enc)
                    }}
                    className="h-7 rounded-md border border-input bg-background px-1.5 text-xs text-foreground cursor-pointer"
                    title={t('sftp_ui_encoding_title')}
                  >
                    {getSupportedEncodings(t).map((e) => (
                      <option key={e.value} value={e.value}>
                        {e.label}
                      </option>
                    ))}
                  </select>
                  <span
                    className="rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground select-none"
                    title={t('sftp_ui_eol_title')}
                  >
                    {eolLabel(editFileEol)}
                  </span>
                </>
              )}
              {/* 格式化 JSON：编辑态操作文本内容，预览态操作原始字节 */}
              {isJson && ready && viewerMode === 'edit' && editContent && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    try {
                      const parsed = JSON.parse(editContent)
                      const isMultiLine = editContent.includes('\n')
                      handleEditContentChange(isMultiLine ? JSON.stringify(parsed) : JSON.stringify(parsed, null, 2))
                      toastRef.current.success(isMultiLine ? t('sftp_ui_json_minified') : t('sftp_ui_json_formatted'))
                    } catch (err) {
                      toastRef.current.error(t('sftp_ui_json_syntax_error', { error: err instanceof Error ? err.message : String(err) }))
                    }
                  }}
                  title={t('viewer_format_json_tip')}
                >
                  <Braces className="h-3.5 w-3.5 mr-1 text-primary" />
                  <span>{t('viewer_format')}</span>
                </Button>
              )}
              {isJson && ready && viewerMode === 'preview' && previewRawBytes && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    try {
                      const text = new TextDecoder('utf-8').decode(previewRawBytes)
                      const parsed = JSON.parse(text)
                      const isMultiLine = text.includes('\n')
                      const formatted = isMultiLine ? JSON.stringify(parsed) : JSON.stringify(parsed, null, 2)
                      setPreviewRawBytes(new TextEncoder().encode(formatted))
                      toastRef.current.success(isMultiLine ? t('sftp_ui_json_minified') : t('sftp_ui_json_formatted'))
                    } catch (err) {
                      toastRef.current.error(t('sftp_ui_json_syntax_error', { error: err instanceof Error ? err.message : String(err) }))
                    }
                  }}
                  title={t('viewer_format_json_tip')}
                >
                  <Braces className="h-3.5 w-3.5 mr-1 text-primary" />
                  <span>{t('viewer_format')}</span>
                </Button>
              )}
              {/* 预览 / Hex 切换（置于顶部标题栏，消除独立多余工具条） */}
              {viewerMode === 'preview' && !previewChunked && ready && (
                <ViewerModeSwitch
                  mode={universalPreviewMode}
                  onChange={setUniversalPreviewMode}
                />
              )}
              {/* 使用外部编辑器打开 */}
              {previewFile && !previewFile.isDirectory && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs gap-1"
                      title={t('files_ui_open_external_editor')}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>{t('files_ui_ext_edit_label')}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" style={{ zIndex: Z_LAYER.POPUP }}>
                    <DropdownMenuItem onClick={() => handleStartExternalEdit(previewFile, 'default')}>
                      <ExternalLink className="h-3.5 w-3.5 mr-2" />
                      <span>{t('sftp_ui_system_default_app')}</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleStartExternalEdit(previewFile, 'code')}>
                      <Code className="h-3.5 w-3.5 mr-2" />
                      <span>Visual Studio Code</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {/* 编辑/预览切换 */}
              {viewerEditable && ready && viewerMode === 'preview' && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => setViewerMode('edit')}
                  title={t('sftp_viewer_edit')}
                >
                  <Pencil className="h-3.5 w-3.5 mr-1" />
                  <span>{t('sftp_viewer_edit')}</span>
                </Button>
              )}
              {viewerEditable && ready && viewerMode === 'edit' && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => setViewerMode('preview')}
                  title={t('sftp_viewer_preview')}
                >
                  <Eye className="h-3.5 w-3.5 mr-1" />
                  <span>{t('sftp_viewer_preview')}</span>
                </Button>
              )}
              {/* 备份 + 保存（仅编辑态） */}
              {viewerEditable && viewerMode === 'edit' && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => void handleBackup(previewFile.path)}
                  >
                    <Shield className="h-3.5 w-3.5" />
                    <span>{t('fs_create_backup')}</span>
                  </Button>
                  <Button
                    variant="default"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    disabled={editLoading || !editDirty}
                    onClick={handleSave}
                    title={t('fs_save')}
                  >
                    {editLoading ? (
                      <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5 mr-1" />
                    )}
                    <span>{t('fs_save')}</span>
                  </Button>
                </>
              )}
            </div>
          )
        })() : undefined}
      >
        {previewLoading && (
          <div className="flex-1 flex items-center justify-center gap-2 text-muted-foreground min-h-64">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
            <span className="text-sm">{t('fs_preview_loading')}</span>
          </div>
        )}
        {previewError && (
          <div className="flex-1 flex items-center justify-center p-4">
            <p className="text-red-500 text-sm text-center">{previewError}</p>
          </div>
        )}
        {!previewLoading && !previewError && previewFile && (
          viewerMode === 'edit' && viewerEditable ? (
            <div className="w-full h-full">
              <CodeEditor
                value={editContent}
                onValueChange={handleEditContentChange}
                fileName={previewFile.name}
                className="h-full"
              />
            </div>
          ) : (
            <div className="w-full h-full flex flex-col overflow-hidden">
              <UniversalFileViewer
                data={previewChunked ? null : previewRawBytes}
                fileName={previewFile.name}
                className="h-full"
                initialMode={previewInitialMode}
                mode={universalPreviewMode}
                onModeChange={setUniversalPreviewMode}
                totalSize={previewChunked ? previewFile.size : undefined}
                onLoadRange={previewChunked ? handleLoadPreviewRange : undefined}
                hideModeSwitcher
                onError={(err) => setPreviewError(err.message)}
              />
            </div>
          )
        )}
      </ResizablePreviewDialog>

      {/* 右键菜单 */}
      <FileContextMenu
        ctxMenu={ctxMenu}
        ctxMenuRef={ctxMenuRef}
        currentPath={currentPath}
        selectedFiles={selectedFiles}
        bookmarks={bookmarks}
        onAddBookmark={handleAddBookmark}
        onRemoveBookmark={handleRemoveBookmark}
        transferLoading={transferLoading}
        isWindows={isWindows}
        isFtp={isFtpBackend}
        onClose={() => setCtxMenu(null)}
        onRefresh={handleRefresh}
        onNewItem={(type) => {
          setNewItemType(type)
          setNewItemName(type === 'file' ? getDefaultNewFileName(files) : '')
          setShowNewItem(true)
        }}
        onDownloadMultiple={handleDownloadMultiple}
        batchRenameCount={selectedBatchRenameTargets.length}
        canCompareFiles={canCompareFiles}
        compareFileCount={selectedCompareFiles.length}
        comparePairLabel={
          selectedCompareFiles.length === 2
            ? `${selectedCompareFiles[0].name} ↔ ${selectedCompareFiles[1].name}`
            : undefined
        }
        onBatchRename={handleOpenBatchRename}
        onCompareSelected={handleCompareSelected}
        onStartExternalEdit={handleStartExternalEdit}
        onPreview={openPreview}
        onNavigateTo={navigateTo}
        onOpenEditor={openEditor}
        onStartRename={startRename}
        onDownload={handleDownload}
        onDownloadArchive={handleDownloadArchive}
        onExtractArchive={handleExtractArchive}
        extractingArchive={extractingFile}
        onChangePermissions={handleOpenPermissions}
        onShowProperties={handleShowProperties}
        onDelete={(paths) => handleDelete(paths)}
        t={t}
      />

      {/* 批量重命名弹窗 */}
      <BatchRenameDialog
        open={Boolean(batchRenameItems)}
        onClose={() => setBatchRenameItems(null)}
        items={batchRenameItems ?? []}
        existingNames={files.filter((f) => f.name !== '..').map((f) => f.name)}
        targetPlatform={isWindows ? 'windows' : 'posix'}
        onExecuteRename={handleExecuteBatchRename}
        title={t('batch_rename_title')}
      />

      {/* 文件对比 / 二进制 Diff 弹窗 */}
      <FileDiffDialog
        open={Boolean(diffPair)}
        onClose={() => setDiffPair(null)}
        leftTitle={diffPair?.left.name ?? ''}
        rightTitle={diffPair?.right.name ?? ''}
        leftSize={diffPair?.left.size}
        rightSize={diffPair?.right.size}
        loadTextPair={diffLoadTextPair}
        loadBytesPair={diffLoadBytesPair}
        leftBinaryChunked={diffLeftBinaryChunked}
        rightBinaryChunked={diffRightBinaryChunked}
        initialMode={diffPair && useChunkedDiff ? 'binary' : 'auto'}
        candidates={diffCandidates}
        initialLeftId={diffPair?.left.path}
        initialRightId={diffPair?.right.path}
        chunkedThresholdBytes={CHUNKED_HEX_THRESHOLD_BYTES}
      />
    </div>
  )
}
