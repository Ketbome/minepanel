import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as fs from 'fs-extra';
import { ResticBackup, recoverPendingRestore } from './restic-restore';

jest.mock('node:child_process', () => ({
  ...jest.requireActual('node:child_process'),
  execFile: Object.assign(jest.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: jest.fn() }),
}));

const docker = promisify(execFile) as unknown as jest.Mock;
const id = 'a'.repeat(64);
const snapshot = { id, time: '2026-01-02', paths: ['/data'], hostname: 'survival' };

describe('restic restore', () => {
  let directory: string;
  let backup: ResticBackup;
  let live: string;
  let pending: string;
  let restoreTo: (stage: string) => Promise<void>;
  let containers: string[];
  let snapshots: object[];

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(tmpdir(), 'minepanel-restic-'));
    live = path.join(directory, 'mc-data');
    pending = path.join(directory, 'mc-data.restore-pending');
    await fs.outputFile(path.join(live, 'world/level.dat'), 'original');
    backup = new ResticBackup('survival', directory, '/host/survival', 'minepanel-survival');
    containers = [];
    snapshots = [snapshot];
    restoreTo = (stage) => fs.outputFile(path.join(stage, 'data/world/level.dat'), 'restored');
    docker.mockReset().mockImplementation(async (_command, args: string[]) => {
      if (args.includes('ps')) return { stdout: containers.shift() ?? '' };
      if (args.includes('snapshots')) return { stdout: JSON.stringify(snapshots) };
      if (args.includes('restore')) {
        const mount = args.find((arg) => arg.endsWith(':/restore'));
        expect(mount).toMatch(/^\/host\/survival\/\.restic-[^/]+:\/restore$/);
        await restoreTo(path.join(directory, path.basename(mount!.split(':')[0])));
        return { stdout: '' };
      }
      throw new Error('Unexpected Docker command');
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.remove(directory);
  });

  it('publishes verified snapshot data and preserves the original directory', async () => {
    const { previousData } = await backup.restore(id);
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('restored');
    expect(await fs.readFile(path.join(directory, previousData!, 'world/level.dat'), 'utf8')).toBe('original');
    expect(((await fs.readdir(directory)).filter(name => name !== '.restic-rollback-owned')).sort()).toEqual(['mc-data', previousData]);
    const restore = docker.mock.calls.find(([, args]) => args.includes('restore'));
    expect(restore[0]).toBe('docker');
    expect(restore[1]).toEqual(expect.arrayContaining(['--no-deps', '--verify', '--target', '/restore', id, 'backup']));
    expect(restore[2].cwd).toBe(directory);
  });

  it('rotates only the latest rollback copy after a successful publication', async () => {
    const first = await backup.restore(id);
    await fs.outputFile(path.join(live, 'world/level.dat'), 'second world');
    const second = await backup.restore(id);
    expect(second.previousData).toBe(first.previousData);
    restoreTo = async () => { throw new Error('verification failed'); };
    await expect(backup.restore(id)).rejects.toThrow();
    expect(await fs.readFile(path.join(directory, second.previousData!, 'world/level.dat'), 'utf8')).toBe('second world');
    expect((await fs.readdir(directory)).filter(name => name.startsWith('mc-data.before-'))).toEqual([second.previousData]);
  });

  it('preserves an existing directory with the reserved name', async () => {
    const file = path.join(directory, 'mc-data.before-restore', 'my-files');
    await fs.outputFile(file, 'keep');
    await expect(backup.restore(id)).rejects.toThrow(ConflictException);
    expect(await fs.readFile(file, 'utf8')).toBe('keep');
  });

  it('recovers a server whose data directory is missing', async () => {
    await fs.remove(live);
    expect(await backup.restore(id)).toEqual({ previousData: null });
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('restored');
  });

  it('rejects invalid IDs and snapshots from other hosts or paths before extracting', async () => {
    await expect(backup.restore('latest')).rejects.toThrow(BadRequestException);
    expect(docker).not.toHaveBeenCalled();
    snapshots = [{ ...snapshot, hostname: 'other' }, { ...snapshot, paths: ['/data', '/other'] }];
    await expect(backup.restore(id)).rejects.toThrow(BadRequestException);
    expect(docker.mock.calls.some(([, args]) => args.includes('restore'))).toBe(false);
  });

  it.each([['already running', ['mc']], ['started during extraction', ['', 'mc']]])('preserves live data when the server is %s', async (_description, states: string[]) => {
    containers = states;
    await expect(backup.restore(id)).rejects.toThrow(ConflictException);
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('original');
    expect((await fs.readdir(directory)).filter(name => name !== '.restic-rollback-owned')).toEqual(['mc-data']);
  });

  it('removes partial extraction after a failed verification', async () => {
    restoreTo = async (stage) => {
      await fs.outputFile(path.join(stage, 'data/world/level.dat'), 'partial');
      throw new Error('repository unavailable');
    };
    await expect(backup.restore(id)).rejects.toThrow(ServiceUnavailableException);
    expect((await fs.readdir(directory)).filter(name => name !== '.restic-rollback-owned')).toEqual(['mc-data']);
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('original');
  });

  it('rejects an empty snapshot before moving live data', async () => {
    restoreTo = (stage) => fs.ensureDir(path.join(stage, 'data'));
    await expect(backup.restore(id)).rejects.toThrow(BadRequestException);
    expect((await fs.readdir(directory)).filter(name => name !== '.restic-rollback-owned')).toEqual(['mc-data']);
  });

  it('rolls back a failure between the two directory swaps', async () => {
    const rename = jest.requireActual('node:fs/promises').rename;
    jest.spyOn(jest.requireActual<typeof fs>('fs-extra'), 'rename').mockImplementation(async (source, target) => {
      if (path.basename(String(source)) === 'data' && target === live) throw new Error('swap failed');
      await rename(source, target);
    });
    await expect(backup.restore(id)).rejects.toThrow('swap failed');
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('original');
    expect((await fs.readdir(directory)).filter(name => name !== '.restic-rollback-owned')).toEqual(['mc-data']);
  });

  it('recovers the original data before publication and archives it after publication', async () => {
    await fs.writeFile(path.join(directory, '.restic-rollback-owned'), '');
    await fs.rename(live, pending);
    await recoverPendingRestore(directory);
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('original');
    await fs.rename(live, pending);
    await fs.outputFile(path.join(live, 'world/level.dat'), 'restored');
    await recoverPendingRestore(directory);
    await recoverPendingRestore(directory);
    const entries = (await fs.readdir(directory)).filter(name => name !== '.restic-rollback-owned');
    const archive = entries.find((name) => name.startsWith('mc-data.before-'));
    expect(entries).toHaveLength(2);
    expect(await fs.readFile(path.join(directory, archive!, 'world/level.dat'), 'utf8')).toBe('original');
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('restored');
  });
});
