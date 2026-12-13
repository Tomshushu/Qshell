import React, { useRef, useEffect, memo } from "react";
import { Button } from "@/components/ui/button";
import { Loader2, ChevronUp, ChevronDown, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n";
import type { SearchState } from "./terminal-types";

export interface TerminalSearchBarProps {
  open: boolean;
  searchText: string;
  onSearchTextChange: (text: string) => void;
  searchState: SearchState;
  searchRegex: boolean;
  onToggleRegex: () => void;
  searchCaseSensitive: boolean;
  onToggleCaseSensitive: () => void;
  searchWholeWord: boolean;
  onToggleWholeWord: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onFocus?: () => void;
  onFindPrev: () => void;
  onFindNext: () => void;
  onClose: () => void;
  /** 是否跟随浅色终端主题；true 时使用浅色搜索栏，false 时使用暗色 */
  isLightTerminal?: boolean;
}

export const TerminalSearchBar = memo(function TerminalSearchBar({
  open,
  searchText,
  onSearchTextChange,
  searchState,
  searchRegex,
  onToggleRegex,
  searchCaseSensitive,
  onToggleCaseSensitive,
  searchWholeWord,
  onToggleWholeWord,
  onKeyDown,
  onFocus,
  onFindPrev,
  onFindNext,
  onClose,
  isLightTerminal = false,
}: TerminalSearchBarProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);

  // 展开搜索栏时强制聚焦并全选搜索框文本，确保能直接打字
  useEffect(() => {
    if (open) {
      const focusAndSelect = () => {
        if (inputRef.current) {
          inputRef.current.focus();
          inputRef.current.select();
        }
      };
      focusAndSelect();
      const raf = requestAnimationFrame(focusAndSelect);
      const timer = setTimeout(focusAndSelect, 50);
      return () => {
        cancelAnimationFrame(raf);
        clearTimeout(timer);
      };
    }
  }, [open]);

  if (!open) return null;

  const barSurface = isLightTerminal
    ? "border-slate-300/90 bg-white/95 shadow-[0_12px_30px_-12px_rgba(15,23,42,0.3),inset_0_1px_0_0_rgba(255,255,255,0.9)]"
    : "border-white/15 bg-zinc-900/95 shadow-[0_16px_34px_-10px_rgba(0,0,0,0.8),inset_0_1px_0_0_rgba(255,255,255,0.1)]";
  const inputSurface = isLightTerminal
    ? "border-slate-300/90 bg-white/80"
    : "border-white/10 bg-black/20";
  const inputText = isLightTerminal
    ? "text-slate-900 placeholder:text-slate-400 selection:bg-sky-500/40 selection:text-slate-900"
    : "text-zinc-100 placeholder:text-zinc-500 selection:bg-sky-400/60 selection:text-white";
  const dividerClass = isLightTerminal ? "bg-slate-300/70" : "bg-white/10";
  const optionIdle = isLightTerminal
    ? "text-slate-500 hover:text-slate-900 hover:bg-slate-200/80"
    : "text-zinc-400 hover:text-white hover:bg-white/10";
  const optionActive = "bg-primary/20 text-primary font-semibold shadow-2xs";
  const navIdle = isLightTerminal
    ? "text-slate-500 hover:text-slate-900 hover:bg-slate-200/80"
    : "text-zinc-400 hover:text-white hover:bg-white/10";
  const closeIdle = isLightTerminal
    ? "text-slate-500 hover:text-destructive hover:bg-destructive/10"
    : "text-zinc-400 hover:text-destructive hover:bg-destructive/10";
  const statusTone = searchState.isSearching
    ? isLightTerminal ? "text-slate-400" : "text-zinc-500"
    : searchText && searchState.resultCount > 0
      ? isLightTerminal ? "text-slate-600" : "text-zinc-300"
      : isLightTerminal ? "text-amber-600 font-medium" : "text-amber-400 font-medium";

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();

    // Escape 键关闭搜索栏并将焦点无缝返还给终端
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }

    // Alt+C 快捷切换区分大小写
    if (e.altKey && (e.key === "c" || e.key === "C")) {
      e.preventDefault();
      onToggleCaseSensitive();
      return;
    }

    // Alt+W 快捷切换整词匹配
    if (e.altKey && (e.key === "w" || e.key === "W")) {
      e.preventDefault();
      onToggleWholeWord();
      return;
    }

    // Alt+R 快捷切换正则匹配
    if (e.altKey && (e.key === "r" || e.key === "R")) {
      e.preventDefault();
      onToggleRegex();
      return;
    }

    // Enter 键查找下一个，Shift+Enter 键查找上一个（对标 VS Code / Windows Terminal 标准）
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (e.shiftKey) {
        onFindPrev();
      } else {
        onFindNext();
      }
      return;
    }

    onKeyDown(e);
  };

  return (
    <div
      className={cn(
        "absolute top-2 right-2 z-30 flex items-center gap-0.5 px-2 py-0.5 rounded-lg select-none backdrop-blur-2xl",
        "border",
        barSurface,
        "terminal-search-bar animate-in fade-in-0 zoom-in-95 origin-top-right duration-100"
      )}
      data-terminal-search="true"
      onMouseDown={(e) => {
        e.stopPropagation();
        const target = e.target as HTMLElement | null;
        if (target?.closest("button")) return;
        // 点击非 input 区域时阻止浏览器默认行为，确保聚焦不中断
        if (target !== inputRef.current) {
          e.preventDefault();
        }
        inputRef.current?.focus();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        const target = e.target as HTMLElement | null;
        if (!target?.closest("button")) {
          inputRef.current?.focus();
        }
      }}
    >
      {/* 搜索输入框（含 Aa / ab / .* 选项）：固定宽度，避免结果状态变化导致输入框抖动 */}
      <div className={cn("flex h-6 w-60 shrink-0 items-center rounded-md border px-1.5", inputSurface)}>
        <input
          ref={inputRef}
          type="text"
          value={searchText}
          onChange={(e) => onSearchTextChange(e.target.value)}
          onFocus={onFocus}
          onKeyDown={handleInputKeyDown}
          placeholder={t("tm_search_placeholder") || "搜索..."}
          className={cn("h-full min-w-0 flex-1 bg-transparent border-0 outline-none text-xs font-sans focus:outline-none", inputText)}
          autoFocus
        />
        <div className={cn("h-3.5 w-px shrink-0", dividerClass)} />
        <div className="flex items-center gap-0.5 shrink-0 pl-0.5">
          {/* 区分大小写切换按钮 */}
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              "h-5 w-5 rounded-md flex-shrink-0 transition-all cursor-pointer",
              searchCaseSensitive ? optionActive : optionIdle
            )}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onToggleCaseSensitive}
            title={`${t("tm_search_case_sensitive")} (Alt+C)`}
          >
            <span className="font-sans text-[11px] font-semibold leading-none">Aa</span>
          </Button>

          {/* 全词匹配切换按钮 */}
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              "h-5 w-5 rounded-md flex-shrink-0 transition-all cursor-pointer",
              searchWholeWord ? optionActive : optionIdle
            )}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onToggleWholeWord}
            title={`${t("tm_search_whole_word")} (Alt+W)`}
          >
            <span className="font-mono text-[11px] font-medium leading-none underline decoration-1 underline-offset-2">ab</span>
          </Button>

          {/* 正则模式切换按钮 */}
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              "h-5 w-5 rounded-md flex-shrink-0 transition-all cursor-pointer",
              searchRegex ? optionActive : optionIdle
            )}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onToggleRegex}
            title={
              searchRegex
                ? `${t("tm_search_regex_on")} (Alt+R)`
                : `${t("tm_search_regex_off")} (Alt+R)`
            }
          >
            <span className="font-mono text-[11px] font-bold leading-none tracking-tighter">.*</span>
          </Button>
        </div>
      </div>

      {/* 匹配结果状态：保留最小宽度，超长文案省略并支持悬停查看 */}
      {(() => {
        const statusText = searchState.isSearching
          ? "..."
          : searchText && searchState.resultCount > 0
            ? t("tm_search_result_position", {
                index: searchState.resultIndex + 1,
                count: `${searchState.resultCount}${searchState.isCapped ? "+" : ""}`,
              })
            : t("tm_search_no_results");
        return (
          <span
            aria-live="polite"
            title={statusText}
            className={cn(
              "flex min-w-[88px] max-w-[140px] shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap px-0.5 text-left text-[10.5px] font-mono tabular-nums transition-colors",
              statusTone
            )}
          >
            {searchState.isSearching && searchText && (
              <Loader2 className="h-2.5 w-2.5 animate-spin text-primary shrink-0" />
            )}
            <span className="truncate">{statusText}</span>
          </span>
        );
      })()}

      {/* 结果翻页导航按钮组 */}
      <div className="flex items-center gap-0.5 shrink-0">
        <Button
          variant="ghost"
          size="icon"
          className={cn("h-5 w-5 rounded-md flex-shrink-0 active:scale-95 transition-all cursor-pointer", navIdle)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onFindPrev}
          title={`${t("tm_search_prev")} (Shift+Enter)`}
        >
          <ChevronUp className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className={cn("h-5 w-5 rounded-md flex-shrink-0 active:scale-95 transition-all cursor-pointer", navIdle)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onFindNext}
          title={`${t("tm_search_next")} (Enter)`}
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* 关闭按钮 */}
      <Button
        variant="ghost"
        size="icon"
        className={cn("h-5 w-5 rounded-md flex-shrink-0 active:scale-95 transition-all cursor-pointer", closeIdle)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClose}
        title={`${t("tm_search_close")} (Esc)`}
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
});
