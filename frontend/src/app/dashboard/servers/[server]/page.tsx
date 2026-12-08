"use client";

import { useCallback, useState } from "react";
import { useParams } from "next/navigation";
import { useServerStatus } from "@/lib/hooks/useServerStatus";
import { useServerConfig } from "@/lib/hooks/useServerConfig";
import { ServerPageHeader } from "@/components/organisms/ServerPageHeader";
import { ItemCreatorProvider } from "@/components/molecules/commands/create-item-button";
import { ServerConfigTabs } from "@/components/organisms/ServerConfigTabs";
import { ServerLoadingSkeleton } from "@/components/organisms/ServerLoadingSkeleton";
import { useLanguage } from "@/lib/hooks/useLanguage";
import { TranslationKey } from "@/lib/translations";

export default function ServerConfig() {
  const params = useParams();
  const serverId = params.server as string;
  const [refreshToken, setRefreshToken] = useState(0);

  const { config, loading: configLoading, updateConfig, saveConfig, restartServer, clearServerData, isSaving } = useServerConfig(serverId);
  const { status, isProcessingAction, startServer, stopServer, forceStopServer } = useServerStatus(serverId);
  const { t } = useLanguage();

  const handleClearServerData = useCallback(async () => {
    const success = await clearServerData();
    if (success) {
      setRefreshToken((current) => current + 1);
    }
    return success;
  }, [clearServerData]);

  if (configLoading) {
    return <ServerLoadingSkeleton />;
  }

  return (
    <div className="space-y-8">
      <div className="animate-fade-in-up">
        <ServerPageHeader serverId={serverId} serverName={config.serverName} serverStatus={status} serverPort={config.port || "25565"} serverEdition={config.edition} isProcessing={isProcessingAction} onStartServer={startServer} onStopServer={stopServer} onForceStopServer={forceStopServer} onRestartServer={restartServer} onClearData={handleClearServerData} />
      </div>

      <div className="animate-fade-in stagger-1">
        <ItemCreatorProvider key={serverId} serverId={serverId} rconPort={config.rconPort} rconPassword={config.rconPassword} version={config.minecraftVersion} running={status === "running"}>
          <ServerConfigTabs serverId={serverId} config={config} updateConfig={updateConfig} saveConfig={saveConfig} serverStatus={status} isSaving={isSaving} refreshToken={refreshToken} />
        </ItemCreatorProvider>
      </div>
    </div>
  );
}
