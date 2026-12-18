import type { ServerConfig } from '@/lib/types/types';

const isSet = (value: string | undefined | null) => !!value && value.trim() !== '';

// Both of these are produced by the panel itself, depending on how the server was
// created, so neither one says anything about what the user wanted.
const DEFAULT_RESTART_POLICIES = ['no', 'unless-stopped'];

/**
 * Whether an advanced tab holds anything other than its defaults.
 *
 * Simple mode hides these tabs, but hiding a setting somebody deliberately
 * changed is worse than the clutter it saves: they would look for it, not find
 * it, and have no way to know the panel is still applying it. So a tab that has
 * been touched stays visible in both modes.
 *
 * The defaults mirror `createDefaultConfig` in the backend
 * (`backend/src/docker-compose/docker-compose.service.ts`).
 */
export const ADVANCED_TAB_HAS_CUSTOM_VALUES: Record<string, (config: ServerConfig) => boolean> = {
  network: (config) =>
    config.useProxy === false ||
    config.useAutoScale === false ||
    config.preventProxyConnections === true ||
    isSet(config.proxyHostname) ||
    isSet(config.serverPortV6) ||
    (config.extraPorts?.length ?? 0) > 0,

  lifecycle: (config) =>
    config.enableAutoStop === true ||
    config.enableAutoPause === true ||
    (isSet(config.restartPolicy) && !DEFAULT_RESTART_POLICIES.includes(config.restartPolicy)) ||
    (isSet(config.stopDelay) && config.stopDelay !== '60') ||
    (isSet(config.tz) && config.tz !== 'UTC'),

  // `dockerVolumes` is deliberately not checked: the panel rewrites it to absolute
  // paths and appends the world-library mounts on every server, so it never matches
  // its own default and would keep this tab visible for everyone.
  advanced: (config) =>
    isSet(config.envVars) ||
    isSet(config.dockerLabels) ||
    (config.composeSnippets?.length ?? 0) > 0 ||
    config.enableRollingLogs === true ||
    config.logTimestamp === true,
};

export const advancedTabIsInUse = (tab: string, config: ServerConfig): boolean =>
  ADVANCED_TAB_HAS_CUSTOM_VALUES[tab]?.(config) ?? false;

/**
 * Same rule one level down: the JVM section is the part of Resources that can
 * stop a server from booting, and it is dead weight for anyone who just wants
 * to set how much RAM the server gets.
 */
export const jvmOptionsInUse = (config: ServerConfig): boolean =>
  config.useAikarFlags === true ||
  config.useMeowiceFlags === true ||
  config.enableJmx === true ||
  isSet(config.jvmOpts) ||
  isSet(config.jvmXxOpts) ||
  isSet(config.jvmDdOpts) ||
  isSet(config.extraArgs);
