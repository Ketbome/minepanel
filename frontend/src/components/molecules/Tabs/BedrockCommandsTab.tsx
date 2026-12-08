import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useLanguage } from "@/lib/hooks/useLanguage";
import { usePolling } from "@/lib/hooks/usePolling";
import { cleanConsoleLine, stripColors } from "@/lib/utils/log-lines";
import { getServerLogs } from "@/services/docker/fetchs";
import { CommandWorkbench } from "../commands/command-workbench";

interface BedrockCommandsProps {
  serverId: string;
  running: boolean;
  canViewLogs: boolean;
}

export function BedrockCommandsTab({ serverId, running, canViewLogs }: BedrockCommandsProps) {
  const { t } = useLanguage();
  const presets = [
    { label: t("cmdListPlayers"), command: "list" },
    { label: t("help"), command: "help" },
    { label: t("whitelist"), command: "allowlist list" },
  ];

  return (
    <Card className="border-gray-700/50 bg-gray-900/60">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 font-minecraft text-xl text-emerald-400">
          <Terminal aria-hidden="true" />{t("commandConsole")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <CommandWorkbench serverId={serverId} isServerRunning={running} commands={presets} bedrock />
        {running && canViewLogs && <BedrockLogTail serverId={serverId} />}
      </CardContent>
    </Card>
  );
}

function BedrockLogTail({ serverId }: { serverId: string }) {
  const { t } = useLanguage();
  const [logs, setLogs] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const output = useRef<HTMLPreElement>(null);
  const follow = useRef(true);

  const refresh = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await getServerLogs(serverId, 30, undefined, undefined, controller.signal);
      if (controller.signal.aborted) return;
      if (result.status !== "running") {
        setError(true);
        return;
      }
      setLogs(stripColors(cleanConsoleLine(result.logs.slice(-32_768))).trimEnd());
      setError(false);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [serverId]);

  usePolling(refresh, 3000);
  useEffect(() => {
    void refresh();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [refresh]);
  useEffect(() => {
    if (follow.current && output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [logs]);

  return (
    <section aria-label={t("serverLogs")} className="space-y-2 border-t border-gray-700 pt-4">
      <h3 className="font-semibold">{t("serverLogs")}</h3>
      <p className="text-sm text-gray-400">{t("bedrockLogHint")}</p>
      {error ? <p role="status" className="text-sm text-amber-300">{t("errorLoadingLogs")}</p> : (
        <pre ref={output} tabIndex={0} onScroll={(event) => {
          const node = event.currentTarget;
          follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 8;
        }} className="max-h-56 overflow-auto whitespace-pre-wrap break-all border border-gray-700 bg-gray-950 p-3 font-mono text-sm text-gray-300">
          {logs === null ? t("loading") : logs || t("noLogsAvailable")}
        </pre>
      )}
    </section>
  );
}
