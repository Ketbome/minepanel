import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { withRestoreExclusion } from 'src/common/fs/server-file-operations';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'fs-extra';
import * as path from 'node:path';

const previousData = 'mc-data.before-restore';
const journalName = '.restic-publication';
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

  // mc-backup runs `restic backup` from /data with INCLUDES (default /data). A relative "."
  // stores the files without the /data prefix, although the snapshot paths still say /data.
  async restore(id: string, includes?: string): Promise<{ previousData: string | null }> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new BadRequestException('Invalid snapshot ID');
    const layout = includes?.trim() || '/data';
    if (layout !== '.' && layout !== '/data') throw new BadRequestException('Panel restore only supports the "." or "/data" backup includes');
    return withRestoreExclusion(this.directory, () => this.restoreExclusive(id, layout === '.'));
  }

  private async restoreExclusive(id: string, relative: boolean): Promise<{ previousData: string | null }> {
    await this.requireStopped();
    const snapshot = (await this.snapshots()).find((entry) => entry.id === id);
    if (!snapshot || snapshot.paths.length !== 1 || snapshot.paths[0] !== '/data') {
      throw new BadRequestException('Restore requires a snapshot of /data belonging to this server');
    }
    const live = path.join(this.directory, 'mc-data');
    const pending = path.join(this.directory, 'mc-data.restore-pending');
    await recoverExclusive(this.directory);
    const stage = await fs.mkdtemp(path.join(this.directory, '.restic-'));
    try {
      const archive = path.join(this.directory, previousData);
      const marker = path.join(this.directory, retentionMarker);
      if (!(await fs.pathExists(marker))) {
        if (await fs.pathExists(archive)) throw new ConflictException('Move the existing mc-data.before-restore directory before enabling restore retention');
        await fs.writeFile(marker, '', { flag: 'wx' });
      }
      const mount = path.join(this.hostDirectory, path.basename(stage)) + ':/restore';
      await this.runRestic(['restore', id, '--target', relative ? '/restore/data' : '/restore', '--verify'], ['-v', mount], 2 * 60 * 60 * 1000);
      const data = path.join(stage, 'data');
      const staged = await fs.readdir(stage);
      const contents = staged.length === 1 && staged[0] === 'data' && (await fs.lstat(data)).isDirectory() ? await fs.readdir(data) : [];
      // A lone nested "data" means the snapshot was taken with the other includes setting.
      if (!contents.length || (contents.length === 1 && contents[0] === 'data')) {
        throw new BadRequestException('Snapshot layout does not match the server backup includes setting');
      }
      if (relative) {
        // restic creates the target as root 0700; give it the live directory's owner and mode.
        const owner = await fs.stat(live).catch(() => null);
        if (owner) await fs.chown(data, owner.uid, owner.gid);
        await fs.chmod(data, owner ? owner.mode & 0o7777 : 0o755);
      }
      await this.requireStopped();
      if (!(await fs.pathExists(live))) {
        await fs.rename(data, live);
        return { previousData: await fs.pathExists(archive) ? previousData : null };
      }
      const token = randomUUID();
      await fs.writeFile(path.join(data, '.restic-published-' + token), '', { flag: 'wx' });
      // Link a complete journal into place. A crash while writing its token leaves only staging.
      const stagedJournal = path.join(stage, 'publication-token');
      await fs.writeFile(stagedJournal, token, { flag: 'wx' });
      await fs.link(stagedJournal, path.join(this.directory, journalName));
      try {
        await fs.rename(live, pending);
        await fs.rename(data, live);
      } catch (error) {
        await recoverExclusive(this.directory);
        throw error;
      }
      await recoverExclusive(this.directory);
      return { previousData };
    } finally {
      await fs.remove(stage);
    }
  }
}

// Recover the interruption window between the two renames before Docker can create a blank bind mount.
export async function recoverPendingRestore(directory: string): Promise<void> {
  return withRestoreExclusion(directory, () => recoverExclusive(directory));
}

async function recoverExclusive(directory: string): Promise<void> {
  const pending = path.join(directory, 'mc-data.restore-pending');
  const live = path.join(directory, 'mc-data');
  const journal = path.join(directory, journalName);
  const hasJournal = await fs.pathExists(journal);
  const hasPending = await fs.pathExists(pending);
  if (!hasPending && !hasJournal) return;

  let marker: string | undefined;
  if (hasJournal) {
    const token = await fs.readFile(journal, 'utf8');
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token)) {
      throw new ConflictException('Restore publication journal is invalid; inspect the server directories before starting');
    }
    marker = path.join(live, '.restic-published-' + token);
  }

  if (hasPending) {
    if (!(await fs.pathExists(live))) {
      await fs.rename(pending, live);
    } else if (!marker) {
      throw new ConflictException('Ambiguous pending restore: inspect mc-data and mc-data.restore-pending before starting');
    } else if (!(await fs.pathExists(marker))) {
      // Another process recreated the mount between renames. Preserve its files for inspection.
      await fs.rename(live, path.join(directory, 'mc-data.unpublished-' + randomUUID()));
      await fs.rename(pending, live);
    } else {
      if (!(await fs.pathExists(path.join(directory, retentionMarker)))) throw new ConflictException('Restore retention marker is missing');
      const archive = path.join(directory, previousData);
      await fs.remove(archive);
      await fs.rename(pending, archive);
    }
  }
  if (marker) {
    await fs.remove(marker);
    await fs.remove(journal);
  }
}
