import { withRestoreExclusion } from 'src/common/fs/server-file-operations';
import { ResticBackup } from './restic-restore';
import { EventEmitter } from 'node:events';
import { SHUTDOWN_BUFFER_SECONDS } from './dto/server-config.model';

jest.mock('fs-extra', () => ({
  pathExists: jest.fn(),
  readdir: jest.fn(),
  stat: jest.fn(),
  readFile: jest.fn(),
  remove: jest.fn(),
  ensureDir: jest.fn(),
  ensureDirSync: jest.fn(),
  move: jest.fn(),
  lstat: jest.fn(async () => ({ isDirectory: () => true, isSymbolicLink: () => false })),
}));

jest.mock('src/common/fs/contained-path', () => ({ assertContained: jest.fn().mockResolvedValue(undefined) }));

jest.mock('node:child_process', () => ({
  exec: jest.fn(),
  spawn: jest.fn(),
}));

jest.mock('node:util', () => {
  const execMock = jest.fn();
  return { ...jest.requireActual('node:util'), promisify: () => execMock };
});

jest.mock('src/common/docker/docker-api', () => ({
  docker: { inspect: jest.fn(), findContainerIds: jest.fn(), listContainers: jest.fn(), stats: jest.fn(), logs: jest.fn(), exec: jest.fn() },
}));

import * as fs from 'fs-extra';
import { docker } from 'src/common/docker/docker-api';
import { assertContained } from 'src/common/fs/contained-path';
import { spawn } from 'node:child_process';
import { ServerManagementService } from './server-management.service';
import { AlertsService } from 'src/alerts/alerts.service';
import { MetricsService } from 'src/metrics/metrics.service';
import { UptimeInterval } from 'src/metrics/entities/uptime-interval.entity';

const mockExec = jest.requireMock('node:util').promisify();
const mockDocker = docker as unknown as Record<keyof typeof docker, jest.Mock>;

type ExecResult = { stdout: string; stderr?: string };
type SpawnResult = { stdout?: string; stderr?: string; exitCode?: number; error?: Error };

const dirent = (name: string, kind: 'dir' | 'file') => ({ name, isDirectory: () => kind === 'dir', isFile: () => kind === 'file' });

const COMPOSE_JAVA = `
services:
  mc:
    image: itzg/minecraft-server:java21
    ports:
      - "25565:25565"
    environment:
      STOP_SERVER_ANNOUNCE_DELAY: "30"
      UID: "1000"
      GID: "1000"
    deploy:
      resources:
        limits:
          cpus: "2"
          memory: 6G
    labels:
      minepanel.proxy.enabled: "true"
      minepanel.proxy.hostname: play.example.com
`;

const COMPOSE_BEDROCK = `
services:
  mc:
    image: itzg/minecraft-bedrock-server:latest
    ports:
      - "19132:19132/udp"
    stop_grace_period: 45s
    environment:
      UID: "1001"
      GID: "bad"
`;

describe('ServerManagementService lifecycle', () => {
  let service: ServerManagementService;
  let existing: string[];
  let execRoutes: Array<[RegExp, ExecResult | ((cmd: string) => ExecResult | Promise<ExecResult>)]>;
  let spawnQueue: SpawnResult[];
  let states: Record<string, string | Error>;
  let probe: SpawnResult;
  let settingsRepo: { findOne: jest.Mock; manager: { transaction: jest.Mock } };
  let discord: { sendServerNotification: jest.Mock };
  let alerts: { markExpectedStop: jest.Mock; clearState: jest.Mock };
  let store: { removeFromIndex: jest.Mock; readConfig: jest.Mock };
  let composeService: { refreshComposeFile: jest.Mock };
  let instanceSettings: { getNetwork: jest.Mock; getProxy: jest.Mock; getComposeEdge: jest.Mock; getRouterSettings: jest.Mock };
  let velocityForwarding: { apply: jest.Mock };
  let compose: string;

  // A new route is a change in Docker's state, so the cached container ids no longer hold.
  const route = (pattern: RegExp, result: ExecResult | ((cmd: string) => ExecResult | Promise<ExecResult>)) => {
    (service as unknown as { containerIdCache?: Map<string, unknown> } | undefined)?.containerIdCache?.clear();
    execRoutes.unshift([pattern, result]);
  };
  const execCalls = () => mockExec.mock.calls.map((call) => call[0] as string);
  const clearContainerIds = () => (service as unknown as { containerIdCache?: Map<string, unknown> } | undefined)?.containerIdCache?.clear();
  // What `docker inspect` reports, per container id ('*' for any other).
  const setState = (state: string | Error, id = '*') => {
    clearContainerIds();
    states[id] = state;
  };
  // Containers found by exact name when compose knows none.
  const legacyIds = (result: string[] | Error) => {
    clearContainerIds();
    if (result instanceof Error) mockDocker.findContainerIds.mockRejectedValue(result);
    else mockDocker.findContainerIds.mockResolvedValue(result);
  };
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  const build = (composeProject?: string) =>
    new ServerManagementService(
      { get: jest.fn((key: string) => ({ serversDir: '/app/servers', serversHostDir: '/srv/servers', composeProject }[key])) } as any,
      settingsRepo as any,
      discord as any,
      alerts as any,
      store as any,
      instanceSettings as any,
      composeService as any,
      velocityForwarding as any,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    existing = ['/app/servers/srv', '/app/servers/srv/docker-compose.yml'];
    execRoutes = [];
    spawnQueue = [];
    states = { '*': 'running' };
    probe = { stdout: 'version=1.21.4 online=0 max=20', exitCode: 0 };
    compose = COMPOSE_JAVA;

    (fs.pathExists as unknown as jest.Mock).mockImplementation(async (p: string) => existing.includes(p));
    (fs.readFile as unknown as jest.Mock).mockImplementation(async () => compose);
    (fs.readdir as unknown as jest.Mock).mockResolvedValue([]);
    (fs.stat as unknown as jest.Mock).mockResolvedValue({ isDirectory: () => true, mtime: new Date('2026-01-01T00:00:00Z') });
    mockExec.mockImplementation(async (cmd: string) => {
      for (const [pattern, result] of execRoutes) {
        if (pattern.test(cmd)) return typeof result === 'function' ? result(cmd) : result;
      }
      return { stdout: '', stderr: '' };
    });
    (spawn as jest.Mock).mockImplementation((_cmd: string, args: string[]) => {
      const result = spawnQueue.shift() ?? (args[2] === 'mc-monitor' ? probe : { stdout: '', exitCode: 0 });
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
      process.nextTick(() => {
        if (result.error) {
          child.emit('error', result.error);
          return;
        }
        if (result.stdout) child.stdout.emit('data', Buffer.from(result.stdout));
        if (result.stderr) child.stderr.emit('data', Buffer.from(result.stderr));
        child.emit('close', result.exitCode ?? 0);
      });
      return child;
    });

    Object.values(mockDocker).forEach((mock) => mock.mockReset());
    mockDocker.inspect.mockImplementation(async (id: string) => {
      const state = states[id] ?? states['*'];
      if (state instanceof Error) throw state;
      return { Id: id, State: { Status: state, Running: state === 'running', ExitCode: 0, StartedAt: '2026-01-01T00:00:00Z' } };
    });
    mockDocker.findContainerIds.mockResolvedValue([]);
    // Without a listing, statuses take the per-server path the older tests describe.
    mockDocker.listContainers.mockRejectedValue(new Error('no listing'));
    mockDocker.logs.mockResolvedValue({ stdout: '', stderr: '' });
    mockDocker.exec.mockImplementation(async (_id: string, cmd: string[]) => {
      const result = spawnQueue.shift() ?? (cmd[0] === 'mc-monitor' ? probe : { stdout: '', exitCode: 0 });
      if (result.error) throw result.error;
      return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', exitCode: result.exitCode ?? 0 };
    });

    route(/docker compose ps -aq mc/, { stdout: 'abc123\n' });

    settingsRepo = { findOne: jest.fn().mockResolvedValue({ discordWebhook: 'https://hook', language: 'en' }), manager: { transaction: jest.fn(async (run) => run({ delete: jest.fn(), find: async () => [], save: jest.fn() })) } };
    discord = { sendServerNotification: jest.fn().mockResolvedValue(undefined) };
    alerts = { markExpectedStop: jest.fn(), clearState: jest.fn() };
    store = { removeFromIndex: jest.fn().mockResolvedValue(undefined), readConfig: jest.fn().mockResolvedValue({ edition: 'JAVA', maxPlayers: '20', cpuLimit: '2', maxMemory: '6G' }) };
    composeService = { refreshComposeFile: jest.fn().mockResolvedValue(undefined) };
    instanceSettings = {
      getNetwork: jest.fn().mockResolvedValue({ publicIp: '1.2.3.4', lanIp: '10.0.0.2' }),
      getProxy: jest.fn().mockResolvedValue({ enabled: false, baseDomain: null }),
      getComposeEdge: jest.fn().mockResolvedValue(false),
      getRouterSettings: jest.fn().mockResolvedValue({ proxyPort: '25577' }),
    };
    velocityForwarding = { apply: jest.fn().mockResolvedValue(undefined) };
    service = build();
  });

  describe('worlds', () => {
    it('returns nothing for an invalid id', async () => {
      expect(await service.listAvailableWorlds('bad id')).toEqual([]);
    });

    it('keeps the legacy world migration out of restore publication', async () => {
      await withRestoreExclusion('/app/servers/srv', async () => {
        await expect(service.listAvailableWorlds('srv')).rejects.toThrow('busy with restore');
        expect(fs.move).not.toHaveBeenCalled();
      });
    });

    it('skips a legacy worlds folder or entry that is a link', async () => {
      existing.push('/app/servers/srv/mc-data/worlds');
      (fs.readdir as unknown as jest.Mock).mockImplementation(async (p: string, opts?: unknown) => (p === '/app/servers/srv/mc-data/worlds' ? ['planted', 'real'] : opts ? [] : []));
      (fs.lstat as unknown as jest.Mock).mockImplementation(async (p: string) => ({ isDirectory: () => true, isSymbolicLink: () => p.endsWith('planted') }));

      await service.listAvailableWorlds('srv');
      expect(fs.move).toHaveBeenCalledTimes(1);
      expect(fs.move).toHaveBeenCalledWith('/app/servers/srv/mc-data/worlds/real', '/app/servers/srv/worlds/real');

      (fs.move as unknown as jest.Mock).mockClear();
      (fs.lstat as unknown as jest.Mock).mockResolvedValue({ isDirectory: () => false, isSymbolicLink: () => true });
      await service.listAvailableWorlds('srv');
      expect(fs.move).not.toHaveBeenCalled();
      (fs.lstat as unknown as jest.Mock).mockResolvedValue({ isDirectory: () => true, isSymbolicLink: () => false });
    });

    it('migrates legacy worlds and lists local and global sources with selection state', async () => {
      existing.push('/app/servers/srv/mc-data/worlds', '/app/servers/srv/worlds/nested/deep/level.dat', '/app/servers/srv/mc-data/My World/level.dat', '/app/servers/.world/worlds/shared.zip');
      (fs.readdir as unknown as jest.Mock).mockImplementation(async (p: string, opts?: unknown) => {
        if (p === '/app/servers/srv/mc-data/worlds') return ['legacy.zip'];
        if (p === '/app/servers/srv/worlds' && !opts) return [];
        if (p === '/app/servers/srv/worlds') return [dirent('nested', 'dir'), dirent('notes.txt', 'file'), dirent('old.tar.gz', 'file')];
        if (p === '/app/servers/srv/worlds/nested') return [dirent('deep', 'dir')];
        if (p === '/app/servers/.world/worlds') return [dirent('shared.zip', 'file')];
        return [];
      });

      const worlds = await service.listAvailableWorlds('srv', 'nested/deep', ' My World ', 'local');

      expect(fs.move).toHaveBeenCalledWith('/app/servers/srv/mc-data/worlds/legacy.zip', '/app/servers/srv/worlds/legacy.zip');
      expect(worlds.map((w) => [w.displayPath, w.scope, w.type, w.selected, w.copied, w.defaultLevelName])).toEqual([
        ['nested/deep', 'local', 'directory', true, true, 'deep'],
        ['old.tar.gz', 'local', 'archive', false, false, 'old'],
        ['shared.zip', 'global', 'archive', false, false, 'shared'],
      ]);
    });
  });

  describe('stop, restart and start', () => {
    it.each(['stopServer', 'restartServer'] as const)('%s keeps a late planned-stop sample out of uptime downtime', async (method) => {
      let now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
      const tracker = new AlertsService({ find: async () => [] } as any, {} as any, {} as any, {} as any);
      alerts.markExpectedStop.mockImplementation((id, window) => tracker.markExpectedStop(id, window));
      let status = 'running';
      const uptime = { create: (row) => row, findOne: async () => null, save: jest.fn().mockResolvedValue(undefined), delete: jest.fn().mockResolvedValue(undefined) };
      const metrics = new MetricsService(
        { delete: jest.fn().mockResolvedValue(undefined) } as any,
        uptime as any,
        { getAllServersRuntimeStats: async () => ({ srv: { status, cpuUsage: 'N/A' } }) } as any,
        tracker,
        {} as any,
        { readConfig: async () => ({ enableAutoStop: false }) } as any,
      );
      compose = 'services:\n  mc:\n    stop_grace_period: 600s\n';
      route(/docker compose down/, async () => {
        now += 6 * 60_000;
        status = 'stopped';
        await (metrics as any).collectSamples();
        now += 4 * 60_000;
        return { stdout: '' };
      });

      try {
        await (metrics as any).collectSamples();
        expect(await service[method]('srv')).toBe(true);
        expect(uptime.save.mock.calls.flatMap(([rows]) => rows).map((row) => row.running)).toEqual([true]);
        now += 4 * 60_000;
        expect(tracker.isExpectedStop('srv')).toBe(true);
        now += 2 * 60_000;
        expect(tracker.isExpectedStop('srv')).toBe(false);
        await settle();
      } finally {
        clock.mockRestore();
      }
    });

    it.each([
      ['stopServer', false], ['forceStopServer', false], ['deleteServer', false],
      ['stopServer', true], ['forceStopServer', true], ['deleteServer', true],
      ['startServer', true], ['restartServer', true],
    ] as const)('%s returns without waiting for notification delivery (failure=%s)', async (method, failure) => {
      if (method === 'forceStopServer') jest.spyOn(service as any, 'requestRconStop').mockResolvedValue(true);
      let release!: () => void;
      discord.sendServerNotification.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
      if (failure) {
        route(/docker compose (down|up)/, () => Promise.reject(new Error('compose unavailable')));
        if (method === 'deleteServer') (fs.remove as unknown as jest.Mock).mockRejectedValueOnce(new Error('busy'));
      }
      let completed = false;
      const operation = service[method]('srv').then((result) => { completed = true; return result; });
      try {
        await settle();
        await settle();
      expect(discord.sendServerNotification).toHaveBeenCalled();
        expect(completed).toBe(true);
      } finally {
        release();
        await operation;
      }
    });

    it('stopServer uses the announce delay plus buffer as compose timeout', async () => {
      expect(await service.stopServer('srv')).toBe(true);
      expect(execCalls()).toContain(`docker compose down --timeout ${30 + SHUTDOWN_BUFFER_SECONDS}`);
      expect(alerts.markExpectedStop).toHaveBeenCalledWith('srv');
      await settle();
      expect(discord.sendServerNotification).toHaveBeenCalledWith('https://hook', 'stopped', 'srv', 'en', expect.objectContaining({ port: '25565', ip: '1.2.3.4', lanIp: '10.0.0.2' }));
    });

    it('stopServer honours stop_grace_period and falls back to the default', async () => {
      compose = COMPOSE_BEDROCK;
      await service.stopServer('srv');
      expect(execCalls()).toContain('docker compose down --timeout 45');

      compose = 'services:\n  mc:\n    stop_grace_period: nope\n';
      await service.stopServer('srv');
      expect(execCalls()).toContain(`docker compose down --timeout ${SHUTDOWN_BUFFER_SECONDS}`);

      (fs.readFile as unknown as jest.Mock).mockRejectedValueOnce(new Error('io'));
      await service.stopServer('srv');
      expect(execCalls().filter((c) => c === `docker compose down --timeout ${SHUTDOWN_BUFFER_SECONDS}`)).toHaveLength(2);
    });

    it('stopServer reports failures and notifies discord', async () => {
      existing = ['/app/servers/srv'];
      expect(await service.stopServer('srv')).toBe(false);

      existing.push('/app/servers/srv/docker-compose.yml');
      route(/docker compose down/, () => Promise.reject(new Error('compose failed')));
      expect(await service.stopServer('srv')).toBe(false);
      await settle();
      expect(discord.sendServerNotification).toHaveBeenLastCalledWith('https://hook', 'error', 'srv', 'en', expect.objectContaining({ reason: 'Failed to stop server' }));
    });

    it('ignores a COMPOSE_PROJECT that is really an inline .env comment', async () => {
      service = build('# optional prefix for server compose project names (final name: <prefix>_<serverid>)');
      await service.restartServer('srv');
      const upCall = mockExec.mock.calls.find((call) => call[0] === 'docker compose up -d');
      expect(upCall[1]).toEqual({ cwd: '/app/servers/srv' });
    });

    it('restartServer refreshes the compose file and uses the compose project name', async () => {
      service = build(' Panel ');
      expect(await service.restartServer('srv')).toBe(true);
      expect(composeService.refreshComposeFile).toHaveBeenCalledWith('srv', false);
      expect(velocityForwarding.apply).toHaveBeenCalledWith(expect.objectContaining({ edition: 'JAVA', maxPlayers: '20' }), false);
      const upCall = mockExec.mock.calls.find((call) => call[0] === 'docker compose up -d');
      expect(upCall[1]).toEqual({ cwd: '/app/servers/srv', env: expect.objectContaining({ COMPOSE_PROJECT_NAME: 'panel_srv' }) });

      expect(await service.restartServer('bad id')).toBe(false);
      existing = ['/app/servers/srv'];
      expect(await service.restartServer('srv')).toBe(false);
      existing.push('/app/servers/srv/docker-compose.yml');
      route(/docker compose up/, () => Promise.reject(new Error('up failed')));
      expect(await service.restartServer('srv')).toBe(false);
    });

    it('startServer fixes bedrock permissions, stops a stale container and starts', async () => {
      compose = COMPOSE_BEDROCK;
      existing.push('/app/servers/srv/mc-data');
      (fs.readdir as unknown as jest.Mock).mockResolvedValue([]);

      expect(await service.startServer('srv')).toBe(true);
      await settle();

      const chown = (spawn as jest.Mock).mock.calls.find((call) => call[1][0] === 'run');
      expect(chown[1]).toEqual(['run', '--rm', '-v', '/srv/servers/srv/mc-data:/data', 'alpine', 'chown', '-R', '1001:1000', '/data']);
      expect(execCalls()).toEqual(expect.arrayContaining([expect.stringMatching(/docker compose down/), 'docker compose up -d']));
      await settle();
      expect(discord.sendServerNotification).toHaveBeenCalledWith('https://hook', 'started', 'srv', 'en', expect.objectContaining({ port: '19132' }));
    });

    it('startServer recreating a stale container does not hide a crash during boot', async () => {
      expect(await service.startServer('srv')).toBe(true);
      expect(execCalls()).toEqual(expect.arrayContaining([expect.stringMatching(/docker compose down/), 'docker compose up -d']));
      expect(alerts.markExpectedStop).not.toHaveBeenCalled();
      await settle();
    });

    it('startServer validates inputs and reports failures', async () => {
      expect(await service.startServer('bad id')).toBe(false);
      existing = ['/app/servers/srv'];
      expect(await service.startServer('srv')).toBe(false);
      existing.push('/app/servers/srv/docker-compose.yml');
      route(/docker compose up/, () => Promise.reject(new Error('up failed')));
      expect(await service.startServer('srv')).toBe(false);
      await settle();
      expect(discord.sendServerNotification).toHaveBeenLastCalledWith('https://hook', 'error', 'srv', 'en', expect.objectContaining({ reason: 'Failed to start server' }));
    });

    it('startServer survives a failing permission fix', async () => {
      compose = COMPOSE_BEDROCK;
      existing.push('/app/servers/srv/mc-data');
      spawnQueue.push({ error: new Error('no docker') });
      expect(await service.startServer('srv')).toBe(true);
    });

    it('forceStopServer asks the server to stop over RCON before compose down', async () => {
      spawnQueue.push({ stdout: '', exitCode: 0 });
      setState('exited');

      expect(await service.forceStopServer('srv')).toBe(true);
      expect(mockDocker.exec.mock.calls[0]).toEqual(['abc123', ['rcon-cli', 'stop']]);
      expect(execCalls()).toContain('docker compose down --timeout 10');
    });

    it('forceStopServer falls back to compose when RCON is rejected or unavailable', async () => {
      spawnQueue.push({ stdout: 'nope', exitCode: 1 });
      expect(await service.forceStopServer('srv')).toBe(true);
      spawnQueue.push({ error: new Error('exec failed') });
      expect(await service.forceStopServer('srv')).toBe(true);

      compose = COMPOSE_BEDROCK;
      mockDocker.exec.mockClear();
      expect(await service.forceStopServer('srv')).toBe(true);
      expect(mockDocker.exec).not.toHaveBeenCalled();

      expect(await service.forceStopServer('bad id')).toBe(false);
      existing = ['/app/servers/srv'];
      expect(await service.forceStopServer('srv')).toBe(false);
      existing.push('/app/servers/srv/docker-compose.yml');
      route(/docker compose down/, () => Promise.reject(new Error('down failed')));
      expect(await service.forceStopServer('srv')).toBe(false);
    });
  });

  describe('readiness notification', () => {
    const notified = (type: string) => discord.sendServerNotification.mock.calls.filter((call) => call[1] === type);

    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      probe = { stdout: '', exitCode: 1 };
    });

    afterEach(() => jest.useRealTimers());

    it('posts "started" only once Minecraft answers the status probe', async () => {
      expect(await service.startServer('srv')).toBe(true);
      await settle();
      expect(notified('started')).toHaveLength(0);

      probe = { stdout: 'version=1.21.4 online=0 max=20', exitCode: 0 };
      await jest.advanceTimersByTimeAsync(5_000);
      await settle();
      expect(notified('started')).toHaveLength(1);
      expect(mockDocker.exec.mock.lastCall).toEqual(['abc123', ['mc-monitor', 'status', '--host', '127.0.0.1', '--port', '25565', '--timeout', '3s'], { timeout: 5_000 }]);
    });

    it('posts "restarted" once the restarted server answers', async () => {
      probe = { stdout: 'version=1.21.4 online=0 max=20', exitCode: 0 };
      expect(await service.restartServer('srv')).toBe(true);
      await settle();
      expect(notified('restarted')).toHaveLength(1);
    });

    it('gives up silently when the container stops while booting', async () => {
      expect(await service.startServer('srv')).toBe(true);
      await settle();

      setState('exited');
      await jest.advanceTimersByTimeAsync(5_000);
      await settle();
      probe = { stdout: 'version=1.21.4 online=0 max=20', exitCode: 0 };
      await jest.advanceTimersByTimeAsync(25 * 60_000);
      await settle();

      expect(notified('started')).toHaveLength(0);
      expect(notified('warning')).toHaveLength(0);
    });

    it('never posts a late "started" after the server was stopped', async () => {
      expect(await service.startServer('srv')).toBe(true);
      await settle();
      expect(await service.stopServer('srv')).toBe(true);

      probe = { stdout: 'version=1.21.4 online=0 max=20', exitCode: 0 };
      await jest.advanceTimersByTimeAsync(5_000);
      await settle();

      expect(notified('started')).toHaveLength(0);
      expect(notified('stopped')).toHaveLength(1);
    });

    it('warns when the server is still unreachable after the ceiling', async () => {
      expect(await service.startServer('srv')).toBe(true);
      await settle();

      await jest.advanceTimersByTimeAsync(20 * 60_000 + 5_000);
      await settle();

      expect(notified('started')).toHaveLength(0);
      expect(notified('warning')).toEqual([['https://hook', 'warning', 'srv', 'en', expect.objectContaining({ reason: 'Server started but not reachable after 20 minutes' })]]);
    });
  });

  describe('data and deletion', () => {
    it('clearServerData stops the server and recreates mc-data', async () => {
      existing.push('/app/servers/srv/mc-data');
      expect(await service.clearServerData('srv')).toBe(true);
      expect(fs.remove).toHaveBeenCalledWith('/app/servers/srv/mc-data');
      expect(fs.ensureDir).toHaveBeenCalledWith('/app/servers/srv/mc-data');

      existing = ['/app/servers/srv'];
      expect(await service.clearServerData('srv')).toBe(false);
      expect(await service.clearServerData('bad id')).toBe(false);
      (fs.remove as unknown as jest.Mock).mockRejectedValueOnce(new Error('busy'));
      existing.push('/app/servers/srv/mc-data');
      expect(await service.clearServerData('srv')).toBe(false);
    });

    it('deleteServer stops, removes files, index and volumes', async () => {
      route(/docker volume ls/, { stdout: 'srv_data\nsrv_backups\n' });
      expect(await service.deleteServer('srv')).toBe(true);
      expect(fs.remove).toHaveBeenCalledWith('/app/servers/srv');
      expect(store.removeFromIndex).toHaveBeenCalledWith('srv');
      expect(alerts.clearState).toHaveBeenCalledWith('srv');
      expect(alerts.clearState.mock.invocationCallOrder[0]).toBeGreaterThan((fs.remove as unknown as jest.Mock).mock.invocationCallOrder[0]);
      expect(alerts.clearState.mock.invocationCallOrder[0]).toBeLessThan(store.removeFromIndex.mock.invocationCallOrder[0]);
      expect(execCalls()).toEqual(expect.arrayContaining(['docker volume rm srv_data', 'docker volume rm srv_backups']));
      await settle();
      expect(discord.sendServerNotification).toHaveBeenCalledWith('https://hook', 'deleted', 'srv', 'en', expect.any(Object));
    });

    it('coordinates real metrics guards with deletion before the ID is reused', async () => {
      let rows: Array<{ running: boolean }> = [];
      const runtime = jest.spyOn(service, 'getAllServersRuntimeStats').mockResolvedValue({ srv: { status: 'running', cpuUsage: 'N/A' } } as any);
      const metrics = new MetricsService(
        { delete: async () => undefined } as any,
        { create: (row) => row, findOne: async () => null, save: async (batch) => { rows.push(...batch); }, delete: async () => undefined } as any,
        service,
        { evaluate: async () => undefined, isExpectedStop: () => false } as any,
        {} as any,
        store as any,
      );
      settingsRepo.manager.transaction.mockImplementation(async (run) => run({
        delete: async (entity) => { if (entity === UptimeInterval) rows = []; },
        find: async () => [], save: async () => undefined,
      }));
      metrics.onModuleInit();
      try {
        await (metrics as any).collectSamples();
        expect(rows).toHaveLength(1);
        let finish!: (value: any) => void;
        runtime.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
        const pending = (metrics as any).collectSamples();
        const deleting = service.deleteServer('srv');
        await settle();
        expect(settingsRepo.manager.transaction).not.toHaveBeenCalled();
        finish({ srv: { status: 'running', cpuUsage: 'N/A' } });
        await pending;
        expect(await deleting).toBe(true);
        runtime.mockResolvedValue({ srv: { status: 'stopped' } } as any);
        await (metrics as any).collectSamples();
        expect(rows).toEqual([]);
      } finally { metrics.onModuleDestroy(); }
    });

    it('deleteServer tolerates stop and volume errors and validates inputs', async () => {
      route(/docker compose down/, () => Promise.reject(new Error('down failed')));
      route(/docker volume ls/, () => Promise.reject(new Error('no docker')));
      expect(await service.deleteServer('srv')).toBe(true);

      alerts.clearState.mockClear();

      expect(await service.deleteServer('bad id')).toBe(false);
      existing = [];
      expect(await service.deleteServer('srv')).toBe(false);
      expect(alerts.clearState).not.toHaveBeenCalled();
      existing = ['/app/servers/srv'];
      (fs.remove as unknown as jest.Mock).mockRejectedValueOnce(new Error('busy'));
      expect(await service.deleteServer('srv')).toBe(false);
      expect(alerts.clearState).not.toHaveBeenCalled();
    });
  });

  describe('status and info', () => {
    it('getAllServersStatus skips hidden folders and folders without a compose file', async () => {
      (fs.readdir as unknown as jest.Mock).mockResolvedValue(['.world', 'srv', 'plain', 'file.txt']);
      (fs.stat as unknown as jest.Mock).mockImplementation(async (p: string) => ({ isDirectory: () => !p.endsWith('file.txt') }));
      expect(await service.getAllServersStatus()).toEqual({ srv: 'running' });

      (fs.readdir as unknown as jest.Mock).mockRejectedValueOnce(new Error('io'));
      expect(await service.getAllServersStatus()).toEqual({});
    });

    it('getServerStatus maps container states and errors', async () => {
      setState('paused');
      expect(await service.getServerStatus('srv')).toBe('stopped');
      setState('created');
      expect(await service.getServerStatus('srv')).toBe('starting');
      setState('weird');
      expect(await service.getServerStatus('srv')).toBe('stopped');

      route(/docker compose ps -aq mc/, { stdout: '\n' });
      legacyIds(['x1', 'x2']);
      setState('running');
      expect(await service.getServerStatus('srv')).toBe('running');

      legacyIds([]);
      expect(await service.getServerStatus('srv')).toBe('stopped');
      existing = ['/app/servers/srv'];
      expect(await service.getServerStatus('srv')).toBe('not_found');

      setState(new Error('docker down'));
      existing.push('/app/servers/srv/docker-compose.yml');
      route(/docker compose ps -aq mc/, { stdout: 'abc\n' });
      expect(await service.getServerStatus('srv')).toBe('not_found');
    });

    it('reuses the container id until compose recreates the container or it disappears', async () => {
      route(/docker compose ps -aq mc/, { stdout: 'abc123\n' });
      setState('running');
      const lookups = () => execCalls().filter((cmd) => cmd.includes('docker compose ps')).length;

      await Promise.all([service.getServerStatus('srv'), service.getServerStatus('srv')]);
      await service.getServerStatus('srv');
      expect(lookups()).toBe(1);

      await service.startServer('srv');
      await service.getServerStatus('srv');
      expect(lookups()).toBe(2);

      // Removed outside the panel: the stale id is looked up again before answering.
      execRoutes.unshift([/docker compose ps -aq mc/, { stdout: '' }]);
      states['*'] = new Error('No such container');
      expect(await service.getServerStatus('srv')).toBe('stopped');
      expect(lookups()).toBe(3);
    });

    it('reads every status in parallel and forgets containers that are gone', async () => {
      (fs.readdir as unknown as jest.Mock).mockResolvedValue(['srv', 'idle', 'gone']);
      existing.push('/app/servers/idle', '/app/servers/idle/docker-compose.yml', '/app/servers/gone', '/app/servers/gone/docker-compose.yml');
      mockExec.mockImplementation(async (cmd: string, options?: { cwd?: string }) => {
        if (cmd.startsWith('docker compose ps')) return { stdout: options?.cwd?.endsWith('idle') ? '' : `${options?.cwd?.split('/').pop()}-id\n` };
        return { stdout: '' };
      });
      setState(new Error('No such container: gone-id'), 'gone-id');

      expect(await service.getAllServersStatus()).toEqual({ srv: 'running', idle: 'stopped', gone: 'not_found' });
      expect(mockDocker.inspect.mock.calls.map(([id]) => id).slice(0, 2).sort()).toEqual(['gone-id', 'srv-id']);

      // srv stays cached; idle (no container) and gone (looked up again, still gone) are not.
      const lookups = execCalls().filter((cmd) => cmd.startsWith('docker compose ps')).length;
      await service.getAllServersStatus();
      expect(execCalls().filter((cmd) => cmd.startsWith('docker compose ps')).length - lookups).toBe(lookups - 1);
    });

    describe('from one container listing', () => {
      const container = (id: string, state: string, labels: Record<string, string> = {}, name = `/${id}`) => ({ Id: id, Names: [name], State: state, Labels: labels });
      const mc = (project: string, service = 'mc') => ({ 'com.docker.compose.project': project, 'com.docker.compose.service': service });
      const servers = (...ids: string[]) => {
        (fs.readdir as unknown as jest.Mock).mockResolvedValue(ids);
        for (const id of ids) existing.push(`/app/servers/${id}`, `/app/servers/${id}/docker-compose.yml`);
      };

      it('answers every server without compose or inspect calls', async () => {
        servers('srv', 'Idle', 'old', 'boot');
        mockDocker.listContainers.mockResolvedValue([
          container('backup-id', 'running', mc('srv', 'backup'), '/srv-backup'),
          container('srv-id', 'running', mc('srv'), '/srv-mc-1'),
          container('old-id', 'exited', {}, '/old'),
          container('boot-id', 'restarting', mc('boot')),
          container('other', 'running', mc('idle', 'db'), '/Idle-db'),
        ]);

        expect(await service.getAllServersStatus()).toEqual({ srv: 'running', Idle: 'stopped', old: 'stopped', boot: 'starting' });
        expect(mockDocker.listContainers).toHaveBeenCalledTimes(1);
        expect(mockDocker.inspect).not.toHaveBeenCalled();
        expect(execCalls().filter((cmd) => cmd.includes('docker compose ps'))).toEqual([]);
        // The found ids are cached for single-server calls.
        await service.getServerStatus('srv');
        expect(mockDocker.inspect).toHaveBeenCalledWith('srv-id');
        expect(execCalls().filter((cmd) => cmd.includes('docker compose ps'))).toEqual([]);
      });

      it('matches the COMPOSE_PROJECT prefix and skips folders without a compose file', async () => {
        service = build('Panel');
        servers('srv');
        (fs.readdir as unknown as jest.Mock).mockResolvedValue(['srv', 'half']);
        existing.push('/app/servers/half');
        mockDocker.listContainers.mockResolvedValue([container('a', 'running', mc('panel_srv'))]);
        expect(await service.getAllServersStatus()).toEqual({ srv: 'running' });

        mockDocker.listContainers.mockResolvedValue([container('b', 'running', mc('srv'))]);
        expect(await service.getAllServersStatus()).toEqual({ srv: 'stopped' });
      });

      it('prefers the service container over `compose run` ones and follows a renamed project', async () => {
        servers('srv', 'named');
        const oneoff = { ...mc('srv'), 'com.docker.compose.oneoff': 'True' };
        const renamed = { ...mc('custom'), 'com.docker.compose.project.working_dir': '/app/servers/named' };
        mockDocker.listContainers.mockResolvedValue([
          container('run-id', 'exited', oneoff, '/srv-mc-run-1'),
          container('srv-id', 'running', { ...mc('srv'), 'com.docker.compose.oneoff': 'False' }, '/srv-mc-1'),
          container('run-2', 'exited', oneoff, '/srv-mc-run-2'),
          container('named-id', 'running', renamed, '/custom-mc-1'),
        ]);
        expect(await service.getAllServersStatus()).toEqual({ srv: 'running', named: 'running' });

        mockDocker.listContainers.mockResolvedValue([container('run-id', 'exited', oneoff, '/srv-mc-run-1')]);
        expect(await service.getAllServersStatus()).toEqual({ srv: 'stopped', named: 'stopped' });
      });

      it('does not hand a read that began before a lifecycle change to later callers', async () => {
        servers('srv');
        let release!: (value: unknown) => void;
        mockDocker.listContainers.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
        mockDocker.listContainers.mockResolvedValue([container('srv-id', 'running', mc('srv'))]);
        const before = service.getAllServersStatus();
        await settle();
        await service.stopServer('srv');
        const after = service.getAllServersStatus();
        release([container('srv-id', 'exited', mc('srv'))]);
        expect(await before).toEqual({ srv: 'stopped' });
        expect(await after).toEqual({ srv: 'running' });
        expect(mockDocker.listContainers).toHaveBeenCalledTimes(2);
        // The older read settling does not clear the newer one.
        expect(await service.getAllServersStatus()).toEqual({ srv: 'running' });
      });

      it('does not cache a container id from a listing that began before a lifecycle change', async () => {
        servers('srv');
        route(/docker compose ps -aq mc/, { stdout: 'new-id\n' });
        let release!: (value: unknown) => void;
        mockDocker.listContainers.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
        const stale = service.getAllServersStatus();
        await settle();
        await service.restartServer('srv');
        release([container('old-id', 'running', mc('srv'))]);
        await stale;
        mockDocker.inspect.mockClear();
        await service.getServerStatus('srv');
        expect(mockDocker.inspect.mock.calls).toEqual([['new-id']]);
      });

      it('shares one read between simultaneous calls, and reads again afterwards', async () => {
        servers('srv');
        mockDocker.listContainers.mockResolvedValue([container('srv-id', 'running', mc('srv'))]);
        const answers = await Promise.all([service.getAllServersStatus(), service.getAllServersStatus(), service.getAllServersStatus()]);
        expect(answers).toEqual([{ srv: 'running' }, { srv: 'running' }, { srv: 'running' }]);
        expect(mockDocker.listContainers).toHaveBeenCalledTimes(1);

        await service.getAllServersStatus();
        expect(mockDocker.listContainers).toHaveBeenCalledTimes(2);
      });

      it('falls back to the per-server lookup when the listing fails', async () => {
        servers('srv');
        route(/docker compose ps -aq mc/, { stdout: 'abc\n' });
        setState('running');
        expect(await service.getAllServersStatus()).toEqual({ srv: 'running' });
        expect(execCalls().some((cmd) => cmd.includes('docker compose ps'))).toBe(true);
      });
    });

    it('maps container events to servers by compose project, prefix or legacy name', async () => {
      (fs.readdir as unknown as jest.Mock).mockResolvedValue(['.world', 'Srv', 'plain']);
      existing.push('/app/servers/Srv/docker-compose.yml');
      const mc = (project: string) => ({ 'com.docker.compose.project': project, 'com.docker.compose.service': 'mc' });

      expect(await service.findServerForContainer(mc('srv'))).toBe('Srv');
      expect(await service.findServerForContainer({ ...mc('srv'), 'com.docker.compose.service': 'backup' })).toBeNull();
      expect(await service.findServerForContainer(mc('plain'))).toBeNull();
      expect(await service.findServerForContainer({ name: 'Srv' })).toBe('Srv');
      expect(await service.findServerForContainer({ name: 'srv' })).toBeNull();
      expect(await service.findServerForContainer({})).toBeNull();

      service = build('Panel');
      expect(await service.findServerForContainer(mc('panel_srv'))).toBe('Srv');
      expect(await service.findServerForContainer(mc('srv'))).toBeNull();

      (fs.readdir as unknown as jest.Mock).mockRejectedValueOnce(new Error('io'));
      expect(await service.findServerForContainer(mc('panel_srv'))).toBeNull();
    });

    it('forgets a cached container id on request', async () => {
      const lookups = () => execCalls().filter((cmd) => cmd.includes('docker compose ps')).length;
      await service.getServerStatus('srv');
      service.forgetContainer('srv');
      await service.getServerStatus('srv');
      expect(lookups()).toBe(2);
    });

    it('does not keep an empty container lookup', async () => {
      route(/docker compose ps -aq mc/, { stdout: '' });
      legacyIds([]);
      await service.getServerStatus('srv');
      await service.getServerStatus('srv');
      expect(execCalls().filter((cmd) => cmd.includes('docker compose ps'))).toHaveLength(2);
    });

    it('getServerInfo measures the world folder', async () => {
      existing.push('/app/servers/srv/mc-data', '/app/servers/srv/mc-data/world');
      route(/du -sb/, { stdout: '2048\n' });
      const info = await service.getServerInfo('srv');
      expect(info).toMatchObject({ exists: true, status: 'running', dockerComposeExists: true, mcDataExists: true, worldSize: 2048, worldSizeFormatted: '2 KB' });
      expect(info.lastUpdated).toEqual(new Date('2026-01-01T00:00:00Z'));

      existing = [];
      expect(await service.getServerInfo('srv')).toEqual({ exists: false, status: 'not_found' });
      expect(await service.getServerInfo('bad id')).toMatchObject({ exists: false, error: 'Invalid server ID' });

      existing = ['/app/servers/srv', '/app/servers/srv/docker-compose.yml', '/app/servers/srv/mc-data', '/app/servers/srv/mc-data/world'];
      route(/du -sb/, () => Promise.reject(new Error('du failed')));
      expect(await service.getServerInfo('srv')).toMatchObject({ exists: false, error: 'du failed' });
    });

    it('getServerResources reads the container stats', async () => {
      mockDocker.stats.mockResolvedValue({ cpuUsage: '12.50%', memoryUsage: '1GiB', memoryLimit: '4GiB' });
      expect(await service.getServerResources('srv')).toEqual({ cpuUsage: '12.50%', memoryUsage: '1GiB', memoryLimit: '4GiB' });
      expect(mockDocker.stats).toHaveBeenCalledWith('abc123');
      expect(await service.getServerResources('bad id')).toEqual({ cpuUsage: 'N/A', memoryUsage: 'N/A', memoryLimit: 'N/A' });
    });

    it('collects resources and runtime stats for every server in one pass', async () => {
      (fs.readdir as unknown as jest.Mock).mockResolvedValue(['srv', 'idle']);
      existing.push('/app/servers/idle', '/app/servers/idle/docker-compose.yml');
      mockExec.mockImplementation(async (cmd: string, options?: { cwd?: string }) => ({ stdout: cmd.startsWith('docker compose ps') ? `${options?.cwd?.split('/').pop()}-id\n` : '' }));
      setState('exited', 'idle-id');
      mockDocker.stats.mockResolvedValue({ cpuUsage: '5.00%', memoryUsage: '512MiB', memoryLimit: '2GiB' });
      spawnQueue.push({ stdout: '', exitCode: 1 }, { stdout: '', exitCode: 1 });

      const resources = await service.getAllServersResources();
      expect(resources.srv).toEqual({ status: 'running', cpuUsage: '5.00%', memoryUsage: '512MiB', memoryLimit: '2GiB', cpuLimit: '2', memoryConfigLimit: '7680M' });
      expect(resources.idle).toMatchObject({ status: 'stopped', cpuUsage: 'N/A' });
      // Only running containers are sampled.
      expect(mockDocker.stats.mock.calls).toEqual([['srv-id']]);

      const stats = await service.getAllServersRuntimeStats();
      expect(stats.srv).toMatchObject({ status: 'running', playersOnline: null, gameReachable: false });
      expect(stats.srv.uptimeSeconds).toBeGreaterThan(0);

      mockDocker.stats.mockRejectedValue(new Error('cgroup gone'));
      expect((await service.getAllServersResources()).srv).toMatchObject({ status: 'running', cpuUsage: 'N/A' });
    });

    it('collectServersResources falls back gracefully', async () => {
      (fs.readdir as unknown as jest.Mock).mockResolvedValue(['srv']);
      setState('exited');
      store.readConfig.mockRejectedValue(new Error('no config'));
      const resources = await service.getAllServersResources();
      expect(resources.srv).toEqual({ status: 'stopped', cpuUsage: 'N/A', memoryUsage: 'N/A', memoryLimit: 'N/A', cpuLimit: '1', memoryConfigLimit: '4G' });

      const stats = await service.getAllServersRuntimeStats();
      expect(stats.srv.gameReachable).toBe(false);

      (fs.readdir as unknown as jest.Mock).mockRejectedValueOnce(new Error('io'));
      expect(await service.getAllServersResources()).toEqual({});
    });

    it('getServerRuntimeStats reads limits and probe config errors', async () => {
      spawnQueue.push({ stdout: '', exitCode: 1 }, { stdout: '', exitCode: 1 });
      mockDocker.stats.mockResolvedValue({ cpuUsage: '1.00%', memoryUsage: '1GiB', memoryLimit: '4GiB' });
      expect(await service.getServerRuntimeStats('srv')).toMatchObject({ status: 'running', cpuLimit: '2', memoryConfigLimit: '7680M', playersMax: 20 });

      // Limits and the probe config both come from server.json; unreadable means defaults.
      store.readConfig.mockRejectedValue(new Error('no config'));
      const stats = await service.getServerRuntimeStats('srv');
      expect(stats).toMatchObject({ status: 'running', cpuLimit: '1', memoryConfigLimit: '4G', playersMax: null, gameReachable: false });

      store.readConfig.mockResolvedValue({ edition: 'BEDROCK', cpuLimit: '3' });
      expect(await service.getServerRuntimeStats('srv')).toMatchObject({ cpuLimit: '1', memoryConfigLimit: '4G' });

      route(/docker compose ps -aq mc/, () => Promise.reject(new Error('boom')));
      legacyIds(new Error('boom'));
      expect((await service.getServerRuntimeStats('srv')).status).toBe('not_found');
    });
  });

  describe('logs', () => {
    it('getServerLogs analyzes docker output', async () => {
      mockDocker.logs.mockResolvedValueOnce({ stdout: '[INFO] started\n[WARN] slow tick\n', stderr: '[ERROR] Exception: boom\n' });
      const result = await service.getServerLogs('srv', 50);
      expect(mockDocker.logs).toHaveBeenCalledWith('abc123', { tail: 50 });
      expect(result).toMatchObject({ hasErrors: true, status: 'running', metadata: { totalLines: 3, errorCount: 1, warningCount: 1 } });

      existing = [];
      expect((await service.getServerLogs('srv')).logs).toBe('Server not found');
      existing = ['/app/servers/srv', '/app/servers/srv/docker-compose.yml'];
      route(/docker compose ps -aq mc/, { stdout: '' });
      legacyIds([]);
      expect((await service.getServerLogs('srv')).logs).toBe('Container not found');

      route(/docker compose ps -aq mc/, { stdout: 'abc123\n' });
      mockDocker.logs.mockRejectedValueOnce(new Error('docker gone'));
      expect((await service.getServerLogs('srv')).logs).toContain('docker gone');
    });

    it('getServerLogsStream tracks the last timestamp', async () => {
      mockDocker.logs.mockResolvedValueOnce({ stdout: '2026-01-01T10:00:00.000000000Z [INFO] a\n2026-01-01T10:00:01.500000000Z [INFO] b\n', stderr: '' });
      const stream = await service.getServerLogsStream('srv', 10);
      expect(stream.lastTimestamp).toBe('2026-01-01T10:00:01.501Z');
      expect(mockDocker.logs).toHaveBeenLastCalledWith('abc123', { tail: 10 });

      mockDocker.logs.mockResolvedValueOnce({ stdout: 'no timestamp here\n', stderr: 'err\n' });
      const since = await service.getServerLogsStream('srv', 10, '5m');
      expect(since.lastTimestamp).toBeUndefined();
      expect(since.logs).toBe('no timestamp here\nerr\n');
      expect(mockDocker.logs).toHaveBeenLastCalledWith('abc123', { since: '5m' });

      existing = [];
      expect((await service.getServerLogsStream('srv')).logs).toBe('Server not found');
      existing = ['/app/servers/srv', '/app/servers/srv/docker-compose.yml'];
      route(/docker compose ps -aq mc/, { stdout: '' });
      legacyIds([]);
      expect((await service.getServerLogsStream('srv')).logs).toBe('Container not found');
      legacyIds(new Error('gone'));
      jest.spyOn(console, 'error').mockImplementation(() => {});
      expect((await service.getServerLogsStream('srv')).hasErrors).toBe(true);
    });

    it('getServerLogsSince reports whether anything new arrived', async () => {
      expect((await service.getServerLogsSince('srv', '2026-01-01T00:00:00Z')).hasNewContent).toBe(false);
      expect(mockDocker.logs).toHaveBeenLastCalledWith('abc123', { since: '2026-01-01T00:00:00Z' });
      mockDocker.logs.mockResolvedValueOnce({ stdout: '[ERROR] x\n', stderr: '' });
      expect(await service.getServerLogsSince('srv', '1m')).toMatchObject({ hasNewContent: true, hasErrors: true });

      expect((await service.getServerLogsSince('bad id', '1m')).logs).toBe('Invalid server ID');
      existing = [];
      expect((await service.getServerLogsSince('srv', '1m')).logs).toBe('Server not found');
      existing = ['/app/servers/srv', '/app/servers/srv/docker-compose.yml'];
      route(/docker compose ps -aq mc/, { stdout: '' });
      legacyIds([]);
      expect((await service.getServerLogsSince('srv', '1m')).logs).toBe('Container not found');
      legacyIds(new Error('gone'));
      expect((await service.getServerLogsSince('srv', '1m')).hasErrors).toBe(true);
    });
  });

  describe('backups and players', () => {
    it('lists only restic snapshots for this server and hides repository errors', async () => {
      const id = 'a'.repeat(64);
      const snapshot = { id, time: 't', paths: ['/data'], hostname: 'srv' };
      mockExec.mockResolvedValueOnce({ stdout: JSON.stringify([snapshot, { ...snapshot, hostname: 'other' }, { ...snapshot, id: 'short' }]) });
      expect(await service.getBackupSnapshots('srv')).toEqual({ success: true, snapshots: [{ ...snapshot, shortId: id.slice(0, 8), tags: [] }] });
      expect(mockExec).toHaveBeenCalledWith('docker', expect.arrayContaining(['snapshots', '--host', 'srv']), expect.anything());
      mockExec.mockRejectedValueOnce(new Error('repo locked'));
      expect((await service.getBackupSnapshots('srv')).error).toMatch(/Could not list/);
      expect((await service.getBackupSnapshots('bad id')).error).toBe('Invalid server ID');
    });

    it('excludes other restores and lifecycle operations until a failed restore settles', async () => {
      let rejectRestore: (error: Error) => void;
      const restore = jest.spyOn(ResticBackup.prototype, 'restore')
        .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRestore = reject; }))
        .mockResolvedValue({ previousData: 'mc-data.before-test' });
      try {
        const first = service.restoreBackup('srv', 'snapshot');
        await expect(service.restoreBackup('srv', 'snapshot')).rejects.toThrow(/operation is in progress/);
        for (const operation of ['startServer', 'stopServer', 'restartServer', 'forceStopServer', 'clearServerData', 'deleteServer'] as const) {
          expect(await service[operation]('srv')).toBe(false);
        }
        expect(await service.restoreBackup('other', 'snapshot')).toEqual({ previousData: 'mc-data.before-test' });
        rejectRestore(new Error('failed'));
        await expect(first).rejects.toThrow('failed');
        expect(await service.restoreBackup('srv', 'snapshot')).toEqual({ previousData: 'mc-data.before-test' });
      } finally {
        restore.mockRestore();
      }
    });

    it('rejects a restore while an earlier stop is pending', async () => {
      let finish: () => void;
      route(/docker compose down/, () => new Promise((resolve) => { finish = () => resolve({ stdout: '' }); }));
      const stopping = service.stopServer('srv');
      await expect(service.restoreBackup('srv', 'snapshot')).rejects.toThrow(/operation is in progress/);
      await settle();
      finish();
      await stopping;
    });

    it('executeCommand on Bedrock only reports delivery', async () => {
      compose = COMPOSE_BEDROCK;
      route(/Commands not supported/, { stdout: '', stderr: '' });
      expect(await service.executeCommand('srv', 'list', '19132')).toEqual({ success: true, output: 'Command sent (output visible in server logs)' });
      route(/Commands not supported/, { stdout: '', stderr: 'permission denied' });
      expect(await service.executeCommand('srv', 'list', '19132')).toEqual({ success: false, output: 'Execution failed: permission denied' });

      expect(await service.executeCommand('bad id', 'list', '1')).toEqual({ success: false, output: 'Invalid server ID' });
      existing = [];
      expect(await service.executeCommand('srv', 'list', '1')).toEqual({ success: false, output: 'Server not found' });
    });

    it('getOnlinePlayers parses the Java list output', async () => {
      spawnQueue.push({ stdout: 'There are 2 of a max of 20 players online: alice, bob', exitCode: 0 });
      expect(await service.getOnlinePlayers('srv', '25575', 'pw')).toEqual({ online: 2, max: 20, players: ['alice', 'bob'], supportsRcon: true });
      expect(mockDocker.exec.mock.lastCall).toEqual(['abc123', ['rcon-cli', '--port', '25575', '--password', 'pw', 'list']]);

      spawnQueue.push({ stdout: 'There are 0 of a max of 20 players online:', exitCode: 0 });
      expect((await service.getOnlinePlayers('srv', '25575')).players).toEqual([]);

      spawnQueue.push({ stdout: 'something else', exitCode: 0 });
      expect((await service.getOnlinePlayers('srv', '25575')).online).toBe(0);

      spawnQueue.push({ stdout: '', exitCode: 1 });
      expect((await service.getOnlinePlayers('srv', '25575')).online).toBe(0);
    });

    it('getOnlinePlayers reads the Bedrock list from the logs', async () => {
      compose = COMPOSE_BEDROCK;
      mockDocker.logs.mockResolvedValueOnce({ stdout: 'There are 1/10 players online: steve\n', stderr: '' });
      expect(await service.getOnlinePlayers('srv', '19132')).toEqual({ online: 1, max: 10, players: ['steve'], supportsRcon: false });

      mockDocker.logs.mockResolvedValueOnce({ stdout: 'nothing\n', stderr: '' });
      expect((await service.getOnlinePlayers('srv', '19132')).online).toBe(0);

      route(/docker compose ps -aq mc/, { stdout: '' });
      legacyIds([]);
      expect((await service.getOnlinePlayers('srv', '19132')).supportsRcon).toBe(false);

      legacyIds(new Error('gone'));
      expect((await service.getOnlinePlayers('srv', '19132')).online).toBe(0);
    });

    it('reads ops and banned players from mc-data', async () => {
      existing.push('/app/servers/srv/mc-data/ops.json', '/app/servers/srv/mc-data/banned-players.json');
      (fs.readFile as unknown as jest.Mock).mockImplementation(async (p: string) => (p.endsWith('ops.json') ? '[{"name":"op"}]' : '{bad'));
      expect(await service.getOps('srv')).toEqual([{ name: 'op' }]);
      expect(await service.getBannedPlayers('srv')).toEqual([]);
      expect(await service.getOps('other')).toEqual([]);
    });

    it('does not read player lists through links that leave mc-data', async () => {
      existing.push('/app/servers/srv/mc-data/ops.json');
      (fs.readFile as unknown as jest.Mock).mockResolvedValue('[{"name":"secret"}]');
      (assertContained as jest.Mock).mockRejectedValueOnce(new Error('Invalid path'));

      expect(await service.getOps('srv')).toEqual([]);
    });
  });

  describe('discord enrichment', () => {
    it('uses the proxy hostname for Java servers when the proxy is on', async () => {
      instanceSettings.getProxy.mockResolvedValue({ enabled: true, baseDomain: 'mc.example.com' });
      await service.stopServer('srv');
      await settle();
      expect(discord.sendServerNotification).toHaveBeenCalledWith('https://hook', 'stopped', 'srv', 'en', { ip: 'play.example.com', port: undefined, lanIp: undefined });

      // A server that opted out of the proxy gets no hostname, and the IPs only apply when the proxy is off.
      compose = 'services:\n  mc:\n    image: itzg/minecraft-server\n    labels:\n      minepanel.proxy.enabled: "false"\n';
      await service.stopServer('srv');
      await settle();
      expect(discord.sendServerNotification).toHaveBeenLastCalledWith('https://hook', 'stopped', 'srv', 'en', { port: undefined });

      compose = 'services:\n  mc:\n    image: itzg/minecraft-server\n';
      await service.stopServer('srv');
      await settle();
      expect(discord.sendServerNotification).toHaveBeenLastCalledWith('https://hook', 'stopped', 'srv', 'en', expect.objectContaining({ ip: 'srv.mc.example.com' }));
    });

    it('adds the version and the modpack from server.json', async () => {
      const cases: Array<[Record<string, string>, string | undefined]> = [
        [{ serverType: 'AUTO_CURSEFORGE', cfMethod: 'url', cfUrl: 'https://www.curseforge.com/minecraft/modpacks/atm9/download/123' }, 'atm9'],
        [{ serverType: 'AUTO_CURSEFORGE', cfMethod: 'slug', cfSlug: 'atm9' }, 'atm9'],
        [{ serverType: 'AUTO_CURSEFORGE', cfMethod: 'file', cfModpackZip: '/modpacks/pack.zip' }, 'pack.zip'],
        [{ serverType: 'AUTO_CURSEFORGE', cfMethod: 'slug' }, undefined],
        [{ serverType: 'CURSEFORGE', cfServerMod: '/modpacks/server.zip' }, 'server.zip'],
        [{ serverType: 'MODRINTH', modrinthModpack: 'https://modrinth.com/modpack/cobblemon' }, 'cobblemon'],
        [{ serverType: 'FTBA', ftbModpackId: '119' }, 'FTB #119'],
        [{ serverType: 'FTBA' }, undefined],
        [{ serverType: 'GTNH', gtnhPackVersion: '2.7.2' }, 'GT New Horizons 2.7.2'],
        [{ serverType: 'PAPER' }, undefined],
      ];

      for (const [config, modpack] of cases) {
        store.readConfig.mockResolvedValue({ edition: 'JAVA', minecraftVersion: '1.20.1', ...config });
        await service.stopServer('srv');
        await settle();
        const details = discord.sendServerNotification.mock.lastCall[4];
        expect(details.version).toBe('1.20.1');
        expect(details.modpack).toBe(modpack);
      }

      // Deleted servers have no server.json left to read.
      store.readConfig.mockRejectedValue(new Error('gone'));
      await service.stopServer('srv');
      await settle();
      expect(discord.sendServerNotification.mock.lastCall[4]).not.toHaveProperty('version');
    });

    it('points a Velocity member at the proxy port, since it publishes none of its own', async () => {
      instanceSettings.getComposeEdge.mockResolvedValue('velocity');
      store.readConfig.mockResolvedValue({ edition: 'JAVA', serverType: 'PAPER', velocityEnabled: true });
      compose = 'services:\n  mc:\n    image: itzg/minecraft-server\n';

      await service.stopServer('srv');

      await settle();
      expect(discord.sendServerNotification).toHaveBeenLastCalledWith('https://hook', 'stopped', 'srv', 'en', expect.objectContaining({ ip: '1.2.3.4', port: '25577' }));
    });

    it('dispatches other channels without a webhook and survives settings errors', async () => {
      settingsRepo.findOne.mockResolvedValue(null);
      await service.stopServer('srv');
      await settle();
      expect(discord.sendServerNotification).toHaveBeenLastCalledWith('', 'stopped', 'srv', 'es', expect.any(Object));

      settingsRepo.findOne.mockRejectedValue(new Error('db'));
      await service.stopServer('srv');
      await settle();
      expect(discord.sendServerNotification).toHaveBeenLastCalledWith('', 'stopped', 'srv', 'es', expect.any(Object));

      settingsRepo.findOne.mockResolvedValue({ discordWebhook: 'https://hook' });
      discord.sendServerNotification.mockRejectedValueOnce(new Error('discord down'));
      expect(await service.stopServer('srv')).toBe(true);
    });

    it('falls back when the compose file cannot be parsed', async () => {
      (fs.readFile as unknown as jest.Mock).mockRejectedValue(new Error('io'));
      await service.stopServer('srv');
      await settle();
      expect(discord.sendServerNotification).toHaveBeenCalledWith('https://hook', 'stopped', 'srv', 'en', { port: undefined, ip: '1.2.3.4', lanIp: '10.0.0.2' });
    });
  });
});
