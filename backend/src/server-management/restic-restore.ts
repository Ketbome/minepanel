import { BadRequestException, ConflictException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { withRestoreExclusion, publicationJournal, pendingDirectory } from 'src/common/fs/server-file-operations';
import { randomUUID } from 'node:crypto';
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

  async restore(id: string, layout?: string, validateConfig?: () => Promise<void>): Promise<{ previousData: string | null }> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new BadRequestException('Invalid snapshot ID');
    if (layout !== undefined && layout !== 'relative' && layout !== 'absolute') throw new BadRequestException('Invalid snapshot layout');
    return withRestoreExclusion(this.directory, async () => {
      await validateConfig?.();
      return this.restoreExclusive(id, layout);
    });
  }

  private async restoreExclusive(id: string, layout?: string): Promise<{ previousData: string | null }> {
    await this.requireStopped();
    const recovered = await recoverExclusive(this.directory);
    if (recovered === id) return { previousData };
    const snapshot = (await this.snapshots()).find((entry) => entry.id === id);
    if (!snapshot || snapshot.paths.length !== 1 || snapshot.paths[0] !== '/data') {
      throw new BadRequestException('Restore requires a snapshot of /data belonging to this server');
    }
    const live = path.join(this.directory, 'mc-data');
    const pending = path.join(this.directory, pendingDirectory);
    // Restic records /data for both "backup ." and "backup /data". Only the latter wraps the root.
    const listing = await this.runRestic(['ls', '--json', id, '/']);
    const nodes = listing.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.struct_type === 'node');
    const wrapped = nodes.length === 1 && nodes[0].path === '/data' && nodes[0].type === 'dir';
    if (wrapped && !layout) {
      throw new ConflictException({ code: 'RESTORE_LAYOUT_REQUIRED', message: 'Choose how this snapshot was created: . or /data' });
    }
    if (layout === 'absolute' && !wrapped) throw new BadRequestException('An absolute snapshot must contain exactly one data directory');
    if (!nodes.length) throw new BadRequestException('Snapshot contains no data directory');
    const stage = await fs.mkdtemp(path.join(this.directory, '.restic-'));
    try {
      const archive = path.join(this.directory, previousData);
      const marker = path.join(this.directory, retentionMarker);
      if (!(await fs.pathExists(marker))) {
        if (await fs.pathExists(archive)) throw new ConflictException('Move the existing mc-data.before-restore directory before enabling restore retention');
        await fs.writeFile(marker, '', { flag: 'wx' });
      }
      const mount = path.join(this.hostDirectory, path.basename(stage)) + ':/restore';
      await this.runRestic(['restore', id, '--target', '/restore/tree', '--verify'], ['-v', mount], 2 * 60 * 60 * 1000);
      const data = layout === 'absolute' ? path.join(stage, 'tree', 'data') : path.join(stage, 'tree');
      if (!(await fs.lstat(data)).isDirectory() || !(await fs.readdir(data)).length) throw new BadRequestException('Snapshot contains no data directory');
      await this.requireStopped();
      if (!(await fs.pathExists(live))) {
        await fs.rename(data, live);
        return { previousData: await fs.pathExists(archive) ? previousData : null };
      }
      const token = randomUUID();
      await fs.writeFile(path.join(data, '.restic-published-' + token), '', { flag: 'wx' });
      // Staging and the journal share a filesystem. Rename publishes the complete record atomically.
      const stagedJournal = path.join(stage, 'publication-token');
      await fs.writeFile(stagedJournal, JSON.stringify({ token, snapshotId: id }), { flag: 'wx' });
      await fs.rename(stagedJournal, path.join(this.directory, publicationJournal));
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
      await fs.remove(stage).catch(() => Logger.warn('Could not remove the restore staging directory', 'ResticBackup'));
    }
  }
}

// Recover the interruption window between the two renames before Docker can create a blank bind mount.
export async function recoverPendingRestore(directory: string): Promise<void> {
  await withRecoveredData(directory, async () => {});
}

export async function withRecoveredData<T>(directory: string, operation: () => Promise<T>): Promise<T> {
  return withRestoreExclusion(directory, async () => {
    await recoverExclusive(directory);
    return operation();
  });
}

async function recoverExclusive(directory: string): Promise<string | undefined> {
  const pending = path.join(directory, pendingDirectory);
  const live = path.join(directory, 'mc-data');
  const journal = path.join(directory, publicationJournal);
  const hasJournal = await fs.pathExists(journal);
  const hasPending = await fs.pathExists(pending);
  if (!hasPending && !hasJournal) return;

  let marker: string | undefined;
  let displaced: string | undefined;
  let snapshotId: string | undefined;
  if (hasJournal) {
    const record = await fs.readFile(journal, 'utf8');
    // Older journals contain only the UUID.
    const { token, snapshotId: savedId } = record.startsWith('{') ? JSON.parse(record) : { token: record };
    if (/^[a-f0-9]{64}$/.test(savedId)) snapshotId = savedId;
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token)) {
      throw new ConflictException('Restore publication journal is invalid; inspect the server directories before starting');
    }
    marker = path.join(live, '.restic-published-' + token);
    displaced = path.join(directory, '.restic-previous-' + token);
  }

  const published = marker && await fs.pathExists(marker);
  if (hasPending) {
    if (!(await fs.pathExists(live))) {
      await fs.rename(pending, live);
    } else if (!marker) {
      throw new ConflictException('Ambiguous pending restore: inspect mc-data and mc-data.restore-pending before starting');
    } else if (!published) {
      // Another process recreated the mount between renames. Preserve its files for inspection.
      await fs.rename(live, path.join(directory, 'mc-data.unpublished-' + randomUUID()));
      await fs.rename(pending, live);
    } else {
      if (!(await fs.pathExists(path.join(directory, retentionMarker)))) throw new ConflictException('Restore retention marker is missing');
      const archive = path.join(directory, previousData);
      if (await fs.pathExists(archive)) {
        if (await fs.pathExists(displaced)) throw new ConflictException('Unexpected previous rollback: inspect restore directories');
        await fs.rename(archive, displaced);
      }
      try {
        await fs.rename(pending, archive);
      } catch (error) {
        if (await fs.pathExists(displaced)) await fs.rename(displaced, archive);
        throw error;
      }
    }
  }
  if (marker) {
    if (published) await fs.remove(displaced);
    await fs.remove(journal);
    // Rotation has committed once the journal is gone. A marker cleanup issue must not
    // turn success into a failed response and prompt a second restore of the same data.
    await fs.remove(marker).catch(() => Logger.warn('Could not remove the completed restore marker', 'ResticBackup'));
    if (published) return snapshotId;
  }
}
