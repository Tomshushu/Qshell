import { useEffect, useState } from "react";
import { Terminal, ChevronDown, Check } from "lucide-react";
import type { LocalShellProfile } from "@/types";
import { sshService } from "@/services/ssh-service";
import { useAppStore } from "@/store";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface LocalShellSwitcherProps {
  tabId: string;
  currentProfileId?: string;
  compact?: boolean;
  isDarkTheme?: boolean;
}

/**
 * 本地终端 Shell 解释器切换器（进入本地终端后按需切换 PowerShell / CMD / Git Bash / WSL / zsh / bash / fish）
 */
export function LocalShellSwitcher({
  tabId,
  currentProfileId,
  compact = false,
  isDarkTheme = true,
}: LocalShellSwitcherProps) {
  const { t, language } = useTranslation();
  const [profiles, setProfiles] = useState<LocalShellProfile[]>([]);

  useEffect(() => {
    let active = true;
    void sshService
      .listLocalShellProfiles()
      .then((list) => {
        if (active && Array.isArray(list)) setProfiles(list);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  if (profiles.length <= 1 && !currentProfileId) {
    return null;
  }

  const normalizedReq = currentProfileId?.trim().toLowerCase();
  const activeProfile =
    (normalizedReq
      ? profiles.find(
          (p) =>
            p.id.toLowerCase() === normalizedReq ||
            p.shellPath.toLowerCase() === normalizedReq,
        )
      : undefined) ||
    profiles.find((p) => p.isDefault) ||
    profiles[0];

  const handleSelectProfile = (profile: LocalShellProfile) => {
    if (activeProfile && activeProfile.id === profile.id && normalizedReq === profile.id.toLowerCase()) {
      return;
    }
    useAppStore.getState().updateTabLocalProfile(tabId, profile.id, profile.label);
    window.dispatchEvent(
      new CustomEvent("qshell:switch-local-shell", {
        detail: { tabId, profileId: profile.id, label: profile.label },
      }),
    );
  };

  const titleText = language.startsWith("zh") ? "切换本地终端类型" : "Switch local shell";

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) {
          void sshService
            .listLocalShellProfiles()
            .then((list) => {
              if (Array.isArray(list)) setProfiles(list);
            })
            .catch(() => {});
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-no-drag
          onMouseDown={(e) => e.stopPropagation()}
          title={titleText}
          className={cn(
            "inline-flex items-center gap-1 rounded-md border transition-colors cursor-pointer shrink-0",
            compact
              ? cn(
                  "h-5 border-transparent px-1.5 text-[10.5px]",
                  isDarkTheme
                    ? "bg-white/5 text-foreground/85 hover:bg-white/10"
                    : "bg-black/5 text-foreground/85 hover:bg-black/10",
                )
              : "h-6 border-border/60 bg-background/60 px-2 text-[11px] text-foreground/90 hover:bg-accent/60",
          )}
        >
          <Terminal className="h-3 w-3 shrink-0 text-emerald-500" />
          <span className="max-w-[116px] truncate font-medium">
            {activeProfile?.label || t("ls_quick_btn")}
          </span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56 p-1">
        <DropdownMenuLabel className="px-2 py-1 text-[10.5px] font-medium text-muted-foreground">
          {titleText}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {profiles.map((profile) => {
          const isCurrent = activeProfile?.id === profile.id;
          return (
            <DropdownMenuItem
              key={profile.id}
              onClick={() => handleSelectProfile(profile)}
              className="gap-2 py-1.5 text-xs cursor-pointer"
            >
              <Terminal
                className={cn(
                  "h-3.5 w-3.5 shrink-0",
                  isCurrent ? "text-emerald-500" : "text-muted-foreground",
                )}
              />
              <span className="min-w-0 flex-1 truncate">{profile.label}</span>
              {profile.isDefault && (
                <span className="rounded bg-muted px-1 py-0.5 text-[9.5px] text-muted-foreground">
                  {t("ls_default_auto")}
                </span>
              )}
              {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
