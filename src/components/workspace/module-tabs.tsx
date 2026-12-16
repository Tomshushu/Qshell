import { useState, useMemo, useEffect } from "react";
import { useAppStore } from "@/store";
import type { WorkspaceModule } from "@/types";
import { useTranslation } from "@/i18n";
import { collectGroupIds } from "@/utils/split-layout";
import { deviceModuleLabelKey, getServerConnectionFlags, isModuleVisibleForServer, isPureVncServer, resolveServerForTab } from "@/services/connection-targets";
import {
  Terminal,
  Wrench,
  Cpu,
  Globe,
  Network,
  FolderOpen,
  Container,
  Monitor,
  Wifi,
  WifiOff,
  Camera,
  Loader2,
  Radio,
  Palette,
  Maximize2,
  Minimize2,
  Search,
  Activity,
  ServerCog,
  ChevronDown,
  Braces,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "@/components/ui/dropdown-menu";
import { PRESET_TAB_COLORS } from "@/utils/tab-colors";
import { TransferPanel } from "@/components/workspace/transfer-panel";
import { TerminalThemeDialog } from "@/components/workspace/modules/terminal-theme-dialog";
import { AutomationPopover } from "@/components/workspace/automation-popover";
import { LocalShellSwitcher } from "@/components/workspace/local-shell-switcher";
import { playSound, SoundType } from "@/lib/sound";
import { useTextFormatterStore } from "@/store/text-formatter-store";

const modules: {
  key: WorkspaceModule;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { key: "terminal", icon: Terminal },
  { key: "files", icon: FolderOpen },
  { key: "rdp", icon: Monitor },
  { key: "vnc", icon: Monitor },
  { key: "docker", icon: Container },
  { key: "services", icon: Wrench },
  { key: "processes", icon: Cpu },
  { key: "network", icon: Globe },
  { key: "ports", icon: Network },
  { key: "bmc", icon: ServerCog },
];

export interface SerialToolbarState {
  portName: string;
  baudRate: number;
  connected: boolean;
}

interface ModuleTabsProps {
  activeModule: WorkspaceModule;
  onModuleChange: (m: WorkspaceModule) => void;
  serverId: string;
  /** 工作台文件模块实际使用的连接作用域 ID（通常为 ws:<serverId>:<tabId>），用于隔离顶部传输面板 */
  transferScopeServerId?: string;
  tabId: string;
  isConnected: boolean;
  connecting: boolean;
  connectError: string | null;
  onConnect: () => void;
  onDisconnect: () => void;
  onShowSnapshot: () => void;
  isTerminalFullscreen: boolean;
  onToggleTerminalFullscreen: () => void;
  /** 触发终端搜索面板（开/关切换），由 ModuleTabs 触发，TerminalModule 消费 */
  onShowSearch?: () => void;
  /** 触发网络连接诊断弹窗 */
  onShowDiagnostics?: () => void;
  toolbarPosition?: "top" | "left" | "bottom" | "right";
  /** 串口专属工具条状态与操作（直接内嵌在顶栏） */
  serialToolbar?: SerialToolbarState | null;
  /** 文件面板（终端下方）是否展开：用于高亮文件按钮、展示传输进度 */
  filesPanelOpen?: boolean;
  /** 实时监控悬浮窗是否显示 */
  floatingMonitorVisible?: boolean;
  /** 当前主机是否真的有可展示的指标：为 false 时隐藏开关，避免按钮点了没反应 */
  floatingMonitorAvailable?: boolean;
  /** 切换实时监控悬浮窗显示/隐藏 */
  onToggleFloatingMonitor?: () => void;
}

export function ModuleTabs({
  activeModule,
  onModuleChange,
  serverId,
  transferScopeServerId,
  tabId,
  isConnected,
  connecting,
  connectError,
  onConnect,
  onDisconnect,
  onShowSnapshot,
  isTerminalFullscreen,
  onToggleTerminalFullscreen,
  onShowSearch,
  onShowDiagnostics,
  toolbarPosition = "top",
  serialToolbar,
  filesPanelOpen,
  floatingMonitorVisible,
  floatingMonitorAvailable,
  onToggleFloatingMonitor,
}: ModuleTabsProps) {
  const { t } = useTranslation();
  const isFormatterOpen = useTextFormatterStore((s) => s.open);
  const toggleTextFormatter = useTextFormatterStore((s) => s.toggleTextFormatter);
  const [showThemeDialog, setShowThemeDialog] = useState(false);
  // 顶栏「终端配色」按钮只在 terminal 模块可见。切到其它模块时必须关掉并卸载主题窗口，
  // 否则它会以窗口层 60~99、无遮罩、背景可交互地浮在服务/进程/Docker 之上，
  // 而入口按钮已经消失，只剩窗口自己的 × 能关（孤儿窗口）。
  useEffect(() => {
    if (activeModule !== "terminal") setShowThemeDialog(false);
  }, [activeModule]);
  // 按连接目标类型过滤可见的工作区模块（linux 保持全部，其余类型按注册表声明）
  const persistedServer = useAppStore((s) =>
    serverId ? s.servers.find((sv) => sv.id === serverId) : undefined,
  );
  const broadcastTabIds = useAppStore((s) => s.broadcastTabIds);
  const tabs = useAppStore((s) => s.tabs);
  const tabMeta = useMemo(
    () => tabs.find((t) => t.id === tabId),
    [tabs, tabId],
  );
  const server = useMemo(
    () => persistedServer ?? resolveServerForTab([], serverId, tabMeta),
    [persistedServer, serverId, tabMeta],
  );
  const layout = useAppStore((s) => s.layout);
  const workspaces = useAppStore((s) => s.workspaces);
  const toggleBroadcastTab = useAppStore((s) => s.toggleBroadcastTab);
  const broadcastAllTabs = useAppStore((s) => s.broadcastAllTabs);
  const broadcastToSplit = useAppStore((s) => s.broadcastToSplit);
  const broadcastToColor = useAppStore((s) => s.broadcastToColor);
  const clearBroadcast = useAppStore((s) => s.clearBroadcast);
  const isBroadcasting = broadcastTabIds.includes(tabId);

  const isSplitWorkspace = useMemo(() => {
    if (collectGroupIds(layout).length > 1) return true;
    const curTab = tabs.find((t) => t.id === tabId);
    if (!curTab?.workspaceId) return false;
    const ws = workspaces[curTab.workspaceId];
    if (!ws) return false;
    return collectGroupIds(ws.layout).length > 1;
  }, [tabId, tabs, workspaces, layout]);

  const totalTerminalTabs = useMemo(
    () => tabs.filter((t) => t.module === "terminal").length,
    [tabs],
  );

  const terminalColorCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const t of tabs) {
      if (t.module !== "terminal") continue;
      const c = t.color || (t.workspaceId ? workspaces[t.workspaceId]?.color : undefined);
      if (c) {
        const lower = c.toLowerCase();
        counts[lower] = (counts[lower] || 0) + 1;
      }
    }
    return counts;
  }, [tabs, workspaces]);
  // 按 serverId 去重：同一服务器开了多个广播 tab 时，避免 hover 提示里同名重复列出、
  // 计数虚高（与危险命令确认框的去重逻辑一致）。
  const seenServers = new Map<string, string>(); // serverId -> serverName
  for (const id of broadcastTabIds) {
    if (id === tabId) continue;
    const tab = tabs.find((t) => t.id === id);
    if (!tab) continue;
    if (!seenServers.has(tab.serverId)) {
      seenServers.set(tab.serverId, tab.serverName || id);
    }
  }
  const broadcastTargets = Array.from(seenServers.values());
  const broadcastTargetTitle =
    broadcastTargets.length > 0
      ? t("broadcast_targets_title", {
          count: broadcastTargets.length,
          targets: broadcastTargets.join(", "),
        })
      : t("broadcast_no_targets");
  const flags = getServerConnectionFlags(server?.targetType, server?.protocol);
  // Phase 1-C：可见性规则统一由能力表解析；多协议设备可在模块栏切换 SSH / RDP
  const visibleModules = modules.filter(({ key }) =>
    isModuleVisibleForServer(key, server ?? {}),
  );

  const vertical = toolbarPosition === "left" || toolbarPosition === "right";

  return (
    <div
      className={cn(
        "theme-module-nav flex glass relative z-50 flex-shrink-0",
        vertical
          ? "w-48 min-w-48 flex-col border-y-0"
          : "items-center border-b h-8 px-1.5",
        toolbarPosition === "left" && "border-r",
        toolbarPosition === "right" && "border-l",
        toolbarPosition === "bottom" && "border-t border-b-0",
      )}
    >
      <div
        className={cn(
          "flex min-w-0 no-scrollbar scroll-smooth",
          vertical
            ? "flex-1 flex-col overflow-y-auto"
            : "items-center flex-1 overflow-x-auto gap-0.5",
        )}
      >
        {visibleModules.map(({ key, icon: Icon }) => (
          <button
            key={key}
            className={cn(
              "theme-module-item flex flex-shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap text-[11px] rounded-lg transition-all active:scale-[0.97]",
              vertical
                ? "w-full justify-start px-3.5 py-2 is-vertical"
                : "mx-0.5 my-0.5 px-2.5 py-1 is-horizontal",
              (activeModule === key || (key === "files" && filesPanelOpen)) &&
                "is-active",
            )}
            onClick={() => onModuleChange(key)}
          >
            <Icon className="h-3.5 w-3.5 flex-shrink-0 opacity-85" />
            <span className="truncate max-w-[120px]">
              {key === "bmc" ? t(deviceModuleLabelKey(server?.targetType)) : t(`module_${key}`)}
            </span>
          </button>
        ))}

        {/* 文本格式化器：终端专属辅助浮窗入口（仅在终端模块下显示，切换到其他模块时自动隐藏） */}
        {!isPureVncServer(server) && !flags.isRdpServer && activeModule === "terminal" && (
          <button
            className={cn(
              "theme-module-item flex flex-shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap text-[11px] rounded-lg transition-all active:scale-[0.97]",
              vertical
                ? "w-full justify-start px-3.5 py-2 is-vertical"
                : "mx-0.5 my-0.5 px-2.5 py-1 is-horizontal",
              isFormatterOpen && "is-active",
            )}
            onClick={() => {
              // 仅开关弹框：不读取剪贴板、不注入任何文本，内容只能由用户在弹框内主动写入
              toggleTextFormatter();
              playSound(isFormatterOpen ? SoundType.Close : SoundType.Open);
            }}
            title={t("fmt_dialog_title")}
          >
            <Wrench className="h-3.5 w-3.5 flex-shrink-0 opacity-85 text-sky-400" />
            <span className="truncate max-w-[120px]">{t("fmt_short_label")}</span>
          </button>
        )}
      </div>
      <div
        className={cn(
          "flex gap-1 flex-shrink-0",
          vertical
            ? "flex-col items-stretch gap-1.5 px-3 py-3 border-t border-border/40 bg-background/20"
            : "items-center px-2 border-l border-border/40",
        )}
      >
        {/* 终端广播按钮：仅在支持广播的终端模块显示（串口 / 本地终端禁用广播，防误操宿主机） */}
        {activeModule === "terminal" && flags.supportsBroadcast && (
          <div className={cn("flex items-stretch", vertical ? "w-full" : "items-center")}>
            <button
              className={cn(
                "flex h-6 flex-shrink-0 items-center gap-1 rounded-l-md px-1.5 text-[10px] transition-colors",
                vertical && "flex-1 justify-start px-3",
                isBroadcasting
                  ? "bg-primary/20 text-primary font-medium"
                  : "text-muted-foreground/70 hover:text-muted-foreground hover:bg-accent/40",
              )}
              onClick={() => toggleBroadcastTab(tabId)}
              title={
                isBroadcasting
                  ? t("broadcast_enabled_hint", { targets: broadcastTargetTitle })
                  : t("broadcast_disabled_hint", {
                      targets: broadcastTargetTitle,
                    })
              }
            >
              <Radio className="h-3 w-3 flex-shrink-0" />
              <span className="truncate">{t("broadcast_label")}</span>
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className={cn(
                    "flex h-6 flex-shrink-0 items-center justify-center rounded-r-md px-1 text-[10px] transition-colors",
                    isBroadcasting
                      ? "bg-primary/20 text-primary"
                      : "text-muted-foreground/70 hover:text-muted-foreground hover:bg-accent/40",
                  )}
                  title={t("broadcast_more")}
                >
                  <ChevronDown className="h-3 w-3" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48 p-1">
                {isSplitWorkspace && (
                  <DropdownMenuItem
                    onClick={() => broadcastToSplit(tabId)}
                    className="text-xs cursor-pointer"
                  >
                    {t("broadcast_select_split")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="text-xs cursor-pointer gap-2">
                    <Palette className="h-3.5 w-3.5 text-muted-foreground" />
                    <span>{t("broadcast_select_color")}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-44 p-1">
                    {PRESET_TAB_COLORS.map((c) => {
                      const count = terminalColorCounts[c.value.toLowerCase()] || 0;
                      return (
                        <DropdownMenuItem
                          key={c.value}
                          onClick={() => broadcastToColor(c.value)}
                          className="justify-between cursor-pointer text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="h-3 w-3 rounded-full shrink-0 border border-white/20"
                              style={{ backgroundColor: c.value }}
                            />
                            <span>{t(c.nameKey)}</span>
                          </div>
                          {count > 0 && (
                            <span className="text-[10px] text-muted-foreground font-mono">
                              {t("tm_ext_broadcast_count", { count })}
                            </span>
                          )}
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                {totalTerminalTabs > 1 && (
                  <DropdownMenuItem
                    onClick={broadcastAllTabs}
                    className="text-xs cursor-pointer"
                  >
                    {t("broadcast_select_all")}
                  </DropdownMenuItem>
                )}
                {broadcastTabIds.length > 0 && (
                  <DropdownMenuItem
                    onClick={clearBroadcast}
                    className="text-xs cursor-pointer"
                  >
                    {t("broadcast_clear_all")}
                  </DropdownMenuItem>
                )}
                {!isSplitWorkspace && totalTerminalTabs <= 1 && broadcastTabIds.length === 0 && (
                  <div className="px-2 py-1.5 text-xs text-muted-foreground/70">
                    {t("broadcast_no_targets")}
                  </div>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
        {activeModule !== "bmc" && activeModule !== "vnc" && !flags.isSerialServer && !flags.isLocalServer && server?.protocol !== "rdp" && (
          <>
            {!isConnected ? (
              <Button
                size="sm"
                className="h-6 text-[10px] gap-1 px-2 flex-shrink-0 overflow-hidden active:scale-95 transition-all"
                onClick={onConnect}
                disabled={connecting}
              >
                {connecting ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin flex-shrink-0" />{" "}
                    <span className="truncate">{t("btn_connecting")}</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3 w-3 flex-shrink-0" />{" "}
                    <span className="truncate">{t("btn_connect")}</span>
                  </>
                )}
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 flex-shrink-0 text-success active:scale-95 transition-all"
                onClick={onDisconnect}
                title={t("btn_connected")}
              >
                <Wifi className="h-3 w-3" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 flex-shrink-0 active:scale-95 transition-all"
              onClick={onShowSnapshot}
              disabled={!isConnected}
              title={t("btn_snapshot")}
            >
              <Camera className="h-3 w-3" />
            </Button>
          </>
        )}
        {activeModule === "terminal" && flags.isLocalServer && (
          <LocalShellSwitcher
            tabId={tabId}
            currentProfileId={tabMeta?.localProfileId}
          />
        )}
        {activeModule === "terminal" && (
          <AutomationPopover
            tabId={tabId}
            serverId={serverId}
            disabled={!isConnected && !flags.isLocalServer && !flags.isSerialServer}
          />
        )}
        {activeModule === "terminal" && (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 flex-shrink-0 active:scale-95 transition-all"
            onClick={() => onShowSearch?.()}
            title={t("tm_search")}
          >
            <Search className="h-3 w-3" />
          </Button>
        )}
        {activeModule === "terminal" && (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 flex-shrink-0 text-emerald-400 hover:text-emerald-500 hover:bg-emerald-500/5 active:scale-95 transition-all"
            onClick={() => {
              setShowThemeDialog(true);
              playSound(SoundType.Open);
            }}
            title={t("tm_theme_appearance")}
          >
            <Palette className="h-3 w-3" />
          </Button>
        )}
        {activeModule === "terminal" && onToggleFloatingMonitor && floatingMonitorAvailable !== false && (
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              "h-6 w-6 flex-shrink-0 transition-all active:scale-95",
              floatingMonitorVisible
                ? "text-primary bg-primary/10 hover:bg-primary/20"
                : "text-muted-foreground/70 hover:text-muted-foreground hover:bg-accent/40"
            )}
            onClick={onToggleFloatingMonitor}
            title={floatingMonitorVisible ? t("tm_ext_hide_floating_monitor") : t("tm_ext_show_floating_monitor")}
          >
            <Activity className="h-3 w-3" />
          </Button>
        )}
        {filesPanelOpen && <TransferPanel serverId={transferScopeServerId ?? serverId} />}
        {activeModule === "terminal" && (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 flex-shrink-0 active:scale-95 transition-all"
            onClick={() => {
              onToggleTerminalFullscreen();
              playSound(SoundType.Toggle);
            }}
            title={`${isTerminalFullscreen ? t("tm_exit_fullscreen") : t("tm_fullscreen")} (F11)`}
          >
            {isTerminalFullscreen ? (
              <Minimize2 className="h-3 w-3" />
            ) : (
              <Maximize2 className="h-3 w-3" />
            )}
          </Button>
        )}
      </div>

      {activeModule === "terminal" && (
        <TerminalThemeDialog
          open={showThemeDialog}
          onOpenChange={setShowThemeDialog}
          windowMode
        />
      )}
    </div>
  );
}
