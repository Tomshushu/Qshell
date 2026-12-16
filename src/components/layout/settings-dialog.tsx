import React, {
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { useAppStore, DEFAULT_SFTP_EXCLUSIONS } from "@/store";
import { useTranslation, LANGUAGES } from "@/i18n";
import { UI_STYLES } from "@/styles/themes/registry";
import {
  PRESET_TERMINAL_THEMES,
  getTerminalTheme,
} from "@/utils/terminal-themes";
import { CJK_FONT_PRESETS, FONT_PRESETS } from "@/lib/font-presets";
import { TerminalThemeDialog } from "@/components/workspace/modules/terminal-theme-dialog";
import { TerminalThemePreview } from "@/components/workspace/modules/terminal-theme-preview";
import { backend } from "@/services/api";
import type { AuditLog } from "@/services/api/types";
import { Card, CardContent } from "@/components/ui/card";
import { Kbd } from "@/components/ui/kbd";
import { QshellLoader } from "@/components/ui/qshell-loader";
import { Switch } from "@/components/ui/switch";
import { playSound, SoundType } from "@/lib/sound";
import { resetNotificationPermissionCache } from "@/services/system-notification";
import { resolveRecordingDirectory } from "@/lib/app-paths";
import { SelectPopover } from '@/components/ui/select-popover'
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
} from "@/components/ui/tooltip";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Settings,
  Trash2,
  Loader2,
  Search,
  Check,
  Plus,
  X,
  FileDown,
  Clock,
  Keyboard,
  ExternalLink,
  Minus,
  Palette,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Terminal,
  HelpCircle,
  Globe,
  Sparkles,
  LayoutGrid,
  List,
  Grid2X2,
  Grid3X3,
  Shapes,
  FileX,
  RotateCcw,
  GitBranch,
  ShieldCheck,
  Lock,
  KeyRound,
  RotateCw,
  Cloud,
  CheckCircle2,
  AlertCircle,
  Zap,
} from "lucide-react";
import { useUpdaterStore } from "@/store/updater-store";
import { Z_LAYER } from "@/lib/z-layer";
import { useAppVersion } from "@/utils/version";
import { getAllFileIconThemes } from "@/components/file-icons";
import { KnownHostsPanel } from "./known-hosts-panel";
import { AuthProfilesPanel } from "./auth-profiles-panel";
import { SyncSettingsPanel } from "./sync-settings-panel";
import { ShortcutSettingsPanel } from "./shortcut-settings-panel";
import { AISettingsPanel } from "./ai-settings-panel";
import { LogonScriptsTab } from "@/components/server/logon-scripts-tab";

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const openExternalUrl = async (url: string) => {
  try {
    if (isTauri) {
      const { open } = await import("@tauri-apps/plugin-shell");
      await open(url);
    } else {
      window.open(url, "_blank");
    }
  } catch {
    window.open(url, "_blank");
  }
};

interface EncodingOption {
  value: string;
  label: string;
  group: string;
  aliases?: string;
}

const TERMINAL_ENCODINGS: EncodingOption[] = [
  {
    value: "default",
    label: "Default Language",
    group: "common",
    aliases: "默认 UTF-8",
  },
  {
    value: "utf-8",
    label: "Unicode (UTF-8)",
    group: "common",
    aliases: "UTF8 Unicode",
  },
  {
    value: "gbk",
    label: "Chinese Simplified (GBK)",
    group: "chinese",
    aliases: "简体中文 CP936",
  },
  {
    value: "gb18030",
    label: "Chinese Simplified (GB18030)",
    group: "chinese",
    aliases: "简体中文",
  },
  {
    value: "gb2312",
    label: "Chinese Simplified (GB2312)",
    group: "chinese",
    aliases: "简体中文",
  },
  {
    value: "big5",
    label: "Chinese Traditional (Big5)",
    group: "chinese",
    aliases: "繁体中文 CP950",
  },
  {
    value: "euc-jp",
    label: "Japanese (EUC)",
    group: "east_asia",
    aliases: "日文 EUC-JP",
  },
  {
    value: "shift_jis",
    label: "Japanese (Shift-JIS)",
    group: "east_asia",
    aliases: "日文 SJIS CP932",
  },
  {
    value: "euc-kr",
    label: "Korean (EUC)",
    group: "east_asia",
    aliases: "韩文 CP949",
  },
  { value: "cp864", label: "Arabic (DOS)", group: "middle_east", aliases: "阿拉伯" },
  {
    value: "iso-8859-6",
    label: "Arabic (ISO)",
    group: "middle_east",
    aliases: "阿拉伯",
  },
  {
    value: "windows-1256",
    label: "Arabic (Windows)",
    group: "middle_east",
    aliases: "阿拉伯",
  },
  { value: "cp862", label: "Hebrew (DOS)", group: "middle_east", aliases: "希伯来" },
  {
    value: "iso-8859-8",
    label: "Hebrew (ISO-Visual)",
    group: "middle_east",
    aliases: "希伯来",
  },
  {
    value: "iso-8859-8-i",
    label: "Hebrew (ISO-Logical)",
    group: "middle_east",
    aliases: "希伯来",
  },
  {
    value: "windows-1255",
    label: "Hebrew (Windows)",
    group: "middle_east",
    aliases: "希伯来",
  },
  { value: "iso-8859-2", label: "Central European (ISO)", group: "europe" },
  { value: "windows-1250", label: "Central European (Windows)", group: "europe" },
  {
    value: "iso-8859-5",
    label: "Cyrillic (ISO)",
    group: "europe",
    aliases: "西里尔",
  },
  {
    value: "koi8-r",
    label: "Cyrillic (KOI8-R)",
    group: "europe",
    aliases: "俄语",
  },
  {
    value: "koi8-u",
    label: "Cyrillic (KOI8-U)",
    group: "europe",
    aliases: "乌克兰语",
  },
  {
    value: "windows-1251",
    label: "Cyrillic (Windows)",
    group: "europe",
    aliases: "西里尔",
  },
  {
    value: "ibm866",
    label: "Cyrillic (IBM-866)",
    group: "europe",
    aliases: "西里尔 DOS",
  },
  { value: "cp855", label: "Cyrillic (DOS)", group: "europe", aliases: "西里尔" },
  { value: "iso-8859-7", label: "Greek (ISO)", group: "europe", aliases: "希腊" },
  {
    value: "windows-1253",
    label: "Greek (Windows)",
    group: "europe",
    aliases: "希腊",
  },
  { value: "cp869", label: "Greek (DOS)", group: "europe", aliases: "希腊" },
  {
    value: "windows-874",
    label: "Thai (Windows)",
    group: "other",
    aliases: "泰文",
  },
  {
    value: "iso-8859-9",
    label: "Turkish (ISO)",
    group: "other",
    aliases: "土耳其",
  },
  {
    value: "windows-1254",
    label: "Turkish (Windows)",
    group: "other",
    aliases: "土耳其",
  },
  { value: "cp857", label: "Turkish (DOS)", group: "other", aliases: "土耳其" },
  {
    value: "windows-1258",
    label: "Vietnamese (Windows)",
    group: "other",
    aliases: "越南",
  },
  {
    value: "windows-1252",
    label: "Western European (Windows)",
    group: "other",
    aliases: "西欧",
  },
  {
    value: "cp437",
    label: "Western European (DOS)",
    group: "other",
    aliases: "西欧",
  },
  {
    value: "iso-8859-1",
    label: "Western European (ISO)",
    group: "other",
    aliases: "西欧 Latin1",
  },
];

function TerminalEncodingSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("all");
  const selected =
    TERMINAL_ENCODINGS.find((item) => item.value === value) ??
    TERMINAL_ENCODINGS[0];
  const groups = [
    "all",
    "common",
    "chinese",
    "east_asia",
    "middle_east",
    "europe",
    "other",
  ];
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filtered = TERMINAL_ENCODINGS.filter((item) => {
    if (group !== "all" && item.group !== group) return false;
    if (!normalizedQuery) return true;
    return `${item.label} ${item.value} ${item.aliases ?? ""}`
      .toLocaleLowerCase()
      .includes(normalizedQuery);
  });

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-9 w-full items-center gap-3 rounded-md border border-border bg-background px-3 text-left outline-none transition-colors hover:bg-accent/40 focus:ring-1 focus:ring-primary"
      >
        <span className="flex h-5 min-w-10 items-center justify-center rounded bg-muted px-1.5 font-mono text-[10px] font-semibold text-foreground">
          {selected.value === "default"
            ? "AUTO"
            : selected.value.toUpperCase().slice(0, 8)}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-foreground">
          {selected.label}
        </span>
        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
      </button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setQuery("");
            setGroup("all");
          }
        }}
      >
        <DialogContent className="flex h-[min(560px,calc(100vh-2rem))] w-[min(640px,calc(100vw-2rem))] max-w-[640px] flex-col gap-0 overflow-hidden border-border/60 bg-background p-0 rounded-xl shadow-2xl">
          <DialogHeader className="border-b border-border/60 px-5 py-4">
            <DialogTitle className="text-[15px]">
              {t("encoding_select_title")}
            </DialogTitle>
            <DialogDescription className="text-[11px]">
              {t("encoding_select_description")}
            </DialogDescription>
          </DialogHeader>
          <div className="border-b border-border/60 px-5 py-3">
            <div className="flex h-9 items-center gap-2 rounded-md border border-border bg-muted/20 px-3 focus-within:border-primary/50 focus-within:ring-1 focus-within:ring-primary/20">
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
              <input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("encoding_search_placeholder")}
                className="h-full min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/70"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="text-muted-foreground hover:text-foreground"
                  aria-label={t("common_clear_search")}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
          <div className="flex min-h-0 flex-1">
            <nav className="w-28 shrink-0 border-r border-border/60 bg-muted/15 p-2">
              {groups.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setGroup(item)}
                  className={cn(
                    "mb-0.5 flex h-8 w-full items-center rounded-md px-3 text-xs transition-colors",
                    group === item
                      ? "bg-accent font-medium text-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {t(`encoding_group_${item}`)}
                </button>
              ))}
            </nav>
            <div className="min-w-0 flex-1 overflow-y-auto p-2">
              {filtered.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                  {t("encoding_no_match")}
                </div>
              ) : (
                filtered.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => {
                      onChange(item.value);
                      setOpen(false);
                      setQuery("");
                      setGroup("all");
                    }}
                    className={cn(
                      "flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors",
                      value === item.value
                        ? "bg-primary/10 text-foreground"
                        : "hover:bg-accent/60",
                    )}
                  >
                    <span
                      className={cn(
                        "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border",
                        value === item.value
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border",
                      )}
                    >
                      {value === item.value && <Check className="h-3 w-3" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium">
                        {item.label}
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-[10px] text-muted-foreground">
                        {item.value}
                      </span>
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTab?:
    | "general"
    | "security"
    | "account"
    | "ai"
    | "terminal"
    | "sftp"
    | "logs"
    | "shortcuts"
    | "known_hosts"
    | "auth_profiles";
}

export function SettingsDialog({ open, onOpenChange, defaultTab }: SettingsDialogProps) {
  const [showThemeDialog, setShowThemeDialog] = useState(false);
  // 跳过首次挂载：避免初始 open=false 时误播 Close 音
  const mountedRef = useRef(false);

  // 面板打开播放 Open 上升音，关闭播放 Close 下降音（受全局开关控制）
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      if (open) playSound(SoundType.Open);
      return;
    }
    if (open) {
      playSound(SoundType.Open);
    } else {
      playSound(SoundType.Close);
    }
  }, [open]);

  return (
    <TooltipProvider delayDuration={200}>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-5xl h-[min(680px,calc(100vh-2rem))] flex flex-col p-0 overflow-hidden border border-border/60 glass-strong shadow-2xl dark:shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08),0_24px_48px_-12px_rgba(0,0,0,0.7)] ring-1 ring-white/5 rounded-2xl gap-0">
          <SettingsPanel defaultTab={defaultTab} onOpenThemeDialog={() => setShowThemeDialog(true)} />
        </DialogContent>
      {/* 主题弹框嵌套进设置 Dialog 内（而非兄弟节点），共享 DismissableLayer 作用域，
          关闭主题弹框时不会误关设置弹框（修复「关一个全关」问题）。
          显式抬到「设置」之上，不再只依赖 Portal 的 DOM 后置顺序。 */}
      <TerminalThemeDialog
        open={showThemeDialog}
        onOpenChange={setShowThemeDialog}
        dialogZIndex={Z_LAYER.MODAL_CONTENT + 2}
      />
      </Dialog>
    </TooltipProvider>
  );
}

// ── 设置项标签 + 小问号提示 ──────────────────────────────────────────
// 统一封装：左侧文字 + HelpCircle 图标，hover 显示描述 Tooltip
function SettingLabelWithHint({
  label,
  desc,
  className,
}: {
  label: React.ReactNode;
  desc?: string | null;
  className?: string;
}) {
  const { t } = useTranslation();
  if (!desc) {
    return (
      <span className={cn("font-medium text-foreground", className)}>
        {label}
      </span>
    );
  }
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 font-medium text-foreground",
        className,
      )}
    >
      <span>{label}</span>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            role="button"
            className="inline-flex items-center justify-center text-muted-foreground/50 hover:text-foreground cursor-help transition-colors rounded-full focus:outline-none"
            aria-label={typeof label === "string" ? label : t("set_ext_hint_aria")}
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-[280px] text-[11px] leading-relaxed">
          {desc}
        </TooltipContent>
      </Tooltip>
    </span>
  );
}

// ── 侧边栏底部快捷选择器：hover 整组时右侧展开浮层 ──────────────────
// 用于「语言设置」「外观主题」等，替代原生 <select>，丝滑展开。
interface QuickSelectItem {
  value: string;
  label: string;
}
function SidebarQuickSelect({
  label,
  icon,
  items,
  value,
  onSelect,
  getDisplay,
}: {
  label: string;
  icon: React.ReactNode;
  items: QuickSelectItem[];
  value: string;
  onSelect: (v: string) => void;
  getDisplay: (v: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openedByClickRef = useRef(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // 仅取消关闭定时器，不重新计算位置 —— panel.mouseenter 用这个，
  // 避免鼠标在 wrap / panel 不同位置来回时弹框位置反复跳变
  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  // 仅在 wrap 首次进入（open=false）时计算位置并打开；
  // 已打开时只取消关闭定时器，不重算位置，保证弹框稳定不动
  const openPanel = () => {
    cancelClose();
    if (open) return;
    if (wrapRef.current) {
      const r = wrapRef.current.getBoundingClientRect();
      const w = 200;
      const left = Math.min(r.right + 8, window.innerWidth - w - 8);
      const estH = Math.min(440, items.length * 32 + 8);
      const dialogEl = wrapRef.current.closest(
        '[role="dialog"]',
      ) as HTMLElement | null;
      const dialogRect = dialogEl?.getBoundingClientRect();
      const minY = dialogRect ? dialogRect.top + 8 : 8;
      const maxY = dialogRect ? dialogRect.bottom - 8 : window.innerHeight - 8;
      const top = Math.min(Math.max(minY, r.top), maxY - estH);
      setPos({ top, left });
    }
    setOpen(true);
  };
  const handleButtonClick = () => {
    cancelClose();
    if (!open) {
      openedByClickRef.current = true;
      openPanel();
    } else if (!openedByClickRef.current) {
      // 鼠标悬停已自动打开时，首次点击按钮改为锁定展开而非立刻切换关闭
      openedByClickRef.current = true;
    } else {
      openedByClickRef.current = false;
      setOpen(false);
    }
  };
  const scheduleClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      openedByClickRef.current = false;
      setOpen(false);
    }, 120);
  };

  // Radix Dialog 会为 portal 子元素设 inert/pointer-events:none，需清除以恢复交互
  useEffect(() => {
    if (!open) return;
    const restore = () => {
      const el = panelRef.current;
      if (!el) return;
      el.removeAttribute("inert");
      el.style.pointerEvents = "auto";
    };
    const raf1 = requestAnimationFrame(restore);
    const raf2 = requestAnimationFrame(() => requestAnimationFrame(restore));
    // 打开后自动滚动到选中项，确保用户立刻看到当前选中语言，无需手动滚动
    const raf3 = requestAnimationFrame(() => {
      const el = panelRef.current;
      if (!el) return;
      const selBtn = el.querySelector(
        '[data-sel="true"]',
      ) as HTMLElement | null;
      if (selBtn) {
        // block:'nearest' 选中项在可视区时不动，不在时滚到可视区
        selBtn.scrollIntoView({ block: "nearest" });
      }
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      cancelAnimationFrame(raf3);
    };
  }, [open]);

  useEffect(
    () => () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    },
    [],
  );

  return (
    <div
      ref={wrapRef}
      className="relative"
      onMouseEnter={() => {
        if (!open) openedByClickRef.current = false;
        openPanel();
      }}
      onMouseLeave={scheduleClose}
    >
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={handleButtonClick}
        onKeyDown={(e) => {
          if (e.key === "Escape" && open) {
            e.stopPropagation();
            openedByClickRef.current = false;
            setOpen(false);
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            openPanel();
          }
        }}
        className={cn(
          "w-full flex items-center gap-2.5 px-3 py-2.5 rounded-md text-xs text-left transition-colors cursor-pointer",
          open
            ? "bg-accent text-accent-foreground font-semibold"
            : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
        )}
      >
        <span className="flex-shrink-0 flex items-center justify-center h-3.5 w-3.5">
          {icon}
        </span>
        <span className="flex-1 truncate">{label}</span>
        <span className="truncate max-w-[80px] font-medium text-foreground/90">
          {getDisplay(value)}
        </span>
        <ChevronRight
          className={cn(
            "h-3 w-3 flex-shrink-0 transition-transform",
            open && "translate-x-0.5",
          )}
        />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            className="fixed z-popup w-[200px] rounded-xl border bg-popover shadow-xl overflow-hidden animate-in fade-in-0 zoom-in-95 origin-left"
            style={{ animationDuration: "130ms", top: pos.top, left: pos.left }}
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
          >
            <div
              className="p-1 flex flex-col gap-0.5 max-h-[min(440px,calc(100vh-4rem))] overflow-y-auto overscroll-contain"
              onWheel={(e) => {
                // Radix Dialog 的 react-remove-scroll 会 preventDefault portal 元素的 wheel 默认滚动，
                // 这里手动驱动 scrollTop，让鼠标滚轮可滚动长列表
                e.currentTarget.scrollTop += e.deltaY;
              }}
            >
              {items.map((it) => {
                const sel = it.value === value;
                return (
                  <button
                    key={it.value}
                    type="button"
                    data-sel={sel ? "true" : undefined}
                    onClick={() => {
                      onSelect(it.value);
                      setOpen(false);
                    }}
                    className={cn(
                      "flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left text-xs transition-colors",
                      sel
                        ? "font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                    )}
                  >
                    <span className="truncate flex-1">{it.label}</span>
                    {sel && (
                      <Check className="h-3.5 w-3.5 text-primary flex-shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

// ── SFTP 并发量平滑手势滑块 ──────────────────────────────────────────────
interface SmoothConcurrencySliderProps {
  value: number;
  min?: number;
  max?: number;
  onChange: (val: number) => void;
}

function SmoothConcurrencySlider({
  value,
  min = 1,
  max = 8,
  onChange,
}: SmoothConcurrencySliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [dragPercent, setDragPercent] = useState<number | null>(null);

  // 计算当前显示的百分比：拖动时优先使用平滑连续的 dragPercent，释放后精确吸附到离散整步
  const currentPercent =
    isDragging && dragPercent !== null
      ? dragPercent
      : Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));

  const updateFromPointer = (clientX: number) => {
    if (!trackRef.current) return;
    const rect = trackRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    setDragPercent(ratio * 100);
    const newValue = Math.max(
      min,
      Math.min(max, Math.round(min + ratio * (max - min))),
    );
    if (newValue !== value) {
      onChange(newValue);
      playSound(SoundType.CLICK);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    updateFromPointer(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    updateFromPointer(e.clientX);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // 容错处理
    }
    setIsDragging(false);
    setDragPercent(null);
  };

  return (
    <div className="flex flex-col gap-2.5 select-none pt-1">
      {/* 丝滑手势滑轨容器 */}
      <div
        ref={trackRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative h-6 flex items-center cursor-pointer touch-none group"
      >
        {/* 背景底轨 */}
        <div className="w-full h-2 rounded-full bg-muted/80 relative overflow-hidden group-hover:bg-muted transition-colors">
          {/* 高亮进度填充条 */}
          <div
            className="absolute top-0 left-0 bottom-0 bg-primary rounded-full transition-all duration-75"
            style={{ width: `${currentPercent}%` }}
          />
        </div>

        {/* 轨道内嵌刻度点 */}
        <div className="absolute inset-x-0 flex justify-between pointer-events-none px-1">
          {Array.from({ length: max - min + 1 }).map((_, idx) => {
            const stepVal = min + idx;
            const isPassed = stepVal <= value;
            return (
              <div
                key={stepVal}
                className={cn(
                  "w-1.5 h-1.5 rounded-full transition-colors",
                  isPassed
                    ? "bg-primary-foreground/90 shadow-2xs"
                    : "bg-muted-foreground/30",
                )}
              />
            );
          })}
        </div>

        {/* 滑块圆钮 (Thumb) */}
        <div
          className={cn(
            "absolute -translate-x-1/2 w-4 h-4 rounded-full bg-background border-2 border-primary shadow-md flex items-center justify-center transition-transform",
            isDragging
              ? "scale-125 ring-4 ring-primary/25 cursor-grabbing"
              : "group-hover:scale-110 ring-2 ring-primary/15 cursor-grab",
          )}
          style={{ left: `${currentPercent}%` }}
        >
          <div className="w-1.5 h-1.5 rounded-full bg-primary" />
        </div>
      </div>
    </div>
  );
}

function SettingsPanel({
  defaultTab = "general",
  onOpenThemeDialog,
}: {
  defaultTab?:
    | "general"
    | "security"
    | "account"
    | "ai"
    | "terminal"
    | "sftp"
    | "logs"
    | "shortcuts"
    | "known_hosts"
    | "auth_profiles";
  onOpenThemeDialog: () => void;
}) {
  const [subTab, setSubTab] = useState<
    "general" | "security" | "account" | "ai" | "terminal" | "sftp" | "logs" | "shortcuts" | "known_hosts" | "auth_profiles"
  >(defaultTab);

  useEffect(() => {
    if (defaultTab) {
      setSubTab(defaultTab);
    }
  }, [defaultTab]);

  // 软件更新管理
  const isCheckingUpdate = useUpdaterStore((s) => s.isChecking);
  const autoCheckOnStartup = useUpdaterStore((s) => s.autoCheckOnStartup);
  const setAutoCheckOnStartup = useUpdaterStore((s) => s.setAutoCheckOnStartup);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const skippedVersion = useUpdaterStore((s) => s.skippedVersion);
  const resetSkippedVersion = useUpdaterStore((s) => s.resetSkippedVersion);
  const updateAvailable = useUpdaterStore((s) => s.updateAvailable);
  const updateInfo = useUpdaterStore((s) => s.updateInfo);
  const lastCheckedTime = useUpdaterStore((s) => s.lastCheckedTime);
  const updateErrorMessage = useUpdaterStore((s) => s.errorMessage);
  const openUpdateDialog = useUpdaterStore((s) => s.openDialog);
  const appVersion = useAppVersion();
  // 主题下拉:点击外部关闭 + 动态定位(通过 createPortal 渲染到 body,
  // 避免 DialogContent 的 transform/overflow-hidden 创建包含块导致 fixed 失效并被裁切)
  // 下拉为纯名称列表,鼠标 hover 项时在右侧弹出完整终端预览。
  const [themeDropdownOpen, setThemeDropdownOpen] = useState(false);
  const themeDropdownRef = useRef<HTMLDivElement>(null);
  const themeDropdownPanelRef = useRef<HTMLDivElement>(null);
  const [dropdownPos, setDropdownPos] = useState<{
    top: number;
    right: number;
  } | null>(null);
  const [themePreviewPos, setThemePreviewPos] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const [hoveredThemeId, setHoveredThemeId] = useState<string | null>(null);
  useEffect(() => {
    if (!themeDropdownOpen) return;
    // 打开时计算触发器位置,用 fixed 定位脱离父级裁切
    if (themeDropdownRef.current) {
      const rect = themeDropdownRef.current.getBoundingClientRect();
      const dropW = 240;
      const previewW = 280;
      const gap = 8;
      // 垂直翻转检测: 下方空间不足时向上展开
      const dropH = 360;
      const dropGap = 4;
      const spaceBelow = window.innerHeight - rect.bottom - dropGap;
      const placeBelow = spaceBelow >= dropH || spaceBelow >= rect.top;
      const dropTop = placeBelow
        ? rect.bottom + dropGap
        : Math.max(dropGap, rect.top - dropH - dropGap);
      setDropdownPos({ top: dropTop, right: window.innerWidth - rect.right });
      // 预览优先放右侧,空间不够则放左侧(dropdown 向左展开,右边对齐 trigger 右边)
      const dropRight = rect.right;
      const dropLeft = rect.right - dropW;
      let previewLeft = dropRight + gap;
      if (dropRight + gap + previewW > window.innerWidth) {
        previewLeft = dropLeft - previewW - gap;
      }
      setThemePreviewPos({ top: dropTop, left: previewLeft });
    }
    // Radix Dialog 打开时 react-remove-scroll 会给 body 子元素设置 inert/pointer-events:none,
    // portal 渲染的下拉浮层也会被波及,需要主动清除以恢复鼠标交互
    const restorePointerEvents = () => {
      const el = themeDropdownPanelRef.current;
      if (!el) return;
      el.removeAttribute("inert");
      el.style.pointerEvents = "auto";
    };
    const raf1 = requestAnimationFrame(restorePointerEvents);
    const raf2 = requestAnimationFrame(() =>
      requestAnimationFrame(restorePointerEvents),
    );
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (themeDropdownRef.current?.contains(target)) return;
      if (themeDropdownPanelRef.current?.contains(target)) return;
      setThemeDropdownOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      document.removeEventListener("mousedown", handler);
    };
  }, [themeDropdownOpen]);

  // 关闭时清空 hover,避免下次打开残留上次的预览
  // （渲染期根据 prop/state 变化调整 state，避免 effect 内 setState 引发级联渲染）
  const [prevThemeDropdownOpen, setPrevThemeDropdownOpen] = useState<
    boolean | null
  >(null);
  if (prevThemeDropdownOpen !== themeDropdownOpen) {
    setPrevThemeDropdownOpen(themeDropdownOpen);
    if (!themeDropdownOpen) setHoveredThemeId(null);
  }

  // 字体下拉:与主题下拉同款 portal 方案,支持边界检测/垂直翻转/鼠标滚动
  const [fontDropdownOpen, setFontDropdownOpen] = useState(false);
  const fontDropdownRef = useRef<HTMLDivElement>(null);
  const fontDropdownPanelRef = useRef<HTMLDivElement>(null);
  const [fontDropdownPos, setFontDropdownPos] = useState<{
    top: number;
    left: number;
  } | null>(null);
  useEffect(() => {
    if (!fontDropdownOpen) return;
    if (fontDropdownRef.current) {
      const rect = fontDropdownRef.current.getBoundingClientRect();
      const dropW = 220;
      const dropH = 320;
      const gap = 4;
      // 垂直翻转: 下方空间不足且上方更宽时向上展开
      const spaceBelow = window.innerHeight - rect.bottom - gap;
      const placeBelow = spaceBelow >= dropH || spaceBelow >= rect.top;
      const top = placeBelow
        ? rect.bottom + gap
        : Math.max(gap, rect.top - dropH - gap);
      // 水平夹紧到视口内
      const left = Math.max(
        gap,
        Math.min(rect.left, window.innerWidth - dropW - gap),
      );
      setFontDropdownPos({ top, left });
    }
    // Radix Dialog 会给 portal 子元素设 inert/pointer-events:none,需清除
    const restorePointerEvents = () => {
      const el = fontDropdownPanelRef.current;
      if (!el) return;
      el.removeAttribute("inert");
      el.style.pointerEvents = "auto";
    };
    const raf1 = requestAnimationFrame(restorePointerEvents);
    const raf2 = requestAnimationFrame(() =>
      requestAnimationFrame(restorePointerEvents),
    );
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (fontDropdownRef.current?.contains(target)) return;
      if (fontDropdownPanelRef.current?.contains(target)) return;
      setFontDropdownOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      document.removeEventListener("mousedown", handler);
    };
  }, [fontDropdownOpen]);

  const { toast } = useToast();
  const [desktopIntegration, setDesktopIntegration] = useState<{
    supported: boolean;
    contextMenuRegistered: boolean;
  } | null>(null);
  const [togglingContextMenu, setTogglingContextMenu] = useState(false);

  useEffect(() => {
    if (!open || !isTauri) return;
    let active = true;
    void invoke<{ supported: boolean; contextMenuRegistered: boolean }>(
      "desktop_integration_status",
    )
      .then((res) => {
        if (active && res) {
          setDesktopIntegration({
            supported: Boolean(res.supported),
            contextMenuRegistered: Boolean(res.contextMenuRegistered),
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open]);

  const {
    terminalFontSize,
    setTerminalFontSize,
    terminalFontFamily,
    setTerminalFontFamily,
    terminalCjkFontFamily,
    setTerminalCjkFontFamily,
    terminalWordSeparator,
    setTerminalWordSeparator,
    terminalThemeId,
    setTerminalThemeId,
    customTerminalThemes,
    terminalHighlightEnabled,
    setTerminalHighlightEnabled,
    theme,
    setTheme,
    uiStyle,
    setUiStyle,
    customCursorEnabled,
    setCustomCursorEnabled,
    closeToTray,
    setCloseToTray,
    systemNotificationsEnabled,
    setSystemNotificationsEnabled,
    terminalAutoReconnect,
    setTerminalAutoReconnect,
    terminalAntiIdleEnabled,
    setTerminalAntiIdleEnabled,
    terminalAntiIdleInterval,
    setTerminalAntiIdleInterval,
    terminalAntiIdleMode,
    setTerminalAntiIdleMode,
    terminalAntiIdleCustomString,
    setTerminalAntiIdleCustomString,
    terminalCopyPaste,
    setTerminalCopyPaste,
    terminalOsc52Read,
    setTerminalOsc52Read,
    terminalPasteWarnEnabled,
    setTerminalPasteWarnEnabled,
    terminalSelectionToolbar,
    setTerminalSelectionToolbar,
    uiSoundEnabled,
    setUiSoundEnabled,
    terminalBellSound,
    setTerminalBellSound,
    terminalDrawBoldInBrightColors,
    setTerminalDrawBoldInBrightColors,
    terminalHintEnabled,
    setTerminalHintEnabled,
    terminalScrollbackLines,
    setTerminalScrollbackLines,
    terminalWindowSizeKb,
    setTerminalWindowSizeKb,
    terminalRecordingDirectory,
    setTerminalRecordingDirectory,
    terminalRecordingMaxSizeMb,
    setTerminalRecordingMaxSizeMb,
    terminalShowTimestamps,
    setTerminalShowTimestamps,
    terminalAutoLogSession,
    setTerminalAutoLogSession,
    terminalSessionLogFormat,
    setTerminalSessionLogFormat,
    terminalEncoding,
    setTerminalEncoding,
    terminalType,
    setTerminalType,
    terminalBracketedPaste,
    setTerminalBracketedPaste,
    sftpTransferConcurrency,
    setSftpTransferConcurrency,
    transferRateLimit,
    setTransferRateLimit,
    sftpDefaultViewMode,
    setSftpDefaultViewMode,
    sftpShowHidden,
    setSftpShowHidden,
    sftpThumbnailsLocal,
    setSftpThumbnailsLocal,
    sftpThumbnailsRemote,
    setSftpThumbnailsRemote,
    sftpFileIconTheme,
    setSftpFileIconTheme,
    sftpExclusionEnabled,
    setSftpExclusionEnabled,
    sftpExclusionPatterns,
    setSftpExclusionPatterns,
    sftpRespectGitignore,
    setSftpRespectGitignore,
    sftpSymlinkPolicy,
    setSftpSymlinkPolicy,
    externalEditMaxSizeMb,
    setExternalEditMaxSizeMb,
    sftpIncludePatterns,
    setSftpIncludePatterns,
    sftpMinSizeKb,
    setSftpMinSizeKb,
    sftpMaxSizeKb,
    setSftpMaxSizeKb,
    appLockEnabled,
    appLockType,
    appLockPasswordHash,
    appLockIdleMinutes,
    setAppLockIdleMinutes,
    globalLogonScriptsConfig,
    setGlobalLogonScriptsConfig,
  } = useAppStore();
  const [defaultRecordingDir, setDefaultRecordingDir] = useState("");
  const [showGlobalLogonTemplate, setShowGlobalLogonTemplate] = useState(false);
  useEffect(() => {
    if (!open) return;
    void resolveRecordingDirectory(undefined, false).then((dir) => {
      if (dir) setDefaultRecordingDir(dir);
    });
  }, [open]);

  const { t, language, setLanguage } = useTranslation();

  // 限速单位：UI 显示用，后端始终存储 KB/s
  const [rateLimitUnit, setRateLimitUnit] = useState<"KB" | "MB">("KB");
  const formatRateDisplay = (kbps: number, unit: "KB" | "MB") => {
    if (kbps === 0) return "";
    if (unit === "KB") return String(kbps);
    const mb = Math.round((kbps / 1024) * 10000) / 10000;
    return String(mb > 0 ? mb : Number((kbps / 1024).toPrecision(2)));
  };
  const [rateLimitDraft, setRateLimitDraft] = useState<string>(() =>
    formatRateDisplay(transferRateLimit, "KB"),
  );
  const [rateLimitPrevSyncKey, setRateLimitPrevSyncKey] = useState(
    `${transferRateLimit}:KB`,
  );
  const nextRateSyncKey = `${transferRateLimit}:${rateLimitUnit}`;
  if (rateLimitPrevSyncKey !== nextRateSyncKey) {
    setRateLimitPrevSyncKey(nextRateSyncKey);
    const parsedDraft = Number(rateLimitDraft);
    const currentKbpsFromDraft =
      rateLimitDraft.trim() !== "" && Number.isFinite(parsedDraft) && parsedDraft > 0
        ? rateLimitUnit === "MB"
          ? Math.round(parsedDraft * 1024)
          : Math.floor(parsedDraft)
        : 0;
    if (transferRateLimit === 0 || currentKbpsFromDraft !== transferRateLimit) {
      setRateLimitDraft(formatRateDisplay(transferRateLimit, rateLimitUnit));
    }
  }
  // 自定义传输排除规则输入框状态
  const [customExclusionInput, setCustomExclusionInput] = useState("");
  // 包含白名单草稿文本（渲染期与 store 同步，避免输入逗号/换行时破坏光标）
  const [includePatternsDraft, setIncludePatternsDraft] = useState(() =>
    sftpIncludePatterns.join(", "),
  );
  const [prevIncludePatterns, setPrevIncludePatterns] = useState<string[]>(
    sftpIncludePatterns,
  );
  if (prevIncludePatterns !== sftpIncludePatterns) {
    setPrevIncludePatterns(sftpIncludePatterns);
    const normalizedDraft = Array.from(
      new Set(
        includePatternsDraft
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    );
    if (normalizedDraft.join("\0") !== sftpIncludePatterns.join("\0")) {
      setIncludePatternsDraft(sftpIncludePatterns.join(", "));
    }
  }

  const allThemes = [...PRESET_TERMINAL_THEMES, ...customTerminalThemes].map(
    (t) => getTerminalTheme(t.id, customTerminalThemes),
  );
  const activeTheme = getTerminalTheme(terminalThemeId, customTerminalThemes);
  const hoveredTheme = allThemes.find((th) => th.id === hoveredThemeId);

  return (
    <div className="flex h-full w-full bg-background overflow-hidden">
      {/* 1. 左侧设置侧边栏（增加纵向滚动与 min-h-full 弹性容器，解决小屏或内容过长时底部选项被裁切遮挡问题） */}
      <div className="w-56 flex-shrink-0 border-r border-border/60 bg-muted/20 backdrop-blur-md select-none overflow-y-auto overscroll-contain h-full min-h-0 p-3">
        <div className="flex flex-col min-h-full">
          <div className="flex items-center gap-2 mb-3 px-2 shrink-0">
            <div className="h-5 w-5 rounded-md overflow-hidden flex items-center justify-center flex-shrink-0 bg-slate-900 ring-1 ring-border/50">
              <img src="/favicon.svg?v=2" alt="Qshell" className="h-3.5 w-3.5 object-contain" />
            </div>
            <span className="text-xs font-bold text-foreground tracking-tight">
              Qshell
            </span>
          </div>

          {/* 设置子菜单 */}
          <div className="flex flex-col gap-1.5 shrink-0">
            <button
              onClick={() => setSubTab("general")}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-all active:scale-[0.98] cursor-pointer text-left shrink-0 ${
                subTab === "general"
                  ? "bg-background text-foreground font-medium shadow-xs border border-border/40"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <Settings className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1 truncate">{t("sidebar_general")}</span>
            </button>
            <button
              onClick={() => setSubTab("security")}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-all active:scale-[0.98] cursor-pointer text-left shrink-0 ${
                subTab === "security"
                  ? "bg-background text-foreground font-medium shadow-xs border border-border/40"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1 truncate">{t("sidebar_security")}</span>
            </button>
            <button
              onClick={() => setSubTab("account")}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-all active:scale-[0.98] cursor-pointer text-left shrink-0 ${
                subTab === "account"
                  ? "bg-background text-foreground font-medium shadow-xs border border-border/40"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <Cloud className="h-3.5 w-3.5 flex-shrink-0 text-primary" />
              <span className="flex-1 truncate">{t("sync_tab_title")}</span>
            </button>
            <button
              onClick={() => setSubTab("ai")}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-all active:scale-[0.98] cursor-pointer text-left shrink-0 ${
                subTab === "ai"
                  ? "bg-background text-foreground font-medium shadow-xs border border-border/40"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 flex-shrink-0 text-primary" />
              <span className="flex-1 truncate">{t("sidebar_ai")}</span>
            </button>
            <button
              onClick={() => setSubTab("terminal")}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-all active:scale-[0.98] cursor-pointer text-left shrink-0 ${
                subTab === "terminal"
                  ? "bg-background text-foreground font-medium shadow-xs border border-border/40"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <Terminal className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1 truncate">{t("sidebar_terminal")}</span>
            </button>
            <button
              onClick={() => setSubTab("sftp")}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-all active:scale-[0.98] cursor-pointer text-left shrink-0 ${
                subTab === "sftp"
                  ? "bg-background text-foreground font-medium shadow-xs border border-border/40"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <FileDown className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1 truncate">{t("sidebar_sftp")}</span>
            </button>
            <button
              onClick={() => setSubTab("logs")}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-all active:scale-[0.98] cursor-pointer text-left shrink-0 ${
                subTab === "logs"
                  ? "bg-background text-foreground font-medium shadow-xs border border-border/40"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <Clock className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1 truncate">{t("sidebar_logs")}</span>
            </button>
            <button
              onClick={() => setSubTab("shortcuts")}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-all active:scale-[0.98] cursor-pointer text-left shrink-0 ${
                subTab === "shortcuts"
                  ? "bg-background text-foreground font-medium shadow-xs border border-border/40"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <Keyboard className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1 truncate">{t("sidebar_shortcuts")}</span>
            </button>
            <button
              onClick={() => setSubTab("auth_profiles")}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-all active:scale-[0.98] cursor-pointer text-left shrink-0 ${
                subTab === "auth_profiles"
                  ? "bg-background text-foreground font-medium shadow-xs border border-border/40"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <KeyRound className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1 truncate">{t("sidebar_auth_profiles")}</span>
            </button>
            <button
              onClick={() => setSubTab("known_hosts")}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs transition-all active:scale-[0.98] cursor-pointer text-left shrink-0 ${
                subTab === "known_hosts"
                  ? "bg-background text-foreground font-medium shadow-xs border border-border/40"
                  : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1 truncate">{t("sidebar_known_hosts")}</span>
            </button>
          </div>

          {/* 侧边栏底部选项 */}
          <div className="mt-auto border-t pt-3 flex flex-col gap-1.5 shrink-0">
            {/* 语言选择 (Language Settings) —— hover 右侧展开 */}
            <SidebarQuickSelect
              label={t("language_settings")}
              icon={<Globe className="h-3.5 w-3.5" />}
              items={LANGUAGES.map((lang) => ({
                value: lang.code,
                label: lang.name,
              }))}
              value={language}
              onSelect={(code) => setLanguage(code)}
              getDisplay={(code) =>
                LANGUAGES.find((lang) => lang.code === code)?.name ?? code
              }
            />

            {/* 主题选择 (Light / Dark) —— hover 右侧展开 */}
            <SidebarQuickSelect
              label={t("sidebar_app_theme")}
              icon={<Palette className="h-3.5 w-3.5" />}
              items={[
                { value: "system", label: t("theme_system") },
                { value: "dark", label: t("theme_dark") },
                { value: "light", label: t("theme_light") },
              ]}
              value={theme}
              onSelect={(v) => {
                setTheme(v as "dark" | "light" | "system");
                playSound(SoundType.Toggle);
              }}
              getDisplay={(v) =>
                v === "system"
                  ? t("theme_system")
                  : v === "dark"
                    ? t("theme_dark")
                    : t("theme_light")
              }
            />

            {/* 界面风格（设计语言）：从注册表动态读取（支持自由插件化扩展） */}
            <SidebarQuickSelect
              label={t("sidebar_ui_style")}
              icon={<Sparkles className="h-3.5 w-3.5" />}
              items={UI_STYLES.map((s) => ({ value: s.id, label: t(s.nameKey) }))}
              value={uiStyle}
              onSelect={(v) => {
                setUiStyle(v);
                playSound(SoundType.Toggle);
              }}
              getDisplay={(v) => {
                const item = UI_STYLES.find((s) => s.id === v);
                return item ? t(item.shortNameKey) : v;
              }}
            />

            {/* 外部入口：官方文档与 Bug 反馈 */}
            <button
              type="button"
              onClick={() => void openExternalUrl("https://github.com/Tomshushu/Qshell#readme")}
              className="flex items-center gap-2.5 px-3 py-2 rounded-md text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors text-left shrink-0 cursor-pointer"
              title={t("sidebar_doc")}
            >
              <ExternalLink className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1">{t("sidebar_doc")}</span>
            </button>
            <button
              type="button"
              onClick={() => void openExternalUrl("https://github.com/Tomshushu/Qshell/issues")}
              className="flex items-center gap-2.5 px-3 py-2 rounded-md text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors text-left shrink-0 cursor-pointer"
              title={t("sidebar_bug")}
            >
              <ExternalLink className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="flex-1">{t("sidebar_bug")}</span>
            </button>

            <div className="flex items-center gap-2.5 px-3 py-1.5 text-[10px] text-muted-foreground/60 border-t mt-0.5 shrink-0">
              <span className="flex-1">{t("sidebar_version")}</span>
              <span>v{appVersion}</span>
            </div>
          </div>
        </div>
      </div>

      {/* 2. 右侧配置面板 */}
      {/* key={subTab}：切换分区时强制整棵子树重新挂载。否则 React 会按组件类型+位置
          复用 DOM（如「界面音效」的 Switch 被复用为「自动重连」的 Switch），仅更新
          data-state 属性。Switch 自带 transition 过渡，属性变化会播放滑动动画——
          表现为进入终端设置时自动重连开关"从开滑到关"的假翻转（store 数据其实从未变过）。 */}
      <div
        key={subTab}
        className="flex-grow overflow-y-auto p-6 sm:p-8 bg-muted/35"
      >
        {subTab === "general" ? (
          <div className="w-full max-w-4xl mx-auto space-y-4">
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
              <CardContent className="p-5 flex flex-col gap-4 text-xs">
                <span className="text-xs font-bold text-foreground">
                  {t("general_sound")}
                </span>
                <div className="divide-y divide-border/40">
                  {/* 全局界面音效总开关 */}
                  <div className="flex items-center justify-between pb-3">
                    <SettingLabelWithHint
                      label={t("general_ui_sound")}
                      desc={t("general_ui_sound_desc")}
                    />
                    <Switch
                      checked={uiSoundEnabled ?? false}
                      onCheckedChange={(enabled) => {
                        setUiSoundEnabled(enabled);
                        if (enabled) playSound(SoundType.Notify, true);
                      }}
                    />
                  </div>

                  {/* 主题专属个性化光标总开关 */}
                  <div className="flex items-center justify-between pt-3">
                    <SettingLabelWithHint
                      label={t("general_custom_cursor")}
                      desc={t("general_custom_cursor_desc")}
                    />
                    <Switch
                      checked={customCursorEnabled ?? true}
                      onCheckedChange={(enabled) => {
                        setCustomCursorEnabled(enabled);
                        playSound(SoundType.Toggle);
                      }}
                    />
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* 窗口与托盘 (P2-30) */}
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
              <CardContent className="p-5 flex flex-col gap-4 text-xs">
                <span className="text-xs font-bold text-foreground">
                  {t("general_window_tray")}
                </span>
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("general_close_to_tray")}
                    desc={t("general_close_to_tray_desc")}
                  />
                  <Switch
                    checked={closeToTray ?? false}
                    onCheckedChange={(enabled) => {
                      setCloseToTray(enabled);
                      playSound(SoundType.Toggle);
                    }}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("general_system_notification")}
                    desc={t("general_system_notification_desc")}
                  />
                  <Switch
                    checked={systemNotificationsEnabled ?? true}
                    onCheckedChange={(enabled) => {
                      setSystemNotificationsEnabled(enabled);
                      // 重新开启时允许重新申请系统通知权限
                      if (enabled) resetNotificationPermissionCache();
                      playSound(SoundType.Toggle);
                    }}
                  />
                </div>
                {desktopIntegration?.supported && (
                  <div className="flex items-center justify-between">
                    <SettingLabelWithHint
                      label={t("general_windows_context_menu")}
                      desc={t("general_windows_context_menu_desc")}
                    />
                    <Switch
                      disabled={togglingContextMenu}
                      checked={desktopIntegration.contextMenuRegistered}
                      onCheckedChange={(enabled) => {
                        setTogglingContextMenu(true);
                        void invoke("desktop_integration_set_context_menu", {
                          enabled,
                        })
                          .then(() => {
                            setDesktopIntegration((prev) =>
                              prev
                                ? { ...prev, contextMenuRegistered: enabled }
                                : null,
                            );
                            playSound(SoundType.Toggle);
                          })
                          .catch((err) => {
                            toast.error(
                              err instanceof Error ? err.message : String(err),
                            );
                          })
                          .finally(() => {
                            setTogglingContextMenu(false);
                          });
                      }}
                    />
                  </div>
                )}
              </CardContent>
            </Card>

            {/* 软件在线更新 (OTA) */}
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
              <CardContent className="p-5 flex flex-col gap-4 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <span className="text-xs font-bold text-foreground flex items-center gap-2">
                    {t("ota_title")}
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 shrink-0">
                      v{appVersion}
                    </span>
                  </span>

                  <div className="flex items-center gap-2.5 shrink-0">
                    {!isCheckingUpdate && updateAvailable && (
                      <button
                        type="button"
                        onClick={openUpdateDialog}
                        className="flex items-center gap-1.5 text-xs text-primary bg-primary/10 hover:bg-primary/20 border border-primary/25 px-2.5 py-1 rounded-md transition-colors cursor-pointer"
                        title={t("ota_found_desc")}
                      >
                        <Sparkles className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="font-medium">
                          {t("ota_found_new_version", { version: updateInfo?.version ?? "" })}
                        </span>
                      </button>
                    )}

                    {!isCheckingUpdate && !updateAvailable && lastCheckedTime && !updateErrorMessage && (
                      <div
                        className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 dark:bg-emerald-500/15 border border-emerald-500/20 px-2.5 py-1 rounded-md transition-all select-none"
                        title={`${t("ota_up_to_date_title")} - ${t("ota_up_to_date_desc")}`}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                        <span className="font-medium">{t("ota_latest_title")}</span>
                      </div>
                    )}

                    {!isCheckingUpdate && updateErrorMessage && (
                      <div
                        className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 rounded-md select-none"
                        title={updateErrorMessage}
                      >
                        <AlertCircle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                        <span className="font-medium">{t("ota_check_failed")}</span>
                      </div>
                    )}

                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs gap-1.5 font-medium hover:bg-muted/80 shadow-xs shrink-0 cursor-pointer"
                      disabled={isCheckingUpdate}
                      onClick={() => {
                        void checkForUpdates(false);
                      }}
                    >
                      <RotateCw className={`h-3.5 w-3.5 ${isCheckingUpdate ? 'animate-spin' : ''}`} />
                      {isCheckingUpdate ? t("ota_checking") : t("ota_check_btn")}
                    </Button>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-3 border-t border-border/40">
                  <SettingLabelWithHint
                    label={t("ota_auto_check")}
                    desc={t("ota_auto_check_desc")}
                  />
                  <Switch
                    checked={autoCheckOnStartup}
                    onCheckedChange={(enabled) => setAutoCheckOnStartup(enabled)}
                  />
                </div>

                {skippedVersion && (
                  <div className="flex items-center justify-between pt-3 border-t border-border/40 text-xs">
                    <span className="text-muted-foreground">
                      {t("ota_skipped_version_desc", { version: skippedVersion })}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs px-2.5 text-primary border-primary/30 hover:bg-primary/10"
                      onClick={() => resetSkippedVersion()}
                    >
                      {t("ota_restore_reminder")}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        ) : subTab === "security" ? (
          <div className="w-full max-w-4xl mx-auto space-y-4">
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
              <CardContent className="p-5 flex flex-col gap-4 text-xs">
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("app_lock_title")}
                    desc={t("app_lock_desc")}
                    className="text-xs font-bold text-foreground"
                  />
                  <div className="flex items-center gap-1.5 text-muted-foreground">
                    <Lock className="h-3.5 w-3.5 text-amber-500" />
                    <Kbd className="h-5 px-2 text-[11px] font-semibold">Ctrl + Alt + L</Kbd>
                  </div>
                </div>

                <div className="divide-y divide-border/40">
                  {/* 启用应用锁开关 */}
                  <div className="flex items-center justify-between pb-3">
                    <SettingLabelWithHint
                      label={t("app_lock_enable_switch")}
                      desc={t("app_lock_enable_hint")}
                    />
                    <Switch
                      checked={Boolean(appLockEnabled && appLockPasswordHash)}
                      onCheckedChange={(checked) => {
                        if (checked) {
                          window.dispatchEvent(
                            new CustomEvent("open-app-lock-setup", {
                              detail: { mode: "setup" },
                            }),
                          );
                        } else {
                          window.dispatchEvent(
                            new CustomEvent("open-app-lock-setup", {
                              detail: { mode: "disable" },
                            }),
                          );
                        }
                      }}
                    />
                  </div>

                  {Boolean(appLockEnabled && appLockPasswordHash) && (
                    <>
                      {/* 修改密码 / 修改图案 */}
                      <div className="flex items-center justify-between py-3">
                        <span className="font-medium text-foreground">
                          {appLockType === "pattern"
                            ? t("app_lock_type_pattern")
                            : t("app_lock_change_pwd_label")}
                        </span>
                        <Button
                          variant="outline"
                          size="sm"
                          className="text-xs h-7 gap-1.5"
                          onClick={() => {
                            window.dispatchEvent(
                              new CustomEvent("open-app-lock-setup", {
                                detail: { mode: "change" },
                              }),
                            );
                          }}
                        >
                          {appLockType === "pattern" ? (
                            <Grid3X3 className="h-3.5 w-3.5" />
                          ) : (
                            <KeyRound className="h-3.5 w-3.5" />
                          )}
                          {appLockType === "pattern"
                            ? t("app_lock_change_pattern_btn")
                            : t("app_lock_change_pwd_btn")}
                        </Button>
                      </div>

                      {/* 空闲自动锁定 */}
                      <div className="flex items-center justify-between pt-3">
                        <SettingLabelWithHint
                          label={t("app_lock_idle_timeout")}
                          desc={t("app_lock_idle_desc")}
                        />
                        <div className="flex items-center gap-1.5">
                          {[
                            { val: 0, label: t("app_lock_idle_never") },
                            { val: 5, label: t("app_lock_idle_5m") },
                            { val: 10, label: t("app_lock_idle_10m") },
                            { val: 15, label: t("app_lock_idle_15m") },
                            { val: 30, label: t("app_lock_idle_30m") },
                          ].map((opt) => (
                            <button
                              key={opt.val}
                              type="button"
                              onClick={() => {
                                setAppLockIdleMinutes(opt.val);
                                playSound(SoundType.Click);
                              }}
                              className={cn(
                                "px-2.5 py-1 text-xs rounded transition-colors border",
                                appLockIdleMinutes === opt.val
                                  ? "bg-primary text-primary-foreground border-primary font-medium"
                                  : "bg-muted/30 hover:bg-muted/60 text-muted-foreground border-border/50",
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>
        ) : subTab === "terminal" ? (
          <div className="w-full max-w-4xl mx-auto space-y-6">
            {/* Terminal settings 卡片 */}
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
              <CardContent className="p-6 flex flex-col gap-6 text-xs">
                <span className="text-sm font-bold text-foreground">
                  {t("term_general")}
                </span>

                {/* Autoreconnect */}
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("term_auto_reconnect")}
                    desc={t("term_auto_reconnect_desc")}
                  />
                  <Switch
                    checked={terminalAutoReconnect}
                    onCheckedChange={setTerminalAutoReconnect}
                  />
                </div>

                {/* 防空闲断开 (Anti-Idle) */}
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <SettingLabelWithHint
                      label={t("term_anti_idle")}
                      desc={t("term_anti_idle_desc")}
                    />
                    <Switch
                      checked={terminalAntiIdleEnabled ?? false}
                      onCheckedChange={setTerminalAntiIdleEnabled}
                    />
                  </div>

                  {(terminalAntiIdleEnabled ?? false) && (
                    <div className="flex flex-col gap-3 rounded-lg border border-border/50 bg-muted/20 p-3 animate-in fade-in-0 duration-150">
                      {/* 发送间隔 */}
                      <div className="flex items-center justify-between">
                        <span className="text-foreground font-medium">
                          {t("term_anti_idle_interval")}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {[30, 60, 120, 300].map((sec) => (
                            <button
                              key={sec}
                              type="button"
                              onClick={() => setTerminalAntiIdleInterval(sec)}
                              className={cn(
                                "px-2.5 py-1 rounded-md border text-xs font-medium transition-colors",
                                (terminalAntiIdleInterval ?? 60) === sec
                                  ? "bg-primary text-primary-foreground border-primary shadow-xs"
                                  : "bg-muted/50 hover:bg-muted text-muted-foreground border-border/60",
                              )}
                            >
                              {sec}s
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* 保活字符序列 */}
                      <div className="flex flex-col gap-1.5">
                        <span className="text-foreground font-medium">
                          {t("term_anti_idle_mode")}
                        </span>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                          {[
                            {
                              id: "null",
                              short: t("set_ext_anti_idle_null_short"),
                              label: t("term_anti_idle_mode_null"),
                            },
                            {
                              id: "enter",
                              short: "\\r (Enter)",
                              label: t("term_anti_idle_mode_enter"),
                            },
                            {
                              id: "space_backspace",
                              short: " \\b (Space+BS)",
                              label: t("term_anti_idle_mode_space_bs"),
                            },
                            {
                              id: "custom",
                              short: t("term_anti_idle_mode_custom"),
                              label: t("term_anti_idle_mode_custom"),
                            },
                          ].map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() =>
                                setTerminalAntiIdleMode(
                                  item.id as
                                    | "enter"
                                    | "space_backspace"
                                    | "null"
                                    | "custom",
                                )
                              }
                              title={item.label}
                              className={cn(
                                "flex items-center justify-center px-2 py-1.5 rounded-md border text-xs font-medium transition-colors text-center truncate",
                                (terminalAntiIdleMode ?? "null") === item.id
                                  ? "bg-primary text-primary-foreground border-primary shadow-xs"
                                  : "bg-muted/50 hover:bg-muted text-muted-foreground border-border/60",
                              )}
                            >
                              {item.short}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* 自定义字符输入框 */}
                      {terminalAntiIdleMode === "custom" && (
                        <div className="flex items-center gap-2 pt-1">
                          <input
                            type="text"
                            value={terminalAntiIdleCustomString ?? ""}
                            onChange={(e) =>
                              setTerminalAntiIdleCustomString(e.target.value)
                            }
                            placeholder={t("term_anti_idle_custom_placeholder")}
                            className="h-8 flex-1 rounded-md border border-border bg-background px-2.5 text-xs outline-none focus:ring-1 focus:ring-primary"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Select text to copy & Right click to paste */}
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("term_copy_on_select")}
                    desc={t("term_copy_on_select_desc")}
                  />
                  <Switch
                    checked={terminalCopyPaste ?? false}
                    onCheckedChange={setTerminalCopyPaste}
                  />
                </div>

                {/* P2-07: allow remote OSC 52 clipboard read (default off) */}
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("term_osc52_read")}
                    desc={t("term_osc52_read_desc")}
                  />
                  <Switch
                    checked={terminalOsc52Read ?? false}
                    onCheckedChange={setTerminalOsc52Read}
                  />
                </div>

                {/* Large text paste warning */}
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("term_paste_warn_enabled")}
                    desc={t("term_paste_warn_enabled_desc")}
                  />
                  <Switch
                    checked={terminalPasteWarnEnabled ?? true}
                    onCheckedChange={setTerminalPasteWarnEnabled}
                  />
                </div>

                {/* Bracketed Paste Mode */}
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("term_bracketed_paste_title")}
                    desc={t("term_bracketed_paste_desc")}
                  />
                  <Switch
                    checked={terminalBracketedPaste ?? false}
                    onCheckedChange={setTerminalBracketedPaste}
                  />
                </div>

                {/* Selection Quick Floating Toolbar */}
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("term_selection_toolbar")}
                    desc={t("term_selection_toolbar_desc")}
                  />
                  <Switch
                    checked={terminalSelectionToolbar ?? true}
                    onCheckedChange={setTerminalSelectionToolbar}
                  />
                </div>

                {/* Bell sound：仅控制终端收到 BEL (\x07) 时的响铃，不影响全局界面音效 */}
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("term_bell_sound")}
                    desc={t("term_bell_sound_desc")}
                  />
                  <Switch
                    checked={terminalBellSound ?? false}
                    onCheckedChange={(enabled) => {
                      setTerminalBellSound(enabled);
                      // 仅试听终端铃声；全局界面音效由「通用」分区的开关独立控制
                      if (enabled) {
                        playSound(SoundType.Bell, true);
                      }
                    }}
                  />
                </div>

                {/* Use bright colours for bold text */}
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("term_bold_bright")}
                    desc={t("term_bold_bright_desc")}
                  />
                  <Switch
                    checked={terminalDrawBoldInBrightColors}
                    onCheckedChange={setTerminalDrawBoldInBrightColors}
                  />
                </div>

                {/* 指令提示开关（Ctrl+Shift+H 快捷键切换） */}
                <div className="flex items-center justify-between">
                  <SettingLabelWithHint
                    label={t("term_hint_enabled")}
                    desc={t("term_hint_enabled_desc")}
                  />
                  <Switch
                    checked={terminalHintEnabled}
                    onCheckedChange={setTerminalHintEnabled}
                  />
                </div>

                <div className="border-t border-border/60 pt-4 flex flex-col divide-y divide-border/40">
                  <div className="pb-2">
                    <SettingLabelWithHint
                      label={t("term_cache_record_title")}
                      desc={t("term_cache_record_desc")}
                      className="font-semibold text-foreground text-xs"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                    <SettingLabelWithHint
                      label={t("term_scrollback_title")}
                      desc={t("term_scrollback_desc")}
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="number"
                        min={1000}
                        max={128000}
                        step={1000}
                        value={terminalScrollbackLines}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (!isNaN(val)) {
                            setTerminalScrollbackLines(val);
                          }
                        }}
                        className="h-7 w-24 rounded-md border border-border bg-background px-2 text-xs font-mono outline-none focus:ring-1 focus:ring-primary"
                      />
                      <div className="flex items-center gap-1 text-[11px]">
                        {[5000, 10000, 50000, 100000, 128000].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setTerminalScrollbackLines(preset)}
                            className={cn(
                              "px-2 py-0.5 rounded border text-xs font-mono font-medium transition-colors",
                              terminalScrollbackLines === preset
                                ? "bg-primary text-primary-foreground border-primary shadow-xs"
                                : "bg-muted/50 hover:bg-muted text-muted-foreground border-border/60"
                            )}
                          >
                            {preset >= 10000 ? `${preset / 10000}w` : `${preset}`}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                    <SettingLabelWithHint
                      label={t("term_window_size_title")}
                      desc={`${t("term_window_size_desc")} (${t("term_window_size_hint")})`}
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[512, 1024, 2048, 4096, 8192].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setTerminalWindowSizeKb(preset)}
                          className={cn(
                            "px-2 py-0.5 rounded border text-xs font-mono font-medium transition-colors",
                            terminalWindowSizeKb === preset
                              ? "bg-primary text-primary-foreground border-primary shadow-xs"
                              : "bg-muted/50 hover:bg-muted text-muted-foreground border-border/60"
                          )}
                        >
                          {preset >= 1024 ? `${preset / 1024}MB` : `${preset}KB`}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <SettingLabelWithHint
                      label={t("term_encoding_title")}
                      desc={t("term_encoding_desc")}
                    />
                    <div className="w-56">
                      <TerminalEncodingSelect
                        value={terminalEncoding}
                        onChange={setTerminalEncoding}
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <SettingLabelWithHint
                      label={t("term_type_title")}
                      desc={t("term_type_desc")}
                    />
                    <select
                      value={terminalType}
                      onChange={(e) => setTerminalType(e.target.value)}
                      aria-label={t("term_type_title")}
                      className="h-7 w-56 rounded-md border border-border bg-background px-2 text-xs font-mono outline-none focus:ring-1 focus:ring-primary"
                    >
                      <option value="xterm-256color">{t("term_type_recommended")}</option>
                      <option value="xterm">xterm</option>
                      <option value="vt100">vt100</option>
                      <option value="vt220">vt220</option>
                      <option value="vt320">vt320</option>
                      <option value="linux">linux</option>
                      <option value="ansi">ansi</option>
                      <option value="scoansi">scoansi</option>
                    </select>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <SettingLabelWithHint
                      label={t("term_record_dir_title")}
                      desc={t("term_record_dir_desc")}
                    />
                    <div className="flex items-center gap-2 flex-1 max-w-sm">
                      <input
                        readOnly
                        value={
                          terminalRecordingDirectory ||
                          defaultRecordingDir ||
                          t("term_record_dir_unset")
                        }
                        title={terminalRecordingDirectory || defaultRecordingDir || undefined}
                        className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs font-mono text-muted-foreground outline-none"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs shrink-0"
                        onClick={async () => {
                          const fallbackDir = defaultRecordingDir || (await resolveRecordingDirectory(undefined, false));
                          const selected = await openDialog({
                            directory: true,
                            multiple: false,
                            defaultPath: terminalRecordingDirectory || fallbackDir || undefined,
                            title: t("term_record_dir_dialog_title"),
                          });
                          if (typeof selected === "string")
                            setTerminalRecordingDirectory(selected);
                        }}
                      >
                        {t("term_record_dir_choose_btn")}
                      </Button>
                      {terminalRecordingDirectory && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs shrink-0"
                          onClick={() => setTerminalRecordingDirectory("")}
                          title={defaultRecordingDir || undefined}
                        >
                          {t("common_reset")}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs shrink-0"
                        onClick={() => {
                          window.dispatchEvent(
                            new CustomEvent("open-session-replay"),
                          );
                        }}
                      >
                        {t("replay_open_btn")}
                      </Button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 pt-2.5">
                    <SettingLabelWithHint
                      label={t("term_record_max_size_title")}
                      desc={t("term_record_max_size_desc")}
                    />
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={50}
                        max={2048}
                        step={50}
                        value={terminalRecordingMaxSizeMb}
                        onChange={(e) =>
                          setTerminalRecordingMaxSizeMb(Number(e.target.value))
                        }
                        className="h-7 w-24 rounded-md border border-border bg-background px-2 text-xs font-mono outline-none focus:ring-1 focus:ring-primary"
                      />
                      <span className="text-xs text-muted-foreground">MB</span>
                    </div>
                  </div>
                  {/* 默认显示每行时间戳 */}
                  <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-border/40">
                    <SettingLabelWithHint
                      label={t("term_show_timestamps_title")}
                      desc={t("term_show_timestamps_desc")}
                    />
                    <Switch
                      checked={terminalShowTimestamps}
                      onCheckedChange={setTerminalShowTimestamps}
                    />
                  </div>
                  {/* 自动记录会话日志 */}
                  <div className="flex items-center justify-between gap-3 pt-2.5">
                    <SettingLabelWithHint
                      label={t("term_auto_log_session_title")}
                      desc={t("term_auto_log_session_desc")}
                    />
                    <Switch
                      checked={terminalAutoLogSession}
                      onCheckedChange={setTerminalAutoLogSession}
                    />
                  </div>
                  {/* 自动日志落盘格式 */}
                  <div className="flex items-center justify-between gap-3 pt-2.5">
                    <SettingLabelWithHint
                      label={t("term_session_log_format_title")}
                      desc={t("term_session_log_format_desc")}
                    />
                    <div className="flex items-center gap-1 bg-muted/40 border border-border/60 rounded-md p-0.5">
                      <button
                        type="button"
                        onClick={() => setTerminalSessionLogFormat("plain")}
                        className={cn(
                          "px-2 py-1 rounded text-xs transition-colors cursor-pointer",
                          terminalSessionLogFormat === "plain"
                            ? "bg-primary text-primary-foreground font-medium shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {t("term_log_format_plain")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setTerminalSessionLogFormat("timestamped")}
                        className={cn(
                          "px-2 py-1 rounded text-xs transition-colors cursor-pointer",
                          terminalSessionLogFormat === "timestamped"
                            ? "bg-primary text-primary-foreground font-medium shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {t("term_log_format_timestamped")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setTerminalSessionLogFormat("raw")}
                        className={cn(
                          "px-2 py-1 rounded text-xs transition-colors cursor-pointer",
                          terminalSessionLogFormat === "raw"
                            ? "bg-primary text-primary-foreground font-medium shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {t("term_log_format_raw")}
                      </button>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* 字体、主题与高亮合并卡片 */}
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
              <CardContent className="p-5 flex flex-col divide-y divide-border/40 text-xs">
                {/* 字体家族 */}
                <div className="flex items-center justify-between gap-4 pb-3">
                  <span className="font-medium text-foreground">
                    {t("term_font_family")}
                  </span>
                  <div className="relative w-56" ref={fontDropdownRef}>
                    <button
                      type="button"
                      onClick={() => setFontDropdownOpen((v) => !v)}
                      className="h-8 w-full flex items-center gap-2 border border-border/80 rounded-md bg-transparent px-3 text-xs outline-none focus:ring-1 focus:ring-primary cursor-pointer text-foreground hover:bg-accent/40 transition-colors"
                      style={{ fontFamily: terminalFontFamily }}
                    >
                      <span className="truncate flex-1 text-left">
                        {FONT_PRESETS.find(
                          (f) => f.value === terminalFontFamily,
                        )?.label ?? terminalFontFamily}
                      </span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 flex-shrink-0 text-muted-foreground transition-transform ${fontDropdownOpen ? "rotate-180" : ""}`}
                      />
                    </button>

                    {fontDropdownOpen &&
                      fontDropdownPos &&
                      createPortal(
                        <div
                          ref={fontDropdownPanelRef}
                          className="fixed z-popup w-[220px] max-h-[320px] flex flex-col rounded-lg border bg-popover shadow-xl overflow-hidden animate-in fade-in-0 zoom-in-95"
                          style={{
                            animationDuration: "120ms",
                            top: fontDropdownPos.top,
                            left: fontDropdownPos.left,
                          }}
                        >
                          <div
                            className="flex-1 overflow-y-auto"
                            onWheel={(e) => {
                              e.currentTarget.scrollTop += e.deltaY;
                            }}
                          >
                            <div className="flex flex-col p-1 gap-0.5">
                              {FONT_PRESETS.map((font) => {
                                const isSel = font.value === terminalFontFamily;
                                return (
                                  <button
                                    key={font.value}
                                    type="button"
                                    onClick={() => {
                                      setTerminalFontFamily(font.value);
                                      setFontDropdownOpen(false);
                                    }}
                                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left transition-colors ${
                                      isSel
                                        ? "bg-primary/10 ring-1 ring-primary/40"
                                        : "hover:bg-accent/50"
                                    }`}
                                  >
                                    <span
                                      className="text-xs font-medium truncate flex-1"
                                      style={{ fontFamily: font.value }}
                                    >
                                      {font.label}
                                    </span>
                                    {isSel && (
                                      <Check className="h-3.5 w-3.5 text-primary flex-shrink-0" />
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>,
                        document.body,
                      )}
                  </div>
                </div>

                {/* CJK / 非 ASCII 字体（双重字体第二段） */}
                <div className="flex items-center justify-between gap-4 py-3">
                  <span className="font-medium text-foreground">
                    {t("term_cjk_font_family")}
                  </span>
                  <select
                    className="h-8 w-56 border border-border/80 rounded-md bg-transparent px-2 text-xs outline-none focus:ring-1 focus:ring-primary cursor-pointer text-foreground hover:bg-accent/40 transition-colors"
                    value={terminalCjkFontFamily}
                    onChange={(e) => setTerminalCjkFontFamily(e.target.value)}
                  >
                    <option value="">{t("term_cjk_font_follow")}</option>
                    {CJK_FONT_PRESETS.map((f) => (
                      <option
                        key={f.value}
                        value={f.value}
                        style={{ fontFamily: f.value }}
                      >
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 双击选词分隔符 */}
                <div className="flex items-center justify-between gap-4 py-3">
                  <span className="font-medium text-foreground">
                    {t("term_word_separator")}
                  </span>
                  <input
                    className="h-8 w-56 border border-border/80 rounded-md bg-transparent px-2 text-xs outline-none focus:ring-1 focus:ring-primary text-foreground font-mono"
                    value={terminalWordSeparator}
                    onChange={(e) => setTerminalWordSeparator(e.target.value)}
                    spellCheck={false}
                    placeholder={' ()[]{}\'"'}
                  />
                </div>

                {/* 字体字号 */}
                <div className="flex items-center justify-between py-3">
                  <span className="font-medium text-foreground">
                    {t("term_font_size")}
                  </span>
                  <div className="flex items-center gap-1.5 border border-border/85 rounded bg-muted/10 px-1 py-0.5">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-muted-foreground hover:text-foreground"
                      onClick={() =>
                        setTerminalFontSize(Math.max(9, terminalFontSize - 1))
                      }
                      disabled={terminalFontSize <= 9}
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </Button>
                    <span className="text-xs font-mono font-bold px-2 select-none w-8 text-center">
                      {terminalFontSize}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-muted-foreground hover:text-foreground"
                      onClick={() =>
                        setTerminalFontSize(Math.min(30, terminalFontSize + 1))
                      }
                      disabled={terminalFontSize >= 30}
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {/* 终端配色主题 */}
                <div className="flex items-center justify-between gap-4 py-3">
                  <span className="font-medium text-foreground">
                    {t("dash_active_theme")}
                  </span>

                  <div className="flex items-center gap-2">
                    <div className="relative" ref={themeDropdownRef}>
                      <button
                        type="button"
                        onClick={() => setThemeDropdownOpen((v) => !v)}
                        className="h-8 flex items-center gap-2 border border-border/80 rounded px-2.5 outline-none font-medium cursor-pointer text-foreground bg-transparent hover:bg-accent/40 transition-colors"
                      >
                        <span
                          className="inline-flex h-4 w-6 rounded-sm border border-border/60 overflow-hidden flex-shrink-0"
                          style={{ backgroundColor: activeTheme.ui.background }}
                        >
                          <span
                            className="flex-1"
                            style={{ backgroundColor: activeTheme.ansi.red }}
                          />
                          <span
                            className="flex-1"
                            style={{ backgroundColor: activeTheme.ansi.green }}
                          />
                          <span
                            className="flex-1"
                            style={{ backgroundColor: activeTheme.ansi.blue }}
                          />
                        </span>
                        <span className="text-xs truncate max-w-[120px]">
                          {activeTheme.name}
                        </span>
                        <ChevronDown
                          className={`h-3.5 w-3.5 transition-transform ${themeDropdownOpen ? "rotate-180" : ""}`}
                        />
                      </button>

                      {themeDropdownOpen &&
                        dropdownPos &&
                        createPortal(
                          <div
                            ref={themeDropdownPanelRef}
                            className="fixed z-popup w-[240px] max-h-[360px] flex flex-col rounded-lg border bg-popover shadow-xl overflow-hidden animate-in fade-in-0 zoom-in-95"
                            style={{
                              animationDuration: "120ms",
                              top: dropdownPos.top,
                              right: dropdownPos.right,
                            }}
                          >
                            <div
                              className="flex-1 overflow-y-auto"
                              onWheel={(e) => {
                                e.currentTarget.scrollTop += e.deltaY;
                              }}
                            >
                              <div className="flex flex-col p-1 gap-0.5">
                                {allThemes.map((theme) => {
                                  const isSel = theme.id === terminalThemeId;
                                  return (
                                    <button
                                      key={theme.id}
                                      type="button"
                                      onClick={() => {
                                        setTerminalThemeId(theme.id);
                                        setThemeDropdownOpen(false);
                                      }}
                                      onMouseOver={() =>
                                        setHoveredThemeId(theme.id)
                                      }
                                      className={`flex items-center gap-2 px-2 py-1.5 rounded-md text-left transition-colors ${
                                        isSel
                                          ? "bg-primary/10 ring-1 ring-primary/40"
                                          : "hover:bg-accent/50"
                                      }`}
                                    >
                                      <span className="text-xs font-medium truncate flex-1">
                                        {theme.name}
                                      </span>
                                      {isSel && (
                                        <Check className="h-3.5 w-3.5 text-primary flex-shrink-0" />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>,
                          document.body,
                        )}
                      {themeDropdownOpen &&
                        hoveredTheme &&
                        themePreviewPos &&
                        createPortal(
                          <div
                            className="fixed z-popup-nested w-[280px] pointer-events-none animate-in fade-in-0 zoom-in-95"
                            style={{
                              animationDuration: "100ms",
                              top: themePreviewPos.top,
                              left: themePreviewPos.left,
                            }}
                          >
                            <div className="rounded-lg border border-border/60 shadow-xl overflow-hidden">
                              <div className="px-2.5 py-1.5 border-b bg-popover flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold truncate">
                                  {hoveredTheme.name}
                                </span>
                                <span
                                  className={`text-[9px] px-1.5 py-0.5 rounded flex-shrink-0 ${
                                    hoveredTheme.type === "dark"
                                      ? "bg-slate-700/30 text-slate-300"
                                      : "bg-amber-300/20 text-amber-700 dark:text-amber-400"
                                  }`}
                                >
                                  {hoveredTheme.type === "dark"
                                    ? t("thm_type_dark")
                                    : t("thm_type_light")}
                                </span>
                              </div>
                              <TerminalThemePreview
                                theme={hoveredTheme}
                                size="lg"
                                showTitle={false}
                                className="rounded-none border-0"
                              />
                            </div>
                          </div>,
                          document.body,
                        )}
                    </div>

                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs gap-1 text-emerald-500 hover:text-emerald-600 hover:bg-emerald-500/10 border-emerald-500/20"
                      onClick={onOpenThemeDialog}
                    >
                      <Palette className="h-3.5 w-3.5" />
                      {t("term_custom_btn")}
                    </Button>
                  </div>
                </div>

                {/* 高亮设置 */}
                <div className="flex items-center justify-between pt-3">
                  <SettingLabelWithHint
                    label={t("dash_highlight_title")}
                    desc={t("dash_highlight_desc")}
                  />
                  <Switch
                    checked={terminalHighlightEnabled}
                    onCheckedChange={setTerminalHighlightEnabled}
                  />
                </div>
              </CardContent>
            </Card>

            {/* 新建服务器默认登录脚本模板（默认折叠，详细说明收敛至小问号） */}
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
              <CardContent className="p-4 flex flex-col gap-3 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <Zap className="h-4 w-4 text-amber-500 fill-amber-500/20 shrink-0" />
                    <SettingLabelWithHint
                      label={t("global_logon_scripts_title")}
                      desc={t("global_logon_scripts_desc")}
                    />
                    {globalLogonScriptsConfig?.enabled && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400 shrink-0">
                        {t("set_ext_enabled")}
                      </span>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2.5 text-xs shrink-0"
                    onClick={() => setShowGlobalLogonTemplate((v) => !v)}
                  >
                    {showGlobalLogonTemplate
                      ? t("set_ext_collapse")
                      : t("set_ext_configure_template")}
                  </Button>
                </div>
                {showGlobalLogonTemplate && (
                  <div className="pt-2 border-t border-border/50">
                    <LogonScriptsTab
                      config={globalLogonScriptsConfig || { enabled: false, rules: [] }}
                      onChange={setGlobalLogonScriptsConfig}
                      tr={(zh, en) => (language === "en" ? en : zh)}
                      isGlobalSettings={true}
                    />
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        ) : subTab === "shortcuts" ? (
          <ShortcutSettingsPanel />
        ) : subTab === "auth_profiles" ? (
          <AuthProfilesPanel />
        ) : subTab === "known_hosts" ? (
          <KnownHostsPanel />
        ) : subTab === "logs" ? (
          <AuditLogsPanel />
        ) : subTab === "sftp" ? (
          <div className="w-full max-w-4xl mx-auto space-y-6">
            {/* SFTP 传输设置卡片 */}
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
              <CardContent className="p-6 flex flex-col gap-6 text-xs">
                <span className="text-sm font-bold text-foreground">
                  {t("sftp_settings_transfer")}
                </span>

                {/* 传输并发量 */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-foreground text-xs">
                      {t("sftp_concurrency_label")}
                    </span>

                    {/* 微调步进器与数值展示 */}
                    <div className="flex items-center gap-1.5 border border-border/80 rounded-md bg-muted/15 px-1 py-0.5 shadow-2xs">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 text-muted-foreground hover:text-foreground cursor-pointer"
                        onClick={() => {
                          const nextVal = Math.max(1, sftpTransferConcurrency - 1);
                          setSftpTransferConcurrency(nextVal);
                          playSound(SoundType.CLICK);
                        }}
                        disabled={sftpTransferConcurrency <= 1}
                      >
                        <Minus className="h-3 w-3" />
                      </Button>
                      <span className="font-mono text-xs font-bold text-primary tabular-nums px-1.5 text-center min-w-5 select-none">
                        {sftpTransferConcurrency}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 text-muted-foreground hover:text-foreground cursor-pointer"
                        onClick={() => {
                          const nextVal = Math.min(8, sftpTransferConcurrency + 1);
                          setSftpTransferConcurrency(nextVal);
                          playSound(SoundType.CLICK);
                        }}
                        disabled={sftpTransferConcurrency >= 8}
                      >
                        <Plus className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>

                  {/* 丝滑手势拖拽滑块与快速点击 */}
                  <SmoothConcurrencySlider
                    value={sftpTransferConcurrency}
                    min={1}
                    max={8}
                    onChange={setSftpTransferConcurrency}
                  />
                </div>

                {/* 传输限速 */}
                <div className="flex items-center justify-between min-h-[32px]">
                  <span className="font-medium text-foreground text-xs">
                    {t("sftp_rate_limit_label")}
                  </span>

                  <div className="flex items-center gap-3">
                    {/* 限速输入控件：仅当未勾选不限速时展示在勾选框前面 */}
                    {transferRateLimit !== 0 && (
                      <div className="flex items-center gap-1.5 animate-in fade-in-0 duration-150">
                        <input
                          type="number"
                          min={rateLimitUnit === "MB" ? 0.001 : 1}
                          step={rateLimitUnit === "MB" ? 0.5 : 100}
                          // 单位转换：保留字符串草稿，支持退格清空与输入小数（如 0.5 MB/s）
                          value={rateLimitDraft}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setRateLimitDraft(raw);
                            if (raw.trim() === "") return;
                            const num = Number(raw);
                            if (!Number.isFinite(num) || num <= 0) return;
                            const kbps =
                              rateLimitUnit === "MB"
                                ? Math.round(num * 1024)
                                : Math.floor(num);
                            if (kbps >= 1) {
                              setTransferRateLimit(kbps);
                            }
                          }}
                          onBlur={() => {
                            const num = Number(rateLimitDraft);
                            if (!Number.isFinite(num) || num <= 0) {
                              setRateLimitDraft(
                                formatRateDisplay(transferRateLimit, rateLimitUnit),
                              );
                            } else {
                              const kbps = Math.max(
                                1,
                                rateLimitUnit === "MB"
                                  ? Math.round(num * 1024)
                                  : Math.floor(num),
                              );
                              setTransferRateLimit(kbps);
                              setRateLimitDraft(formatRateDisplay(kbps, rateLimitUnit));
                            }
                          }}
                          className="w-20 h-7 px-2 text-xs bg-background border border-border rounded-md outline-none focus:ring-1 focus:ring-primary text-right font-mono"
                        />
                        {/* 单位切换按钮组 */}
                        <div className="flex items-center rounded-md border border-border overflow-hidden shadow-2xs">
                          <button
                            type="button"
                            onClick={() => setRateLimitUnit("KB")}
                            className={`px-1.5 h-7 text-[10px] font-medium transition-colors ${
                              rateLimitUnit === "KB"
                                ? "bg-primary text-primary-foreground"
                                : "bg-background hover:bg-muted text-muted-foreground"
                            }`}
                          >
                            KB/s
                          </button>
                          <button
                            type="button"
                            onClick={() => setRateLimitUnit("MB")}
                            className={`px-1.5 h-7 text-[10px] font-medium transition-colors border-l border-border ${
                              rateLimitUnit === "MB"
                                ? "bg-primary text-primary-foreground"
                                : "bg-background hover:bg-muted text-muted-foreground"
                            }`}
                          >
                            MB/s
                          </button>
                        </div>
                      </div>
                    )}

                    {/* 不限速勾选框 */}
                    <label className="flex items-center gap-1.5 cursor-pointer select-none text-muted-foreground hover:text-foreground transition-colors">
                      <input
                        type="checkbox"
                        checked={transferRateLimit === 0}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setTransferRateLimit(0);
                          } else {
                            // 取消勾选时给一个默认值 1024 KB/s = 1 MB/s
                            setTransferRateLimit(1024);
                          }
                        }}
                        className="h-3.5 w-3.5 rounded border-border accent-primary cursor-pointer"
                      />
                      <span className="text-xs">
                        {t("sftp_rate_limit_unlimited")}
                      </span>
                    </label>
                  </div>
                </div>

                {/* 外部编辑大小上限 (MB) */}
                <div className="flex items-center justify-between min-h-[32px] pt-2 border-t border-border/40">
                  <SettingLabelWithHint
                    label={t("sftp_external_edit_max_size_label")}
                    desc={t("sftp_external_edit_max_size_desc")}
                    className="text-xs"
                  />

                  <div className="flex items-center gap-3">
                    {externalEditMaxSizeMb !== 0 && (
                      <div className="flex items-center gap-1.5 animate-in fade-in-0 duration-150">
                        <input
                          type="number"
                          min={1}
                          max={100}
                          step={1}
                          aria-label={t("sftp_external_edit_max_size_label")}
                          value={externalEditMaxSizeMb}
                          onChange={(e) => {
                            const raw = Number(e.target.value);
                            if (!Number.isFinite(raw)) return;
                            const clamped = Math.min(100, Math.max(1, Math.floor(raw)));
                            setExternalEditMaxSizeMb(clamped);
                          }}
                          className="w-20 h-7 px-2 text-xs bg-background border border-border rounded-md outline-none focus:ring-1 focus:ring-primary text-right font-mono"
                        />
                        <span className="text-[11px] font-medium text-muted-foreground">
                          MB
                        </span>
                      </div>
                    )}

                    <label className="flex items-center gap-1.5 cursor-pointer select-none text-muted-foreground hover:text-foreground transition-colors">
                      <input
                        type="checkbox"
                        checked={externalEditMaxSizeMb === 0}
                        onChange={(e) => {
                          setExternalEditMaxSizeMb(e.target.checked ? 0 : 10);
                        }}
                        className="h-3.5 w-3.5 rounded border-border accent-primary cursor-pointer"
                      />
                      <span className="text-xs">
                        {t("sftp_external_edit_unlimited")}
                      </span>
                    </label>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* 统一文件视图与显示设置卡片（同时作用于 SFTP/FTP 面板与工作台文件模块） */}
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
              <CardContent className="p-5 flex flex-col gap-4 text-xs">
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-bold text-foreground">
                    {t("sftp_settings_view")}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {t("sftp_view_unified_desc")}
                  </span>
                </div>

                <div className="flex flex-col gap-3 rounded-lg border border-border/50 bg-muted/10 p-3.5">
                  <div className="grid grid-cols-4 gap-2">
                    {[
                      { id: "list", label: t("sftp_view_list"), icon: List },
                      { id: "large", label: t("sftp_view_large"), icon: Grid2X2 },
                      { id: "medium", label: t("sftp_view_medium"), icon: LayoutGrid },
                      { id: "small", label: t("sftp_view_small"), icon: Grid3X3 },
                    ].map((item) => {
                      const Icon = item.icon;
                      const isSelected = sftpDefaultViewMode === item.id;
                      return (
                        <button
                          key={`unified-${item.id}`}
                          type="button"
                          onClick={() => {
                            setSftpDefaultViewMode(
                              item.id as "list" | "large" | "medium" | "small"
                            );
                            playSound(SoundType.CLICK);
                          }}
                          className={cn(
                            "flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-md border text-center transition-all cursor-pointer select-none",
                            isSelected
                              ? "border-primary bg-primary/10 text-primary font-medium shadow-2xs"
                              : "border-border/60 bg-muted/20 hover:bg-muted/50 hover:border-border text-foreground"
                          )}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span className="text-[11px] truncate">
                            {item.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-between pt-2.5 border-t border-border/30">
                    <span className="text-xs text-foreground">
                      {t("sftp_show_hidden_files")}
                    </span>
                    <Switch
                      checked={sftpShowHidden}
                      onCheckedChange={(checked) => {
                        setSftpShowHidden(checked);
                        playSound(SoundType.SWITCH);
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between pt-2.5 border-t border-border/30">
                    <SettingLabelWithHint
                      label={t("sftp_thumbnails_local")}
                      desc={t("sftp_thumbnails_local_desc")}
                    />
                    <Switch
                      checked={sftpThumbnailsLocal ?? true}
                      onCheckedChange={(checked) => {
                        setSftpThumbnailsLocal(checked);
                        playSound(SoundType.SWITCH);
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between pt-2.5 border-t border-border/30">
                    <SettingLabelWithHint
                      label={t("sftp_thumbnails_remote")}
                      desc={t("sftp_thumbnails_remote_desc")}
                    />
                    <Switch
                      checked={sftpThumbnailsRemote ?? false}
                      onCheckedChange={(checked) => {
                        setSftpThumbnailsRemote(checked);
                        playSound(SoundType.SWITCH);
                      }}
                    />
                  </div>
                </div>

                {/* 分隔线 */}
                <div className="border-t border-border/40 my-0.5" />

                {/* 文件图标主题配置 */}
                <div className="flex items-center gap-2">
                  <Shapes className="w-4 h-4 text-primary" />
                  <span className="font-medium text-foreground text-xs">
                    {t("sftp_icon_theme")}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-0.5">
                  {getAllFileIconThemes().map((item) => {
                    const isSelected = sftpFileIconTheme === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setSftpFileIconTheme(item.id);
                          playSound(SoundType.CLICK);
                        }}
                        className={cn(
                          "flex flex-col p-2.5 rounded-lg border text-left transition-all cursor-pointer select-none relative group",
                          isSelected
                            ? "border-primary bg-primary/5 ring-1.5 ring-primary/20 text-primary shadow-sm"
                            : "border-border/60 bg-muted/20 hover:bg-muted/50 hover:border-border text-foreground"
                        )}
                      >
                        {/* 实时图标示例预览区域 */}
                        <div className="w-full h-11 rounded-md bg-muted/40 dark:bg-muted/20 border border-border/30 flex items-center justify-center gap-3 sm:gap-4 px-2 mb-2 transition-colors group-hover:bg-muted/60 overflow-hidden">
                          {item.renderPreviewList ? (
                            item.renderPreviewList("h-6 w-6").map((iconNode, idx) => (
                              <div key={idx} className="flex items-center justify-center shrink-0 transition-transform duration-150 group-hover:scale-105">
                                {iconNode}
                              </div>
                            ))
                          ) : (
                            <>
                              <div className="flex items-center justify-center shrink-0">
                                {item.renderPreviewFolder("h-6 w-6")}
                              </div>
                              <div className="flex items-center justify-center shrink-0">
                                {item.renderPreviewFile("h-6 w-6")}
                              </div>
                            </>
                          )}
                        </div>

                        <div className="flex items-center justify-between w-full">
                          <span className="font-medium text-xs text-foreground">
                            {t(item.nameKey)}
                          </span>
                          {isSelected && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-primary bg-primary/10 px-1.5 py-0.5 rounded">
                              <Check className="w-3 h-3" />
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </CardContent>
            </Card>

            {/* SFTP 传输排除与忽略规则卡片 */}
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
              <CardContent className="p-6 flex flex-col gap-4 text-xs">
                {/* 顶栏：标题与总开关 */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <FileX className="w-4 h-4 text-primary" />
                    <span className="text-sm font-bold text-foreground">
                      {t("sftp_settings_exclusion")}
                    </span>
                  </div>
                  <Switch
                    checked={sftpExclusionEnabled}
                    onCheckedChange={(checked) => {
                      setSftpExclusionEnabled(checked);
                      playSound(SoundType.SWITCH);
                    }}
                  />
                </div>

                {/* 内部配置区（启用时正常交互，禁用时透明灰度） */}
                <div
                  className={cn(
                    "flex flex-col gap-3 transition-opacity",
                    !sftpExclusionEnabled && "opacity-50 pointer-events-none select-none"
                  )}
                >
                  {/* 1. 全局排除规则（所有传输兜底过滤） */}
                  <div className="flex flex-col gap-2.5 rounded-lg border border-border/50 bg-muted/10 p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-foreground">
                        {t("sftp_exclusion_custom_patterns")}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSftpExclusionPatterns([...DEFAULT_SFTP_EXCLUSIONS]);
                          playSound(SoundType.CLICK);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-primary transition-colors cursor-pointer px-1.5 py-0.5 rounded hover:bg-muted/50"
                        title={t("sftp_exclusion_reset_default")}
                      >
                        <RotateCcw className="w-3 h-3" />
                        {t("sftp_exclusion_reset_default")}
                      </button>
                    </div>

                    {/* 输入框与添加按钮 */}
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Input
                          type="text"
                          value={customExclusionInput}
                          onChange={(e) => setCustomExclusionInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && customExclusionInput.trim()) {
                              e.preventDefault();
                              const trimmed = customExclusionInput.trim();
                              if (!sftpExclusionPatterns.includes(trimmed)) {
                                setSftpExclusionPatterns([...sftpExclusionPatterns, trimmed]);
                              }
                              setCustomExclusionInput("");
                              playSound(SoundType.CLICK);
                            }
                          }}
                          placeholder={t("sftp_exclusion_add_placeholder")}
                          className="h-8 text-xs font-mono bg-background"
                        />
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={!customExclusionInput.trim()}
                        onClick={() => {
                          const trimmed = customExclusionInput.trim();
                          if (trimmed) {
                            if (!sftpExclusionPatterns.includes(trimmed)) {
                              setSftpExclusionPatterns([...sftpExclusionPatterns, trimmed]);
                            }
                            setCustomExclusionInput("");
                            playSound(SoundType.CLICK);
                          }
                        }}
                        className="h-8 text-xs shrink-0 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5 mr-1" />
                        {t("sftp_exclusion_add")}
                      </Button>
                    </div>

                    {/* 规则标签列表 */}
                    {sftpExclusionPatterns.length === 0 ? (
                      <div className="text-[11px] text-muted-foreground py-1 text-center">
                        {t("sftp_exclusion_empty_tip")}
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5 pt-0.5 max-h-36 overflow-y-auto pr-1">
                        {sftpExclusionPatterns.map((pattern) => (
                          <span
                            key={pattern}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono bg-background/80 border border-border/80 text-foreground group"
                          >
                            <span>{pattern}</span>
                            <button
                              type="button"
                              onClick={() => {
                                setSftpExclusionPatterns(
                                  sftpExclusionPatterns.filter((p) => p !== pattern)
                                );
                                playSound(SoundType.CLICK);
                              }}
                              className="text-muted-foreground hover:text-destructive transition-colors cursor-pointer p-0.5 rounded hover:bg-destructive/10"
                              title={t("delete")}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}

                    {/* 快捷推荐预设（仅在有未加入规则的默认项时展示） */}
                    {DEFAULT_SFTP_EXCLUSIONS.some(
                      (preset) => !sftpExclusionPatterns.includes(preset)
                    ) && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-border/40 mt-0.5">
                        <span className="text-[11px] text-muted-foreground mr-0.5">
                          {t("sftp_exclusion_presets")}:
                        </span>
                        {DEFAULT_SFTP_EXCLUSIONS.filter(
                          (preset) => !sftpExclusionPatterns.includes(preset)
                        ).map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setSftpExclusionPatterns([...sftpExclusionPatterns, preset]);
                              playSound(SoundType.CLICK);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono bg-background/60 hover:bg-primary/10 border border-dashed border-border/80 hover:border-primary/40 text-muted-foreground hover:text-primary transition-colors cursor-pointer"
                          >
                            <Plus className="w-2.5 h-2.5" />
                            {preset}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 2. 附加遵循 .gitignore 开关（项目级动态叠加） */}
                  <div className="flex items-center justify-between rounded-lg border border-border/50 bg-muted/10 px-3.5 py-2.5">
                    <div className="flex items-center gap-2">
                      <GitBranch className="w-3.5 h-3.5 text-primary" />
                      <span className="text-xs font-medium text-foreground">
                        {t("sftp_respect_gitignore")}
                      </span>
                    </div>
                    <Switch
                      checked={sftpRespectGitignore}
                      onCheckedChange={(checked) => {
                        setSftpRespectGitignore(checked);
                        playSound(SoundType.SWITCH);
                      }}
                    />
                  </div>

                  {/* 3. 扩展包含过滤白名单 (Include Glob) */}
                  <div className="flex flex-col gap-2 rounded-lg border border-border/50 bg-muted/10 p-3.5">
                    <div className="flex items-center justify-between">
                      <SettingLabelWithHint
                        label={t("sftp_include_patterns_label")}
                        desc={t("sftp_include_patterns_desc")}
                        className="text-xs"
                      />
                      {sftpIncludePatterns.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setIncludePatternsDraft("");
                            setSftpIncludePatterns([]);
                            playSound(SoundType.CLICK);
                          }}
                          className="text-[11px] text-muted-foreground hover:text-destructive transition-colors cursor-pointer"
                        >
                          {t("common_clear")}
                        </button>
                      )}
                    </div>
                    <textarea
                      rows={2}
                      value={includePatternsDraft}
                      aria-label={t("sftp_include_patterns_label")}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setIncludePatternsDraft(raw);
                        const parsed = Array.from(
                          new Set(
                            raw
                              .split(/[\n,]+/)
                              .map((s) => s.trim())
                              .filter(Boolean),
                          ),
                        );
                        setSftpIncludePatterns(parsed);
                      }}
                      placeholder={t("sftp_include_patterns_placeholder")}
                      className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-mono outline-none focus:ring-1 focus:ring-primary resize-y min-h-[54px]"
                    />
                  </div>

                  {/* 4. 文件大小范围过滤 (KB) */}
                  <div className="flex flex-col gap-2 rounded-lg border border-border/50 bg-muted/10 p-3.5">
                    <SettingLabelWithHint
                      label={t("sftp_size_range_label")}
                      desc={t("sftp_size_range_desc")}
                      className="text-xs"
                    />
                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-1.5 flex-1">
                        <Input
                          type="number"
                          min={0}
                          step={1}
                          aria-label={t("sftp_size_min_placeholder")}
                          value={sftpMinSizeKb ?? ""}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            if (raw === "") {
                              setSftpMinSizeKb(null);
                              return;
                            }
                            const num = Number(raw);
                            if (Number.isFinite(num)) {
                              setSftpMinSizeKb(Math.max(0, Math.floor(num)));
                            }
                          }}
                          placeholder={t("sftp_size_min_placeholder")}
                          className="h-8 text-xs font-mono bg-background"
                        />
                        <span className="text-[11px] text-muted-foreground shrink-0">KB</span>
                      </div>
                      <span className="text-muted-foreground text-xs">-</span>
                      <div className="flex items-center gap-1.5 flex-1">
                        <Input
                          type="number"
                          min={0}
                          step={1}
                          aria-label={t("sftp_size_max_placeholder")}
                          value={sftpMaxSizeKb ?? ""}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            if (raw === "") {
                              setSftpMaxSizeKb(null);
                              return;
                            }
                            const num = Number(raw);
                            if (Number.isFinite(num)) {
                              setSftpMaxSizeKb(Math.max(0, Math.floor(num)));
                            }
                          }}
                          placeholder={t("sftp_size_max_placeholder")}
                          className="h-8 text-xs font-mono bg-background"
                        />
                        <span className="text-[11px] text-muted-foreground shrink-0">KB</span>
                      </div>
                    </div>
                    {sftpMinSizeKb !== null &&
                      sftpMaxSizeKb !== null &&
                      sftpMinSizeKb > sftpMaxSizeKb && (
                        <span className="text-[11px] text-amber-500">
                          {t("sftp_size_range_invalid")}
                        </span>
                      )}
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* 符号链接处理策略（独立于排除规则总开关，始终可交互） */}
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
              <CardContent className="p-6 flex flex-col gap-3 text-xs">
                <SettingLabelWithHint
                  label={t("sftp_symlink_policy_label")}
                  desc={t("sftp_symlink_policy_desc")}
                  className="text-xs"
                />
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: "skip", label: t("sftp_symlink_skip") },
                      { id: "follow", label: t("sftp_symlink_follow") },
                    ] as const
                  ).map((opt) => {
                    const selected = sftpSymlinkPolicy === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setSftpSymlinkPolicy(opt.id);
                          playSound(SoundType.CLICK);
                        }}
                        className={cn(
                          "px-2.5 py-2 rounded-md border text-xs transition-all cursor-pointer select-none text-center",
                          selected
                            ? "border-primary bg-primary/10 text-primary font-medium shadow-2xs"
                            : "border-border/60 bg-background/60 hover:bg-muted/50 text-foreground",
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          </div>
        ) : subTab === "account" ? (
          <SyncSettingsPanel />
        ) : subTab === "ai" ? (
          <AISettingsPanel />
        ) : (
          <div className="w-full max-w-4xl mx-auto space-y-6">
            {/* 其它分类占位符 */}
            <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden p-8 text-center select-none">
              <Settings className="h-10 w-10 mx-auto text-muted-foreground/50 mb-3" />
              <p className="text-xs text-muted-foreground">
                {t("placeholder_desc")}
              </p>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}

function AuditLogsPanel() {
  const { t } = useTranslation();
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [total, setTotal] = useState(0);
  const [logType, setLogType] = useState<string>("");
  const [search, setSearch] = useState<string>("");
  const [searchInput, setSearchInput] = useState<string>("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const limit = 12;
  const mountedRef = useRef(true);
  const fetchReqIdRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fetchReqIdRef.current += 1;
    };
  }, []);

  const fetchLogs = useCallback(async () => {
    if (!backend) return;
    const reqId = ++fetchReqIdRef.current;
    setLoading(true);
    try {
      const offset = (page - 1) * limit;
      const [list, count] = await Promise.all([
        backend.auditLogs.list(
          logType || undefined,
          search || undefined,
          limit,
          offset,
        ),
        backend.auditLogs.count(logType || undefined, search || undefined),
      ]);
      if (!mountedRef.current || fetchReqIdRef.current !== reqId) return;
      setLogs(list);
      setTotal(count);
    } catch (err) {
      if (mountedRef.current && fetchReqIdRef.current === reqId) {
        console.error("Failed to fetch audit logs:", err);
      }
    } finally {
      if (mountedRef.current && fetchReqIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, [logType, search, page]);

  useEffect(() => {
    // 延后到宏任务拉取日志，避免在 effect 内同步 setState 触发级联渲染
    const timer = setTimeout(() => {
      void fetchLogs();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchLogs]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setSearch(searchInput);
    setPage(1);
  };

  const handleClearSearch = () => {
    setSearchInput("");
    setSearch("");
    setPage(1);
  };

  const handleClearLogs = async () => {
    if (!backend) return;
    try {
      await backend.auditLogs.clear();
      setPage(1);
      setSearchInput("");
      setSearch("");
      setLogType("");
      // 重新拉取
      fetchLogs();
    } catch (err) {
      console.error("Failed to clear logs:", err);
    } finally {
      setShowClearConfirm(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / limit));

  const getLogTypeBadge = (type: string) => {
    switch (type) {
      case "frontend":
        return (
          <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-rose-500/10 text-rose-500 border border-rose-500/15 whitespace-nowrap">
            {t("logs_filter_frontend")}
          </span>
        );
      case "backend":
        return (
          <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 text-amber-500 border border-amber-500/15 whitespace-nowrap">
            {t("logs_filter_backend")}
          </span>
        );
      case "transfer":
        return (
          <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-sky-500/10 text-sky-500 border border-sky-500/15 whitespace-nowrap">
            {t("logs_filter_transfer")}
          </span>
        );
      default:
        return (
          <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-500/10 text-slate-500 border border-slate-500/15 whitespace-nowrap">
            {t("dash_sys_log")}
          </span>
        );
    }
  };

  return (
    <div className="w-full max-w-4xl mx-auto space-y-6">
      {/* 头部过滤器 */}
      <Card className="border/50 bg-background shadow-sm rounded-lg">
        <CardContent className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <form
            onSubmit={handleSearch}
            className="flex items-center gap-2 flex-grow max-w-md"
          >
            <div className="relative flex-grow">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground/60" />
              <Input
                type="text"
                placeholder={t("logs_search_placeholder")}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="pl-8 h-9 text-xs"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  className="absolute right-2.5 top-2.5 text-muted-foreground/60 hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <Button type="submit" size="sm" className="h-9 text-xs">
              {t("logs_btn_search")}
            </Button>
          </form>

          <div className="flex items-center gap-3 self-end md:self-auto">
            <SelectPopover
              value={logType}
              onChange={(v) => { setLogType(v ?? ''); setPage(1); }}
              options={[
                { value: '', label: t('logs_filter_all') },
                { value: 'frontend', label: t('logs_filter_frontend') },
                { value: 'backend', label: t('logs_filter_backend') },
                { value: 'transfer', label: t('logs_filter_transfer') },
              ]}
              className="h-9"
              ariaLabel={t('logs_filter_all')}
            />

            <Button
              variant="outline"
              size="sm"
              className="h-9 text-xs text-rose-500 hover:text-rose-600 hover:bg-rose-500/10 border-rose-500/20"
              onClick={() => setShowClearConfirm(true)}
              disabled={logs.length === 0 && !search && !logType}
            >
              <Trash2 className="h-3.5 w-3.5 mr-1" />
              {t("logs_btn_clear")}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* 日志数据列表 */}
      <Card className="border/50 bg-background shadow-sm rounded-lg overflow-hidden">
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b bg-muted/30 text-muted-foreground font-semibold">
                  <th className="px-5 py-3.5 w-36">{t("logs_th_time")}</th>
                  <th className="px-5 py-3.5 w-28 whitespace-nowrap">
                    {t("logs_th_type")}
                  </th>
                  <th className="px-5 py-3.5">{t("logs_th_event")}</th>
                  <th className="px-5 py-3.5 w-24 text-right">
                    {t("logs_th_status")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {loading ? (
                  <tr>
                    <td
                      colSpan={4}
                      className="py-12 text-center text-muted-foreground"
                    >
                      <QshellLoader size="md" text={t("logs_loading")} />

                    </td>
                  </tr>
                ) : logs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={4}
                      className="py-12 text-center text-muted-foreground select-none"
                    >
                      <Trash2 className="h-8 w-8 mx-auto mb-2 text-muted-foreground/30" />
                      {t("logs_empty")}
                    </td>
                  </tr>
                ) : (
                  logs.map((log) => (
                    <tr
                      key={log.id}
                      className="hover:bg-muted/10 transition-colors"
                    >
                      <td className="px-5 py-3.5 font-mono text-[10px] text-muted-foreground">
                        {new Date(log.timestamp).toLocaleString("zh-CN", {
                          hour12: false,
                        })}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        {getLogTypeBadge(log.logType)}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex flex-col">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-foreground text-xs">
                              {log.event}
                            </span>
                            {log.serverName && (
                              <span className="px-1.5 py-0.5 rounded text-[9px] bg-muted/60 text-muted-foreground font-mono">
                                {t("dash_audit_host")} {log.serverName}
                              </span>
                            )}
                          </div>
                          {log.details && (
                            <span
                              className="text-[10px] text-muted-foreground/80 font-mono mt-1.5 break-all line-clamp-2 max-w-3xl select-text"
                              title={log.details}
                            >
                              {log.details}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <span
                          className={cn(
                            "px-1.5 py-0.5 rounded text-[9px] font-bold uppercase",
                            log.status === "success"
                              ? "bg-emerald-500/10 text-emerald-500 border border-emerald-500/15"
                              : "bg-rose-500/10 text-rose-500 border border-rose-500/15",
                          )}
                        >
                          {log.status === "success" ? "SUCCESS" : "FAILED"}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* 分页控制 */}
          {totalPages > 1 && (
            <div className="p-4 border-t flex items-center justify-between bg-muted/10 text-xs text-muted-foreground">
              <span>
                {t("dash_page_n").replace("{n}", `${page} / ${totalPages}`)}
                <span className="mx-2">|</span>
                {t("dash_total_n").replace("{n}", String(total))}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  className="h-7 w-7"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((p) => p - 1)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-7 w-7"
                  disabled={page >= totalPages || loading}
                  onClick={() => setPage((p) => p + 1)}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 确认清空弹窗 */}
      <ConfirmDialog
        open={showClearConfirm}
        onCancel={() => setShowClearConfirm(false)}
        title={t("logs_confirm_clear_title")}
        description={t("logs_confirm_clear_desc")}
        confirmText={t("logs_confirm_btn")}
        cancelText={t("logs_cancel_btn")}
        variant="destructive"
        onConfirm={handleClearLogs}
      />
    </div>
  );
}

/** 服务器管理卡片（紧凑版） */
