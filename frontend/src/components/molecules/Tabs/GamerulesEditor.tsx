import { FC, useCallback, useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ListChecks, RefreshCw } from "lucide-react";
import { useLanguage } from "@/lib/hooks/useLanguage";
import { executeServerCommand, getGamerules } from "@/services/docker/fetchs";
import { mcToast } from "@/lib/utils/minecraft-toast";

interface GamerulesEditorProps {
  serverId: string;
  rconPort: string;
  rconPassword: string;
}

const isBoolean = (value: string) => value === "true" || value === "false";

export const GamerulesEditor: FC<GamerulesEditorProps> = ({ serverId, rconPort, rconPassword }) => {
  const { t } = useLanguage();
  const [rules, setRules] = useState<{ name: string; value: string }[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [supported, setSupported] = useState(true);
  const [complete, setComplete] = useState(true);
  const latestRequest = useRef(0);
  // The server a pending command was sent to may no longer be the one on screen.
  const currentServer = useRef<string | null>(serverId);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");

  const load = useCallback(async () => {
    // A slower response for a previous server must not overwrite the current one.
    const request = ++latestRequest.current;
    setLoading(true);
    try {
      const result = await getGamerules(serverId);
      if (request !== latestRequest.current) return;
      setSupported(result.supported);
      setComplete(result.complete);
      setRules(result.rules);
      setDrafts({});
    } catch (error) {
      if (request === latestRequest.current) console.error("Error fetching gamerules:", error);
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [serverId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    currentServer.current = serverId;
    return () => {
      currentServer.current = null;
    };
  }, [serverId]);

  const setRule = async (name: string, value: string) => {
    const target = serverId;
    const result = await executeServerCommand(target, { command: `gamerule ${name} ${value}`, rconPort, rconPassword });
    if (currentServer.current !== target) return;
    if (!result.success) {
      mcToast.error(result.output);
      return;
    }
    mcToast.success(t("gameruleChanged"));
    setRules((current) => current.map((rule) => (rule.name === name ? { ...rule, value } : rule)));
    setDrafts(({ [name]: _, ...rest }) => rest);
  };

  if (!supported) return null;

  const commitDraft = (name: string, value: string) => {
    const draft = drafts[name];
    if (draft === undefined || draft === value) return;
    if (/^[\w.:-]+$/.test(draft)) {
      setRule(name, draft);
    } else {
      // Invalid input: drop the draft so the field shows the saved value again.
      setDrafts(({ [name]: _, ...rest }) => rest);
    }
  };

  const visible = rules.filter((rule) => rule.name.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div id="gamerules" className="p-3 bg-gray-800/50 rounded-lg border border-gray-700/50">
      <div className="flex items-center gap-2 mb-3">
        <ListChecks className="h-4 w-4 text-gray-400" />
        <span className="font-minecraft text-sm text-gray-200">{t("allGamerules")}</span>
        <Button type="button" variant="ghost" size="sm" onClick={load} disabled={loading} className="ml-auto h-7 text-gray-400 hover:text-gray-100">
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
        </Button>
      </div>
      <Input aria-label={t("searchGamerules")} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("searchGamerules")} className="h-8 mb-3 text-sm bg-gray-900/60 border-gray-700/50 text-gray-200" />
      {!complete && rules.length > 0 && <p className="text-xs text-gray-400 mb-2">{t("gamerulesVanillaOnly")}</p>}
      {rules.length === 0 ? (
        <p className="text-xs text-gray-400">{loading ? t("loading") : t("gamerulesUnavailable")}</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 max-h-96 overflow-y-auto pr-1">
          {visible.map(({ name, value }) => (
            <div key={name} className="flex items-center justify-between gap-2 min-w-0">
              <span className="text-xs font-mono text-gray-300 truncate" title={name}>
                {name}
              </span>
              {isBoolean(value) ? (
                <Switch checked={value === "true"} onCheckedChange={(checked) => setRule(name, String(checked))} aria-label={name} />
              ) : (
                <Input
                  type={/^-?\d+$/.test(value) ? "number" : "text"}
                  value={drafts[name] ?? value}
                  onChange={(e) => setDrafts((current) => ({ ...current, [name]: e.target.value }))}
                  onBlur={() => commitDraft(name, value)}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  aria-label={name}
                  className="w-24 h-7 text-xs bg-gray-900/60 border-gray-700/50 text-gray-200"
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
