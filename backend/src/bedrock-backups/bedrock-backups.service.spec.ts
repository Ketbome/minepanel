import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { BedrockBackupsService } from './bedrock-backups.service';
import { parseSaveQuery } from './bedrock-snapshot';
import { ServerManagementService } from 'src/server-management/server-management.service';

const world = 'Parity World';
const ready = '[2026-12-03 08:20:31:982 INFO] Data saved. Files are now ready to be copied.';
const fileList = `${world}/db/CURRENT:3, ${world}/level.dat:4`;
const active = { id: 'c'.repeat(64), status: 'running', startedAt: '2026-12-03T08:20:00Z' };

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
  let runtime: jest.Mock;
  let saveStatus: jest.SpyInstance;
  let manifest: jest.SpyInstance;
  const ctx = () => new ConfigService({ serversDir: path.join(root, 'servers'), database: { path: path.join(root, 'db', 'minepanel.db') } });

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
    repo = { readConfig: jest.fn().mockResolvedValue({ edition: 'BEDROCK' }) };
    management = Object.create(ServerManagementService.prototype);
    Object.assign(management, { worldOperations: new Set(), pendingWorldRestores: new Set() });
    runtime = jest.spyOn(management, 'getBackupContainer').mockResolvedValue(active) as jest.Mock;
    service = new BedrockBackupsService(ctx(), repo as any, management);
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
    expect(await service.restore('srv', snap.id)).toEqual({ success: true, world });
    expect(await fs.readFile(path.join(level, 'level.dat'), 'utf8')).toBe('data');
    expect(await fs.readFile(path.join(level, 'world_behavior_packs.json'), 'utf8')).toBe('[]');
    expect(await fs.readFile(path.join(sibling, 'marker'), 'utf8')).toBe('untouched');
    expect(await fs.readdir(path.join(level, 'db'))).toEqual(['CURRENT']);
    expect(await fs.readdir(state)).toEqual([]);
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
    const restarted = new BedrockBackupsService(ctx(), repo as any, management);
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
