import { FC, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CheckCircle2, Circle, Loader2, MapPin, Flag, Clock3, Skull, Swords, Crosshair, Footprints, Pickaxe, Trophy, Calendar, type LucideIcon } from "lucide-react";
import { useLanguage } from "@/lib/hooks/useLanguage";
import { PlayerLocation, PlayerProfile } from "@/services/players/players.service";
import { PlayerAvatar } from "./PlayerAvatar";
import { PlayerInventoryHistory } from "./PlayerInventoryHistory";
import { PlayerSessions } from "./PlayerSessions";
import { PlayerVitals } from "./PlayerVitals";
import { formatDimension, formatDistance, formatPlayTime, humanizeId, idNamespace } from "./player-format";


interface PlayerProfilePanelProps {
  serverId: string;
  profile: PlayerProfile | null;
  loading: boolean;
  online: boolean;
  actions: React.ReactNode;
}

const StatCard: FC<{ label: string; value: string | number; icon: LucideIcon }> = ({ label, value, icon: Icon }) => (
  <div className="min-w-0 border border-border bg-card p-3">
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Icon aria-hidden="true" className="size-3.5 shrink-0" />{label}</p>
    <p className="text-lg font-minecraft text-gray-100 tabular-nums">{value}</p>
  </div>
);

const formatLocation = (location: PlayerLocation | null) =>
  location ? `${formatDimension(location.dimension)} · ${Math.round(location.x)}, ${Math.round(location.y)}, ${Math.round(location.z)}` : "—";

export const PlayerProfilePanel: FC<PlayerProfilePanelProps> = ({ serverId, profile, loading, online, actions }) => {
  const { t, language } = useLanguage();
  const [category, setCategory] = useState("minecraft:custom");
  const [statsQuery, setStatsQuery] = useState("");

  const categories = useMemo(() => Object.keys(profile?.statsByCategory ?? {}).sort(), [profile]);
  const statRows = useMemo(() => {
    const values = profile?.statsByCategory[category] ?? {};
    const query = statsQuery.trim().toLowerCase();
    return Object.entries(values)
      .map(([key, value]) => ({ key, label: humanizeId(key), value }))
      .filter((row) => !query || row.label.toLowerCase().includes(query))
      .sort((a, b) => b.value - a.value);
  }, [profile, category, statsQuery]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-gray-400">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }
  if (!profile) {
    return <p className="text-gray-500 text-sm py-16 text-center">{t("selectPlayer")}</p>;
  }

  const name = profile.name ?? profile.uuid;
  const done = profile.advancementList.filter((advancement) => advancement.done);
  const pending = profile.advancementList.filter((advancement) => !advancement.done);

  return (
    <div className="space-y-4">
      <header className="mc-titlebar flex flex-wrap items-center gap-3 px-3 py-4">
        <div className="mc-slot shrink-0 p-1"><PlayerAvatar uuid={profile.uuid} name={name} size={56} /></div>
        <div className="min-w-0 flex-1">
          <h3 className="font-minecraft text-xl wrap-anywhere">{name}</h3>
          <p title={profile.uuid} className="break-all font-mono text-xs text-muted-foreground">{profile.uuid}</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="mc-tag px-1.5 py-0.5 text-xs text-muted-foreground data-[online=true]:text-emerald-400" data-online={online}>{t(online ? "online" : "offline")}</span>
          {profile.op && <Badge className="bg-amber-600/30 text-amber-300">OP {profile.opLevel}</Badge>}
          {profile.whitelisted && <Badge className="bg-blue-600/30 text-blue-300">{t("whitelist")}</Badge>}
          {profile.banned && <Badge className="bg-red-600/30 text-red-300">{t("banned")}</Badge>}
        </div>
        </div>
        <div className="self-start">{actions}</div>
      </header>

      <Tabs defaultValue="profile">
        <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1">
          <TabsTrigger value="profile">{t("profile")}</TabsTrigger>
          <TabsTrigger value="inventory">{t("inventory")}</TabsTrigger>
          <TabsTrigger value="sessions">{t("sessions")}</TabsTrigger>
          <TabsTrigger value="statistics">{t("statistics")}</TabsTrigger>
          <TabsTrigger value="advancements">{t("advancements")}</TabsTrigger>
        </TabsList>

        <TabsContent value="profile" className="space-y-3 pt-3">
          {profile.vitals && <PlayerVitals vitals={profile.vitals} effects={profile.effects} />}
          <div className="grid grid-cols-2 gap-2 @min-[821px]:grid-cols-4">
            <StatCard icon={Clock3} label={t("playTime")} value={formatPlayTime(profile.stats.playTimeTicks)} />
            <StatCard icon={Skull} label={t("deaths")} value={profile.stats.deaths} />
            <StatCard icon={Swords} label={t("mobKills")} value={profile.stats.mobKills} />
            <StatCard icon={Crosshair} label={t("playerKills")} value={profile.stats.playerKills} />
            <StatCard icon={Footprints} label={t("distanceTraveled")} value={formatDistance(profile.stats.distanceCm)} />
            <StatCard icon={Pickaxe} label={t("blocksMined")} value={profile.stats.blocksMined} />
            <StatCard icon={Trophy} label={t("advancements")} value={profile.advancements} />
            <StatCard icon={Calendar} label={t("lastSeen")} value={profile.lastSeen ? new Date(profile.lastSeen).toLocaleDateString(language) : t("never")} />
          </div>
          <div className="grid sm:grid-cols-2 gap-2 text-sm">
            <div className="border border-border bg-card p-3">
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><MapPin className="size-3.5" />{t("lastPosition")}</p>
              <p className="text-gray-200">{formatLocation(profile.position)}</p>
            </div>
            <div className="border border-border bg-card p-3">
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Flag className="size-3.5" />{t("spawnPoint")}</p>
              <p className="text-gray-200">{formatLocation(profile.spawn)}</p>
            </div>
          </div>
          <p className="text-xs text-gray-500">{t("playerDataSavedNote")}</p>
        </TabsContent>

        <TabsContent value="sessions" className="pt-3">
          <PlayerSessions key={profile.uuid} serverId={serverId} name={profile.name} />
        </TabsContent>

        <TabsContent value="statistics" className="space-y-3 pt-3">
          <div className="flex flex-wrap gap-1">
            {categories.map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setCategory(key)}
                className={`px-2.5 py-1 text-sm border ${key === category ? "border-emerald-500 text-emerald-300 bg-emerald-600/20" : "border-gray-700 text-gray-400 hover:text-gray-200"}`}
              >
                {humanizeId(key)}
              </button>
            ))}
          </div>
          <Input value={statsQuery} onChange={(e) => setStatsQuery(e.target.value)} placeholder={t("search")} className="h-8 text-sm" />
          {statRows.length === 0 ? (
            <p className="text-gray-500 text-sm">{t("noStats")}</p>
          ) : (
            <div className="max-h-96 overflow-auto border border-border [scrollbar-gutter:stable] [&_td:first-child]:wrap-anywhere [&_td:last-child]:whitespace-nowrap">
              <table className="w-full text-sm">
                <tbody>
                  {statRows.map((row) => (
                    <tr key={row.key} className="border-b border-gray-800">
                      <td className="px-3 py-1.5 text-gray-300">{row.label}</td>
                      <td className="px-3 py-1.5 text-right text-gray-100 tabular-nums">{row.value.toLocaleString(language)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="inventory" className="pt-3">
          <PlayerInventoryHistory key={serverId + profile.uuid} serverId={serverId} profile={profile} />
        </TabsContent>

        <TabsContent value="advancements" className="pt-3">
          {profile.advancementList.length === 0 ? (
            <p className="text-gray-500 text-sm">{t("noAdvancements")}</p>
          ) : (
            <ul className="space-y-1 max-h-96 overflow-auto text-sm">
              {[...done, ...pending].map((advancement) => (
                <li key={advancement.id} className="flex items-center gap-2">
                  {advancement.done ? <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" /> : <Circle className="h-4 w-4 text-gray-600 shrink-0" />}
                  <span className={advancement.done ? "text-gray-200" : "text-gray-500"}>{humanizeId(advancement.id)}</span>
                  <span className="text-xs text-gray-500">{idNamespace(advancement.id)}</span>
                  {advancement.doneAt && <span className="ml-auto text-xs text-gray-500">{new Date(advancement.doneAt).toLocaleDateString(language)}</span>}
                </li>
              ))}
            </ul>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
};
