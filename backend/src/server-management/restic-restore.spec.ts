import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as fs from 'fs-extra';
import { FilesService } from 'src/files/files.service';
import { ResticBackup, recoverPendingRestore } from './restic-restore';

jest.mock('node:child_process', () => ({
  ...jest.requireActual('node:child_process'),
  execFile: Object.assign(jest.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: jest.fn() }),
}));

const docker = promisify(execFile) as unknown as jest.Mock;
const id = 'a'.repeat(64);
const snapshot = { id, time: '2026-01-02', paths: ['/data'], hostname: 'survival' };

describe('restic restore', () => {
  let root: string;
  let directory: string;
  let backup: ResticBackup;
  let live: string;
  let pending: string;
  let restoreTo: (stage: string) => Promise<void>;
  let containers: string[];
  let snapshots: object[];
  let treeNodes: object[];

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(tmpdir(), 'minepanel-restic-'));
    directory = path.join(root, 'survival');
    live = path.join(directory, 'mc-data');
    pending = path.join(directory, 'mc-data.restore-pending');
    await fs.outputFile(path.join(live, 'world/level.dat'), 'original');
    backup = new ResticBackup('survival', directory, '/host/survival', 'minepanel-survival');
    containers = [];
    snapshots = [snapshot];
    treeNodes = [{ path: '/world', type: 'dir', struct_type: 'node' }];
    restoreTo = (stage) => fs.outputFile(path.join(stage, 'tree/world/level.dat'), 'restored');
    docker.mockReset().mockImplementation(async (_command, args: string[]) => {
      if (args.includes('ps')) return { stdout: containers.shift() ?? '' };
      if (args.includes('snapshots')) return { stdout: JSON.stringify(snapshots) };
      if (args.includes('ls')) return { stdout: treeNodes.map(row => JSON.stringify(row)).join('\n') };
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
    await fs.remove(root);
  });

  it('publishes verified snapshot data and preserves the original directory', async () => {
    const { previousData } = await backup.restore(id);
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('restored');
    expect(await fs.readFile(path.join(directory, previousData!, 'world/level.dat'), 'utf8')).toBe('original');
    expect(((await fs.readdir(directory)).filter(name => name !== '.restic-rollback-owned')).sort()).toEqual(['mc-data', previousData]);
    const restore = docker.mock.calls.find(([, args]) => args.includes('restore'));
    expect(restore[0]).toBe('docker');
    expect(restore[1]).toEqual(expect.arrayContaining(['--no-deps', '--verify', '--target', '/restore/tree', id, 'backup']));
    expect(restore[2].cwd).toBe(directory);
  });

  it('requires explicit layout for a sole data directory and preserves excluded sibling layouts', async () => {
    await expect(backup.restore(id, 'absolute')).rejects.toThrow('exactly one data directory');
    await expect(backup.restore(id, 'guess')).rejects.toThrow('Invalid snapshot layout');
    treeNodes = [{ path: '/data', type: 'dir', struct_type: 'node' }];
    restoreTo = (stage) => fs.outputFile(path.join(stage, 'tree/data/world/level.dat'), 'wrapped');
    await expect(backup.restore(id)).rejects.toThrow('Choose how this snapshot');
    expect(docker.mock.calls.some(([, args]) => args.includes('restore'))).toBe(false);
    await backup.restore(id, 'absolute');
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('wrapped');
    await backup.restore(id, 'relative');
    expect(await fs.readFile(path.join(live, 'data/world/level.dat'), 'utf8')).toBe('wrapped');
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
      await fs.outputFile(path.join(stage, 'tree/world/level.dat'), 'partial');
      throw new Error('repository unavailable');
    };
    await expect(backup.restore(id)).rejects.toThrow(ServiceUnavailableException);
    expect((await fs.readdir(directory)).filter(name => name !== '.restic-rollback-owned')).toEqual(['mc-data']);
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('original');
  });

  it('rejects an empty snapshot before moving live data', async () => {
    restoreTo = (stage) => fs.ensureDir(path.join(stage, 'tree'));
    await expect(backup.restore(id)).rejects.toThrow(BadRequestException);
    expect((await fs.readdir(directory)).filter(name => name !== '.restic-rollback-owned')).toEqual(['mc-data']);
  });

  it('rolls back a failure between the two directory swaps', async () => {
    const rename = jest.requireActual('node:fs/promises').rename;
    jest.spyOn(jest.requireActual<typeof fs>('fs-extra'), 'rename').mockImplementation(async (source, target) => {
      if (path.basename(String(source)) === 'tree' && target === live) throw new Error('swap failed');
      await rename(source, target);
    });
    await expect(backup.restore(id)).rejects.toThrow('swap failed');
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('original');
    expect((await fs.readdir(directory)).filter(name => name !== '.restic-rollback-owned')).toEqual(['mc-data']);
  });

  it('leaves ambiguous legacy directories intact when publication cannot be verified', async () => {
    await fs.rename(live, pending);
    await fs.outputFile(path.join(live, 'plugins/config'), 'partial');
    await expect(recoverPendingRestore(directory)).rejects.toThrow(ConflictException);
    expect(await fs.readFile(path.join(pending, 'world/level.dat'), 'utf8')).toBe('original');
    expect(await fs.readFile(path.join(live, 'plugins/config'), 'utf8')).toBe('partial');
    await fs.remove(live);
    await recoverPendingRestore(directory);
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('original');
  });

  it('restores the original and saves a recreated directory after publication failure', async () => {
    const rename = jest.requireActual('node:fs/promises').rename;
    jest.spyOn(jest.requireActual<typeof fs>('fs-extra'), 'rename').mockImplementation(async (source, target) => {
      if (path.basename(String(source)) === 'tree' && target === live) {
        await fs.outputFile(path.join(live, 'plugins/config'), 'partial');
        throw new Error('destination appeared');
      }
      await rename(source, target);
    });
    await expect(backup.restore(id)).rejects.toThrow('destination appeared');
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('original');
    const unexpected = (await fs.readdir(directory)).find(name => name.startsWith('mc-data.unpublished-'));
    expect(await fs.readFile(path.join(directory, unexpected!, 'plugins/config'), 'utf8')).toBe('partial');
    expect(await fs.pathExists(pending)).toBe(false);
    expect(await fs.pathExists(path.join(directory, '.restic-publication'))).toBe(false);
  });

  it('allows concurrent recovery requests to archive a verified publication exactly once', async () => {
    const rename = jest.requireActual('node:fs/promises').rename;
    const archive = path.join(directory, 'mc-data.before-restore');
    const interrupted = jest.spyOn(jest.requireActual<typeof fs>('fs-extra'), 'rename').mockImplementation(async (source, target) => {
      if (source === pending && target === archive) throw new Error('interrupted');
      await rename(source, target);
    });
    await expect(backup.restore(id)).rejects.toThrow('interrupted');
    interrupted.mockRestore();
    await Promise.all([recoverPendingRestore(directory), recoverPendingRestore(directory)]);
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('restored');
    expect(await fs.readFile(path.join(archive, 'world/level.dat'), 'utf8')).toBe('original');
    expect(await fs.readdir(live)).toEqual(['world']);
  });

  it('returns success when rotation committed and only removal of the completed marker failed', async () => {
    const remove = jest.requireActual('fs-extra').remove;
    jest.spyOn(jest.requireActual<typeof fs>('fs-extra'), 'remove').mockImplementation(async file => {
      if (path.basename(String(file)).startsWith('.restic-published-')) throw new Error('cleanup failed');
      await remove(file);
    });
    const { previousData } = await backup.restore(id);
    expect(await fs.readFile(path.join(directory, previousData!, 'world/level.dat'), 'utf8')).toBe('original');
    expect(await fs.pathExists(path.join(directory, '.restic-publication'))).toBe(false);
  });

  it('keeps the previous rollback through failed rotation and recovers a retry without restoring twice', async () => {
    const archive = path.join(directory, 'mc-data.before-restore');
    await backup.restore(id);
    await fs.outputFile(path.join(live, 'world/level.dat'), 'changed since first restore');
    const actualRename = jest.requireActual('node:fs/promises').rename;
    const rename = jest.spyOn(jest.requireActual<typeof fs>('fs-extra'), 'rename').mockImplementation(async (source, target) => {
      if (source === pending && target === archive) throw new Error('rotation failed');
      await actualRename(source, target);
    });
    await expect(backup.restore(id)).rejects.toThrow('rotation failed');
    expect(await fs.readFile(path.join(archive, 'world/level.dat'), 'utf8')).toBe('original');
    rename.mockRestore();
    restoreTo = async () => { throw new Error('must not extract again'); };
    expect(await backup.restore(id)).toEqual({ previousData: 'mc-data.before-restore' });
    expect(await fs.readFile(path.join(archive, 'world/level.dat'), 'utf8')).toBe('changed since first restore');
    expect((await fs.readdir(directory)).sort()).toEqual(['.restic-rollback-owned', 'mc-data', 'mc-data.before-restore']);
  });

  it('rejects file writes through direct and root aliases left by an interrupted publication', async () => {
    const files = new FilesService({ get: () => root } as any);
    await fs.rename(live, pending);
    await expect(files.writeFile('survival', 'plugins/x', 'lost')).rejects.toThrow('interrupted restore');
    await expect(files.writeFile('_root', 'survival/mc-data/x', 'lost', true)).rejects.toThrow('interrupted restore');
    expect(await fs.pathExists(live)).toBe(false);
    await recoverPendingRestore(directory);
    await files.writeFile('survival', 'plugins/x', 'saved');
    expect(await fs.readFile(path.join(live, 'plugins/x'), 'utf8')).toBe('saved');
  });

  it('drains an admitted root-alias write and excludes writes and completed uploads during restore', async () => {
    const files = new FilesService({ get: () => root } as any);
    await fs.ensureSymlink(live, path.join(root, 'alias'), 'dir');
    let releaseWrite: () => void;
    let enteredWrite: () => void;
    const entered = new Promise<void>(resolve => { enteredWrite = resolve; });
    const allowed = new Promise<void>(resolve => { releaseWrite = resolve; });
    const writeFile = jest.requireActual('node:fs/promises').writeFile;
    jest.spyOn(jest.requireActual<typeof fs>('fs-extra'), 'writeFile').mockImplementation(async (file, data, options) => {
      if (String(file).endsWith('notes.txt')) {
        enteredWrite();
        await allowed;
      }
      await writeFile(file, data, options);
    });
    const write = files.writeFile('_root', 'alias/notes.txt', 'saved', true);
    await entered;
    const restore = backup.restore(id);
    expect(docker).not.toHaveBeenCalled();
    await expect(files.createDirectory('survival', 'plugins')).rejects.toThrow(ConflictException);
    await expect(files.rename('_root', 'alias/notes.txt', 'moved', true)).rejects.toThrow(ConflictException);
    await expect(files.deleteFile('survival', 'world/level.dat')).rejects.toThrow(ConflictException);
    await expect(files.saveUpload('survival', 'plugins/config', path.join(root, 'upload'))).rejects.toThrow(ConflictException);
    await files.createDirectory('other', 'unrelated', true);
    releaseWrite();
    await write;
    const { previousData } = await restore;
    expect(await fs.readFile(path.join(directory, previousData!, 'notes.txt'), 'utf8')).toBe('saved');
    await files.writeFile('survival', 'after.txt', 'allowed');
    expect(await fs.readFile(path.join(live, 'after.txt'), 'utf8')).toBe('allowed');
  });
});
