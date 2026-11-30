import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Send,
  History,
  Trash2,
  X,
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Sparkles,
  Repeat2,
  Activity,
  CornerDownLeft,
  Plus,
  Download,
  Upload,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { SelectPopover } from "@/components/ui/select-popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SERIAL_CHECKSUM_OPTIONS,
  type SerialChecksumType,
} from "@/lib/serial-checksum";
import { useTranslation } from "@/i18n";

export interface SerialMacroItem {
  id: string;
  name: string;
  type: "ascii" | "hex";
  payload: string;
  suffix: "\r\n" | "\n" | "\r" | "";
  checksumType: SerialChecksumType;
}

export interface SerialQuickSendEditorProps {
  open: boolean;
  onClose: () => void;
  serialSendEditorHeight: number;
  setSerialSendEditorHeight: (height: number) => void;
  serialSendType: "ascii" | "hex";
  onSwitchSendType: (type: "ascii" | "hex") => void;
  serialSendText: string;
  setSerialSendText: (text: string) => void;
  hexAnalysis: {
    clean: string;
    hasInvalid: boolean;
    isOdd: boolean;
    bytes: number;
    checksumResult: string;
  } | null;
  serialSendHistory: string[];
  onClearHistory: () => void;
  onSelectHistoryItem: (item: string) => void;
  serialSendSuffix: "\r\n" | "\n" | "\r" | "";
  setSerialSendSuffix: (suffix: "\r\n" | "\n" | "\r" | "") => void;
  serialChecksumType: SerialChecksumType;
  setSerialChecksumType: (type: SerialChecksumType) => void;
  onSendSerialInput: () => void;
  serialEnterToSend: boolean;
  setSerialEnterToSend: React.Dispatch<React.SetStateAction<boolean>>;
  serialAutoSend: boolean;
  setSerialAutoSend: (autoSend: boolean) => void;
  toggleSerialAutoSend: () => void;
  serialAutoSendInterval: number;
  setSerialAutoSendInterval: (interval: number) => void;
  serialAutoSendCount: number;
  serialLineDelay: number;
  swapEndianness: (chunkSize: 2 | 4 | 0) => void;
  toggleHexSpacing: () => void;
  macros?: SerialMacroItem[];
  onSaveMacro?: (item: SerialMacroItem) => void;
  onDeleteMacro?: (id: string) => void;
  isConnected?: boolean;
  onSendMacro?: (item: SerialMacroItem) => void;
  onImportMacros?: (items: SerialMacroItem[]) => void;
}

export function SerialQuickSendEditor({
  open,
  onClose,
  serialSendEditorHeight,
  setSerialSendEditorHeight,
  serialSendType,
  onSwitchSendType,
  serialSendText,
  setSerialSendText,
  hexAnalysis,
  serialSendHistory,
  onClearHistory,
  onSelectHistoryItem,
  serialSendSuffix,
  setSerialSendSuffix,
  serialChecksumType,
  setSerialChecksumType,
  onSendSerialInput,
  serialEnterToSend,
  setSerialEnterToSend,
  serialAutoSend,
  setSerialAutoSend,
  toggleSerialAutoSend,
  serialAutoSendInterval,
  setSerialAutoSendInterval,
  serialAutoSendCount,
  serialLineDelay,
  swapEndianness,
  toggleHexSpacing,
  macros = [],
  isConnected = true,
  onSaveMacro,
  onDeleteMacro,
  onSendMacro,
  onImportMacros,
}: SerialQuickSendEditorProps) {
  const { t, language } = useTranslation();
  const tr = useCallback((zh: string, en: string) => (language.startsWith("zh") ? zh : en), [language]);
  const [expanded, setExpanded] = useState<boolean>(() => {
    try {
      return localStorage.getItem("qshell_serial_send_expanded") === "1";
    } catch {
      return false;
    }
  });
  const toggleExpanded = useCallback((nextValue?: boolean) => {
    setExpanded((prev) => {
      const next = typeof nextValue === "boolean" ? nextValue : !prev;
      try {
        localStorage.setItem("qshell_serial_send_expanded", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);
  const [drawerTab, setDrawerTab] = useState<"single" | "macros">("single");
  const [intervalDraft, setIntervalDraft] = useState(String(serialAutoSendInterval));
  useEffect(() => {
    setIntervalDraft(String(serialAutoSendInterval));
  }, [serialAutoSendInterval]);
  const commitIntervalDraft = () => {
    const parsed = parseInt(intervalDraft, 10);
    const clamped = Number.isFinite(parsed) ? Math.min(60000, Math.max(50, parsed)) : 1000;
    setSerialAutoSendInterval(clamped);
    setIntervalDraft(String(clamped));
  };
  const [macroNameInput, setMacroNameInput] = useState("");
  const [macroPayloadInput, setMacroPayloadInput] = useState("");
  const [macroTypeInput, setMacroTypeInput] = useState<"ascii" | "hex">("ascii");
  const [macroSuffixInput, setMacroSuffixInput] = useState<"\r\n" | "\n" | "\r" | "">("\r\n");
  const [macroChecksumInput, setMacroChecksumInput] = useState<SerialChecksumType>("none");
  const macroImportRef = useRef<HTMLInputElement | null>(null);
  const serialSendResizeRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
  } | null>(null);

  if (!open) return null;

  const canSendNow =
    isConnected &&
    Boolean(serialSendText.trim()) &&
    !(serialSendType === "hex" && Boolean(hexAnalysis?.hasInvalid || hexAnalysis?.isOdd));

  if (!expanded) {
    return (
      <div className="shrink-0 border-t border-border/70 bg-card/90 px-2.5 py-1.5 backdrop-blur-md">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 select-none">
          {/* TXT / HEX 切换 */}
          <div className="flex h-7 shrink-0 items-center rounded-md bg-muted/70 p-0.5 ring-1 ring-border/50">
            <button
              type="button"
              onClick={() => onSwitchSendType("ascii")}
              className={cn(
                "h-6 rounded px-2 text-[10.5px] font-medium transition-all cursor-pointer",
                serialSendType === "ascii"
                  ? "bg-background text-foreground font-semibold shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
              title={tr("切换为 ASCII 文本模式", "Switch to ASCII mode")}
            >
              TXT
            </button>
            <button
              type="button"
              onClick={() => onSwitchSendType("hex")}
              className={cn(
                "h-6 rounded px-2 text-[10.5px] font-medium transition-all cursor-pointer",
                serialSendType === "hex"
                  ? "bg-background text-foreground font-semibold shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
              title={tr("切换为 HEX 十六进制模式", "Switch to HEX mode")}
            >
              HEX
            </button>
          </div>

          {/* 快捷指令下拉一键发送 */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/60 bg-background/70 px-2 text-[10.5px] text-foreground/85 transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
                title={t("serial_macros_tab")}
              >
                <Zap className="h-3 w-3 text-amber-500" />
                <span className="hidden md:inline">{t("serial_macros_tab")}</span>
                {macros.length > 0 && (
                  <span className="rounded bg-primary/15 px-1 font-mono text-[9.5px] text-primary">
                    {macros.length}
                  </span>
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="max-h-72 w-64 overflow-y-auto p-1">
              {macros.length === 0 ? (
                <div className="px-2 py-2 text-center text-[11px] text-muted-foreground">
                  {t("serial_macro_empty")}
                </div>
              ) : (
                macros.map((item, idx) => (
                  <DropdownMenuItem
                    key={item.id}
                    disabled={!isConnected}
                    onSelect={() => onSendMacro?.(item)}
                    className="flex items-center justify-between gap-2 py-1.5 text-xs cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        {idx < 9 && (
                          <span className="rounded bg-muted px-1 font-mono text-[9px] text-muted-foreground">
                            Alt+{idx + 1}
                          </span>
                        )}
                        <span className="truncate font-medium">{item.name}</span>
                      </div>
                      <p className="truncate font-mono text-[10px] text-muted-foreground">{item.payload}</p>
                    </div>
                    <span className="shrink-0 rounded bg-primary/10 px-1 font-mono text-[9px] uppercase text-primary">
                      {item.type}
                    </span>
                  </DropdownMenuItem>
                ))
              )}
              <div className="mt-1 border-t border-border/50 pt-1">
                <DropdownMenuItem
                  onSelect={() => {
                    setDrawerTab("macros");
                    toggleExpanded(true);
                  }}
                  className="justify-center text-[11px] font-medium text-primary cursor-pointer"
                >
                  <Plus className="mr-1 h-3 w-3" />
                  {tr("管理 / 新增快捷指令...", "Manage / Add macros...")}
                </DropdownMenuItem>
              </div>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* 历史记录快速填充 */}
          {serialSendHistory.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border/60 bg-background/70 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
                  title={t("serial_send_history")}
                >
                  <History className="h-3.5 w-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="top" className="max-h-64 w-72 overflow-y-auto p-1.5">
                <div className="mb-1 flex items-center justify-between border-b border-border/40 px-2 pb-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {t("serial_send_history")}
                  </span>
                  <button
                    type="button"
                    onClick={onClearHistory}
                    className="flex items-center gap-0.5 text-[10px] text-destructive hover:underline cursor-pointer"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                    {tr("清空", "Clear")}
                  </button>
                </div>
                {serialSendHistory.map((item) => (
                  <DropdownMenuItem
                    key={item}
                    onSelect={() => onSelectHistoryItem(item)}
                    className="items-start py-1.5 font-mono text-xs cursor-pointer"
                  >
                    <span className="line-clamp-2 whitespace-pre-wrap break-all">{item}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* 单行输入栏：Enter 立即发送，Shift+Enter 自动展开多行编辑器 */}
          <div className="relative flex h-7 min-w-[160px] flex-1 items-center overflow-hidden rounded-md border border-border/80 bg-background transition-all focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15">
            <input
              type="text"
              value={serialSendText}
              onChange={(event) => {
                const value = event.target.value;
                setSerialSendText(value);
                if (!value.trim()) setSerialAutoSend(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void onSendSerialInput();
                } else if (event.key === "Enter" && event.shiftKey) {
                  event.preventDefault();
                  setDrawerTab("single");
                  toggleExpanded(true);
                }
              }}
              spellCheck={false}
              placeholder={
                serialSendType === "hex"
                  ? tr("输入 HEX 字节 (如 AA 55 01)，Enter 发送，Shift+Enter 多行", "HEX bytes (e.g. AA 55 01), Enter to send...")
                  : tr("输入串口指令，Enter 发送（Shift+Enter 展开多行）...", "Send command, Enter to send (Shift+Enter multiline)...")
              }
              className="h-full min-w-0 flex-1 bg-transparent px-2.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/55"
            />
            {serialSendType === "hex" && hexAnalysis && serialSendText && (
              <span
                className={cn(
                  "mr-1.5 shrink-0 rounded px-1 font-mono text-[9.5px]",
                  hexAnalysis.hasInvalid || hexAnalysis.isOdd
                    ? "bg-destructive/15 text-destructive font-medium"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {hexAnalysis.hasInvalid
                  ? "ERR"
                  : hexAnalysis.isOdd
                    ? "ODD"
                    : `${hexAnalysis.bytes}B${hexAnalysis.checksumResult ? "+" : ""}`}
              </span>
            )}
          </div>

          {/* 换行符 / HEX 校验 */}
          {serialSendType === "ascii" ? (
            <SelectPopover
              value={serialSendSuffix}
              onChange={(v) => setSerialSendSuffix(v as typeof serialSendSuffix)}
              options={[
                { value: "\r\n", label: "CRLF" },
                { value: "\n", label: "LF" },
                { value: "\r", label: "CR" },
                { value: "", label: tr("无换行", "None") },
              ]}
              className="h-7 w-20 min-w-0 pl-2 pr-5 font-mono text-[10.5px]"
              panelClassName="w-28"
              ariaLabel={t("serial_send_suffix")}
            />
          ) : (
            <SelectPopover
              value={serialChecksumType}
              onChange={(v) => setSerialChecksumType(v as SerialChecksumType)}
              options={SERIAL_CHECKSUM_OPTIONS.map((opt) => ({ value: opt.type, label: opt.label }))}
              className="h-7 w-24 min-w-0 pl-2 pr-5 font-mono text-[10.5px]"
              panelClassName="w-36"
              ariaLabel={tr("校验算法", "Checksum")}
            />
          )}

          {/* 定时循环开关（开启时内联间隔输入） */}
          <button
            type="button"
            onClick={toggleSerialAutoSend}
            className={cn(
              "inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[10.5px] font-medium transition-colors cursor-pointer",
              serialAutoSend
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                : "border-border/60 bg-background/70 text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
            title={t("serial_auto_send")}
          >
            <Repeat2 className={cn("h-3 w-3", serialAutoSend && "animate-spin text-emerald-500")} />
            <span className="hidden xl:inline">{t("serial_auto_send")}</span>
          </button>

          {serialAutoSend && (
            <div className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-1.5 text-[10px]">
              <Input
                type="text"
                inputMode="numeric"
                value={intervalDraft}
                onChange={(e) => setIntervalDraft(e.target.value.replace(/[^0-9]/g, ""))}
                onBlur={commitIntervalDraft}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    commitIntervalDraft();
                    (e.target as HTMLInputElement).blur();
                  }
                }}
                className="h-5 w-12 border-0 bg-background/80 px-1 py-0 text-center font-mono text-[10px] shadow-none focus-visible:ring-1 focus-visible:ring-emerald-500"
              />
              <span className="text-muted-foreground">ms</span>
              <span className="font-mono font-medium text-emerald-600 dark:text-emerald-400">#{serialAutoSendCount}</span>
            </div>
          )}

          {/* 主发送按钮 */}
          <Button
            type="button"
            size="sm"
            onClick={onSendSerialInput}
            disabled={!canSendNow}
            className={cn(
              "h-7 shrink-0 gap-1 rounded-md px-2.5 text-xs font-semibold cursor-pointer",
              serialAutoSend && "ring-1 ring-emerald-500/50",
            )}
          >
            <Send className="h-3 w-3" />
            <span>{t("serial_send_action")}</span>
          </Button>

          {/* 展开多行与快捷指令卡片面板 */}
          <button
            type="button"
            onClick={() => toggleExpanded(true)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border/60 bg-background/70 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
            title={tr("展开多行编辑与快捷指令面板", "Expand multiline & macros panel")}
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>

          {/* 隐藏发送栏 */}
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
            title={tr("隐藏发送栏", "Hide send bar")}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="shrink-0 border-t border-border/70 bg-card/95 px-3 pb-2.5 pt-1 shadow-[0_-8px_24px_-14px_rgba(0,0,0,0.28)] backdrop-blur-xl transition-all">
      {/* 1. 顶部极简拖拽条 */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={t("serial_send_resize")}
        title={t("serial_send_resize")}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          serialSendResizeRef.current = {
            pointerId: event.pointerId,
            startY: event.clientY,
            startHeight: serialSendEditorHeight,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          const resize = serialSendResizeRef.current;
          if (!resize || resize.pointerId !== event.pointerId) return;
          const maximum = Math.max(140, Math.floor(window.innerHeight * 0.45));
          setSerialSendEditorHeight(
            Math.min(maximum, Math.max(68, resize.startHeight + resize.startY - event.clientY)),
          );
        }}
        onPointerUp={(event) => {
          if (serialSendResizeRef.current?.pointerId !== event.pointerId) return;
          serialSendResizeRef.current = null;
          try {
            event.currentTarget.releasePointerCapture(event.pointerId);
          } catch {
            // 指针捕获可能已被浏览器隐式释放（窗口失焦/手势中断），忽略 NotFoundError
          }
        }}
        onPointerCancel={() => {
          serialSendResizeRef.current = null;
        }}
        className="group -mx-3 -mt-1 mb-1 flex h-2.5 cursor-row-resize touch-none items-center justify-center select-none"
      >
        <span className="h-1 w-10 rounded-full bg-border/80 transition-all duration-200 group-hover:w-16 group-hover:bg-primary/80 group-active:bg-primary" />
      </div>

      {/* 2. 顶栏：标题 + 单条/快捷指令切换 ｜ 历史 + 收起/隐藏 */}
      <div className="mb-2 flex min-w-0 items-center justify-between gap-2 select-none">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex shrink-0 items-center gap-1.5 text-xs font-semibold tracking-tight text-foreground">
            <Send className="h-3.5 w-3.5 text-primary" />
            {t("serial_send_editor")}
          </span>

          {/* 单条发送 / 快捷指令 视图切换 */}
          <div className="flex h-6 shrink-0 items-center rounded-md bg-muted/70 p-0.5 ring-1 ring-border/50">
            <button
              type="button"
              onClick={() => setDrawerTab("single")}
              className={cn(
                "h-5 rounded px-2 text-[10.5px] font-medium transition-all cursor-pointer",
                drawerTab === "single"
                  ? "bg-background text-foreground font-semibold shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t("serial_single_tab")}
            </button>
            <button
              type="button"
              onClick={() => setDrawerTab("macros")}
              className={cn(
                "flex h-5 items-center gap-1 rounded px-2 text-[10.5px] font-medium transition-all cursor-pointer",
                drawerTab === "macros"
                  ? "bg-background text-foreground font-semibold shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span>{t("serial_macros_tab")}</span>
              {macros.length > 0 && (
                <span className="rounded bg-primary/15 px-1 font-mono text-[9.5px] text-primary">
                  {macros.length}
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* 历史记录下拉菜单 */}
          {serialSendHistory.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex h-6 shrink-0 items-center gap-1 rounded-lg border border-border/60 bg-muted/30 px-2 text-[10.5px] text-muted-foreground shadow-2xs transition-colors hover:bg-muted/70 hover:text-foreground cursor-pointer"
                  title={t("serial_send_history")}
                >
                  <History className="h-3 w-3" />
                  <span className="hidden sm:inline">{t("serial_send_history")}</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" className="max-h-72 w-80 overflow-y-auto p-1.5">
                <div className="flex items-center justify-between px-2 pb-1.5 pt-0.5 border-b border-border/40 mb-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {t("serial_send_history")}
                  </span>
                  <button
                    type="button"
                    onClick={onClearHistory}
                    className="text-[10px] text-destructive hover:underline flex items-center gap-0.5 cursor-pointer"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                    {tr("清空历史", "Clear")}
                  </button>
                </div>
                {serialSendHistory.map((item) => (
                  <DropdownMenuItem
                    key={item}
                    onSelect={() => onSelectHistoryItem(item)}
                    className="items-start font-mono text-xs cursor-pointer py-1.5"
                  >
                    <span className="line-clamp-2 whitespace-pre-wrap break-all">{item}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* 收起为单行发送条 */}
          <button
            type="button"
            onClick={() => toggleExpanded(false)}
            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/70 hover:text-foreground transition-colors cursor-pointer"
            title={tr("收起为单行发送栏", "Collapse to single-line bar")}
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>

          {/* 隐藏发送栏 */}
          <button
            type="button"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/70 hover:text-foreground transition-colors cursor-pointer"
            title={tr("隐藏发送面板", "Hide send panel")}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {drawerTab === "macros" ? (
        <div className="space-y-2">
          {/* 添加与导入导出条 */}
          <div className="flex flex-wrap items-center gap-1.5">
            <Input
              value={macroNameInput}
              onChange={(e) => setMacroNameInput(e.target.value)}
              placeholder={t("serial_macro_name")}
              className="h-7 w-28 text-xs font-medium"
            />
            <Input
              value={macroPayloadInput}
              onChange={(e) => setMacroPayloadInput(e.target.value)}
              placeholder={macroTypeInput === "hex" ? "AA 55 01 00" : "AT+RST"}
              className="h-7 min-w-[160px] flex-1 font-mono text-xs"
            />
            <div className="flex h-7 items-center rounded-md border border-border/60 bg-muted/40 p-0.5 text-[10.5px]">
              <button
                type="button"
                onClick={() => setMacroTypeInput("ascii")}
                className={cn(
                  "h-6 rounded px-1.5 font-mono cursor-pointer",
                  macroTypeInput === "ascii" ? "bg-background font-semibold shadow-xs" : "text-muted-foreground",
                )}
              >
                TXT
              </button>
              <button
                type="button"
                onClick={() => setMacroTypeInput("hex")}
                className={cn(
                  "h-6 rounded px-1.5 font-mono cursor-pointer",
                  macroTypeInput === "hex" ? "bg-background font-semibold shadow-xs" : "text-muted-foreground",
                )}
              >
                HEX
              </button>
            </div>
            {macroTypeInput === "ascii" ? (
              <SelectPopover
                value={macroSuffixInput}
                onChange={(v) => setMacroSuffixInput((v ?? "") as "\r\n" | "\n" | "\r" | "")}
                options={[
                  { value: "\r\n", label: "CRLF" },
                  { value: "\n", label: "LF" },
                  { value: "\r", label: "CR" },
                  { value: "", label: "None" },
                ]}
                className="h-7 min-w-0 w-20 pl-2 pr-5 font-mono text-[10.5px]"
                panelClassName="w-24"
              />
            ) : (
              <SelectPopover
                value={macroChecksumInput}
                onChange={(v) => v && setMacroChecksumInput(v as SerialChecksumType)}
                options={SERIAL_CHECKSUM_OPTIONS.map((opt) => ({ value: opt.type, label: opt.label }))}
                className="h-7 min-w-0 w-24 pl-2 pr-5 font-mono text-[10.5px]"
                panelClassName="w-32"
              />
            )}
            <Button
              size="sm"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={!macroPayloadInput.trim() || !onSaveMacro}
              onClick={() => {
                if (!onSaveMacro || !macroPayloadInput.trim()) return;
                onSaveMacro({
                  id: `macro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  name: macroNameInput.trim() || macroPayloadInput.trim().slice(0, 16),
                  type: macroTypeInput,
                  payload: macroPayloadInput,
                  suffix: macroSuffixInput,
                  checksumType: macroChecksumInput,
                });
                setMacroNameInput("");
                setMacroPayloadInput("");
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              {t("serial_macro_add")}
            </Button>
            <input
              ref={macroImportRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file || !onImportMacros) return;
                const reader = new FileReader();
                reader.onload = () => {
                  try {
                    const parsed = JSON.parse(String(reader.result || "[]"));
                    if (Array.isArray(parsed)) {
                      onImportMacros(parsed);
                    }
                  } catch {
                    /* ignore invalid JSON */
                  }
                };
                reader.readAsText(file);
              }}
            />
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-[11px]"
              onClick={() => macroImportRef.current?.click()}
              title={t("serial_macro_import")}
            >
              <Upload className="h-3 w-3" />
              {t("serial_macro_import")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-[11px]"
              disabled={macros.length === 0}
              onClick={() => {
                const blob = new Blob([JSON.stringify(macros, null, 2)], { type: "application/json" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = "qshell-serial-macros.json";
                a.click();
                URL.revokeObjectURL(url);
              }}
              title={t("serial_macro_export")}
            >
              <Download className="h-3 w-3" />
              {t("serial_macro_export")}
            </Button>
          </div>

          {/* 常驻多条快捷发送列表 */}
          <div className="max-h-36 overflow-y-auto pr-1">
            {macros.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border/60 py-4 text-center text-[11px] text-muted-foreground">
                {t("serial_macro_empty")}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                {macros.map((item, idx) => (
                  <div
                    key={item.id}
                    className="group flex items-center justify-between gap-1.5 rounded-lg border border-border/60 bg-background/80 px-2 py-1 text-xs hover:border-primary/40"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        {idx < 9 && (
                          <span className="rounded bg-muted px-1 font-mono text-[9.5px] text-muted-foreground">
                            Alt+{idx + 1}
                          </span>
                        )}
                        <span className="truncate font-medium text-foreground" title={item.name}>
                          {item.name}
                        </span>
                        <span className="rounded bg-primary/10 px-1 font-mono text-[9px] uppercase text-primary">
                          {item.type}
                        </span>
                      </div>
                      <p className="truncate font-mono text-[10.5px] text-muted-foreground" title={item.payload}>
                        {item.payload}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {onDeleteMacro && (
                        <button
                          type="button"
                          onClick={() => onDeleteMacro(item.id)}
                          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground/65 transition-opacity hover:bg-destructive/10 hover:text-destructive hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                          title={tr("删除", "Delete")}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                      <Button
                        size="sm"
                        disabled={!isConnected}
                        className="h-6 px-2 text-[11px] gap-1"
                        onClick={() => onSendMacro?.(item)}
                      >
                        <Send className="h-2.5 w-2.5" />
                        {t("serial_send_action")}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* 一体化多行编辑卡片：全宽编辑区 + 底部内嵌操作栏（消除碎片化留白） */
        <div className="min-w-0 overflow-hidden rounded-xl border border-border/80 bg-background shadow-2xs transition-all focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15">
          <textarea
            value={serialSendText}
            onChange={(event) => {
              const value = event.target.value;
              setSerialSendText(value);
              if (!value.trim()) setSerialAutoSend(false);
            }}
            onKeyDown={(event) => {
              if (serialEnterToSend) {
                if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
                  event.preventDefault();
                  void onSendSerialInput();
                }
              } else {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  void onSendSerialInput();
                }
              }
            }}
            rows={3}
            spellCheck={false}
            placeholder={
              serialSendType === "hex"
                ? t("serial_send_hex_placeholder")
                : serialEnterToSend
                  ? t("serial_send_text_placeholder")
                  : tr("在此输入多行或单条指令（Ctrl+Enter 发送）...", "Enter command(s) to send (Ctrl+Enter to send)...")
            }
            style={{ height: serialSendEditorHeight }}
            className="block w-full resize-none bg-transparent px-3 py-2 font-mono text-xs leading-5 text-foreground outline-none placeholder:text-muted-foreground/55"
          />

          {/* 卡片内置工具底栏：左侧格式/校验/字节统计 ｜ 右侧定时循环/回车模式/主发送 */}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 border-t border-border/50 bg-muted/25 px-2.5 py-1.5 text-[10.5px] text-muted-foreground select-none">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {/* TXT / HEX 切换胶囊 */}
              <div className="flex h-6 shrink-0 items-center rounded-md bg-muted/80 p-0.5 ring-1 ring-border/50">
                <button
                  type="button"
                  onClick={() => onSwitchSendType("ascii")}
                  className={cn(
                    "h-5 rounded px-2 text-[10.5px] font-medium transition-all cursor-pointer",
                    serialSendType === "ascii"
                      ? "bg-background text-foreground font-semibold shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  title={tr("切换为 ASCII 文本模式（若当前为 HEX 则自动解码为文本）", "Switch to ASCII mode")}
                >
                  {t("serial_send_ascii")}
                </button>
                <button
                  type="button"
                  onClick={() => onSwitchSendType("hex")}
                  className={cn(
                    "h-5 rounded px-2 text-[10.5px] font-medium transition-all cursor-pointer",
                    serialSendType === "hex"
                      ? "bg-background text-foreground font-semibold shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  title={tr("切换为 HEX 十六进制模式（若当前为文本则自动编码为 HEX 字节流）", "Switch to HEX mode")}
                >
                  HEX
                </button>
              </div>

              {/* 换行结束符 / HEX 校验算法 */}
              {serialSendType === "ascii" ? (
                <SelectPopover
                  value={serialSendSuffix}
                  onChange={(v) => setSerialSendSuffix(v as typeof serialSendSuffix)}
                  options={[
                    { value: "\r\n", label: "CRLF (\\r\\n)" },
                    { value: "\n", label: "LF (\\n)" },
                    { value: "\r", label: "CR (\\r)" },
                    { value: "", label: t("serial_send_no_suffix") },
                  ]}
                  className="h-6 min-w-0 w-28 pl-2 pr-5 font-mono text-[10.5px]"
                  panelClassName="w-32"
                  ariaLabel={t("serial_send_suffix")}
                />
              ) : (
                <SelectPopover
                  value={serialChecksumType}
                  onChange={(v) => setSerialChecksumType(v as SerialChecksumType)}
                  options={SERIAL_CHECKSUM_OPTIONS.map((opt) => ({ value: opt.type, label: opt.label }))}
                  className="h-6 min-w-0 w-28 pl-2 pr-5 font-mono text-[10.5px]"
                  panelClassName="w-36"
                  ariaLabel={tr("自动计算并追加校验码", "Checksum")}
                />
              )}

              {/* HEX 字节工具：大小端 / 成对空格 */}
              {serialSendType === "hex" && serialSendText && (
                <>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        className="flex h-6 items-center gap-1 rounded-md border border-border/60 bg-background/70 px-2 font-mono text-[10.5px] text-foreground/90 transition-colors hover:bg-muted cursor-pointer"
                        title={tr("大端/小端字节序翻转转换", "Endianness byte swap")}
                      >
                        <ArrowLeftRight className="h-2.5 w-2.5 text-primary" />
                        <span>{tr("大小端", "Endian")}</span>
                        <ChevronDown className="h-2 w-2 opacity-60" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" side="top" className="min-w-44 p-1">
                      <DropdownMenuItem
                        onClick={() => swapEndianness(2)}
                        className="py-1.5 font-mono text-xs cursor-pointer"
                      >
                        <span>16位 / 双字节翻转</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => swapEndianness(4)}
                        className="py-1.5 font-mono text-xs cursor-pointer"
                      >
                        <span>32位 / 四字节翻转</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => swapEndianness(0)}
                        className="py-1.5 font-mono text-xs cursor-pointer"
                      >
                        <span>全字节序列倒序</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>

                  <button
                    type="button"
                    onClick={toggleHexSpacing}
                    className="flex h-6 items-center gap-1 rounded-md border border-border/60 bg-background/70 px-2 font-mono text-[10.5px] text-foreground/90 transition-colors hover:bg-muted cursor-pointer"
                    title={/\s/.test(serialSendText) ? "一键去除所有空格 (如 0102AABB)" : "一键成对添加空格 (如 01 02 AA BB)"}
                  >
                    <Sparkles className="h-2.5 w-2.5 text-amber-500" />
                    {/\s/.test(serialSendText) ? tr("去空格", "Compact") : tr("空格排版", "Space")}
                  </button>
                </>
              )}

              {/* 清空按钮 */}
              {serialSendText && (
                <button
                  type="button"
                  onClick={() => {
                    setSerialSendText("");
                    setSerialAutoSend(false);
                  }}
                  className="flex h-6 items-center gap-1 rounded-md border border-border/50 bg-background/50 px-1.5 text-[10.5px] text-muted-foreground transition-colors hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive cursor-pointer"
                  title={t("serial_send_clear")}
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>{t("serial_send_clear")}</span>
                </button>
              )}

              {/* 字节统计 + HEX 校验实时提示 */}
              <span className="shrink-0 whitespace-nowrap rounded border border-border/45 bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {serialSendType === "hex" && hexAnalysis
                  ? tr(`${hexAnalysis.bytes} 字节`, `${hexAnalysis.bytes} B`)
                  : t("serial_send_summary", {
                      lines: serialSendText ? serialSendText.split(/\r\n|\r|\n/).length : 0,
                      characters: serialSendText.length,
                    })}
              </span>

              {serialSendType === "hex" && hexAnalysis && serialSendText && (
                <div className="flex items-center gap-1.5 font-mono text-[10px]">
                  {hexAnalysis.isOdd && (
                    <span className="flex items-center gap-0.5 font-medium text-amber-500">
                      ⚠️ {tr("奇数半字节", "Odd nibble")}
                    </span>
                  )}
                  {hexAnalysis.hasInvalid && (
                    <span className="flex items-center gap-0.5 font-medium text-destructive">
                      ⚠️ {tr("非法HEX", "Invalid HEX")}
                    </span>
                  )}
                  {hexAnalysis.checksumResult && (
                    <span className="font-medium text-emerald-600 dark:text-emerald-400">
                      + {tr("校验:", "CRC:")} {hexAnalysis.checksumResult}
                    </span>
                  )}
                  {!hexAnalysis.isOdd && !hexAnalysis.hasInvalid && !hexAnalysis.checksumResult && hexAnalysis.bytes > 0 && (
                    <span className="font-medium text-emerald-600/90 dark:text-emerald-400/90">✓</span>
                  )}
                </div>
              )}
            </div>

            {/* 右侧：定时循环 + 回车快捷键切换 + 主发送按钮 */}
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={toggleSerialAutoSend}
                className={cn(
                  "inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 font-medium transition-all cursor-pointer",
                  serialAutoSend
                    ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shadow-2xs"
                    : "border-border/60 bg-background/70 text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
                title={t("serial_auto_send")}
              >
                <Repeat2 className={cn("h-3 w-3", serialAutoSend && "animate-spin text-emerald-500")} />
                <span>{t("serial_auto_send")}</span>
              </button>

              {serialAutoSend && (
                <div className="flex h-6 items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-1.5 text-[10.5px]">
                  <Input
                    type="text"
                    inputMode="numeric"
                    value={intervalDraft}
                    onChange={(e) => setIntervalDraft(e.target.value.replace(/[^0-9]/g, ""))}
                    onBlur={commitIntervalDraft}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        commitIntervalDraft();
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                    className="h-[18px] w-12 border-0 bg-background/85 px-1 py-0 text-center font-mono text-[10.5px] shadow-none focus-visible:ring-1 focus-visible:ring-emerald-500"
                  />
                  <span className="text-muted-foreground">ms</span>
                  <span className="inline-flex items-center gap-1 font-mono font-medium text-emerald-600 dark:text-emerald-400">
                    <Activity className="h-2.5 w-2.5 animate-pulse" />
                    #{serialAutoSendCount}
                  </span>
                </div>
              )}

              {serialLineDelay > 0 && (
                <span className="text-[10px] text-muted-foreground/80">
                  {t("serial_line_delay", { value: serialLineDelay })}
                </span>
              )}

              <button
                type="button"
                onClick={() => setSerialEnterToSend((v) => !v)}
                className={cn(
                  "flex h-6 items-center gap-1 rounded-md border px-2 font-mono text-[10.5px] transition-colors cursor-pointer",
                  serialEnterToSend
                    ? "border-primary/30 bg-primary/10 font-medium text-primary"
                    : "border-border/60 bg-background/70 text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
                title={tr("点击切换：Enter 发送 或 Ctrl+Enter 发送", "Toggle Enter vs Ctrl+Enter to send")}
              >
                <CornerDownLeft className="h-2.5 w-2.5" />
                {serialEnterToSend ? tr("Enter 发送", "Enter") : tr("Ctrl+Enter", "Ctrl+Enter")}
              </button>

              <Button
                type="button"
                size="sm"
                onClick={onSendSerialInput}
                disabled={!canSendNow}
                className={cn(
                  "h-6 gap-1 rounded-md px-3 text-[11px] font-semibold shadow-2xs transition-all cursor-pointer",
                  serialAutoSend && "ring-2 ring-emerald-500/45",
                )}
              >
                <Send className="h-3 w-3" />
                <span>{t("serial_send_action")}</span>
                <span className="font-mono text-[9.5px] opacity-80">
                  {serialEnterToSend ? "↵" : "Ctrl+↵"}
                </span>
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
