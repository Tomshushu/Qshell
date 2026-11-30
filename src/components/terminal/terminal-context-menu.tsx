import { memo, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Copy,
  Clipboard,
  ClipboardPaste,
  Search,
  Trash2,
  ChevronRight,
  FileText,
  FileDown,
  Clock,
  Check,
  Lock,
  Sparkles,
  Layers,
  Zap,
  PenSquare,
  Braces,
  Upload,
  Download,
  FolderOpen,
  FolderUp,
  ExternalLink,
  Shield,
  SlidersHorizontal,
  Film,
} from "lucide-react";
import { useAppStore } from "@/store";
import { cn } from "@/lib/utils";
import { clampMenuToViewport, computeSubmenuVerticalClamp } from "@/lib/menu-position";
import { useTranslation } from "@/i18n";
import type { ContextMenuState } from "./terminal-types";

export interface TerminalContextMenuProps {
  ctxMenu: ContextMenuState | null;
  isLightTerminal?: boolean;
  onClose: () => void;
  onCopy: () => void;
  onCopyAll: () => void;
  onPaste: () => void;
  onPasteSelection: () => void;
  onFormatJson?: () => void;
  onSearch: () => void;
  onClearScreen: () => void;
  onClearScrollback: () => void;
  onClearAll: () => void;
  /** 局部终端锁（仅锁定当前终端窗格，不影响其他标签或后台会话） */
  onLockTerminal?: () => void;
  /** 全局应用锁（锁定整个 Qshell 界面） */
  onLockSession?: () => void;
  /** 传输与文件能力开关及回调（SSH 会话展示，串口/Local 自动隐藏） */
  canTransferFiles?: boolean;
  canTransferZmodem?: boolean;
  onUploadFiles?: () => void;
  onUploadFolder?: () => void;
  onOpenSftp?: () => void;
  onOpenSftpTab?: () => void;
  onSendZmodem?: () => void;
  onReceiveZmodem?: () => void;
  onExportPlainLog?: () => void;
  onExportTimestampedLog?: () => void;
  showTimestamps?: boolean;
  onToggleShowTimestamps?: () => void;
  onToggleRecording: () => void;
  onPauseRecording: () => void;
  onResumeRecording: () => void;
  onOpenLogFile: () => void;
  onOpenLogFolder: () => void;
  onChooseLogDirectory: () => void;
  onReplayRecording?: () => void;
  onAIDiagnosis?: () => void;
  onAIDiagnoseRecent?: () => void;
  onAIExplainShell?: () => void;
  activeTermId: string | null;
  recordingTermIds: Set<string>;
  recordingPausedIds: Set<string>;
  isOpening: boolean;
  isSplitPane?: boolean;
}

const SUBMENU_VIEWPORT_PAD = 6;

interface TerminalSubmenuProps {
  trigger: ReactNode;
  panelMinWidthClass: string;
  estimatedHeight: number;
  isSubmenuLeft: boolean;
  isLightTerminal: boolean;
  children: ReactNode;
}

/**
 * 二级悬停子菜单容器：
 * 根据触发项屏幕 Y 坐标与子菜单真实高度自适应向上收拢，防止底部展开时被视口截断；
 * 外层使用 pl-1/pr-1 充当无死区悬停桥接，避免跨缝隙闪烁。
 */
function TerminalSubmenu({
  trigger,
  panelMinWidthClass,
  estimatedHeight,
  isSubmenuLeft,
  isLightTerminal,
  children,
}: TerminalSubmenuProps) {
  const triggerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [offsetTop, setOffsetTop] = useState(-4);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);

  const reposition = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined" || window.innerHeight <= 0) return;
    const rect = el.getBoundingClientRect();
    const clamped = computeSubmenuVerticalClamp(
      rect.top,
      panelRef.current?.offsetHeight || estimatedHeight,
      SUBMENU_VIEWPORT_PAD,
      -4,
    );
    setOffsetTop((prev) => (prev === clamped.offsetTop ? prev : clamped.offsetTop));
    setMaxHeight((prev) => (prev === clamped.maxHeight ? prev : clamped.maxHeight));
  }, [estimatedHeight]);

  useLayoutEffect(() => {
    reposition();
  }, [reposition]);

  return (
    <div
      ref={triggerRef}
      className="relative group"
      onMouseEnter={reposition}
      onFocus={reposition}
    >
      {trigger}
      <div
        data-testid="terminal-submenu-wrapper"
        className={cn(
          "hidden group-hover:block absolute z-popup",
          isSubmenuLeft ? "right-full pr-1" : "left-full pl-1",
        )}
        style={{ top: offsetTop }}
      >
        <div
          ref={panelRef}
          className={cn(
            panelMinWidthClass,
            "rounded-xl overflow-y-auto overflow-x-hidden select-none transition-all duration-150 animate-in fade-in zoom-in-95 p-1",
            isSubmenuLeft ? "origin-top-right" : "origin-top-left",
            isLightTerminal
              ? "bg-white/98 text-slate-900 border border-slate-200/90 shadow-[0_16px_36px_-6px_rgba(0,0,0,0.22),inset_0_1px_0_0_rgba(255,255,255,0.9)] backdrop-blur-2xl"
              : "bg-[#13141f]/98 text-slate-100 border border-white/15 shadow-[0_20px_40px_-8px_rgba(0,0,0,0.8),inset_0_1px_0_0_rgba(255,255,255,0.12)] backdrop-blur-2xl",
          )}
          style={{ maxHeight }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

export const TerminalContextMenu = memo(function TerminalContextMenu({
  ctxMenu,
  isLightTerminal = false,
  onClose,
  onCopy,
  onCopyAll,
  onPaste,
  onPasteSelection,
  onFormatJson,
  onSearch,
  onClearScreen,
  onClearScrollback,
  onClearAll,
  onLockTerminal,
  onLockSession,
  canTransferFiles = false,
  canTransferZmodem,
  onUploadFiles,
  onUploadFolder,
  onOpenSftp,
  onOpenSftpTab,
  onSendZmodem,
  onReceiveZmodem,
  onExportPlainLog,
  onExportTimestampedLog,
  showTimestamps,
  onToggleShowTimestamps,
  onToggleRecording,
  onPauseRecording,
  onResumeRecording,
  onOpenLogFile,
  onOpenLogFolder,
  onChooseLogDirectory,
  onReplayRecording,
  onAIDiagnosis,
  onAIDiagnoseRecent,
  onAIExplainShell,
  activeTermId,
  recordingTermIds,
  recordingPausedIds,
  isOpening,
  isSplitPane = false,
}: TerminalContextMenuProps) {
  const { t } = useTranslation();

  if (!ctxMenu) return null;

  const hasSftpGroup = canTransferFiles && Boolean(onUploadFiles || onUploadFolder || onOpenSftp || onOpenSftpTab);
  const hasZmodemGroup = (canTransferZmodem ?? canTransferFiles) && Boolean(onSendZmodem || onReceiveZmodem);
  const hasTransferGroup = hasSftpGroup || hasZmodemGroup;
  const topItemCount =
    8 + // 复制/全部复制/粘贴/粘贴选中/搜索/清屏/会话控制/日志
    (onFormatJson ? 1 : 0) +
    (ctxMenu.hasSelection && onAIDiagnosis ? 1 : 0) +
    (ctxMenu.hasSelection && onAIExplainShell ? 1 : 0) +
    (!ctxMenu.hasSelection && onAIDiagnoseRecent ? 1 : 0) +
    (hasTransferGroup ? 1 : 0);
  const estimatedHeight = Math.min(480, Math.max(240, topItemCount * 31 + 36));
  // 动态估算菜单高度：保证小窗口不溢出的同时让展开项收拢进二级子菜单
  const pos = clampMenuToViewport(ctxMenu.x, ctxMenu.y, 224, estimatedHeight);
  const isSubmenuLeft =
    typeof window !== "undefined" && pos.left + 224 + 216 > window.innerWidth;

  return (
    <div
      className={cn(
        "fixed z-popup min-w-[190px] rounded-xl select-none transition-all duration-150 animate-in fade-in zoom-in-95 origin-top-left p-1 terminal-context-menu",
        isLightTerminal
          ? "bg-white/98 text-slate-900 border border-slate-200/90 shadow-[0_16px_36px_-6px_rgba(0,0,0,0.22),inset_0_1px_0_0_rgba(255,255,255,0.9)] backdrop-blur-2xl"
          : "bg-[#13141f]/98 text-slate-100 border border-white/15 shadow-[0_20px_40px_-8px_rgba(0,0,0,0.8),inset_0_1px_0_0_rgba(255,255,255,0.12)] backdrop-blur-2xl",
      )}
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClose}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* 复制 */}
      <button
        type="button"
        className={cn(
          "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
          isLightTerminal
            ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
            : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
          !ctxMenu.hasSelection && "opacity-40 pointer-events-none",
        )}
        onClick={onCopy}
      >
        <Copy className="h-3.5 w-3.5 text-sky-400 shrink-0" />
        <span className="truncate tracking-tight font-sans text-[11.5px]">{t("tm_copy")}</span>
        <span className={cn("ml-auto text-[10px] font-mono tracking-tight", isLightTerminal ? "text-slate-400" : "text-slate-400/70")}>
          Ctrl+Shift+C
        </span>
      </button>

      {/* 粘贴 */}
      <button
        type="button"
        className={cn(
          "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
          isLightTerminal
            ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
            : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
        )}
        onClick={onPaste}
      >
        <ClipboardPaste className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
        <span className="truncate tracking-tight font-sans text-[11.5px]">{t("tm_paste")}</span>
        <span className={cn("ml-auto text-[10px] font-mono tracking-tight", isLightTerminal ? "text-slate-400" : "text-slate-400/70")}>
          Ctrl+Shift+V
        </span>
      </button>

      {/* 粘贴选中内容 */}
      <button
        type="button"
        className={cn(
          "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
          isLightTerminal
            ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
            : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
          !ctxMenu.hasSelection && "opacity-40 pointer-events-none",
        )}
        onClick={onPasteSelection}
      >
        <Clipboard className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
        <span className="truncate tracking-tight font-sans text-[11.5px]">{t("tm_paste_selected")}</span>
      </button>

      {/* 复制全部输出 */}
      <button
        type="button"
        className={cn(
          "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
          isLightTerminal
            ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
            : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
        )}
        onClick={onCopyAll}
      >
        <Copy className="h-3.5 w-3.5 text-sky-400 shrink-0" />
        <span className="truncate tracking-tight font-sans text-[11.5px]">{t("tm_copy_all")}</span>
      </button>

      <div className={cn("h-px my-1 mx-2", isLightTerminal ? "bg-slate-200/80" : "bg-white/10")} />

      {/* 搜索 */}
      <button
        type="button"
        className={cn(
          "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
          isLightTerminal
            ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
            : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
        )}
        onClick={(e) => {
          e.stopPropagation();
          onSearch();
        }}
      >
        <Search className="h-3.5 w-3.5 text-amber-400 shrink-0" />
        <span className="truncate tracking-tight font-sans text-[11.5px]">{t("tm_search")}</span>
        <span className={cn("ml-auto text-[10px] font-mono tracking-tight", isLightTerminal ? "text-slate-400" : "text-slate-400/70")}>
          Ctrl+Shift+F
        </span>
      </button>

      {/* 清屏：悬停展开子菜单 */}
      <TerminalSubmenu
        panelMinWidthClass="min-w-[190px]"
        estimatedHeight={116}
        isSubmenuLeft={isSubmenuLeft}
        isLightTerminal={isLightTerminal}
        trigger={
          <button
            type="button"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <Trash2 className="h-3.5 w-3.5 text-rose-400 shrink-0" />
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("tm_clear")}</span>
            <ChevronRight className="h-3.5 w-3.5 ml-auto opacity-60" />
          </button>
        }
      >
          <button
            type="button"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={onClearScreen}
          >
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("tm_clear_screen")}</span>
            <span className={cn("ml-auto text-[10px] font-mono tracking-tight", isLightTerminal ? "text-slate-400" : "text-slate-400/70")}>
              L
            </span>
          </button>
          <button
            type="button"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={onClearScrollback}
          >
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("tm_clear_scrollback")}</span>
            <span className={cn("ml-auto text-[10px] font-mono tracking-tight", isLightTerminal ? "text-slate-400" : "text-slate-400/70")}>
              O
            </span>
          </button>
          <button
            type="button"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={onClearAll}
          >
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("tm_clear_all")}</span>
            <span className={cn("ml-auto text-[10px] font-mono tracking-tight", isLightTerminal ? "text-slate-400" : "text-slate-400/70")}>
              N
            </span>
          </button>
      </TerminalSubmenu>

      {/* 传输与文件：SSH 会话二级子菜单（非 SSH 自动隐藏） */}
      {hasTransferGroup && (
          <TerminalSubmenu
            panelMinWidthClass="min-w-[232px]"
            estimatedHeight={190}
            isSubmenuLeft={isSubmenuLeft}
            isLightTerminal={isLightTerminal}
            trigger={
              <button
                type="button"
                data-testid="terminal-menu-transfer-submenu"
                className={cn(
                  "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                  isLightTerminal
                    ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                    : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
                )}
                onClick={(e) => e.stopPropagation()}
              >
                <Upload className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <span className="truncate tracking-tight font-sans text-[11.5px]">
                  {t("tm_transfer_and_files") || "传输与文件"}
                </span>
                <ChevronRight className="h-3.5 w-3.5 ml-auto opacity-60" />
              </button>
            }
          >
              {canTransferFiles && onUploadFiles && (
                <button
                  type="button"
                  className={cn(
                    "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                    isLightTerminal
                      ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                      : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
                  )}
                  onClick={onUploadFiles}
                >
                  <Upload className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate tracking-tight font-sans text-[11.5px]">
                    {t("tm_upload_files_sftp") || "上传文件到当前目录 (SFTP)"}
                  </span>
                </button>
              )}
              {canTransferFiles && onUploadFolder && (
                <button
                  type="button"
                  className={cn(
                    "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                    isLightTerminal
                      ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                      : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
                  )}
                  onClick={onUploadFolder}
                >
                  <FolderUp className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate tracking-tight font-sans text-[11.5px]">
                    {t("tm_upload_folder_sftp") || "上传文件夹到当前目录 (SFTP)"}
                  </span>
                </button>
              )}
              {canTransferFiles && onOpenSftp && (
                <button
                  type="button"
                  className={cn(
                    "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                    isLightTerminal
                      ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                      : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
                  )}
                  onClick={onOpenSftp}
                >
                  <FolderOpen className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                  <span className="truncate tracking-tight font-sans text-[11.5px]">
                    {t("tm_open_files_panel") || "打开文件管理器 (工作台)"}
                  </span>
                </button>
              )}
              {canTransferFiles && onOpenSftpTab && (
                <button
                  type="button"
                  data-testid="terminal-menu-open-sftp-tab"
                  className={cn(
                    "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                    isLightTerminal
                      ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                      : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
                  )}
                  onClick={onOpenSftpTab}
                >
                  <ExternalLink className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                  <span className="truncate tracking-tight font-sans text-[11.5px]">
                    {t("tm_open_sftp_tab") || "打开 SFTP / FTP 标签页 (当前目录)"}
                  </span>
                </button>
              )}
              {hasSftpGroup && hasZmodemGroup && (
                <div className={cn("h-px my-1 mx-2", isLightTerminal ? "bg-slate-200/80" : "bg-white/10")} />
              )}
              {hasZmodemGroup && onSendZmodem && (
                <button
                  type="button"
                  className={cn(
                    "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                    isLightTerminal
                      ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                      : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
                  )}
                  onClick={onSendZmodem}
                >
                  <Upload className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                  <span className="truncate tracking-tight font-sans text-[11.5px]">
                    {t("tm_zmodem_send") || "ZMODEM 发送 (rz)"}
                  </span>
                </button>
              )}
              {hasZmodemGroup && onReceiveZmodem && (
                <button
                  type="button"
                  className={cn(
                    "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                    isLightTerminal
                      ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                      : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
                  )}
                  onClick={onReceiveZmodem}
                >
                  <Download className="h-3.5 w-3.5 text-violet-400 shrink-0" />
                  <span className="truncate tracking-tight font-sans text-[11.5px]">
                    {t("tm_zmodem_receive_hint") || "ZMODEM 接收准备"}
                  </span>
                </button>
              )}
          </TerminalSubmenu>
      )}

      <div className={cn("h-px my-1 mx-2", isLightTerminal ? "bg-slate-200/80" : "bg-white/10")} />

      {/* 格式化 JSON */}
      {onFormatJson && (
        <button
          type="button"
          data-testid="terminal-menu-format-json"
          className={cn(
            "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
            isLightTerminal
              ? "text-amber-700 hover:bg-amber-500/10 hover:text-amber-900"
              : "text-amber-300 hover:bg-amber-500/15 hover:text-amber-200",
          )}
          onClick={onFormatJson}
        >
          <Braces className="h-3.5 w-3.5 text-amber-400 shrink-0" />
          <span className="truncate tracking-tight font-sans text-[11.5px] font-medium">{t("tm_format_json") || "格式化 JSON"}</span>
        </button>
      )}

      {/* AI 诊断选中文本 */}
      {onAIDiagnosis && ctxMenu.hasSelection && (
        <>
          <button
            type="button"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-purple-700 hover:bg-purple-50 hover:text-purple-900"
                : "text-purple-300 hover:bg-purple-500/15 hover:text-purple-200",
            )}
            onClick={onAIDiagnosis}
          >
            <Sparkles className="h-3.5 w-3.5 text-purple-400 shrink-0" />
            <span className="truncate tracking-tight font-sans text-[11.5px] font-medium">
              {t("tm_ai_diagnosis_menu") || "AI 诊断选中文本"}
            </span>
          </button>
        </>
      )}

      {/* AI 拆解选中文本指令 (Explain Shell) */}
      {onAIExplainShell && ctxMenu.hasSelection && (
        <button
          type="button"
          data-testid="terminal-menu-ai-explain-shell"
          className={cn(
            "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
            isLightTerminal
              ? "text-sky-700 hover:bg-sky-50 hover:text-sky-900"
              : "text-sky-300 hover:bg-sky-500/15 hover:text-sky-200",
          )}
          onClick={onAIExplainShell}
        >
          <Layers className="h-3.5 w-3.5 text-sky-400 shrink-0" />
          <span className="truncate tracking-tight font-sans text-[11.5px] font-medium">
            {t("tm_ai_explain_shell") || "拆解并解释指令 (Explain)"}
          </span>
        </button>
      )}

      {/* AI 诊断终端最新报错/输出 */}
      {onAIDiagnoseRecent && !ctxMenu.hasSelection && (
        <>
          <button
            type="button"
            data-testid="terminal-menu-ai-diagnose-recent"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-purple-700 hover:bg-purple-50 hover:text-purple-900"
                : "text-purple-300 hover:bg-purple-500/15 hover:text-purple-200",
            )}
            onClick={onAIDiagnoseRecent}
          >
            <Sparkles className="h-3.5 w-3.5 text-purple-400 shrink-0" />
            <span className="truncate tracking-tight font-sans text-[11.5px] font-medium">
              {t("tm_ai_diagnosis_recent") || "AI 诊断终端报错/输出"}
            </span>
          </button>
        </>
      )}

      <div className={cn("h-px my-1 mx-2", isLightTerminal ? "bg-slate-200/80" : "bg-white/10")} />

      {/* 会话控制：收纳锁定、快捷命令、撰写栏，保持一级菜单简洁 */}
      <TerminalSubmenu
        panelMinWidthClass="min-w-[215px]"
        estimatedHeight={155}
        isSubmenuLeft={isSubmenuLeft}
        isLightTerminal={isLightTerminal}
        trigger={
          <button
            type="button"
            data-testid="terminal-menu-session-control"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400 shrink-0" />
            <span className="truncate tracking-tight font-sans text-[11.5px]">
              {t("tm_session_controls") || "会话控制与工具"}
            </span>
            <ChevronRight className="h-3.5 w-3.5 ml-auto opacity-60" />
          </button>
        }
      >
          {onLockTerminal && (
            <button
              type="button"
              data-testid="terminal-menu-lock-terminal"
              className={cn(
                "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left text-amber-500/95 hover:text-amber-500",
                isLightTerminal ? "hover:bg-amber-500/10" : "hover:bg-amber-500/15",
              )}
              onClick={onLockTerminal}
            >
              <Lock className="h-3.5 w-3.5 text-amber-500 shrink-0" />
              <span className="truncate tracking-tight font-sans text-[11.5px]">
                {t("tm_lock_this_terminal") || "锁定当前工作台"}
              </span>
            </button>
          )}
          {onLockSession && (
            <button
              type="button"
              className={cn(
                "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                isLightTerminal
                  ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                  : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
              )}
              onClick={onLockSession}
            >
              <Shield className="h-3.5 w-3.5 text-amber-400 shrink-0" />
              <span className="truncate tracking-tight font-sans text-[11.5px]">
                {t("tm_lock_app") || "锁定全部应用"}
              </span>
              <span className={cn("ml-auto text-[10px] font-mono tracking-tight", isLightTerminal ? "text-slate-400" : "text-slate-400/70")}>
                Ctrl+Alt+L
              </span>
            </button>
          )}
          {(onLockTerminal || onLockSession) && (
            <div className={cn("h-px my-1 mx-2", isLightTerminal ? "bg-slate-200/80" : "bg-white/10")} />
          )}
          {/* 快捷命令中心 */}
          <button
            type="button"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={() => {
              window.dispatchEvent(new CustomEvent("qshell:toggle-quick-commands"));
              onClose();
            }}
          >
            <Zap className="h-3.5 w-3.5 text-amber-500 shrink-0" />
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("quick_cmd_bar") || "快捷命令"}</span>
            <span className={cn("ml-auto text-[10px] font-mono tracking-tight", isLightTerminal ? "text-slate-400" : "text-slate-400/70")}>
              Alt+C
            </span>
          </button>

          {/* 命令撰写与分发栏 */}
          <button
            type="button"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={() => {
              window.dispatchEvent(new CustomEvent("qshell:toggle-compose-bar"));
              onClose();
            }}
          >
            <PenSquare className="h-3.5 w-3.5 text-sky-400 shrink-0" />
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("compose_bar_title") || "撰写栏"}</span>
            <span className={cn("ml-auto text-[10px] font-mono tracking-tight", isLightTerminal ? "text-slate-400" : "text-slate-400/70")}>
              Ctrl+Shift+U
            </span>
          </button>
      </TerminalSubmenu>

      <div className={cn("h-px my-1 mx-2", isLightTerminal ? "bg-slate-200/80" : "bg-white/10")} />

      {/* 日志：悬停展开子菜单 */}
      <TerminalSubmenu
        panelMinWidthClass="min-w-[200px]"
        estimatedHeight={320}
        isSubmenuLeft={isSubmenuLeft}
        isLightTerminal={isLightTerminal}
        trigger={
          <button
            type="button"
            data-testid="terminal-menu-log-submenu"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <FileText className="h-3.5 w-3.5 text-violet-400 shrink-0" />
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("tm_log")}</span>
            <ChevronRight className="h-3.5 w-3.5 ml-auto opacity-60" />
          </button>
        }
      >
          {/* 导出纯文本审计日志 */}
          {onExportPlainLog && (
            <button
              type="button"
              className={cn(
                "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                isLightTerminal
                  ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                  : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
              )}
              onClick={onExportPlainLog}
            >
              <FileDown className="h-3.5 w-3.5 text-blue-400 shrink-0" />
              <span className="truncate tracking-tight font-sans text-[11.5px]">
                {t("term_export_plain_log")}
              </span>
            </button>
          )}

          {/* 导出带时间戳日志 */}
          {onExportTimestampedLog && (
            <button
              type="button"
              className={cn(
                "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                isLightTerminal
                  ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                  : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
              )}
              onClick={onExportTimestampedLog}
            >
              <Clock className="h-3.5 w-3.5 text-amber-400 shrink-0" />
              <span className="truncate tracking-tight font-sans text-[11.5px]">
                {t("term_export_timestamped_log")}
              </span>
            </button>
          )}

          {/* 实时时间戳开关 */}
          {onToggleShowTimestamps && (
            <button
              type="button"
              className={cn(
                "group flex items-center justify-between px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                isLightTerminal
                  ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                  : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
              )}
              onClick={onToggleShowTimestamps}
            >
              <div className="flex items-center gap-2">
                <Clock className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <span className="truncate tracking-tight font-sans text-[11.5px]">
                  {t("term_toggle_timestamps")}
                </span>
              </div>
              {showTimestamps && (
                <Check className="h-3.5 w-3.5 text-emerald-500 ml-auto shrink-0" />
              )}
            </button>
          )}

          <div className={cn("h-px my-1 mx-2", isLightTerminal ? "bg-slate-200/80" : "bg-white/10")} />

          <button
            type="button"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={onToggleRecording}
          >
            <span className="truncate tracking-tight font-sans text-[11.5px]">
              {activeTermId && recordingTermIds.has(activeTermId)
                ? t("recording_stop_menu")
                : t("recording_start_menu")}
            </span>
          </button>
          <button
            type="button"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              activeTermId &&
                recordingTermIds.has(activeTermId) &&
                !recordingPausedIds.has(activeTermId)
                ? isLightTerminal
                  ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                  : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100"
                : "opacity-40 pointer-events-none",
            )}
            onClick={onPauseRecording}
          >
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("recording_pause_menu")}</span>
          </button>
          <button
            type="button"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              activeTermId && recordingPausedIds.has(activeTermId)
                ? isLightTerminal
                  ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                  : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100"
                : "opacity-40 pointer-events-none",
            )}
            onClick={onResumeRecording}
          >
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("recording_resume_menu")}</span>
          </button>

          <div className={cn("h-px my-1 mx-2", isLightTerminal ? "bg-slate-200/80" : "bg-white/10")} />

          <button
            type="button"
            disabled={isOpening}
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isOpening
                ? "opacity-50 pointer-events-none"
                : isLightTerminal
                  ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                  : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={onOpenLogFile}
          >
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("recording_open_file")}</span>
          </button>
          <button
            type="button"
            disabled={isOpening}
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isOpening
                ? "opacity-50 pointer-events-none"
                : isLightTerminal
                  ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                  : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={onOpenLogFolder}
          >
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("recording_open_folder")}</span>
          </button>
          <button
            type="button"
            className={cn(
              "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
              isLightTerminal
                ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
            )}
            onClick={onChooseLogDirectory}
          >
            <span className="truncate tracking-tight font-sans text-[11.5px]">{t("recording_choose_dir")}</span>
          </button>
          {onReplayRecording && (
            <button
              type="button"
              className={cn(
                "group flex items-center gap-2 px-2.5 py-1.5 rounded-lg mx-0.5 cursor-pointer transition-all active:scale-[0.98] text-xs font-mono w-full text-left",
                isLightTerminal
                  ? "text-slate-700 hover:bg-slate-900/[0.06] hover:text-slate-900"
                  : "text-slate-300 hover:bg-white/[0.08] hover:text-slate-100",
              )}
              onClick={onReplayRecording}
            >
              <Film className="w-3.5 h-3.5 shrink-0 opacity-75" />
              <span className="truncate tracking-tight font-sans text-[11.5px]">{t("replay_open_btn")}</span>
            </button>
          )}
      </TerminalSubmenu>
    </div>
  );
});
