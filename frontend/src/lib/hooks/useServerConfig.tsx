import { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { useCanChangeVersion } from './useCanChangeVersion';
import { ServerConfig } from '../types/types';
import {
  apiClearServerData,
  apiRestartServer,
  fetchServerConfig,
  updateServerConfig,
} from '@/services/docker/fetchs';
import { mcToast } from '@/lib/utils/minecraft-toast';
import { getSuggestedJavaImage } from '@/lib/utils/java-image';
import { useLanguage } from '@/lib/hooks/useLanguage';

const defaultConfig: ServerConfig = {
  id: 'Server',
  active: false,
  serverType: 'VANILLA',
  serverName: 'Minecraft Server',
  motd: 'A Minecraft server',
  port: '25565',
  difficulty: 'hard',
  maxPlayers: '10',
  ops: '',
  onlineMode: true,
  pvp: true,
  commandBlock: true,
  allowFlight: true,
  gameMode: 'survival',
  seed: '',
  worldSource: '',
  worldScope: 'local',
  worldLevelName: 'world',
  forceWorldCopy: false,
  levelType: 'minecraft:default',
  hardcore: false,
  spawnAnimals: true,
  spawnMonsters: true,
  spawnNpcs: true,
  generateStructures: true,
  allowNether: true,
  entityBroadcastRange: '100',
  enableAutoStop: false,
  autoStopTimeoutEst: '3600',
  autoStopTimeoutInit: '1800',
  enableAutoPause: false,
  autoPauseTimeoutEst: '3600',
  autoPauseTimeoutInit: '600',
  autoPauseKnockInterface: 'eth0',
  playerIdleTimeout: '0',
  preventProxyConnections: false,
  opPermissionLevel: '4',
  spawnProtection: '16',
  enableRcon: true,
  rconPort: '25575',
  rconPassword: '',
  broadcastRconToOps: false,
  initMemory: '6G',
  maxMemory: '10G',
  cpuLimit: '2',
  cpuReservation: '0.3',
  memoryReservation: '4G',
  viewDistance: '6',
  simulationDistance: '4',
  uid: '1000',
  gid: '1000',
  useAikarFlags: false,
  enableJmx: false,
  jmxHost: '',
  jvmOpts: '',
  jvmXxOpts: '',
  jvmDdOpts: '',
  extraArgs: '',
  tz: 'UTC',
  enableRollingLogs: false,
  logTimestamp: false,
  enableBackup: false,
  backupInterval: '24h',
  backupMethod: 'tar',
  backupInitialDelay: '2m',
  backupPruneDays: '7',
  backupDestDir: '/backups',
  backupHostDir: '',
  backupName: 'world',
  resticRepository: '',
  resticPassword: '',
  resticS3AccessKeyId: '',
  resticS3SecretAccessKey: '',
  resticRetention: '',
  backupOnStartup: false,
  pauseIfNoPlayers: false,
  playersOnlineCheckInterval: '5m',
  rconRetries: '3',
  rconRetryInterval: '5s',
  backupIncludes: '',
  backupExcludes: '',
  tarCompressMethod: 'gzip',
  enableSaveAll: true,
  enableSync: true,
  dockerImage: 'latest',
  minecraftVersion: 'latest',
  restartPolicy: 'no',
  stopDelay: '60',
  execDirectly: true,
  envVars: '',
  extraPorts: [],
  gtnhPackVersion: '2.8.1',
  gtnhDeleteBackups: false,
  skipGtnhUpdateCheck: false,
  ftbModpackId: '',
  ftbModpackVersionId: '',
  cfMethod: 'url',
  cfUrl: '',
  cfSlug: '',
  cfFile: '',
  cfApiKey: '',
  cfSync: true,
  cfForceInclude: '',
  cfExclude: '',
  cfFilenameMatcher: '',
  cfModpackZip: '',
  cfParallelDownloads: '4',
  cfOverridesSkipExisting: false,
  cfSetLevelFrom: '',
  genericPack: '',
  cfServerMod: '',
  cfBaseDir: '/data/FeedTheBeast',
  useModpackStartScript: true,
  ftbLegacyJavaFixer: false,
  spigetResources: '',
  paperBuild: '',
  paperChannel: '',
  paperDownloadUrl: '',
  bukkitDownloadUrl: '',
  spigotDownloadUrl: '',
  buildFromSource: false,
  pufferfishBuild: '',
  useFlareFlags: false,
  purpurBuild: '',
  purpurDownloadUrl: '',
  leafBuild: '',
  foliaBuild: '',
  foliaChannel: '',
  foliaDownloadUrl: '',
  customServer: '',
  skipDownloadDefaults: false,
};

function normalizeAutoStopRestartPolicy(config: ServerConfig): ServerConfig {
  if (!config.enableAutoStop) {
    return config;
  }

  return {
    ...config,
    restartPolicy: 'no',
  };
}

const MODPACK_TYPES = ['AUTO_CURSEFORGE', 'CURSEFORGE', 'FTBA', 'MODRINTH', 'GTNH'];

function normalizeAutoDockerImage(config: ServerConfig): ServerConfig {
  if (config.edition === 'BEDROCK' || MODPACK_TYPES.includes(config.serverType)) {
    return config;
  }
  if (config.dockerImage && config.dockerImage !== 'latest') {
    return config;
  }

  return {
    ...config,
    dockerImage: getSuggestedJavaImage(config.minecraftVersion),
  };
}

function formConfig(serverId: string, stored: ServerConfig): ServerConfig {
  const defaultVersion = stored.edition === 'BEDROCK' ? 'LATEST' : stored.serverType === 'GTNH' ? '1.7.10' : 'latest';
  return normalizeAutoStopRestartPolicy({
    ...defaultConfig,
    ...stored,
    port: stored.port || (serverId === 'daily' ? '25565' : '25566'),
    minecraftVersion: stored.minecraftVersion || defaultVersion,
  });
}

// These fields are read-only in the settings form or persist via separate endpoints.
const separatelyManaged = new Set([
  'id', 'active', 'serverExists', 'cfApiKey', 'modNotes', 'modWatchTargetVersion',
  'activityTracking', 'spawnX', 'spawnY', 'spawnZ', 'tickCommand', 'tickTpsPattern', 'tickMsptPattern',
]);

function changedFields(previous: ServerConfig, next: ServerConfig, exclude?: Set<string>): Partial<ServerConfig> {
  const entries = Object.entries(next).filter(([field, value]) => {
    if (exclude?.has(field)) return false;
    const old = previous[field as keyof ServerConfig];
    return old !== value && JSON.stringify(old) !== JSON.stringify(value);
  });
  return Object.fromEntries(entries);
}

export function useServerConfig(serverId: string) {
  const { t } = useLanguage();
  const [config, setConfig] = useState<ServerConfig>(defaultConfig);
  const [savedConfig, setSavedConfig] = useState<ServerConfig | null>(null);
  const canChangeVersion = useCanChangeVersion();
  const initializedImage = useRef(false);
  // Derive the initial image in the draft only. The baseline must reflect what Docker will use.
  useEffect(() => {
    if (initializedImage.current || !savedConfig || !canChangeVersion) return;
    initializedImage.current = true;
    setConfig((draft) => draft.dockerImage === savedConfig.dockerImage ? normalizeAutoDockerImage(draft) : draft);
  }, [savedConfig, canChangeVersion]);
  const pendingSave = useRef(false);
  const changes = useMemo(() => savedConfig ? changedFields(savedConfig, config, separatelyManaged) : {}, [savedConfig, config]);
  const [loading, setLoading] = useState(true);
  const [isRestarting, setIsRestarting] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let current = true;
    async function loadConfig() {
      try {
        setLoading(true);
        const loaded = formConfig(serverId, await fetchServerConfig(serverId));
        if (current) {
          setSavedConfig(loaded);
          setConfig(loaded);
        }
      } catch (error) {
        if (!current) return;
        console.error('Error loading server config:', error);
        mcToast.error(t('loadConfigError'));
      } finally {
        if (current) setLoading(false);
      }
    }

    void loadConfig();
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

  const updateConfig = <K extends keyof ServerConfig>(field: K, value: ServerConfig[K]) => {
    setConfig((prev) => {
      if (field === 'enableAutoStop') {
        const enableAutoStop = Boolean(value);
        return normalizeAutoStopRestartPolicy({
          ...prev,
          enableAutoStop,
          restartPolicy: enableAutoStop ? 'no' : prev.restartPolicy,
        });
      }

      return normalizeAutoStopRestartPolicy({
        ...prev,
        [field]: value,
      });
    });
  };

  const saveConfig = async (): Promise<boolean> => {
    if (!savedConfig || pendingSave.current) return false;
    if (Object.keys(changes).length === 0) return true;
    pendingSave.current = true;
    try {
      setIsSaving(true);
      const saved = formConfig(serverId, await updateServerConfig(serverId, changes));
      setSavedConfig(saved);
      // Keep typing that occurred after submission, including edits to the submitted field itself.
      setConfig((current) => normalizeAutoStopRestartPolicy({ ...saved, ...changedFields(config, current) }));
      mcToast.success(t('saveConfigurationSuccess'));
      return true;
    } catch (error) {
      console.error('Error saving config:', error);
      // A rejected save names the field (e.g. a malformed extra port), which the user can't find otherwise.
      const reason = axios.isAxiosError(error) ? error.response?.data?.message : undefined;
      const detail = Array.isArray(reason) ? reason.join('\n') : reason;
      mcToast.error(typeof detail === 'string' && detail.trim() ? `${t('saveConfigurationError')}: ${detail}` : t('saveConfigurationError'));
      return false;
    } finally {
      pendingSave.current = false;
      setIsSaving(false);
    }
  };

  const restartServer = async () => {
    setIsRestarting(true);
    try {
      const result = await apiRestartServer(serverId);
      if (result.success) {
        mcToast.success(t('serverRestartSuccess'));
        return true;
      } else {
        throw new Error(result.message || t('serverRestartError'));
      }
    } catch (error) {
      console.error('Error restarting server:', error);
      mcToast.error(t('serverRestartError'));
      return false;
    } finally {
      setIsRestarting(false);
    }
  };

  const clearServerData = async () => {
    setIsClearing(true);
    try {
      const result = await apiClearServerData(serverId);
      if (result.success) {
        mcToast.success(t('clearDataSuccess'));
        return true;
      } else {
        throw new Error(result.message || t('clearDataError'));
      }
    } catch (error) {
      console.error('Error clearing server data:', error);
      mcToast.error(t('clearDataError'));
      return false;
    } finally {
      setIsClearing(false);
    }
  };

  return {
    config,
    loading,
    isRestarting,
    isClearing,
    isSaving,
    hasUnsavedChanges: Object.keys(changes).length > 0,
    updateConfig,
    saveConfig,
    restartServer,
    clearServerData,
  };
}
