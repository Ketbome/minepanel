import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { BedrockBackupsService } from './bedrock-backups.service';
import { parseSaveQuery } from './bedrock-snapshot';
import { DockerComposeService } from 'src/docker-compose/docker-compose.service';
import { ServerManagementService } from 'src/server-management/server-management.service';

const world = 'Parity World';
const ready = '[2026-12-03 08:20:31:982 INFO] Data saved. Files are now ready to be copied.';
const fileList = `${world}/db/CURRENT:3, ${world}/level.dat:4`;
const active = { id: 'c'.repeat(64), status: 'running', usesPanelWorldMount: true, startedAt: '2026-12-03T08:20:00Z' };

describe('Bedrock save manifest', () => {
  it('reads only the native readiness event and matching file/byte list', () => {
    expect(parseSaveQuery('[INFO] <player> ' + ready + '\n' + fileList)).toBeUndefined();
    expect(parseSaveQuery(ready + '\n')).toBeUndefined();
    expect(parseSaveQuery(ready + '\r\n' + fileList + '\r\n')).toEqual({ world, files: [{ path: 'db/CURRENT', size: 3 }, { path: 'level.dat', size: 4 }] });
  });

  it.each(['../outside:42', world+'/../secret:4', world+'/level.dat:Infinity', world+'/level.dat:1, '+world+'/level.dat:2', world+'/level.dat:1, second/db/CURRENT:4', world+'/db/CURRENT:3'])('rejects invalid or incomplete manifests', (manifest) => {
    expect(() => parseSaveQuery(ready + '\n' + manifest)).toThrow(BadRequestException);
  });
});

describe('BedrockBackupsService', () => {
  let root: string;
  let level: string;
  let backupRoot: string;
  let state: string;
  let service: BedrockBackupsService;
  let repo: { readConfig: jest.Mock };
  let management: ServerManagementService;
  let compose: DockerComposeService;
  const baseConfig = { edition: 'BEDROCK', id: 'srv', dockerVolumes: './mc-data:/data' };
  let runtime: jest.Mock;
  let saveStatus: jest.SpyInstance;
  let manifest: jest.SpyInstance;
  const ctx = () => new ConfigService({ serversHostDir: '/host/servers', serversDir: path.join(root, 'servers'), database: { path: path.join(root, 'db', 'minepanel.db') } });

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(tmpdir(), 'bedrock-backup-'));
    level = path.join(root, 'servers', 'srv', 'mc-data', 'worlds', world);
    backupRoot = path.join(root, 'servers', 'srv', 'backups', 'bedrock');
    state = path.join(root, 'db', 'bedrock-backup-state');
    await fs.mkdir(path.join(level, 'db'), { recursive: true });
    await fs.writeFile(path.join(level, 'db', 'CURRENT'), 'AT_ignored_appended_bytes');
    await fs.writeFile(path.join(level, 'db', 'LOCK'), 'never copy unlisted LevelDB files');
    await fs.writeFile(path.join(level, 'level.dat'), 'data');
    await fs.writeFile(path.join(level, 'world_behavior_packs.json'), '[]');
    repo = { readConfig: jest.fn().mockResolvedValue(baseConfig) };
    management = Object.create(ServerManagementService.prototype);
    Object.assign(management, { restoring: new Set(), lifecycleOperations: new Map(), pendingWorldRestores: new Set() });
    runtime = jest.spyOn(management, 'getBackupContainer').mockResolvedValue(active) as jest.Mock;
    compose = new DockerComposeService(ctx(), repo as any, {} as any);
    service = new BedrockBackupsService(ctx(), repo as any, management, compose);
    saveStatus = jest.spyOn(service as any, 'saveStatus').mockResolvedValue('Saving...');
    manifest = jest.spyOn(service as any, 'savedFiles').mockResolvedValue(parseSaveQuery(ready + '\n' + fileList));
  });
  afterEach(async () => {
    service.onModuleDestroy();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('publishes only sealed snapshots, restores verified exact prefixes and preserves siblings', async () => {
    expect(await service.list('srv')).toEqual([]);
    const snap = await service.create('srv');
    expect(snap).toMatchObject({ world, bytes: 9 });
    expect(await service.list('srv')).toEqual([snap]);
    expect(await fs.readFile(path.join(backupRoot, snap.id, 'world', 'db', 'CURRENT'), 'utf8')).toBe('AT_');
    expect(saveStatus.mock.calls.map((c) => c[1])).toEqual(['save hold', 'save resume']);
    await expect(service.restore('srv', snap.id)).rejects.toThrow(ConflictException);
    runtime.mockResolvedValue(null);
    const sibling = path.join(level, '..', 'Another world');
    await fs.mkdir(sibling);
    await fs.writeFile(path.join(sibling, 'marker'), 'untouched');
    await fs.writeFile(path.join(level, 'level.dat'), 'new');
    expect(await service.restore('srv', snap.id)).toEqual({ success: true, world, previousPath: expect.any(String), cleanupPending: false });
    expect(await fs.readFile(path.join(level, 'level.dat'), 'utf8')).toBe('data');
    expect(await fs.readFile(path.join(level, 'world_behavior_packs.json'), 'utf8')).toBe('[]');
    expect(await fs.readFile(path.join(sibling, 'marker'), 'utf8')).toBe('untouched');
    expect(await fs.readdir(path.join(level, 'db'))).toEqual(['CURRENT']);
    expect(await fs.readdir(state)).toEqual(['srv.previous']);
  });

  it('deletes only the requested snapshot and keeps interrupted payload cleanup retryable', async () => {
    const first = await service.create('srv');
    const second = await service.create('srv');
    const release = management.acquireWorldOperation('srv')!;
    await expect(service.remove('srv', first.id)).rejects.toThrow(ConflictException);
    release();
    await expect(service.remove('srv', '../outside')).rejects.toThrow(BadRequestException);
    await expect(service.remove('srv', randomUUID())).rejects.toThrow('Snapshot not found');
    const remove = jest.spyOn(jest.requireActual('node:fs/promises'), 'rm').mockRejectedValueOnce(new Error('disk unavailable'));
    try {
      await expect(service.remove('srv', first.id)).rejects.toThrow('disk unavailable');
    } finally { remove.mockRestore(); }
    expect((await service.list('srv')).map(row => row.id)).toContain(first.id);
    await service.remove('srv', first.id);
    expect(await fs.readdir(backupRoot)).toEqual([second.id]);
    expect(await service.list('srv')).toEqual([second]);
    expect(await fs.readFile(path.join(level, 'level.dat'), 'utf8')).toBe('data');
  });

  it('retains just the latest displaced world across restores and leaves user snapshots and folders alone', async () => {
    const snap = await service.create('srv');
    runtime.mockResolvedValue(null);
    const worlds = path.dirname(level);
    const unrelated = '.restore-' + randomUUID();
    await fs.mkdir(path.join(worlds, unrelated));
    await fs.writeFile(path.join(worlds, unrelated, 'mine'), 'keep');
    for (let i = 0; i < 3; i++) {
      await fs.writeFile(path.join(level, 'level.dat'), 'changed-' + i);
      const result = await service.restore('srv', snap.id);
      const rollback = path.join(root, 'servers/srv', result.previousPath!);
      expect(await fs.readFile(path.join(rollback, 'level.dat'), 'utf8')).toBe('changed-' + i);
      expect(await fs.readFile(path.join(level, 'level.dat'), 'utf8')).toBe('data');
      expect((await fs.readdir(worlds)).sort()).toEqual([world, unrelated, path.basename(path.dirname(rollback))].sort());
    }
    await fs.writeFile(path.join(backupRoot, snap.id, 'world', 'level.dat'), 'oops');
    await expect(service.restore('srv', snap.id)).rejects.toThrow('checksum');
    const last = await fs.readFile(path.join(state, 'srv.previous'), 'utf8');
    expect(await fs.readFile(path.join(worlds, '.restore-' + last, 'previous', 'level.dat'), 'utf8')).toBe('changed-2');
    expect(await fs.readFile(path.join(worlds, unrelated, 'mine'), 'utf8')).toBe('keep');
    expect(await service.list('srv')).toEqual([snap]);
  });

  it.each(['./old:/data', 'custom:/data', '', '/data', './mc-data:/data\n./extra:/data/worlds/Parity World/db'])('rejects unsupported mount %s before backup or restore', async (dockerVolumes) => {
    const snap = await service.create('srv');
    saveStatus.mockClear();
    repo.readConfig.mockResolvedValue({ ...baseConfig, dockerVolumes });
    await expect(service.create('srv')).rejects.toThrow('managed mc-data');
    runtime.mockResolvedValue(null);
    await expect(service.restore('srv', snap.id)).rejects.toThrow('managed mc-data');
    expect(saveStatus).not.toHaveBeenCalled();
    expect(await fs.readdir(state)).toEqual([]);
  });

  it('rejects mounts changed by a Compose snippet or a stale container', async () => {
    repo.readConfig.mockResolvedValue({ ...baseConfig, composeSnippets: [{ target: 'mc', yaml: 'volumes: ["/old:/data"]' }] });
    await expect(service.create('srv')).rejects.toThrow('managed mc-data');
    repo.readConfig.mockResolvedValue(baseConfig);
    runtime.mockResolvedValue({ ...active, usesPanelWorldMount: false });
    await expect(service.create('srv')).rejects.toThrow('custom Bedrock world mount');
    runtime.mockResolvedValue({ ...active, status: 'exited', usesPanelWorldMount: false });
    await expect(service.restore('srv', randomUUID())).rejects.toThrow('custom Bedrock world mount');
    expect(saveStatus).not.toHaveBeenCalled();
  });

  it('accepts a rebased legacy managed mount alongside unrelated mounts', async () => {
    repo.readConfig.mockResolvedValue({
      ...baseConfig, dockerVolumes: '/old/servers/srv/mc-data:/data\n./extras:/modpacks',
      composeSnippets: [{ target: 'mc', yaml: 'tmpfs: [/tmp]\nvolumes: [{type: bind, source: "$CACHE", target: /cache}]' }],
    });
    await expect(service.create('srv')).resolves.toMatchObject({ world });
  });

  it('never sends a save command or records a hold if staging cannot be created', async () => {
    const mkdir = fs.mkdir;
    const fail = jest.spyOn(jest.requireActual('node:fs/promises'), 'mkdir').mockImplementation(async (...args: Parameters<typeof fs.mkdir>) => {
      if (String(args[0]).includes('.partial-')) throw new Error('staging unavailable');
      return mkdir(...args);
    });
    try {
      await expect(service.create('srv')).rejects.toThrow('staging unavailable');
    } finally { fail.mockRestore(); }
    expect(saveStatus).not.toHaveBeenCalled();
    await expect(fs.stat(path.join(state, 'srv.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rolls back a sync failure after moving the current world and before installing its replacement', async () => {
    const snap = await service.create('srv');
    await fs.writeFile(path.join(level, 'level.dat'), 'live');
    runtime.mockResolvedValue(null);
    const open = fs.open;
    let injected = false;
    const fail = jest.spyOn(jest.requireActual('node:fs/promises'), 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const dir = String(args[0]);
      if (!injected && path.basename(dir).startsWith('.restore-') && await fs.stat(path.join(dir, 'previous')).catch(() => null)) {
        injected = true;
        throw new Error('directory sync unavailable');
      }
      return open(...args);
    });
    try {
      await expect(service.restore('srv', snap.id)).rejects.toThrow('directory sync unavailable');
    } finally { fail.mockRestore(); }
    expect(await fs.readFile(path.join(level, 'level.dat'), 'utf8')).toBe('live');
    expect(await fs.readdir(state)).toEqual([]);
  });

  it('checks stopped container inspection for bind sources, overlay mounts and tmpfs', async () => {
    const data = { Type: 'bind', Source: '/host/servers/srv/mc-data', Destination: '/data' };
    const inspect = jest.fn();
    const probe = {
      validateServerId: () => true, SERVERS_HOST_DIR: '/host/servers', executeProcess: inspect,
      execComposeCommand: jest.fn().mockResolvedValue({ stdout: active.id }),
    };
    for (const [mounts, tmpfs, supported] of [
      [[data], { '/tmp': 'rw' }, true],
      [[{ ...data, Source: '/other' }], {}, false],
      [[{ ...data, Type: 'volume' }], {}, false],
      [[data, { ...data, Destination: '/data/worlds/db' }], {}, false],
      [[data], { '/data/worlds': 'rw' }, false],
    ] as const) {
      inspect.mockResolvedValue({ exitCode: 0, stdout: JSON.stringify(['exited', active.startedAt, mounts, tmpfs]) });
      await expect(ServerManagementService.prototype.getBackupContainer.call(probe, 'srv')).resolves.toMatchObject({ status: 'exited', usesPanelWorldMount: supported });
    }
    expect(probe.execComposeCommand).toHaveBeenCalledWith('srv', 'docker compose ps -aq mc');
  });

  it('reports an installed restore when cleanup cannot reach Docker and retries it while fenced', async () => {
    const snap = await service.create('srv');
    await fs.writeFile(path.join(level, 'level.dat'), 'newer');
    runtime.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('daemon unavailable')).mockResolvedValue(null);
    await expect(service.restore('srv', snap.id)).resolves.toEqual({ success: true, world, previousPath: expect.any(String), cleanupPending: true });
    expect(await fs.readFile(path.join(level, 'level.dat'), 'utf8')).toBe('data');
    expect(management.acquireWorldOperation('srv')).toBeUndefined();
    expect(await fs.readdir(state)).toEqual(['srv.json']);
    await (service as any).retryRecovery();
    expect(await fs.readdir(state)).toEqual(['srv.previous']);
    const last = await fs.readFile(path.join(state, 'srv.previous'), 'utf8');
    expect(await fs.readFile(path.join(level, '..', '.restore-' + last, 'previous', 'level.dat'), 'utf8')).toBe('newer');
  });

  it('restores a missing worlds directory after a data clear', async () => {
    const snap = await service.create('srv');
    await fs.rm(path.dirname(level), { recursive: true });
    runtime.mockResolvedValue(null);
    await service.restore('srv', snap.id);
    expect(await fs.readFile(path.join(level, 'level.dat'), 'utf8')).toBe('data');
  });

  it('failed copy resumes BDS, cleans staging and keeps prior snapshots', async () => {
    const good = await service.create('srv');
    await fs.truncate(path.join(level, 'level.dat'), 1);
    await expect(service.create('srv')).rejects.toThrow('incomplete');
    expect(saveStatus.mock.calls.map((c) => c[1])).toEqual(['save hold', 'save resume', 'save hold', 'save resume']);
    expect(await fs.readdir(backupRoot)).toEqual([good.id]);
    expect(await fs.readdir(state)).toEqual([]);
  });

  it('rejects links and corrupted snapshots without touching the current world', async () => {
    await fs.symlink(path.join(root, 'db'), path.join(level, 'escape'));
    await expect(service.create('srv')).rejects.toThrow('Unexpected link');
    await fs.unlink(path.join(level, 'escape'));
    const snap = await service.create('srv');
    await fs.writeFile(path.join(backupRoot, snap.id, 'world', 'level.dat'), 'oops');
    runtime.mockResolvedValue(null);
    await expect(service.restore('srv', snap.id)).rejects.toThrow('checksum');
    expect(await fs.readFile(path.join(level, 'level.dat'), 'utf8')).toBe('data');
    await expect(service.restore('srv', '../escape')).rejects.toThrow(BadRequestException);
  });

  it('does not release a manually held world or start a live backup of a stopped server', async () => {
    saveStatus.mockResolvedValueOnce('The command is already running');
    await expect(service.create('srv')).rejects.toThrow(ConflictException);
    expect(saveStatus).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(backupRoot)).toEqual([]);
    runtime.mockResolvedValue(null);
    await expect(service.create('srv')).rejects.toThrow(ConflictException);
    expect(saveStatus).toHaveBeenCalledTimes(1);
  });

  it('blocks lifecycle transitions and overlapping backups while BDS owns a snapshot', async () => {
    let entered: () => void;
    let finish: () => void;
    const waiting = new Promise<void>((resolve) => { entered = resolve; });
    manifest.mockImplementationOnce(async () => {
      entered();
      await new Promise<void>((resolve) => { finish = resolve; });
      return parseSaveQuery(ready + '\n' + fileList);
    });
    const current = service.create('srv');
    await waiting;
    await expect(service.create('srv')).rejects.toThrow(ConflictException);
    expect(await management.startServer('srv')).toBe(false);
    expect(await management.deleteServer('srv')).toBe(false);
    finish();
    await current;
  });

  it('recovers a failed resume after panel restart, without publishing an incomplete snapshot', async () => {
    saveStatus.mockImplementation(async (_id, cmd) => {
      if (cmd === 'save resume') throw new Error('Docker unavailable');
      return 'Saving...';
    });
    await expect(service.create('srv')).rejects.toThrow('unavailable');
    expect(await fs.readdir(state)).toEqual(['srv.json']);
    expect(await service.list('srv')).toEqual([]);
    const restarted = new BedrockBackupsService(ctx(), repo as any, management, compose);
    const resume = jest.spyOn(restarted as any, 'saveStatus').mockResolvedValue('Changes to the world are resumed.');
    try {
      await restarted.onApplicationBootstrap();
      await (restarted as any).retryRecovery();
      expect(resume).toHaveBeenCalledWith(active.id, 'save resume', expect.any(RegExp));
      expect(await fs.readdir(state)).toEqual([]);
      expect(await fs.readdir(backupRoot)).toEqual([]);
    } finally { restarted.onModuleDestroy(); }
  });

  it('rolls back interrupted stopped-world replacement before accepting new operations', async () => {
    const op = { type: 'restore', id: randomUUID(), world };
    await fs.mkdir(state, { recursive: true });
    await fs.writeFile(path.join(state, 'srv.json'), JSON.stringify(op));
    const stage = path.join(level, '..', '.restore-' + op.id);
    await fs.mkdir(stage);
    await fs.rename(level, path.join(stage, 'previous'));
    runtime.mockResolvedValue(null);
    await service.onApplicationBootstrap();
    await (service as any).retryRecovery();
    expect(await fs.readFile(path.join(level, 'level.dat'), 'utf8')).toBe('data');
    expect(await fs.readdir(state)).toEqual([]);
  });

  it('keeps both worlds if the target reappears between restore renames', async () => {
    const op = { type: 'restore', id: randomUUID(), world };
    await fs.mkdir(state, { recursive: true });
    await fs.writeFile(path.join(state, 'srv.json'), JSON.stringify(op));
    const stage = path.join(level, '..', '.restore-' + op.id);
    await fs.mkdir(path.join(stage, 'new'), { recursive: true });
    await fs.rename(level, path.join(stage, 'previous'));
    await fs.mkdir(level);
    await fs.writeFile(path.join(level, 'level.dat'), 'competing data');
    runtime.mockResolvedValue(null);
    await service.onApplicationBootstrap();
    await (service as any).retryRecovery();
    expect(await fs.readFile(path.join(level, 'level.dat'), 'utf8')).toBe('competing data');
    expect(await fs.readFile(path.join(stage, 'previous', 'level.dat'), 'utf8')).toBe('data');
    await fs.rename(level, path.join(level, '..', 'preserved'));
    await (service as any).retryRecovery();
    expect(await fs.readFile(path.join(level, 'level.dat'), 'utf8')).toBe('data');
  });

  it('isolates an unreachable daemon during recovery and keeps an interrupted restore fenced', async () => {
    await fs.mkdir(state, { recursive: true });
    await fs.writeFile(path.join(state, 'srv.json'), JSON.stringify({ type: 'restore', id: randomUUID(), world }));
    runtime.mockRejectedValue(new Error('daemon unavailable'));
    await service.onApplicationBootstrap();
    await (service as any).retryRecovery();
    expect(management.acquireWorldOperation('srv')).toBeUndefined();
    expect(management.acquireWorldOperation('other')).toEqual(expect.any(Function));
    runtime.mockResolvedValue(null);
    await (service as any).retryRecovery();
    expect(management.acquireWorldOperation('srv')).toEqual(expect.any(Function));
  });

  it('requires an existing Bedrock configuration', async () => {
    await expect(service.list('../srv')).rejects.toThrow(BadRequestException);
    repo.readConfig.mockResolvedValue(null);
    await expect(service.list('missing')).rejects.toThrow('Server not found');
    repo.readConfig.mockResolvedValue({ edition: 'JAVA' });
    await expect(service.create('srv')).rejects.toThrow('Bedrock');
  });
});
