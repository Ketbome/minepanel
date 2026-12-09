// Opt in with RESTIC_DOCKER_TEST=1 pnpm --filter ./backend test:e2e restic-restore --runInBand.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import * as fs from 'fs-extra';
import { ResticBackup } from '../src/server-management/restic-restore';

const docker = promisify(execFile);
const testWithDocker = process.env.RESTIC_DOCKER_TEST === '1' ? it : it.skip;

testWithDocker('restores trees produced by real restic backup . and backup /data', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'minepanel-restic-real-'));
  const project = 'mp-restic-' + randomUUID();
  const compose = (...args: string[]) => docker('docker', ['compose', '-p', project, ...args], { cwd: directory });
  const image = 'itzg/mc-backup:latest';
  try {
    const live = path.join(directory, 'mc-data');
    await fs.outputFile(path.join(live, 'original'), 'original');
    await fs.writeJson(path.join(directory, 'docker-compose.yml'), {
      services: { mc: { image }, backup: { image, working_dir: '/data',
        environment: { RESTIC_REPOSITORY: '/repo', RESTIC_PASSWORD: 'test-only' },
        volumes: ['source:/data', 'repo:/repo'] } },
      volumes: { source: {}, repo: {} },
    });
    const restic = (...args: string[]) => compose('run', '--rm', '--no-deps', '-T', '--entrypoint', 'restic', 'backup', ...args);
    const populate = (script: string) => compose('run', '--rm', '--no-deps', '-T', '--entrypoint', 'sh', 'backup', '-c', script);
    await populate('mkdir -p world data && printf world >world/level.dat && printf nested >data/plugin.bin');
    await restic('init');
    await restic('backup', '--host', 'survival', '--tag', 'relative', '.');
    await restic('backup', '--host', 'survival', '--tag', 'absolute', '/data');
    await populate('rm -r world');
    await restic('backup', '--host', 'survival', '--tag', 'relative-only-data', '.');
    const backup = new ResticBackup('survival', directory, directory, project);
    const snapshots = await backup.snapshots();
    const find = (tag: string) => snapshots.find(snapshot => snapshot.tags.includes(tag))!;
    expect(snapshots.every(snapshot => snapshot.paths.join() === '/data')).toBe(true);
    await backup.restore(find('relative').id);
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('world');
    expect(await fs.readFile(path.join(live, 'data/plugin.bin'), 'utf8')).toBe('nested');
    await expect(backup.restore(find('absolute').id)).rejects.toThrow('Choose how this snapshot');
    await backup.restore(find('absolute').id, 'absolute');
    expect(await fs.readFile(path.join(live, 'world/level.dat'), 'utf8')).toBe('world');
    expect(await fs.readFile(path.join(live, 'data/plugin.bin'), 'utf8')).toBe('nested');
    await expect(backup.restore(find('relative-only-data').id)).rejects.toThrow('Choose how this snapshot');
    await backup.restore(find('relative-only-data').id, 'relative');
    expect(await fs.readdir(live)).toEqual(['data']);
    expect(await fs.readFile(path.join(live, 'data/plugin.bin'), 'utf8')).toBe('nested');
  } finally {
    try { await compose('down', '--volumes'); } finally { await fs.remove(directory); }
  }
}, 240_000);
