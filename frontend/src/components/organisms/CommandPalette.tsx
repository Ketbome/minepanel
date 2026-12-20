"use client";

import { FC, type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { isAxiosError } from "axios";
import type { LucideIcon } from "lucide-react";
import { Archive, Box, CornerDownLeft, FolderOpen, Globe, Home, Layers, Moon, Play, Plus, RotateCw, Search, Server, Sparkles, Square, Sun } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useLanguage } from "@/lib/hooks/useLanguage";
import { settingsLinks } from "@/lib/settings-links";
import { usePaletteStore } from "@/lib/store/palette-store";
import { useSeasonStore } from "@/lib/store/season-store";
import { useServerNavStore } from "@/lib/store/server-nav-store";
import { languageOptions } from "@/lib/translations";
import type { ServerListItem } from "@/lib/types/types";
import { cn } from "@/lib/utils";
import { mcToast } from "@/lib/utils/minecraft-toast";
import { apiRestartServer, fetchServerList, getAllServersStatus, runBackup, startServer, stopServer } from "@/services/docker/fetchs";
import { getCurrentUser, type User } from "@/services/users/users.service";

// What a server's page adds to the palette: its tabs and the settings inside them.
export interface ServerPaletteItem {
  value: string;
  label: string;
  icon: LucideIcon;
  target: string;
  group?: string;
  keywords?: string;
  // Element id of the field to scroll to once the target tab is open.
  field?: string;
  // The field sits in a section simple mode hides, so jumping to it switches modes.
  advanced?: boolean;
  disabled?: boolean;
}

interface PaletteItem {
  value: string;
  label: string;
  icon: LucideIcon;
  group: string;
  keywords?: string;
  disabled?: boolean;
  // shown only once something is typed, so the list never floods
  searchOnly?: boolean;
  // asked before running; Enter confirms, Esc goes back
  confirm?: string;
  run: () => void | Promise<unknown>;
}

type Status = "running" | "stopped" | "starting" | "not_found";

const MAX_RESULTS = 50;

// Accent-insensitive, so "configuracion" still finds "Configuración".
const normalize = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

const useShortcutLabel = () => {
  const [isMac, setIsMac] = useState(false);
  useEffect(() => {
    setIsMac(/mac/i.test(navigator.platform));
  }, []);
  return isMac ? "⌘K" : "Ctrl K";
};

// The search field that opens the palette, in the server sidebar or the header
export const PaletteButton: FC<{ collapsed?: boolean; className?: string }> = ({ collapsed = false, className }) => {
  const { t } = useLanguage();
  const setOpen = usePaletteStore((state) => state.setOpen);
  const shortcut = useShortcutLabel();
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className={cn(
        "mc-field flex items-center gap-2 text-gray-400 transition-colors hover:text-emerald-400",
        collapsed ? "justify-center p-2" : "w-full px-3 py-2",
        className,
      )}
      aria-label={t("tabSearch")}
      title={collapsed ? `${t("tabSearch")} (${shortcut})` : undefined}
    >
      <Search className="h-4 w-4 shrink-0" />
      {!collapsed && (
        <>
          <span className="flex-1 truncate text-left text-sm text-gray-500">{t("tabSearchPlaceholder")}</span>
          <kbd className="mc-chip inline-flex items-center bg-[var(--mc-stone-deep)] px-1.5 py-0.5 text-[10px] font-mono text-gray-400">{shortcut}</kbd>
        </>
      )}
    </button>
  );
};

// One palette for the whole dashboard, on Ctrl/Cmd+K: pages, servers, power actions and quick
// actions, plus the current server's tabs and settings on a server's page.
export const CommandPalette: FC = () => {
  const { t, setLanguage } = useLanguage();
  const router = useRouter();
  const pathname = usePathname();
  const { open, setOpen } = usePaletteStore();
  const serverId = useServerNavStore((state) => state.serverId);
  const serverName = useServerNavStore((state) => state.serverName);
  const serverItems = useServerNavStore((state) => state.paletteItems);
  const setField = useServerNavStore((state) => state.setField);
  const season = useSeasonStore((state) => state.season);
  const seasonOn = useSeasonStore((state) => state.enabled);
  const toggleSeason = useSeasonStore((state) => state.toggle);
  const { resolvedTheme, setTheme } = useTheme();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [pending, setPending] = useState<PaletteItem | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const listbox = useRef<HTMLDivElement>(null);
  const [user, setUser] = useState<User | null>(null);
  const [servers, setServers] = useState<ServerListItem[]>([]);
  const [statuses, setStatuses] = useState<Record<string, Status>>({});

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen(!usePaletteStore.getState().open);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [setOpen]);

  // fetched each time it opens, so the servers and their states are current
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    setPending(null);
    let live = true;
    void Promise.allSettled([getCurrentUser(), fetchServerList(), getAllServersStatus()]).then(([me, list, status]) => {
      if (!live) return;
      if (me.status === "fulfilled") setUser(me.value);
      if (list.status === "fulfilled") setServers(list.value);
      if (status.status === "fulfilled") setStatuses(status.value);
    });
    return () => {
      live = false;
    };
  }, [open]);

  const power = useCallback(
    async (action: "start" | "stop" | "restart", server: ServerListItem) => {
      const name = server.serverName || server.id;
      // a graceful stop can take a minute, so say it is under way now and only report failures
      mcToast.success(t(action === "start" ? "paletteStarted" : action === "stop" ? "paletteStopped" : "paletteRestarted").replace("{name}", name));
      try {
        const result = await (action === "start" ? startServer : action === "stop" ? stopServer : apiRestartServer)(server.id);
        if (!result.success) throw new Error(result.message);
      } catch {
        mcToast.error(t("paletteActionFailed").replace("{name}", name));
      }
    },
    [t],
  );

  const backup = useCallback(
    async (server: ServerListItem) => {
      const name = server.serverName || server.id;
      try {
        await runBackup(server.id);
        mcToast.success(t("backupNowStarted").replace("{name}", name));
      } catch (error) {
        const status = isAxiosError(error) ? error.response?.status : undefined;
        mcToast.error(t(status === 409 ? "backupNowBusy" : status === 400 ? "backupNowUnavailable" : "paletteActionFailed").replace("{name}", name));
      }
    },
    [t],
  );

  const items = useMemo<PaletteItem[]>(() => {
    const go = (href: string) => () => router.push(href);
    const pages = t("palettePages");
    const list: PaletteItem[] = [];

    if (serverId && pathname.startsWith("/dashboard/servers/")) {
      const group = serverName || serverId;
      for (const item of serverItems)
        list.push({
          value: `here-${item.value}`,
          label: item.label,
          icon: item.icon,
          group: item.group ? `${group} · ${item.group}` : group,
          keywords: item.keywords,
          disabled: item.disabled,
          run: () => {
            window.location.hash = item.target;
            setField(item.field ?? null);
          },
        });
    }

    list.push(
      { value: "page-home", label: t("home"), icon: Home, group: pages, run: go("/dashboard/home") },
      { value: "page-servers", label: t("dashboard"), icon: Server, group: pages, keywords: "servers servidores", run: go("/dashboard/servers") },
      // same rule as the sidebar
      ...(user?.role === "ADMIN" || user?.access.permissions.viewGlobalFiles
        ? [
            { value: "page-files", label: t("files"), icon: FolderOpen, group: pages, run: go("/dashboard/files") },
            { value: "page-worlds", label: t("worldLibrary"), icon: Globe, group: pages, keywords: "worlds mundos", run: go("/dashboard/world-library") },
          ]
        : []),
      { value: "page-templates", label: t("templates"), icon: Layers, group: pages, keywords: "modpacks curseforge", run: go("/dashboard/templates") },
      ...settingsLinks(user).map((link) => ({
        value: `page-${link.href}`,
        label: t(link.label),
        icon: link.icon,
        group: t("settings"),
        keywords: "settings ajustes",
        run: go(link.href),
      })),
    );

    for (const server of servers) {
      const name = server.serverName || server.id;
      const keywords = `${server.id} ${server.serverName}`;
      list.push({ value: `server-${server.id}`, label: name, icon: Box, group: t("paletteServers"), keywords, run: go(`/dashboard/servers/${server.id}`) });
      const status = statuses[server.id];
      const actions = t("paletteServerActions");
      if (status === "stopped")
        list.push({ value: `start-${server.id}`, label: `${t("paletteStart")} ${name}`, icon: Play, group: actions, keywords, searchOnly: true, run: () => power("start", server) });
      if (status === "running" || status === "starting") {
        list.push({
          value: `stop-${server.id}`,
          label: `${t("paletteStop")} ${name}`,
          icon: Square,
          group: actions,
          keywords,
          searchOnly: true,
          confirm: t("paletteConfirmStop").replace("{name}", name),
          run: () => power("stop", server),
        });
        list.push({
          value: `restart-${server.id}`,
          label: `${t("paletteRestart")} ${name}`,
          icon: RotateCw,
          group: actions,
          keywords,
          searchOnly: true,
          confirm: t("paletteConfirmRestart").replace("{name}", name),
          run: () => power("restart", server),
        });
      }
      if (status === "running")
        list.push({ value: `backup-${server.id}`, label: `${t("paletteBackup")} ${name}`, icon: Archive, group: actions, keywords: `${keywords} backup respaldo`, searchOnly: true, run: () => backup(server) });
    }

    const quick = t("paletteActions");
    if (user?.role === "ADMIN" || user?.access.permissions.accessAllServers)
      list.push({ value: "create-server", label: t("createServer"), icon: Plus, group: quick, keywords: "new nuevo crear create", run: go("/dashboard/servers?new=1") });
    const light = resolvedTheme === "light";
    list.push({ value: "theme", label: t(light ? "themeSwitchToDark" : "themeSwitchToLight"), icon: light ? Moon : Sun, group: quick, keywords: "theme tema dark light oscuro claro", run: () => setTheme(light ? "dark" : "light") });
    if (season)
      list.push({ value: "season", label: t(seasonOn ? "paletteSeasonOff" : "paletteSeasonOn"), icon: Sparkles, group: quick, keywords: "season temporada theme tema", run: toggleSeason });
    for (const lang of languageOptions)
      list.push({ value: `lang-${lang.code}`, label: `${lang.flag} ${lang.name}`, icon: Globe, group: t("language"), keywords: "language idioma", searchOnly: true, run: () => setLanguage(lang.code) });

    return list;
  }, [t, router, pathname, serverId, serverName, serverItems, setField, user, servers, statuses, power, backup, season, seasonOn, toggleSeason, setLanguage, resolvedTheme, setTheme]);

  const filtered = useMemo(() => {
    const terms = normalize(query).split(/\s+/).filter(Boolean);
    if (!terms.length) return items.filter((item) => !item.searchOnly).slice(0, MAX_RESULTS);
    const matches = items.filter((item) => {
      const text = normalize(`${item.label} ${item.group} ${item.keywords ?? ""}`);
      return terms.every((term) => text.includes(term));
    });
    // items whose own label holds every term come first: "restart creative" before a tab that only matches by keyword
    const inLabel = (item: PaletteItem) => terms.every((term) => normalize(item.label).includes(term));
    return [...matches.filter(inLabel), ...matches.filter((item) => !inLabel(item))].slice(0, MAX_RESULTS);
  }, [items, query]);

  // arrow keys move the selection, not the focus, so the list has to follow it
  useEffect(() => {
    listbox.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  // a clicked Stop/Restart row disappears with its focus; Enter confirms only from the input
  useEffect(() => {
    if (pending) input.current?.focus();
  }, [pending]);

  const run = (item: PaletteItem) => {
    setOpen(false);
    void item.run();
  };

  const select = (item: PaletteItem) => {
    if (item.disabled) return;
    if (item.confirm) setPending(item);
    else run(item);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    // the Enter that confirms an IME composition is not a command
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // a held Enter must not open the confirmation and then answer it
    if (event.key === "Enter" && event.repeat) {
      event.preventDefault();
      return;
    }
    if (pending) {
      if (event.key === "Enter") {
        event.preventDefault();
        run(pending);
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => Math.min(prev + 1, filtered.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(prev - 1, 0));
    } else if (event.key === "Enter" && filtered[activeIndex]) {
      event.preventDefault();
      select(filtered[activeIndex]);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="bg-[var(--mc-stone)] border-2 border-[var(--mc-frame)] text-gray-200 p-0 gap-0 overflow-hidden top-[20%] translate-y-0"
        onEscapeKeyDown={(event) => {
          // Esc on the question goes back to the list instead of closing
          if (!pending) return;
          event.preventDefault();
          setPending(null);
        }}
      >
        <DialogTitle className="sr-only">{t("tabSearch")}</DialogTitle>
        <div className="mc-titlebar flex items-center gap-2 pl-3 pr-10">
          <Search className="h-4 w-4 shrink-0 text-gray-400" />
          <input
            ref={input}
            autoFocus
            value={query}
            readOnly={!!pending}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={t("tabSearchPlaceholder")}
            aria-label={t("tabSearch")}
            className="w-full bg-transparent py-3 text-sm text-gray-100 placeholder:text-gray-500 focus:outline-none"
          />
        </div>

        {pending ? (
          <div className="flex flex-col gap-3 p-4" role="alertdialog" aria-label={pending.confirm}>
            <p className="font-minecraft text-sm text-gray-100">{pending.confirm}</p>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => run(pending)} className="mc-btn mc-btn-emerald inline-flex items-center gap-2 px-3 py-1.5 text-xs">
                <CornerDownLeft className="h-3.5 w-3.5" />
                {t("paletteConfirm")}
              </button>
              <button type="button" onClick={() => setPending(null)} className="mc-btn px-3 py-1.5 text-xs">
                {t("paletteBack")}
              </button>
            </div>
          </div>
        ) : (
          <div ref={listbox} className="max-h-80 overflow-y-auto p-2" role="listbox" aria-label={t("tabSearch")}>
            {filtered.length === 0 && <p className="py-6 text-center text-sm text-gray-500">{t("tabSearchEmpty")}</p>}
            {filtered.map((item, index) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="option"
                  aria-selected={index === activeIndex}
                  disabled={item.disabled}
                  onClick={() => select(item)}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={cn(
                    "flex w-full items-center gap-3 border-2 px-3 py-2 text-left text-sm transition-colors",
                    index === activeIndex ? "border-[var(--mc-frame)] bg-emerald-600/25 text-emerald-300" : "border-transparent text-gray-300 hover:bg-black/40",
                    item.disabled && "cursor-not-allowed opacity-50",
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="flex-1 truncate font-minecraft">{item.label}</span>
                  <span className="shrink-0 text-xs text-gray-500">{item.group}</span>
                </button>
              );
            })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
