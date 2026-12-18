/**
 * Server edition type - Java or Bedrock
 */
export type ServerEdition = 'JAVA' | 'BEDROCK';

/**
 * Server type - different server software variants
 */
export type ServerType =
  | 'VANILLA'
  | 'FORGE'
  | 'NEOFORGE'
  | 'AUTO_CURSEFORGE'
  | 'MODRINTH'
  | 'CURSEFORGE'
  | 'FTBA'
  | 'GTNH'
  | 'SPIGOT'
  | 'FABRIC'
  | 'MAGMA'
  | 'PAPER'
  | 'QUILT'
  | 'BUKKIT'
  | 'PUFFERFISH'
  | 'PURPUR'
  | 'LEAF'
  | 'FOLIA'
  | 'CUSTOM';

/**
 * Simplified server list item returned by GET /servers
 * Contains only essential information for display in lists
 */
export interface ServerListItem {
  id: string;
  serverName: string;
  motd: string;
  port: string;
  edition?: ServerEdition;
  serverType: ServerType;
  active: boolean;
}

/**
 * Complete server configuration
 * Used for detailed server settings and configuration
 */
export type ComposeSnippetTarget = 'root' | 'services' | 'mc';

export interface ComposeSnippet {
  target: ComposeSnippetTarget;
  yaml: string;
}

export interface ServerConfig {
  id: string;
  active: boolean;
  serverExists?: boolean;
  edition?: ServerEdition;
  serverType: ServerType;

  // General configuration
  serverName: string;
  motd: string;
  port: string;
  difficulty: 'peaceful' | 'easy' | 'normal' | 'hard';
  maxPlayers: string;
  ops: string;
  whiteList?: boolean;
  whitelistPlayers?: string;
  onlineMode: boolean;
  pvp: boolean;
  commandBlock: boolean;
  allowFlight: boolean;
  gameMode: 'survival' | 'creative' | 'adventure' | 'spectator';
  seed?: string;
  worldSource?: string;
  worldScope?: 'local' | 'global';
  worldLevelName?: string;
  forceWorldCopy?: boolean;
  levelType: string;
  hardcore: boolean;
  spawnAnimals: boolean;
  spawnMonsters: boolean;
  spawnNpcs: boolean;
  generateStructures: boolean;
  experimentalPacks?: string[];
  rconCmdsStartup?: string;
  rconCmdsFirstConnect?: string;
  rconCmdsOnConnect?: string;
  rconCmdsOnDisconnect?: string;
  rconCmdsLastDisconnect?: string;
  vanillaTweaksCodes?: string[];
  allowNether: boolean;
  entityBroadcastRange: string;

  enableAutoStop: boolean;
  autoStopTimeoutEst: string;
  autoStopTimeoutInit: string;

  enableAutoPause: boolean;
  autoPauseTimeoutEst: string;
  autoPauseTimeoutInit: string;
  autoPauseKnockInterface: string;

  playerIdleTimeout: string;
  preventProxyConnections: boolean;
  opPermissionLevel: string;
  spawnProtection: string;

  // RCON
  enableRcon: boolean;
  rconPort: string;
  rconPassword: string;
  broadcastRconToOps: boolean;

  // Resources
  initMemory: string;
  maxMemory: string;
  cpuLimit: string;
  cpuReservation: string;
  memoryReservation: string;
  viewDistance: string;
  simulationDistance: string;
  uid: string;
  gid: string;

  // Backup configuration
  enableBackup: boolean;
  backupInterval: string;
  backupMethod: 'tar' | 'rsync' | 'restic' | 'rclone';
  backupInitialDelay: string;
  backupPruneDays: string;
  backupDestDir: string;
  backupHostDir: string;
  backupName: string;
  resticRepository: string;
  resticPassword: string;
  resticS3AccessKeyId: string;
  resticS3SecretAccessKey: string;
  resticRetention: string;
  backupOnStartup: boolean;
  pauseIfNoPlayers: boolean;
  playersOnlineCheckInterval: string;
  rconRetries: string;
  rconRetryInterval: string;
  backupIncludes: string;
  backupExcludes: string;
  tarCompressMethod: 'gzip' | 'bzip2' | 'zstd';
  enableSaveAll: boolean;
  enableSync: boolean;

  useAikarFlags: boolean;
  useMeowiceFlags: boolean;
  enableJmx: boolean;
  jmxHost: string;
  jvmOpts: string;
  jvmXxOpts: string;
  jvmDdOpts: string;
  extraArgs: string;
  tz: string;
  enableRollingLogs: boolean;
  logTimestamp: boolean | undefined;

  // Docker
  dockerImage: string;
  minecraftVersion: string;
  dockerVolumes?: string;
  restartPolicy: 'no' | 'always' | 'on-failure' | 'unless-stopped';
  restartMaxRetries?: number | null;
  stopDelay: string;
  execDirectly: boolean;
  envVars: string;
  dockerLabels?: string;
  composeSnippets?: ComposeSnippet[];
  extraPorts: string[];

  // Forge specific
  forgeBuild?: string;

  // Neoforge specific
  neoforgeBuild?: string;

  // Fabric specific
  fabricLoaderVersion?: string;
  fabricLauncherVersion?: string;
  fabricLauncher?: string;
  fabricLauncherUrl?: string;
  fabricForceReinstall?: boolean;

  // Modrinth specific
  modrinthProjects?: string;
  modrinthDownloadDependencies?: 'none' | 'required' | 'optional';
  modrinthDefaultVersionType?: 'release' | 'beta' | 'alpha';
  modrinthLoader?: string;
  versionFromModrinthProjects?: boolean;

  modrinthModpack?: string;

  // Mod Watch annotations. Neither reaches the compose file; both are written by the
  // Mod Watch tab through PUT /servers/:id/mod-watch, not the whole-form save.
  modNotes?: Record<string, string>;
  modWatchTargetVersion?: string;

  // Custom Metrics tick command (admin only) and optional regexes that read TPS / average MSPT
  // from its reply. Saved through PUT /servers/:id/tick-command, not the whole-form save.
  tickCommand?: string;
  tickTpsPattern?: string;
  tickMsptPattern?: string;

  // Default "TP Spawn" coordinates for the Players tab quick action. Neither reaches the
  // compose file; saved through PUT /servers/:id/spawn-point, not the whole-form save.
  spawnX?: number;
  spawnY?: number;
  spawnZ?: number;

  // GTNH specific
  gtnhPackVersion?: string;
  gtnhDeleteBackups?: boolean;
  skipGtnhUpdateCheck?: boolean;

  // FTBA specific
  ftbModpackId?: string;
  ftbModpackVersionId?: string;

  // CurseForge specific
  cfMethod?: 'url' | 'slug' | 'file';
  cfUrl?: string;
  cfSlug?: string;
  cfFile?: string;
  cfApiKey?: string;
  cfSync?: boolean;
  cfFiles?: string;
  cfForceInclude?: string;
  cfExclude?: string;
  cfFilenameMatcher?: string;
  cfModpackZip?: string;
  cfParallelDownloads?: string;
  cfOverridesSkipExisting?: boolean;
  cfSetLevelFrom?: string;

  // Container path to an archive unpacked over /data, for modpack zips that
  // declare no loader of their own.
  genericPack?: string;

  // Manual CurseForge (deprecated) specific
  cfServerMod?: string;
  cfBaseDir?: string;
  useModpackStartScript?: boolean;
  ftbLegacyJavaFixer?: boolean;

  // Plugin specific (for SPIGOT, PAPER, BUKKIT, PUFFERFISH, PURPUR, LEAF, FOLIA)
  spigetResources?: string;

  // Modrinth plugins installed via the plugin catalog. Serialized entries
  // (slug or slug:versionId); each pinned version becomes a Modrinth download
  // URL served through the PLUGINS env on server startup.
  modrinthPlugins?: string;

  // Paper specific
  paperBuild?: string;
  paperChannel?: string;
  paperDownloadUrl?: string;

  // Bukkit/Spigot specific
  bukkitDownloadUrl?: string;
  spigotDownloadUrl?: string;
  buildFromSource?: boolean;

  // Pufferfish specific
  pufferfishBuild?: string;
  useFlareFlags?: boolean;

  // Purpur specific
  purpurBuild?: string;
  purpurDownloadUrl?: string;

  // Leaf specific
  leafBuild?: string;

  // Folia specific
  foliaBuild?: string;
  foliaChannel?: string;
  foliaDownloadUrl?: string;

  customServer?: string;

  // General Paper/Bukkit/Spigot config
  skipDownloadDefaults?: boolean;

  // Proxy configuration
  proxyHostname?: string;
  useProxy?: boolean;
  useAutoScale?: boolean;
  velocityEnabled?: boolean;
  velocityFallbackOrder?: number | null;

  // Bedrock-specific configuration
  allowCheats?: boolean;
  tickDistance?: string;
  maxThreads?: string;
  defaultPlayerPermissionLevel?: 'visitor' | 'member' | 'operator';
  texturepackRequired?: boolean;
  serverPortV6?: string;
}

export interface AvailableWorld {
  name: string;
  source: string;
  scope: 'local' | 'global';
  type: 'directory' | 'archive';
  defaultLevelName: string;
  displayPath: string;
  selected: boolean;
  copied: boolean;
}
