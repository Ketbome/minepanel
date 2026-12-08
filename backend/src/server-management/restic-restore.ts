import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'fs-extra';
import * as path from 'node:path';

const previousData = 'mc-data.before-restore';
const retentionMarker = '.restic-rollback-owned';

const docker = promisify(execFile);

export class ResticBackup {
  constructor(private readonly serverId: string, private readonly directory: string, private readonly hostDirectory: string, private readonly project?: string) {}

  private async compose(args: string[], timeout: number): Promise<string> {
    const prefix = this.project ? ['compose', '-p', this.project] : ['compose'];
    try {
      const { stdout } = await docker('docker', [...prefix, ...args], { cwd: this.directory, timeout, maxBuffer: 10 * 1024 * 1024 });
      return stdout;
    } catch {
      throw new ServiceUnavailableException('Could not access the backup repository or Docker service');
    }
  }

  private runRestic(args: string[], mounts: string[] = [], timeout = 120_000): Promise<string> {
    // Replace the live /data mount with a scratch volume even for read-only queries.
    return this.compose(['run', '--rm', '--no-deps', '-T', '-v', '/data', ...mounts, '--entrypoint', 'restic', 'backup', ...args], timeout);
  }

  async snapshots() {
    const output = await this.runRestic(['snapshots', '--json', '--host', this.serverId]);
    const rows: { id: string; short_id?: string; time: string; paths: string[]; tags?: string[]; hostname: string }[] = JSON.parse(output);
    return rows.filter((row) => row.hostname === this.serverId && Array.isArray(row.paths) && /^[a-f0-9]{64}$/.test(row.id))
      .map((row) => ({ id: row.id, shortId: row.short_id || row.id.slice(0, 8), time: row.time, paths: row.paths, tags: row.tags ?? [], hostname: row.hostname }));
  }

  private async requireStopped(): Promise<void> {
    if ((await this.compose(['ps', '-aq', 'mc'], 15_000)).trim()) {
      throw new ConflictException('Stop the server from the panel before restoring a snapshot');
    }
  }

  async restore(id: string): Promise<{ previousData: string | null }> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new BadRequestException('Invalid snapshot ID');
    await this.requireStopped();
    const snapshot = (await this.snapshots()).find((entry) => entry.id === id);
    if (!snapshot || snapshot.paths.length !== 1 || snapshot.paths[0] !== '/data') {
      throw new BadRequestException('Restore requires a snapshot of /data belonging to this server');
    }
    const live = path.join(this.directory, 'mc-data');
    const pending = path.join(this.directory, 'mc-data.restore-pending');
    await recoverPendingRestore(this.directory);
    const stage = await fs.mkdtemp(path.join(this.directory, '.restic-'));
    try {
      const archive = path.join(this.directory, previousData);
      const marker = path.join(this.directory, retentionMarker);
      if (!(await fs.pathExists(marker))) {
        if (await fs.pathExists(archive)) throw new ConflictException('Move the existing mc-data.before-restore directory before enabling restore retention');
        await fs.writeFile(marker, '', { flag: 'wx' });
      }
      const mount = path.join(this.hostDirectory, path.basename(stage)) + ':/restore';
      await this.runRestic(['restore', id, '--target', '/restore', '--verify'], ['-v', mount], 2 * 60 * 60 * 1000);
      const data = path.join(stage, 'data');
      if (!(await fs.lstat(data)).isDirectory() || !(await fs.readdir(data)).length) throw new BadRequestException('Snapshot contains no data directory');
      await this.requireStopped();
      if (!(await fs.pathExists(live))) {
        await fs.rename(data, live);
        return { previousData: await fs.pathExists(archive) ? previousData : null };
      }
      await fs.rename(live, pending);
      try {
        await fs.rename(data, live);
      } catch (error) {
        await fs.rename(pending, live);
        throw error;
      }
      await recoverPendingRestore(this.directory);
      return { previousData };
    } finally {
      await fs.remove(stage);
    }
  }
}

// Recover the interruption window between the two renames before Docker can create a blank bind mount.
export async function recoverPendingRestore(directory: string): Promise<void> {
  const pending = path.join(directory, 'mc-data.restore-pending');
  if (!(await fs.pathExists(pending))) return;
  const live = path.join(directory, 'mc-data');
  if (await fs.pathExists(live)) {
    const archive = path.join(directory, previousData);
    if (!(await fs.pathExists(path.join(directory, retentionMarker)))) throw new ConflictException('Restore retention marker is missing');
    await fs.remove(archive);
    await fs.rename(pending, archive);
  } else {
    await fs.rename(pending, live);
  }
}
