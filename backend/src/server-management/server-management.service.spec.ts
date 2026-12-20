import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Settings } from '../users/entities/settings.entity';
import { Users } from '../users/entities/users.entity';
import { UptimeInterval } from '../metrics/entities/uptime-interval.entity';
import { MetricSample } from '../metrics/entities/metric-sample.entity';
import { LogPreset } from '../log-presets/entities/log-preset.entity';
import { ScheduledTask } from '../scheduled-tasks/entities/scheduled-task.entity';
import { NotificationsService } from '../notifications/notifications.service';

// Mock fs-extra with factory function
jest.mock('fs-extra', () => ({
  pathExists: jest.fn(),
  readdir: jest.fn(),
  stat: jest.fn(),
  readFile: jest.fn(),
  remove: jest.fn(),
  ensureDir: jest.fn(),
  ensureDirSync: jest.fn(),
}));

jest.mock('src/common/fs/contained-path', () => ({ assertContained: jest.fn().mockResolvedValue(undefined) }));

// Mock child_process
jest.mock('node:child_process', () => ({
  exec: jest.fn(),
  spawn: jest.fn(),
}));

// Mock util.promisify to return our mock function
jest.mock('node:util', () => {
  const execMock = jest.fn();
  return {
    ...jest.requireActual('node:util'),
    promisify: () => execMock,
  };
});

// Import after mocks
import { ServerManagementService } from './server-management.service';
import { AlertsService } from '../alerts/alerts.service';
import { PlayerSession, PlayerTracking } from '../player-activity/entities/player-session.entity';
import { ServerStoreService } from '../docker-compose/server-store.service';
import { DockerComposeService } from '../docker-compose/docker-compose.service';
import { InstanceSettingsService } from '../settings/instance-settings.service';
import { VelocityForwardingService } from '../proxy/velocity-forwarding.service';
import * as fs from 'fs-extra';

// Get the mocked promisify result
const mockExec = jest.requireMock('node:util').promisify();

describe('ServerManagementService', () => {
  let service: ServerManagementService;
  let mockDockerComposeService: { getServerConfig: jest.Mock; updateServerConfig: jest.Mock; refreshComposeFile: jest.Mock };
  let mockSettingsRepo: { findOne: jest.Mock; manager?: unknown };
  let mockInstanceSettings: { getNetwork: jest.Mock; getProxy: jest.Mock };
  let mockStore: { removeFromIndex: jest.Mock; updateConfig: jest.Mock; readConfig: jest.Mock };

  const SERVERS_DIR = '/app/servers';

  beforeEach(async () => {
    jest.clearAllMocks();

    const mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'serversDir') return SERVERS_DIR;
        if (key === 'serversHostDir') return '/app/servers';
        return null;
      }),
    };

    mockSettingsRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      manager: { transaction: jest.fn(async (run) => run({ delete: jest.fn(), find: async () => [], save: jest.fn() })) },
    };

    const mockDiscordService = {
      sendServerNotification: jest.fn(),
      sendOperationalAlert: jest.fn().mockResolvedValue(undefined),
    };

    const mockAlertsService = {
      markExpectedStop: jest.fn(),
      clearState: jest.fn(),
    };

    mockDockerComposeService = {
      getServerConfig: jest.fn().mockResolvedValue(null),
      updateServerConfig: jest.fn().mockResolvedValue(null),
      refreshComposeFile: jest.fn().mockResolvedValue(true),
    };

    mockStore = {
      removeFromIndex: jest.fn().mockResolvedValue(undefined),
      readConfig: jest.fn().mockResolvedValue({ edition: 'JAVA', maxPlayers: '20' }),
      // Mirrors the real store: hand the mutator a config, return what it produced.
      updateConfig: jest.fn(async (_serverId: string, mutate: (config: any) => void) => {
        const config = { id: 'myserver' } as any;
        mutate(config);
        return config;
      }),
    };

    mockInstanceSettings = {
      getNetwork: jest.fn().mockResolvedValue({ publicIp: null, lanIp: null }),
      getProxy: jest.fn().mockResolvedValue({ enabled: false, baseDomain: null }),
      getComposeEdge: jest.fn().mockResolvedValue(false),
    } as any;

    (fs.ensureDirSync as jest.Mock).mockImplementation(() => {});
    (fs.pathExists as jest.Mock).mockResolvedValue(true);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ServerManagementService,
        { provide: ConfigService, useValue: mockConfigService },
        { provide: getRepositoryToken(Settings), useValue: mockSettingsRepo },
        { provide: NotificationsService, useValue: mockDiscordService },
        { provide: AlertsService, useValue: mockAlertsService },
        { provide: ServerStoreService, useValue: mockStore },
        { provide: DockerComposeService, useValue: mockDockerComposeService },
        { provide: InstanceSettingsService, useValue: mockInstanceSettings },
        { provide: VelocityForwardingService, useValue: { apply: jest.fn() } },
      ],
    }).compile();

    service = module.get<ServerManagementService>(ServerManagementService);
  });

  describe('server ID validation', () => {
    it('should reject invalid server IDs', async () => {
      const invalidIds = ['server with space', '../hack', 'server;rm -rf', 'server$var', ''];

      for (const id of invalidIds) {
        const status = await service.getServerStatus(id);
        expect(status).toBe('not_found');
      }
    });
  });

  describe('getServerStatus', () => {
    it('should return "not_found" when server directory does not exist', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(false);

      const status = await service.getServerStatus('nonexistent');

      expect(status).toBe('not_found');
    });

    it('should return "running" when container is running', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      mockExec
        .mockResolvedValueOnce({ stdout: 'container123\n' })
        .mockResolvedValueOnce({ stdout: 'running\n' });

      const status = await service.getServerStatus('myserver');

      expect(status).toBe('running');
    });

    it('should return "stopped" when container is exited', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      mockExec
        .mockResolvedValueOnce({ stdout: 'container123\n' })
        .mockResolvedValueOnce({ stdout: 'exited\n' });

      const status = await service.getServerStatus('myserver');

      expect(status).toBe('stopped');
    });

    it('should return "starting" when container is restarting', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      mockExec
        .mockResolvedValueOnce({ stdout: 'container123\n' })
        .mockResolvedValueOnce({ stdout: 'restarting\n' });

      const status = await service.getServerStatus('myserver');

      expect(status).toBe('starting');
    });
  });

  describe('getCrashInfo', () => {
    it('should return the exit code and the log tail', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      mockExec
        .mockResolvedValueOnce({ stdout: 'container123\n' })
        .mockResolvedValueOnce({ stdout: '1\n' })
        .mockResolvedValueOnce({ stdout: 'Exception in server tick loop\n' });

      const info = await service.getCrashInfo('myserver');

      expect(info).toEqual({ exitCode: 1, logTail: 'Exception in server tick loop\n' });
      expect(mockExec).toHaveBeenCalledWith(expect.stringContaining('{{.State.ExitCode}}'), expect.objectContaining({ timeout: expect.any(Number) }));
    });

    it('should return null when there is no container', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      mockExec.mockResolvedValue({ stdout: '' });

      expect(await service.getCrashInfo('myserver')).toBeNull();
    });

    it('should return null when docker fails', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      mockExec.mockResolvedValueOnce({ stdout: 'container123\n' }).mockRejectedValueOnce(new Error('daemon down'));

      expect(await service.getCrashInfo('myserver')).toBeNull();
    });
  });

  describe('findContainerId', () => {
    it('should resolve container via docker compose first', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      mockExec.mockResolvedValueOnce({ stdout: 'compose123\n', stderr: '' });

      const containerId = await (service as any).findContainerId('myserver');

      expect(containerId).toBe('compose123');
      expect(mockExec).toHaveBeenCalledWith(
        expect.stringContaining('docker compose ps -aq mc'),
        expect.objectContaining({ cwd: '/app/servers/myserver' }),
      );
    });

    it('should fallback to legacy exact name lookup when compose lookup fails', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      mockExec
        .mockRejectedValueOnce(new Error('compose unavailable'))
        .mockResolvedValueOnce({ stdout: 'legacy123\n', stderr: '' });

      const containerId = await (service as any).findContainerId('myserver');

      expect(containerId).toBe('legacy123');
      expect(mockExec).toHaveBeenCalledWith(expect.stringContaining('name=^/myserver$'), expect.objectContaining({ timeout: expect.any(Number) }));
    });
  });

  describe('getServerInfo', () => {
    it('should return not found for invalid server ID', async () => {
      const info = await service.getServerInfo('invalid;id');

      expect(info.exists).toBe(false);
      expect(info.status).toBe('not_found');
      expect(info.error).toBe('Invalid server ID');
    });
  });

  describe('updateModWatch', () => {
    it('writes notes and the target version without regenerating the compose file', async () => {
      const config = await service.updateModWatch('myserver', { targetVersion: ' 1.21.4 ', notes: { sodium: 'waiting on Iris' } });

      expect(config.modWatchTargetVersion).toBe('1.21.4');
      expect(config.modNotes).toEqual({ sodium: 'waiting on Iris' });
      // The whole point of the separate path: Mod Watch is usable while the server runs,
      // and regenerating compose there can reassign the published port.
      expect(mockDockerComposeService.updateServerConfig).not.toHaveBeenCalled();
      expect(mockDockerComposeService.refreshComposeFile).not.toHaveBeenCalled();
    });

    it('drops blank notes and clears an emptied target version', async () => {
      const config = await service.updateModWatch('myserver', { targetVersion: '', notes: { sodium: '   ', jei: 'keep' } });

      expect(config.modWatchTargetVersion).toBeUndefined();
      expect(config.modNotes).toEqual({ jei: 'keep' });
    });

    it('leaves a field alone when it is not in the request', async () => {
      mockStore.updateConfig.mockImplementation(async (_serverId: string, mutate: (config: any) => void) => {
        const config = { id: 'myserver', modWatchTargetVersion: '1.20.1', modNotes: { sodium: 'existing' } } as any;
        mutate(config);
        return config;
      });

      const config = await service.updateModWatch('myserver', { notes: {} });

      expect(config.modWatchTargetVersion).toBe('1.20.1');
      expect(config.modNotes).toBeUndefined();
    });

    it('throws when the server has no server.json', async () => {
      mockStore.updateConfig.mockResolvedValue(null);

      await expect(service.updateModWatch('ghost', { notes: {} })).rejects.toThrow('not found');
    });

    it('rejects an invalid server ID without touching the store', async () => {
      await expect(service.updateModWatch('../hack', { notes: {} })).rejects.toThrow('Invalid server ID');
      expect(mockStore.updateConfig).not.toHaveBeenCalled();
    });
  });

  describe('updateSpawnPoint', () => {
    it('writes the coordinates without regenerating the compose file', async () => {
      const config = await service.updateSpawnPoint('myserver', { x: 100, y: 64, z: -200 });

      expect(config.spawnX).toBe(100);
      expect(config.spawnY).toBe(64);
      expect(config.spawnZ).toBe(-200);
      expect(mockDockerComposeService.updateServerConfig).not.toHaveBeenCalled();
      expect(mockDockerComposeService.refreshComposeFile).not.toHaveBeenCalled();
    });

    it('clears an axis set to null and leaves an omitted axis alone', async () => {
      mockStore.updateConfig.mockImplementation(async (_serverId: string, mutate: (config: any) => void) => {
        const config = { id: 'myserver', spawnX: 100, spawnY: 64, spawnZ: -200 } as any;
        mutate(config);
        return config;
      });

      const config = await service.updateSpawnPoint('myserver', { x: null, z: 50 });

      expect(config.spawnX).toBeUndefined();
      expect(config.spawnY).toBe(64);
      expect(config.spawnZ).toBe(50);
    });

    it('throws when the server has no server.json', async () => {
      mockStore.updateConfig.mockResolvedValue(null);

      await expect(service.updateSpawnPoint('ghost', { x: 0 })).rejects.toThrow('not found');
    });

    it('rejects an invalid server ID without touching the store', async () => {
      await expect(service.updateSpawnPoint('../hack', { x: 0 })).rejects.toThrow('Invalid server ID');
      expect(mockStore.updateConfig).not.toHaveBeenCalled();
    });
  });

  describe('updateTickCommand', () => {
    const run = async (update: any, initial: any = {}) => {
      mockStore.updateConfig.mockImplementation(async (_id: string, mutate: (config: any) => void) => {
        const config = { id: 'myserver', ...initial } as any;
        mutate(config);
        return config;
      });
      return service.updateTickCommand('myserver', update);
    };

    it('stores trimmed values without regenerating the compose file', async () => {
      const config = await run({ tickCommand: ' tickinfo ', tickTpsPattern: ' TPS: (\\d+) ', tickMsptPattern: 'avg (\\d+)' });
      expect(config).toMatchObject({ tickCommand: 'tickinfo', tickTpsPattern: 'TPS: (\\d+)', tickMsptPattern: 'avg (\\d+)' });
      expect(mockDockerComposeService.updateServerConfig).not.toHaveBeenCalled();
    });

    it('clears everything when the command is emptied, and MSPT without a TPS pattern', async () => {
      const cleared = await run({ tickCommand: '  ', tickTpsPattern: 'x (1)' }, { tickCommand: 'old', tickTpsPattern: 'a (1)' });
      expect(cleared).toMatchObject({ tickCommand: undefined, tickTpsPattern: undefined, tickMsptPattern: undefined });
      expect((await run({ tickCommand: 'tickinfo', tickMsptPattern: 'm (1)' })).tickMsptPattern).toBeUndefined();
    });

    it('throws for a missing server.json or an invalid ID', async () => {
      mockStore.updateConfig.mockResolvedValue(null);
      await expect(service.updateTickCommand('ghost', { tickCommand: 'x' })).rejects.toThrow('not found');
      await expect(service.updateTickCommand('../hack', {})).rejects.toThrow('Invalid server ID');
    });
  });

  describe('startBackup', () => {
    const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };
    const docker = (exec: () => Promise<unknown>) => jest.spyOn(service as any, 'executeProcess').mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === 'compose') return { stdout: args[3] === 'mc' ? 'mc1\n' : 'bk1\n', stderr: '', exitCode: 0 };
      return exec();
    });

    it('rejects invalid ids and servers whose backup container is not running', async () => {
      await expect(service.startBackup('../x')).rejects.toThrow(BadRequestException);
      jest.spyOn(service as any, 'executeProcess').mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
      await expect(service.startBackup('srv')).rejects.toThrow('must be running');
      expect(service.getBackupRun('srv')).toEqual({ state: 'idle' });
      jest.spyOn(service as any, 'executeProcess').mockRejectedValue(new Error('no docker'));
      await expect(service.startBackup('srv')).rejects.toThrow('must be running');
    });

    it('runs backup now in the sidecar and records success', async () => {
      const execute = docker(async () => ({ stdout: 'INFO Backup created', stderr: '', exitCode: 0 }));
      const run = await service.startBackup('srv');
      expect(run.state).toBe('running');
      await flush();
      expect(execute).toHaveBeenCalledWith('docker', ['exec', 'bk1', 'backup', 'now'], { timeout: 6 * 60 * 60_000 });
      expect(service.getBackupRun('srv')).toEqual(expect.objectContaining({ state: 'succeeded' }));
      expect((service as any).notificationsService.sendOperationalAlert).not.toHaveBeenCalled();
    });

    it('rejects a second run while one is active and keeps the previous result on a refused start', async () => {
      let finish: (value: unknown) => void = () => undefined;
      docker(() => new Promise((resolve) => { finish = resolve; }));
      await service.startBackup('srv');
      await expect(service.startBackup('srv')).rejects.toThrow(ConflictException);
      finish({ stdout: '', stderr: '', exitCode: 0 });
      await flush();
      jest.spyOn(service as any, 'executeProcess').mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
      await expect(service.startBackup('srv')).rejects.toThrow('must be running');
      expect(service.getBackupRun('srv').state).toBe('succeeded');
    });

    it.each([
      [{ stdout: 'ERROR Backup failed with exit code 1', stderr: '', exitCode: 0 }, 'failed'],
      [{ stdout: '', stderr: 'ERROR Unable to turn saving off. Is the server running?', exitCode: 1 }, 'rcon'],
      [{ stdout: '', stderr: '', exitCode: null }, 'timeout'],
      [{ stdout: '', stderr: '', exitCode: 2 }, 'failed'],
    ])('records a failed run (%j) as %s, notifies and calls back', async (result, error) => {
      docker(async () => result);
      const onFailure = jest.fn().mockResolvedValue(undefined);
      await service.startBackup('srv', onFailure);
      await flush();
      expect(service.getBackupRun('srv')).toEqual(expect.objectContaining({ state: 'failed', error }));
      expect((service as any).notificationsService.sendOperationalAlert).toHaveBeenCalledWith('backup', 'srv', expect.not.stringContaining('ERROR'));
      expect(onFailure).toHaveBeenCalled();
    });

    it('treats a docker exec that cannot start as a failure', async () => {
      docker(async () => { throw new Error('spawn docker ENOENT'); });
      await service.startBackup('srv');
      await flush();
      expect(service.getBackupRun('srv')).toEqual(expect.objectContaining({ state: 'failed', error: 'failed' }));
    });
  });

  describe('readTickCommand', () => {
    it('runs the command as a single rcon-cli argument', async () => {
      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      const execute = jest.spyOn(service as any, 'executeProcess').mockResolvedValue({ stdout: 'TPS: 20', exitCode: 0 });
      expect(await service.readTickCommand('atm10', 'tickinfo', '25575', 'secret')).toEqual({ success: true, output: 'TPS: 20' });
      expect(execute).toHaveBeenCalledWith('docker', ['exec', 'container123', 'rcon-cli', '--port', '25575', '--password', 'secret', '--', 'tickinfo'], { timeout: 5000 });
    });
  });

  describe('startServer', () => {
    it('should fail for invalid server ID', async () => {
      const result = await service.startServer('invalid;id');
      expect(result).toBe(false);
    });

    it('should fail when docker-compose does not exist', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(false);

      const result = await service.startServer('myserver');

      expect(result).toBe(false);
    });




  });

  // Every mount in the compose file is a host path under serversHostDir. When the panel
  // could not resolve it, starting would bind an empty directory and the server would
  // write a fresh world into it.
  describe('with an unresolved host path for /app/servers', () => {
    let guessing: ServerManagementService;

    beforeEach(async () => {
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          ServerManagementService,
          {
            provide: ConfigService,
            useValue: {
              get: jest.fn((key: string) => {
                if (key === 'serversDir') return SERVERS_DIR;
                if (key === 'serversHostDir') return '/app/servers';
                if (key === 'unresolvedHostPaths') return ['/app/servers'];
                return null;
              }),
            },
          },
          { provide: getRepositoryToken(Settings), useValue: { findOne: jest.fn().mockResolvedValue(null) } },
          { provide: NotificationsService, useValue: { sendServerNotification: jest.fn() } },
          { provide: AlertsService, useValue: { markExpectedStop: jest.fn() } },
          { provide: ServerStoreService, useValue: { readConfig: jest.fn() } },
          { provide: DockerComposeService, useValue: { refreshComposeFile: jest.fn().mockResolvedValue(true) } },
          { provide: InstanceSettingsService, useValue: {} },
          { provide: VelocityForwardingService, useValue: { apply: jest.fn() } },
        ],
      }).compile();

      guessing = module.get(ServerManagementService);
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
    });

    it('refuses to start a server instead of binding a guessed path', async () => {
      expect(await guessing.startServer('myserver')).toBe(false);
      expect(mockExec).not.toHaveBeenCalled();
    });

    it('refuses to restart a server for the same reason', async () => {
      expect(await guessing.restartServer('myserver')).toBe(false);
      expect(mockExec).not.toHaveBeenCalled();
    });
  });

  describe('stopServer', () => {
    it('should fail for invalid server ID', async () => {
      const result = await service.stopServer('invalid;id');
      expect(result).toBe(false);
    });

    it('should stop server successfully', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      mockExec.mockResolvedValue({ stdout: '' });

      const result = await service.stopServer('myserver');

      expect(result).toBe(true);
    });
  });

  describe('restartServer', () => {
    it('should restart server successfully', async () => {
      (fs.pathExists as jest.Mock).mockImplementation(async (file) => file === '/app/servers/myserver/docker-compose.yml');
      mockExec
        .mockResolvedValueOnce({ stdout: '' })
        .mockResolvedValueOnce({ stdout: '' });

      const result = await service.restartServer('myserver');

      expect(result).toBe(true);
    });


  });

  describe('deleteServer', () => {
    it('should fail when server directory does not exist', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(false);

      const result = await service.deleteServer('nonexistent');

      expect(result).toBe(false);
    });

    it('removes player activity, tasks and access grants so a reused server ID starts clean', async () => {
      const deleted: [unknown, unknown][] = [];
      const saved: unknown[] = [];
      const rows = {
        users: [{ id: 1, serverAccess: ['survival', 'other'] }, { id: 2, serverAccess: null }],
        invitations: [{ id: 3, serverAccess: ['survival'] }],
      };
      const manager = {
        delete: jest.fn(async (entity, where) => deleted.push([entity, where])),
        find: jest.fn(async (entity) => (entity === Users ? rows.users : rows.invitations)),
        save: jest.fn(async (entities) => saved.push(...entities)),
      };
      mockSettingsRepo.manager = { transaction: jest.fn((run) => run(manager)) };
      (fs.pathExists as jest.Mock).mockResolvedValue(false).mockResolvedValueOnce(true);
      mockExec.mockResolvedValue({ stdout: '' });

      expect(await service.deleteServer('survival')).toBe(true);
      expect(deleted).toEqual([[PlayerSession, { serverId: 'survival' }], [PlayerTracking, { serverId: 'survival' }], [ScheduledTask, { serverId: 'survival' }], [MetricSample, { serverId: 'survival' }], [UptimeInterval, { serverId: 'survival' }], [LogPreset, { serverId: 'survival' }]]);
      expect(saved).toEqual([{ id: 1, serverAccess: ['other'] }, { id: 3, serverAccess: [] }]);
      expect(mockExec).toHaveBeenCalledWith(expect.stringContaining('label=com.docker.compose.project=survival'));
    });

    it('keeps the server files and ID reserved when database cleanup fails', async () => {
      mockSettingsRepo.manager = { transaction: jest.fn().mockRejectedValue(new Error('db locked')) };
      const files = new Set(['/app/servers/survival', '/app/servers/survival/server.json']);
      (fs.pathExists as jest.Mock).mockImplementation(async (file) => files.has(file));
      mockExec.mockResolvedValue({ stdout: '' });

      expect(await service.deleteServer('survival')).toBe(false);
      expect(fs.remove).not.toHaveBeenCalled();
      expect(mockStore.removeFromIndex).not.toHaveBeenCalled();
      const creator = new DockerComposeService({ get: () => '/app/servers' } as any, { getConfigPath: (id) => `/app/servers/${id}/server.json` } as any, {} as any);
      await expect(creator.createServer('survival')).rejects.toThrow('ya existe');
    });

    it('waits for registered writers before cleanup and releases them after a failed deletion', async () => {
      let resume!: () => void;
      const release = jest.fn();
      const guard = jest.fn(() => new Promise<() => void>((resolve) => { resume = () => resolve(release); }));
      const unregister = service.registerDeletionGuard(guard);
      const transaction = jest.fn().mockRejectedValue(new Error('db locked'));
      mockSettingsRepo.manager = { transaction };
      (fs.pathExists as jest.Mock).mockResolvedValue(false).mockResolvedValueOnce(true);
      const deleting = service.deleteServer('survival');
      for (let i = 0; i < 10 && !resume; i++) await Promise.resolve();
      expect(guard).toHaveBeenCalledWith('survival');
      expect(transaction).not.toHaveBeenCalled();
      expect(await service.deleteServer('survival')).toBe(false);
      resume();
      expect(await deleting).toBe(false);
      expect(release).toHaveBeenCalledTimes(1);
      unregister();
    });
  });

  describe('getServerLogs', () => {
    it('should return error for invalid server ID', async () => {
      const result = await service.getServerLogs('invalid;id');

      expect(result.logs).toBe('Invalid server ID');
      expect(result.hasErrors).toBe(true);
    });
  });

  describe('getGamerules', () => {
    beforeEach(() => {
      jest.spyOn(service as any, 'getServerEdition').mockResolvedValue('JAVA');
      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
    });

    it('lists rules from help and reads each value in one exec', async () => {
      const execute = jest
        .spyOn(service as any, 'executeProcess')
        .mockResolvedValueOnce({ stdout: '/gamerule keepInventory [<value>]/gamerule randomTickSpeed [<value>]\n/gamerule (mod:a|mod:b)', exitCode: 0 })
        .mockResolvedValueOnce({
          stdout: '@@keepInventory@@\nGamerule keepInventory is currently set to: false\n@@randomTickSpeed@@\nGamerule randomTickSpeed is currently set to: 3\n@@mod:a@@\nUnknown command\n@@mod:b@@\n',
          exitCode: 0,
        });

      const result = await service.getGamerules('survival');

      expect(result).toEqual({
        success: true,
        supported: true,
        complete: true,
        rules: [
          { name: 'keepInventory', value: 'false' },
          { name: 'randomTickSpeed', value: '3' },
        ],
      });
      expect(execute).toHaveBeenLastCalledWith(
        'docker',
        ['exec', 'container123', 'sh', '-c', expect.any(String), 'sh', 'keepInventory', 'randomTickSpeed', 'mod:a', 'mod:b'],
        { timeout: 30000 },
      );
    });

    it('falls back to the vanilla registry list when help only prints the syntax (1.21.11+)', async () => {
      const execute = jest
        .spyOn(service as any, 'executeProcess')
        .mockResolvedValueOnce({ stdout: '/gamerule <rule> [<value>]', exitCode: 0 })
        .mockResolvedValueOnce({ stdout: '@@advance_time@@Gamerule minecraft:advance_time is currently set to: true@@max_minecart_speed@@Unknown game rule', exitCode: 0 });

      expect(await service.getGamerules('survival')).toEqual({ success: true, supported: true, complete: false, rules: [{ name: 'advance_time', value: 'true' }] });
      const args = execute.mock.calls[1][1] as string[];
      expect(args).toEqual(expect.arrayContaining(['keep_inventory', 'advance_time', 'show_advancement_messages']));
    });

    it('reports Bedrock as unsupported and failures as empty', async () => {
      const empty = { success: false, supported: true, complete: false, rules: [] };
      (service as any).getServerEdition.mockResolvedValueOnce('BEDROCK');
      expect(await service.getGamerules('bds')).toEqual({ ...empty, supported: false });
      expect(await service.getGamerules('../x')).toEqual(empty);

      const execute = jest.spyOn(service as any, 'executeProcess');
      // RCON unreachable, nothing answered, and an exec failure
      execute.mockResolvedValueOnce({ stdout: '', exitCode: 1 });
      expect(await service.getGamerules('survival')).toEqual(empty);
      execute.mockResolvedValueOnce({ stdout: 'Unknown command', exitCode: 0 }).mockResolvedValueOnce({ stdout: '', exitCode: 0 });
      expect(await service.getGamerules('survival')).toEqual(empty);
      execute.mockRejectedValueOnce(new Error('boom'));
      expect(await service.getGamerules('survival')).toEqual(empty);

      (service as any).findContainerId.mockResolvedValueOnce(null);
      expect(await service.getGamerules('survival')).toEqual(empty);
    });

    it('does not look for a container of a server that does not exist', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(false);

      expect((await service.getGamerules('backend')).success).toBe(false);
      expect((service as any).findContainerId).not.toHaveBeenCalled();
    });
  });

  describe('readTickStats', () => {
    it('passes explicit RCON credentials instead of trusting the container env', async () => {
      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      const execute = jest.spyOn(service as any, 'executeProcess').mockResolvedValue({ stdout: '\u001b[32mTPS data\u001b[0m', exitCode: 0 });
      expect(await service.readTickStats('atm10', 'spark', '25575', 'secret')).toEqual({ success: true, output: 'TPS data' });
      expect(execute).toHaveBeenCalledWith('docker', ['exec', 'container123', 'rcon-cli', '--port', '25575', '--password', 'secret', '--', 'spark tps'], { timeout: 5000 });
    });

    it('omits --password when no RCON password is configured', async () => {
      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      const execute = jest.spyOn(service as any, 'executeProcess').mockResolvedValue({ stdout: 'TPS data', exitCode: 0 });
      await service.readTickStats('atm10', 'spark', '25575');
      expect(execute).toHaveBeenCalledWith('docker', ['exec', 'container123', 'rcon-cli', '--port', '25575', '--', 'spark tps'], { timeout: 5000 });
    });

    it('reads native NeoForge tick measurements', async () => {
      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      const execute = jest.spyOn(service as any, 'executeProcess').mockResolvedValue({ stdout: 'Overall: 20 TPS (25 ms/tick)', exitCode: 0 });
      await service.readTickStats('atm10', 'neoforge', '25575', 'secret');
      expect(execute).toHaveBeenCalledWith('docker', ['exec', 'container123', 'rcon-cli', '--port', '25575', '--password', 'secret', '--', 'neoforge tps'], { timeout: 5000 });
    });

    it('rejects invalid ids and missing containers', async () => {
      const find = jest.spyOn(service as any, 'findContainerId').mockResolvedValue(null);
      expect((await service.readTickStats('../data', 'spark', '25575')).success).toBe(false);
      expect(find).not.toHaveBeenCalled();
      expect((await service.readTickStats('atm10', 'spark', '25575')).success).toBe(false);
      expect(find).toHaveBeenCalledTimes(1);

      (fs.pathExists as jest.Mock).mockResolvedValue(false);
      expect((await service.readTickStats('backend', 'spark', '25575')).success).toBe(false);
      expect(find).toHaveBeenCalledTimes(1);
    });

    it('treats timeouts and failed commands as missing measurements', async () => {
      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      jest.spyOn(service as any, 'executeProcess').mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({ stdout: '', exitCode: 1 });
      expect((await service.readTickStats('atm10', 'spark', '25575')).success).toBe(false);
      expect((await service.readTickStats('atm10', 'spark', '25575')).success).toBe(false);
    });
  });

  describe('executeCommand', () => {
    it('should return error when container not found', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      mockExec.mockResolvedValueOnce({ stdout: '' });

      const result = await service.executeCommand('myserver', 'say hello', '25575');

      expect(result.success).toBe(false);
      expect(result.output).toContain('Container not found');
    });

    it('should reject empty command after normalization', async () => {
      const result = await service.executeCommand('myserver', '\u001b[31m   \u0007', '25575');

      expect(result.success).toBe(false);
      expect(result.output).toContain('Invalid command payload');
    });

    it('should execute Java command using argument-safe process args', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);

      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      jest.spyOn(service as any, 'getServerEdition').mockResolvedValue('JAVA');
      const executeProcessSpy = jest.spyOn(service as any, 'executeProcess').mockResolvedValue({
        stdout: 'Done',
        stderr: '',
        exitCode: 0,
      });

      const result = await service.executeCommand('myserver', 'say hello world', '25575', 'secret');

      expect(result.success).toBe(true);
      expect(executeProcessSpy).toHaveBeenCalledWith(
        'docker',
        ['exec', 'container123', 'rcon-cli', '--port', '25575', '--password', 'secret', 'say', 'hello', 'world'],
      );
    });

    it('should normalize command before execution by trimming and removing control chars', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);

      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      jest.spyOn(service as any, 'getServerEdition').mockResolvedValue('JAVA');
      const executeProcessSpy = jest.spyOn(service as any, 'executeProcess').mockResolvedValue({
        stdout: 'ok',
        stderr: '',
        exitCode: 0,
      });

      await service.executeCommand('myserver', ' \u001b[32msay hello\u001b[0m\u0007 ', '25575');

      expect(executeProcessSpy).toHaveBeenCalledWith(
        'docker',
        ['exec', 'container123', 'rcon-cli', '--port', '25575', 'say', 'hello'],
      );
    });

    it('should strip ANSI escape codes from command output', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);

      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      jest.spyOn(service as any, 'getServerEdition').mockResolvedValue('JAVA');
      jest.spyOn(service as any, 'executeProcess').mockResolvedValue({
        stdout: '\u001b[32mOK\u001b[0m',
        stderr: '',
        exitCode: 0,
      });

      const result = await service.executeCommand('myserver', 'list', '25575');

      expect(result.success).toBe(true);
      expect(result.output).toBe('OK');
    });

    it('should send gamerule command as separate rcon args', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);

      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      jest.spyOn(service as any, 'getServerEdition').mockResolvedValue('JAVA');
      const executeProcessSpy = jest.spyOn(service as any, 'executeProcess').mockResolvedValue({
        stdout: 'Game rule has been updated',
        stderr: '',
        exitCode: 0,
      });

      const result = await service.executeCommand('myserver', 'gamerule keepInventory true', '25575');

      expect(result.success).toBe(true);
      expect(executeProcessSpy).toHaveBeenCalledWith(
        'docker',
        ['exec', 'container123', 'rcon-cli', '--port', '25575', 'gamerule', 'keepInventory', 'true'],
      );
    });

    it('should fallback to single-arg command style when tokenized style is rejected', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);

      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      jest.spyOn(service as any, 'getServerEdition').mockResolvedValue('JAVA');
      const executeProcessSpy = jest
        .spyOn(service as any, 'executeProcess')
        .mockResolvedValueOnce({
          stdout: 'Incorrect argument for commandgamerule keepInventory true<--[HERE]',
          stderr: '',
          exitCode: 0,
        })
        .mockResolvedValueOnce({
          stdout: 'Game rule has been updated',
          stderr: '',
          exitCode: 0,
        });

      const result = await service.executeCommand('myserver', 'gamerule keepInventory true', '25575');

      expect(result.success).toBe(true);
      expect(executeProcessSpy).toHaveBeenNthCalledWith(1, 'docker', [
        'exec',
        'container123',
        'rcon-cli',
        '--port',
        '25575',
        'gamerule',
        'keepInventory',
        'true',
      ]);
      expect(executeProcessSpy).toHaveBeenNthCalledWith(2, 'docker', [
        'exec',
        'container123',
        'rcon-cli',
        '--port',
        '25575',
        'gamerule keepInventory true',
      ]);
    });

    it('should mark brigadier syntax output as failure', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);

      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      jest.spyOn(service as any, 'getServerEdition').mockResolvedValue('JAVA');
      jest.spyOn(service as any, 'executeProcess').mockResolvedValue({
        stdout: 'Unknown or incomplete command, see below for error',
        stderr: '',
        exitCode: 0,
      });

      const result = await service.executeCommand('myserver', 'gamerule keepInventory true', '25575');

      expect(result.success).toBe(false);
      expect(result.output).toContain('Execution failed');
    });

    it('should retry gamerule with snake_case when camelCase is rejected', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);

      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      jest.spyOn(service as any, 'getServerEdition').mockResolvedValue('JAVA');
      const executeProcessSpy = jest
        .spyOn(service as any, 'executeProcess')
        .mockResolvedValueOnce({
          stdout: 'Incorrect argument for commandgamerule keepInventory true<--[HERE]',
          stderr: '',
          exitCode: 0,
        })
        .mockResolvedValueOnce({
          stdout: 'Unknown or incomplete command, see below for error',
          stderr: '',
          exitCode: 0,
        })
        .mockResolvedValueOnce({
          stdout: 'Game rule has been updated',
          stderr: '',
          exitCode: 0,
        });

      const result = await service.executeCommand('myserver', 'gamerule keepInventory true', '25575');

      expect(result.success).toBe(true);
      expect(executeProcessSpy).toHaveBeenNthCalledWith(3, 'docker', [
        'exec',
        'container123',
        'rcon-cli',
        '--port',
        '25575',
        'gamerule',
        'keep_inventory',
        'true',
      ]);
    });
  });

  describe('getServerResources', () => {
    it('should return N/A when container not found', async () => {
      mockExec.mockResolvedValueOnce({ stdout: '' });

      const result = await service.getServerResources('myserver');

      expect(result.cpuUsage).toBe('N/A');
      expect(result.memoryUsage).toBe('N/A');
    });
  });

  describe('getServerProxyHostname', () => {
    it('should read custom hostname from object-style labels', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      (fs.readFile as any).mockResolvedValue(`services:\n  mc:\n    labels:\n      minepanel.proxy.hostname: crossplay\n`);

      const result = await (service as any).getServerProxyHostname('myserver', 'example.com');

      expect(result).toBe('crossplay');
    });

    it('should return null when object-style labels disable proxy', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(true);
      (fs.readFile as any).mockResolvedValue(`services:\n  mc:\n    labels:\n      minepanel.proxy.enabled: 'false'\n`);

      const result = await (service as any).getServerProxyHostname('myserver', 'example.com');

      expect(result).toBeNull();
    });
  });

  describe('getWhitelist', () => {
    it('should return empty array when whitelist does not exist', async () => {
      (fs.pathExists as jest.Mock).mockResolvedValue(false);

      const result = await service.getWhitelist('myserver');

      expect(result).toEqual([]);
    });

    it('should return whitelist from file', async () => {
      const mockWhitelist = [
        { uuid: 'uuid-1', name: 'Player1' },
        { uuid: 'uuid-2', name: 'Player2' },
      ];

      (fs.pathExists as jest.Mock).mockResolvedValue(true);
       
      (fs.readFile as any).mockResolvedValue(JSON.stringify(mockWhitelist));

      const result = await service.getWhitelist('myserver');

      expect(result).toEqual(mockWhitelist);
    });
  });
  describe('getServerRuntimeStats', () => {
    // Frozen so the uptime assertion cannot straddle a second between the stub and the read.
    const NOW = 1_700_000_000_000;

    const freezeClock = () => {
      jest.spyOn(Date, 'now').mockReturnValue(NOW);
    };

    // jest is not configured with restoreMocks, and clearAllMocks does not undo a spy:
    // without this the frozen clock would leak into every later test in this file.
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const stubRunningServer = (probe: unknown) => {
      jest.spyOn(service, 'getServerStatus').mockResolvedValue('running');
      jest.spyOn(service, 'getServerResources').mockResolvedValue({
        status: 'running',
        cpuUsage: '25.00%',
        memoryUsage: '1GiB',
        memoryLimit: '4GiB',
      } as never);
      jest.spyOn(service as any, 'getServerLimits').mockResolvedValue({ cpuLimit: '2', memoryLimit: '4G' });
      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      jest.spyOn(service as any, 'runMinecraftStatusProbe').mockResolvedValue({ value: probe, status: probe ? 'healthy' : 'unknown' });
      jest.spyOn(service as any, 'getContainersStartedAt').mockResolvedValue({ container123: NOW - 120_000 });
    };

    it('reports players and version when the game answers', async () => {
      freezeClock();
      stubRunningServer({ playersOnline: 3, playersMax: 10, version: '1.21.4' });

      const stats = await service.getServerRuntimeStats('myserver');

      expect(stats.playersOnline).toBe(3);
      expect(stats.playersMax).toBe(10);
      expect(stats.version).toBe('1.21.4');
      expect(stats.gameReachable).toBe(true);
      expect(stats.uptimeSeconds).toBe(120);
      expect(stats.cpuUsage).toBe('25.00%');
    });

    it('keeps player count null when the probe fails on a running server', async () => {
      stubRunningServer(null);

      const stats = await service.getServerRuntimeStats('myserver');

      expect(stats.playersOnline).toBeNull();
      expect(stats.version).toBeNull();
      expect(stats.gameReachable).toBe(false);
      // maxPlayers still comes from server.json so the UI can render "- / 20".
      expect(stats.playersMax).toBe(20);
    });

    it('returns no game stats and skips the probe for a stopped server', async () => {
      jest.spyOn(service, 'getServerStatus').mockResolvedValue('stopped');
      jest.spyOn(service as any, 'getServerLimits').mockResolvedValue({ cpuLimit: '2', memoryLimit: '4G' });
      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('');
      const probe = jest.spyOn(service as any, 'runMinecraftStatusProbe');

      const stats = await service.getServerRuntimeStats('myserver');

      expect(stats.status).toBe('stopped');
      expect(stats.playersOnline).toBeNull();
      expect(stats.playersMax).toBeNull();
      expect(stats.uptimeSeconds).toBeNull();
      expect(stats.gameReachable).toBe(false);
      expect(probe).not.toHaveBeenCalled();
    });

    it('runs a single probe for concurrent callers of the same server', async () => {
      stubRunningServer({ playersOnline: 1, playersMax: 10, version: '1.21.4' });
      const probe = jest.spyOn(service as any, 'runMinecraftStatusProbe');

      await Promise.all([service.getServerRuntimeStats('myserver'), service.getServerRuntimeStats('myserver')]);
      await service.getServerRuntimeStats('myserver');

      expect(probe).toHaveBeenCalledTimes(1);
    });

    it('returns not_found for an invalid server id', async () => {
      const stats = await service.getServerRuntimeStats('../hack');

      expect(stats.status).toBe('not_found');
      expect(stats.gameReachable).toBe(false);
    });
  });
  describe('readPlayerLogWindow', () => {
    const since = new Date('2026-09-24T11:00:00Z');
    const until = new Date('2026-09-24T13:00:00Z');
    it('uses fixed arguments, current boot boundary, both output streams, and a bounded tail', async () => {
      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      const execute = jest.spyOn(service as any, 'executeProcess')
        .mockResolvedValueOnce({ stdout: JSON.stringify({ StartedAt: '2026-09-24T12:00:00Z', Running: true }), exitCode: 0 })
        .mockResolvedValueOnce({ stdout: 'one', stderr: 'two', exitCode: 0 });
      expect(await service.readPlayerLogWindow('survival', since, until)).toEqual({ runId: 'container123:2026-09-24T12:00:00Z', running: true, logs: 'one\ntwo', truncated: false });
      expect(execute).toHaveBeenLastCalledWith('docker', ['logs', '--timestamps', '--tail', '10001', '--since', '2026-09-24T12:00:00.000Z', '--until', until.toISOString(), 'container123'], { timeout: 5000 });
    });
    it('reports invalid IDs, missing containers, failed inspect/logs, and exceptions as unavailable', async () => {
      expect(await service.readPlayerLogWindow('../bad', since, until)).toBeNull();
      const find = jest.spyOn(service as any, 'findContainerId').mockResolvedValue('');
      expect(await service.readPlayerLogWindow('survival', since, until)).toBeNull();
      find.mockResolvedValue('container123');
      const execute = jest.spyOn(service as any, 'executeProcess').mockResolvedValue({ exitCode: 1 });
      expect(await service.readPlayerLogWindow('survival', since, until)).toBeNull();
      execute.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ StartedAt: '2026-09-24T12:00:00Z', Running: true }) }).mockResolvedValueOnce({ exitCode: 1 });
      expect(await service.readPlayerLogWindow('survival', since, until)).toBeNull();
      execute.mockRejectedValueOnce(Error('timeout'));
      expect(await service.readPlayerLogWindow('survival', since, until)).toBeNull();
    });
    it('reports log overflow as a gap', async () => {
      jest.spyOn(service as any, 'findContainerId').mockResolvedValue('container123');
      jest.spyOn(service as any, 'executeProcess')
        .mockResolvedValueOnce({ stdout: JSON.stringify({ StartedAt: '2026-09-24T12:00:00Z', Running: false }), exitCode: 0 })
        .mockResolvedValueOnce({ stdout: 'line\n'.repeat(10001), stderr: '', exitCode: 0 });
      expect(await service.readPlayerLogWindow('survival', since, until)).toMatchObject({ truncated: true, running: false });
    });
  });

  it.each([
    ['failed to ping 127.0.0.1:25565 : connection refused', 'failed'],
    ['{"msg":"Failed to ping Bedrock server","error":"read timeout"}', 'failed'],
    ['Error response from daemon: permission denied', 'unknown'],
    ['context deadline exceeded', 'unknown'],
  ])('classifies game probe diagnostic %s without counting infrastructure failure', async (stderr, status) => {
    jest.spyOn(service as any, 'executeProcess').mockResolvedValue({ stdout: '', stderr, exitCode: 1 });
    expect(await (service as any).runMinecraftStatusProbe('container', 'JAVA')).toEqual({ value: null, status });
  });
});
