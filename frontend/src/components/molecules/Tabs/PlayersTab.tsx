import { FC, useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ArrowLeft, PackageSearch, RefreshCw, Search, UserPlus, Users } from "lucide-react";
import { useLanguage } from "@/lib/hooks/useLanguage";
import { mcToast } from "@/lib/utils/minecraft-toast";
import { executeServerCommand, getOnlinePlayers } from "@/services/docker/fetchs";
import { getPlayerProfile, getPlayers, ItemMatch, PlayerProfile, PlayerSummary, searchItems } from "@/services/players/players.service";
import { PlayerAvatar } from "../players/PlayerAvatar";
import { PlayerActions } from "../players/PlayerActions";
import { PlayerProfilePanel } from "../players/PlayerProfilePanel";
import { formatPlayTime, humanizeId, SpawnPoint } from "../players/player-format";

interface PlayersTabProps {
  serverId: string;
  serverStatus: string;
  rconPort: string;
  rconPassword: string;
  spawnPoint: SpawnPoint;
}

type Filter = "all" | "online" | "whitelisted" | "op" | "banned";

interface PlayerRow {
  key: string;
  name: string;
  online: boolean;
  // Absent for players online for the first time, whose files are not written yet
  summary?: PlayerSummary;
}

const COMMAND_SETTLE_MS = 500;

export const PlayersTab: FC<PlayersTabProps> = ({ serverId, serverStatus, rconPort, rconPassword, spawnPoint }) => {
  const { t, language } = useLanguage();
  const [players, setPlayers] = useState<PlayerSummary[]>([]);
  const [onlineNames, setOnlineNames] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [tool, setTool] = useState<"items" | "whitelist" | null>(null);
  const [revision, setRevision] = useState(0);
  const [newPlayer, setNewPlayer] = useState("");
  const [itemQuery, setItemQuery] = useState("");
  const [itemMatches, setItemMatches] = useState<ItemMatch[] | null>(null);
  const [searchingItems, setSearchingItems] = useState(false);

  const isRunning = serverStatus === "running";

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, online] = await Promise.all([getPlayers(serverId), isRunning ? getOnlinePlayers(serverId, rconPort, rconPassword) : Promise.resolve(null)]);
      setPlayers(list);
      setOnlineNames(online?.players ?? []);
    } catch {
      mcToast.error(t("playersLoadError"));
    } finally {
      setLoading(false);
    }
  }, [serverId, isRunning, rconPort, rconPassword, t]);

  useEffect(() => {
    load();
  }, [load]);

  const rows = useMemo<PlayerRow[]>(() => {
    const online = new Set(onlineNames.map((name) => name.toLowerCase()));
    const known = players.map((summary) => ({
      key: summary.uuid,
      name: summary.name ?? summary.uuid,
      online: summary.name ? online.has(summary.name.toLowerCase()) : false,
      summary,
    }));
    const knownNames = new Set(known.map((row) => row.name.toLowerCase()));
    const newcomers = onlineNames.filter((name) => !knownNames.has(name.toLowerCase())).map((name) => ({ key: `online:${name}`, name, online: true }));
    return [...newcomers, ...known].sort((a, b) => Number(b.online) - Number(a.online));
  }, [players, onlineNames]);

  const counts: Record<Filter, number> = {
    all: rows.length,
    online: rows.filter((row) => row.online).length,
    whitelisted: rows.filter((row) => row.summary?.whitelisted).length,
    op: rows.filter((row) => row.summary?.op).length,
    banned: rows.filter((row) => row.summary?.banned).length,
  };

  const visible = rows.filter((row) => {
    if (query && !row.name.toLowerCase().includes(query.trim().toLowerCase())) return false;
    if (filter === "online") return row.online;
    if (filter === "all") return true;
    return Boolean(row.summary?.[filter]);
  });

  const selectedRow = selected ? rows.find((row) => row.key === selected) : visible.find((row) => row.summary);
  const uuid = selected ?? selectedRow?.summary?.uuid;
  useEffect(() => {
    let current = true;
    setProfile(previous => previous?.uuid === uuid ? previous : null);
    setLoadingProfile(Boolean(uuid));
    if (uuid) getPlayerProfile(serverId, uuid)
      .then((next) => { if (current) setProfile(next); })
      .catch(() => { if (current) mcToast.error(t("playersLoadError")); })
      .finally(() => { if (current) setLoadingProfile(false); });
    return () => { current = false; };
  }, [serverId, uuid, revision, t]);

  const selectPlayer = (key: string) => {
    setSelected(key);
    setDetailOpen(true);
    setTool(null);
  };

  const runCommand = async (command: string, successMessage: string) => {
    const result = await executeServerCommand(serverId, { command, rconPort, rconPassword });
    if (!result.success) {
      mcToast.error(result.output);
      return;
    }
    mcToast.success(successMessage);
    setTimeout(() => {
      load();
      setRevision((value) => value + 1);
    }, COMMAND_SETTLE_MS);
  };

  const addToWhitelist = () => {
    const name = newPlayer.trim();
    if (!name) return;
    runCommand(`whitelist add ${name}`, t("playerAddedToWhitelist"));
    setNewPlayer("");
  };

  const findItem = async () => {
    const query = itemQuery.trim();
    if (query.length < 2) return;
    setSearchingItems(true);
    try {
      setItemMatches(await searchItems(serverId, query));
    } catch {
      mcToast.error(t("playersLoadError"));
    } finally {
      setSearchingItems(false);
    }
  };

  const whereLabel = (match: ItemMatch) =>
    match.where === "container" ? `${t("inside")} ${humanizeId(match.containerId ?? "")}` : match.where === "enderChest" ? t("enderChest") : t("inventory");

  const filters: Array<{ value: Filter; label: string }> = [
    { value: "all", label: t("filterAll") },
    { value: "online", label: t("online") },
    { value: "whitelisted", label: t("whitelist") },
    { value: "op", label: "OP" },
    { value: "banned", label: t("banned") },
  ];

  return (
    <section className="@container min-w-0 text-foreground" aria-label={t("players")}>
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2"><Users aria-hidden="true" className="size-5 text-emerald-400" /><h2 className="font-minecraft text-2xl">{t("players")}</h2>
          <span className="mc-count text-sm text-muted-foreground">{counts.all}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 [&_svg]:size-4 [&_button[aria-expanded=true]]:border-emerald-500">
          <Button type="button" variant="outline" size="sm" aria-expanded={tool === "items"} onClick={() => setTool(tool === "items" ? null : "items")}><PackageSearch />{t("findPlayerItem")}</Button>
          {isRunning && <Button type="button" variant="outline" size="sm" aria-expanded={tool === "whitelist"} onClick={() => setTool(tool === "whitelist" ? null : "whitelist")}><UserPlus />{t("addToWhitelist")}</Button>}
          <Button type="button" variant="ghost" size="icon" aria-label={t("refresh")} onClick={() => { void load(); setRevision((value) => value + 1); }} disabled={loading}><RefreshCw className={loading ? "animate-spin" : ""} /></Button>
        </div>
      </header>
      {tool === "whitelist" && isRunning && <div className="mc-panel mb-4 flex flex-wrap items-center gap-2 p-3 [&>input]:min-w-40 [&>input]:flex-1 [&>div]:w-full">
        <Input autoFocus aria-label={t("playerName")} value={newPlayer} onChange={(e) => setNewPlayer(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addToWhitelist(); } }} placeholder={t("playerName")} />
        <Button type="button" onClick={addToWhitelist} disabled={!newPlayer.trim()}>{t("addToWhitelist")}</Button>
      </div>}
      {tool === "items" && <div className="mc-panel mb-4 flex flex-wrap items-center gap-2 p-3 [&>input]:min-w-40 [&>input]:flex-1 [&>div]:w-full">
          <div className="flex w-full gap-2">
            <Input autoFocus aria-label={t("findPlayerItem")} value={itemQuery} onChange={(e) => setItemQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); findItem(); } }} placeholder={t("findItem")} />
            <Button type="button" variant="outline" onClick={findItem} disabled={searchingItems || itemQuery.trim().length < 2}>{t("search")}</Button>
          </div>
          {itemMatches && (
            <div className="border border-gray-700/50 max-h-56 overflow-auto text-sm">
              {itemMatches.length === 0 ? (
                <p className="text-gray-500 px-3 py-2">{t("noItemMatches")}</p>
              ) : (
                <ul className="divide-y divide-gray-800">
                  {itemMatches.map((match, index) => (
                    <li key={`${match.uuid}-${match.where}-${match.slot}-${index}`}>
                      <button type="button" onClick={() => selectPlayer(match.uuid)} className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-gray-800/60">
                        <PlayerAvatar uuid={match.uuid} name={match.name ?? match.uuid} size={20} />
                        <span className="text-gray-100">{match.name ?? match.uuid}</span>
                        <span className="text-gray-300">
                          {match.count}× {match.itemName ? `${match.itemName} (${humanizeId(match.id)})` : humanizeId(match.id)}
                        </span>
                        <span className="text-xs text-gray-500">{whereLabel(match)}</span>
                        {match.savedAt && <span className="ml-auto text-xs text-gray-500">{new Date(match.savedAt).toLocaleString(language)}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>}
        <div className="grid items-start gap-4 @min-[651px]:grid-cols-[clamp(13rem,26%,19rem)_minmax(0,1fr)]">
          <aside className={`mc-panel min-w-0 p-3 ${detailOpen ? "hidden @min-[651px]:block" : ""}`}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><strong>{t("playerRoster")}</strong><span className="flex items-center gap-1.5 text-xs text-emerald-400"><i className="size-2 rounded-full bg-emerald-400" />{counts.online} {t("online")}</span></div>
            <label className="relative block"><Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" /><Input className="pl-8" aria-label={t("searchPlayers")} value={query} onChange={(e) => { setQuery(e.target.value); setSelected(null); }} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} placeholder={t("searchPlayers")} /></label>
            <div className="flex flex-wrap gap-1 border-b border-border py-3">
              {filters.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => { setFilter(value); setSelected(null); }}
                  className="border border-transparent px-2 py-1 text-xs hover:bg-muted aria-pressed:border-emerald-500 aria-pressed:bg-emerald-400/10 aria-pressed:text-emerald-400"
                  aria-pressed={filter === value}
                >
                  {label} <small>{counts[value]}</small>
                </button>
              ))}
            </div>
            <ul className="mt-2 max-h-[36rem] overflow-y-auto">
              {visible.length === 0 && <li role="status" className="text-gray-400 text-sm py-6 text-center">{t(loading ? "loading" : "noPlayersFound")}</li>}
              {visible.map((row) => (
                <li key={row.key} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!row.summary}
                    onClick={() => selectPlayer(row.key)}
                    aria-pressed={selectedRow?.key === row.key}
                    className="flex min-w-0 flex-1 items-center gap-2 border-l-2 border-transparent px-2 py-2.5 text-left hover:bg-muted aria-pressed:border-emerald-500 aria-pressed:bg-emerald-400/10"
                  >
                    <PlayerAvatar uuid={row.summary?.uuid} name={row.name} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="text-sm text-gray-100 truncate">{row.name}</span>
                        {row.summary?.op && <span className="text-xs text-amber-300">OP</span>}
                        {row.summary?.banned && <span className="text-xs text-red-400">{t("banned")}</span>}
                      </span>
                      <span className="block text-xs text-gray-500 truncate">
                        {row.summary
                          ? `${row.summary.lastSeen ? new Date(row.summary.lastSeen).toLocaleDateString(language) : t("never")} · ${formatPlayTime(row.summary.stats.playTimeTicks)}`
                          : t("playerNoDataYet")}
                      </span>
                    </span>
                    <i className="size-2 shrink-0 rounded-full bg-muted-foreground data-[online=true]:bg-emerald-400" data-online={row.online} aria-label={t(row.online ? "online" : "offline")} />
                  </button>
                  {!row.summary && <PlayerActions name={row.name} online whitelisted={false} op={false} banned={false} disabled={!isRunning} onRun={runCommand} spawnPoint={spawnPoint} />}
                </li>
              ))}
            </ul>
          </aside>

          <div className={`mc-panel min-w-0 p-3 @min-[651px]:p-4 ${detailOpen ? "" : "hidden @min-[651px]:block"}`}>
            <Button type="button" variant="ghost" className="mb-2 @min-[651px]:hidden" onClick={() => setDetailOpen(false)}><ArrowLeft />{t("playerRoster")}</Button>
            <PlayerProfilePanel
              serverId={serverId}
              key={uuid}
              profile={profile?.uuid === uuid ? profile : null}
              loading={loadingProfile && profile?.uuid !== uuid}
              online={Boolean(selectedRow?.online)}
              actions={
                profile && profile.uuid === uuid && (
                  <PlayerActions
                    name={profile.name ?? profile.uuid}
                    online={Boolean(selectedRow?.online)}
                    whitelisted={profile.whitelisted}
                    op={profile.op}
                    banned={profile.banned}
                    disabled={!isRunning || !profile.name}
                    onRun={runCommand}
                    spawnPoint={spawnPoint}
                  />
                )
              }
            />
          </div>
        </div>
    </section>
  );
};
