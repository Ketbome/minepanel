import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { withRestoreExclusion } from 'src/common/fs/server-file-operations';
import { assertContained } from 'src/common/fs/contained-path';
import { DockerComposeService } from 'src/docker-compose/docker-compose.service';
import { ServerStoreService } from 'src/docker-compose/server-store.service';
import { ServerManagementService } from 'src/server-management/server-management.service';
import { copyPrefix, MAX_METADATA_BYTES, parseSaveQuery, readSnapshot, Snapshot, SNAPSHOT_ID, snapshotInfo, validFile, validWorld } from './bedrock-snapshot';

const runDocker = promisify(execFile);
const SERVER_ID = /^[a-zA-Z0-9_-]+$/;
type Operation =
  | { type: 'hold'; id: string; container: string; startedAt: string }
  | { type: 'restore'; id: string; world: string; hadPrevious?: boolean };
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const exists = (file: string) => fs.lstat(file).then(() => true, (error) => { if (absent(error)) return false; throw error; });

async function syncDirectory(dir: string) {
  const handle = await fs.open(dir, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

// Writes and recursive removals must use the intended directory, even when an internal symlink
// still resolves inside mc-data. Missing trailing components are safe for staging.
async function checkedPath(root: string, ...parts: string[]): Promise<string> {
  const target = path.join(root, ...parts);
  await assertContained(root, target);
  let parent = root;
  for (const part of path.relative(root, target).split(path.sep).filter(Boolean)) {
    parent = path.join(parent, part);
    const st = await fs.lstat(parent).catch((error) => { if (absent(error)) return null; throw error; });
    if (!st) break;
    if (st.isSymbolicLink()) throw new BadRequestException('Unexpected link in Bedrock backup path');
  }
  return target;
}

@Injectable()
export class BedrockBackupsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BedrockBackupsService.name);
  private readonly servers: string;
  private readonly journals: string;
  private recovery?: NodeJS.Timeout;
  private recoveryRun?: Promise<void>;
  private readonly pending = new Set<string>();

  constructor(config: ConfigService, private readonly store: ServerStoreService, private readonly management: ServerManagementService, private readonly compose: DockerComposeService) {
    this.servers = config.getOrThrow<string>('serversDir');
    this.journals = path.join(path.dirname(config.getOrThrow<{ path: string }>('database').path), 'bedrock-backup-state');
  }

  async onApplicationBootstrap() {
    const files = await fs.readdir(this.journals).catch((error) => { if (absent(error)) return []; throw error; });
    for (const file of files) {
      const id = file.replace(/\.json$/, '');
      if (file === id + '.json' && SERVER_ID.test(id)) {
        this.pending.add(id);
        this.management.setWorldRestorePending(id, true);
      }
    }
    // A disconnected daemon can take seconds per server. Fence affected worlds immediately
    // and let the rest of the panel boot while recovery proceeds.
    void this.retryRecovery();
    this.recovery = setInterval(() => { void this.retryRecovery(); }, 30_000);
    this.recovery.unref();
  }

  onModuleDestroy() { clearInterval(this.recovery); }

  private retryRecovery(): Promise<void> {
    if (!this.recoveryRun) this.recoveryRun = this.recoverPending().finally(() => { this.recoveryRun = undefined; });
    return this.recoveryRun;
  }

  private async recoverPending() {
    for (const id of this.pending) {
      const release = this.management.acquireWorldOperation(id, true);
      if (!release) continue;
      try {
        await withRestoreExclusion(path.join(this.servers, id), () => this.recover(id));
      } catch {
        this.logger.error(`Bedrock backup recovery pending for ${id}`);
      } finally {
        release();
      }
    }
  }

  private async requireServer(id: string) {
    if (!SERVER_ID.test(id)) throw new BadRequestException('Invalid server ID');
    await checkedPath(this.servers, id);
    const config = await this.store.readConfig(id);
    if (!config) throw new NotFoundException('Server not found');
    if (config.edition !== 'BEDROCK') throw new BadRequestException('Bedrock world backups require a Bedrock server');
    return config;
  }

  private root(id: string) { return checkedPath(path.join(this.servers, id), 'backups', 'bedrock'); }
  private async data(id: string) {
    const config = await this.requireServer(id);
    if (!this.compose.usesPanelWorldMount(config)) throw new ConflictException('Bedrock world snapshots require the managed mc-data mount without custom world mounts');
    return checkedPath(path.join(this.servers, id), 'mc-data');
  }
  private marker(id: string) { return path.join(this.journals, id + '.json'); }

  private async remember(id: string, operation: Operation) {
    const firstCreated = await fs.mkdir(this.journals, { recursive: true, mode: 0o700 });
    const existingAncestor = path.dirname(firstCreated ?? this.journals);
    for (let dir = path.dirname(this.journals); ; dir = path.dirname(dir)) {
      await syncDirectory(dir);
      if (dir === existingAncestor) break;
    }
    const tmp = this.marker(id) + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(operation), { mode: 0o600, flush: true });
    await fs.rename(tmp, this.marker(id));
    await syncDirectory(this.journals);
    this.pending.add(id);
    if (operation.type === 'restore') this.management.setWorldRestorePending(id, true);
  }

  private async forget(id: string) {
    await fs.rm(this.marker(id), { force: true });
    await syncDirectory(this.journals);
    this.pending.delete(id);
    this.management.setWorldRestorePending(id, false);
  }

  // The pointer is panel-owned metadata beside SQLite. Only the exact rollback it
  // identifies may be pruned; similarly named folders can belong to the operator.
  private async retainPrevious(id: string, operationId: string, worlds: string) {
    const pointer = path.join(this.journals, id + '.previous');
    const last = await fs.readFile(pointer, 'utf8').catch((error) => { if (absent(error)) return null; throw error; });
    if (last !== null && last !== operationId) {
      if (!SNAPSHOT_ID.test(last)) throw new Error('Invalid Bedrock rollback metadata');
      const previousStage = await checkedPath(worlds, '.restore-' + last);
      const previousWorld = await checkedPath(worlds, '.restore-' + last, 'previous');
      await fs.rm(previousWorld, { recursive: true, force: true });
      await fs.rmdir(previousStage).catch((error) => {
        if (!absent(error) && (error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error;
      });
      await syncDirectory(worlds);
    }
    const tmp = pointer + '.tmp';
    await fs.writeFile(tmp, operationId, { mode: 0o600, flush: true });
    await fs.rename(tmp, pointer);
    await syncDirectory(this.journals);
  }

  private async recover(id: string) {
    const marker = await fs.readFile(this.marker(id), 'utf8').catch((error) => { if (absent(error)) return null; throw error; });
    if (marker === null) return this.forget(id); // Retry a journal unlink whose directory sync failed.
    const op: Operation = JSON.parse(marker);
    if (!SNAPSHOT_ID.test(op.id)) throw new Error('Invalid Bedrock recovery state');
    if (op.type === 'hold') {
      const active = await this.management.getBackupContainer(id);
      if (active?.id === op.container && active.startedAt === op.startedAt && active.status === 'running') {
        await this.resume(op.container);
      } else if (active?.id === op.container && active.startedAt === op.startedAt && active.status !== 'exited' && active.status !== 'dead') {
        throw new ConflictException('Waiting for Bedrock to resume');
      }
      const root = await this.root(id);
      await fs.rm(await checkedPath(root, '.partial-' + op.id), { recursive: true, force: true });
    } else if (op.type === 'restore' && validWorld(op.world)) {
      this.management.setWorldRestorePending(id, true);
      await this.requireStopped(id);
      const data = await this.data(id);
      const target = await checkedPath(data, 'worlds', op.world);
      const stage = await checkedPath(data, 'worlds', '.restore-' + op.id);
      const old = await checkedPath(data, 'worlds', '.restore-' + op.id, 'previous');
      // After installation the staged "new" directory is gone. If both it and a target
      // appeared before recovery, an external writer recreated the target: keep both worlds.
      let installedWithPrevious = false;
      if (await exists(old)) {
        if (!(await exists(target))) {
          await fs.rename(old, target);
        } else if (await exists(path.join(stage, 'new'))) {
          throw new ConflictException('Restore recovery found a competing world. Move it aside while the server is stopped, then retry.');
        } else {
          installedWithPrevious = true;
        }
      } else if (op.hadPrevious && !(await exists(target))) {
        throw new ConflictException('Restore recovery cannot locate the previous world');
      }
      if (await exists(stage)) await syncDirectory(stage);
      const worlds = path.dirname(target);
      await syncDirectory(worlds);
      if (installedWithPrevious) {
        // Both the installed world and its rollback must be durable before retiring the older rollback.
        await this.retainPrevious(id, op.id, worlds);
      } else {
        await fs.rm(stage, { recursive: true, force: true });
        await syncDirectory(worlds);
      }
    } else {
      throw new Error('Invalid Bedrock recovery state');
    }
    await this.forget(id);
  }

  private async command(container: string, command: string) {
    await runDocker('docker', ['exec', container, 'entrypoint-demoter', '--match', '/data', 'send-command', command], { timeout: 5000, maxBuffer: 4096 })
      .catch(() => { throw new ServiceUnavailableException('Could not deliver Bedrock save command'); });
  }

  private async logs(container: string, since: string) {
    const { stdout, stderr } = await runDocker('docker', ['logs', '--since', since, '--tail', '512', container], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 })
      .catch(() => { throw new ServiceUnavailableException('Could not read Bedrock save status'); });
    return stdout + '\n' + stderr;
  }

  private async saveStatus(container: string, command: 'save hold' | 'save resume', pattern: RegExp) {
    const since = new Date().toISOString();
    await this.command(container, command);
    const deadline = Date.now() + 5000;
    do {
      await delay(150);
      const match = pattern.exec(await this.logs(container, since));
      if (match) return match[1];
    } while (Date.now() < deadline);
    throw new ServiceUnavailableException('Timed out waiting for Bedrock save confirmation');
  }

  private async resume(container: string) {
    // If the panel stopped after BDS resumed but before journal cleanup, BDS reports idle.
    await this.saveStatus(container, 'save resume', /^\[[^\]\r\n]+ (?:INFO|ERROR)\] (Changes to the world are resumed\.|A previous save has not been completed\.)\r?$/m);
  }

  private async savedFiles(container: string) {
    const since = new Date().toISOString();
    const deadline = Date.now() + 30_000;
    do {
      await this.command(container, 'save query');
      await delay(500);
      const manifest = parseSaveQuery(await this.logs(container, since));
      if (manifest) return manifest;
    } while (Date.now() < deadline);
    throw new ServiceUnavailableException('Timed out waiting for Bedrock save manifest');
  }

  // BDS's manifest is authoritative for LevelDB. Structures and pack activation files can
  // exist alongside it in the world folder without being listed by the engine.
  private async worldFiles(data: string, world: string, saved: Array<{ path: string; size: number }>) {
    const listed = new Set(saved.map((f) => f.path));
    const files = saved.map((f) => ({ ...f, extra: false }));
    const visit = async (relative: string) => {
      const dir = await checkedPath(data, 'worlds', world, relative);
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const rel = path.join(relative, entry.name);
        if (rel === 'db' || listed.has(rel)) continue;
        if (!validFile({ path: rel, size: 0 })) throw new BadRequestException('Unsupported Bedrock world file name');
        if (entry.isDirectory()) {
          await visit(rel);
        } else if (entry.isFile()) {
          const stats = await fs.lstat(await checkedPath(data, 'worlds', world, rel));
          files.push({ path: rel, size: stats.size, extra: true });
        } else {
          throw new BadRequestException('Unexpected link or special file in Bedrock world');
        }
      }
    };
    await visit('');
    return files;
  }

  async list(id: string) {
    await this.requireServer(id);
    const root = await this.root(id);
    const names = await fs.readdir(root).catch((error) => { if (absent(error)) return []; throw error; });
    const snapshots = [];
    for (const name of names.filter((n) => SNAPSHOT_ID.test(n))) {
      try {
        snapshots.push(snapshotInfo(await readSnapshot(root, name)));
      } catch {
        this.logger.warn(`Skipping unreadable Bedrock snapshot ${name} for ${id}`);
      }
    }
    return snapshots.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async remove(id: string, snapshotId: string) {
    await this.requireServer(id);
    if (!SNAPSHOT_ID.test(snapshotId)) throw new BadRequestException('Invalid snapshot ID');
    const release = this.management.acquireWorldOperation(id);
    if (!release) throw new ConflictException('Another server operation is in progress');
    try {
      await withRestoreExclusion(path.join(this.servers, id), async () => {
        const root = await this.root(id);
        const snapshot = await checkedPath(root, snapshotId);
        await readSnapshot(root, snapshotId).catch((error) => { if (absent(error)) throw new NotFoundException('Snapshot not found'); throw error; });
        // Keep metadata until the payload is gone so an interrupted removal stays visible and retryable.
        await fs.rm(await checkedPath(snapshot, 'world'), { recursive: true, force: true });
        await syncDirectory(snapshot);
        await fs.unlink(path.join(snapshot, 'metadata.json'));
        await fs.rmdir(snapshot);
        await syncDirectory(root);
      });
    } finally { release(); }
  }

  async create(id: string) {
    await this.requireServer(id);
    const release = this.management.acquireWorldOperation(id, true);
    if (!release) throw new ConflictException('Another server operation is in progress');
    try {
      return await withRestoreExclusion(path.join(this.servers, id), () => this.createExclusive(id));
    } finally { release(); }
  }

  private async createExclusive(id: string) {
    if (this.pending.has(id)) await this.recover(id);
    const data = await this.data(id);
    const active = await this.management.getBackupContainer(id);
    if (active && !active.usesPanelWorldMount) throw new ConflictException('Container uses a custom Bedrock world mount');
    if (active?.status !== 'running') throw new ConflictException('Start the Bedrock server to back up its live world');
    const root = await this.root(id);
    await fs.mkdir(root, { recursive: true });
    const snapshotId = randomUUID();
    const stage = await checkedPath(root, '.partial-' + snapshotId);
    await fs.mkdir(stage, { mode: 0o700 });
    let snap: Snapshot;
    try {
      await this.remember(id, { type: 'hold', id: snapshotId, container: active.id, startedAt: active.startedAt });
      const status = await this.saveStatus(active.id, 'save hold', /^\[[^\]\r\n]+ (?:INFO|ERROR)\] (Saving\.\.\.|The command is already running)\.?\r?$/m);
      if (status !== 'Saving...') {
        // Another operator owns this hold. Clean our staging without resuming their save.
        await this.forget(id);
        throw new ConflictException('Bedrock is already saving');
      }
      const { world, files } = await this.savedFiles(active.id);
      snap = { id: snapshotId, world, createdAt: new Date().toISOString(), bytes: 0, files: [] };
      for (const file of await this.worldFiles(data, world, files)) {
        const source = await checkedPath(data, 'worlds', world, file.path);
        const sha256 = await copyPrefix(data, source, path.join(stage, 'world', file.path), file.size, undefined, file.extra);
        snap.files.push({ path: file.path, size: file.size, sha256 });
        snap.bytes += file.size;
      }
      const metadata = JSON.stringify(snap);
      if (Buffer.byteLength(metadata) > MAX_METADATA_BYTES) throw new BadRequestException('Bedrock world manifest exceeds the snapshot size limit');
      await fs.writeFile(path.join(stage, 'metadata.json'), metadata, { flag: 'wx' });
      const stillActive = await this.management.getBackupContainer(id);
      if (stillActive?.id !== active.id || stillActive.startedAt !== active.startedAt || stillActive.status !== 'running') {
        throw new ConflictException('The Bedrock server restarted during backup');
      }
      await this.resume(active.id);
      await fs.rename(stage, path.join(root, snapshotId));
      await this.forget(id);
    } catch (error) {
      if (this.pending.has(id)) await this.recover(id);
      else await fs.rm(stage, { recursive: true, force: true });
      throw error;
    }
    return snapshotInfo(snap);
  }

  private async requireStopped(id: string) {
    const found = await this.management.getBackupContainer(id);
    if (found && !found.usesPanelWorldMount) throw new ConflictException('Container uses a custom Bedrock world mount');
    if (found && !['exited', 'created', 'dead'].includes(found.status)) throw new ConflictException('Stop the Bedrock server before restoring');
  }

  async restore(id: string, snapshotId: string) {
    await this.requireServer(id);
    if (!SNAPSHOT_ID.test(snapshotId)) throw new BadRequestException('Invalid snapshot ID');
    const release = this.management.acquireWorldOperation(id, true);
    if (!release) throw new ConflictException('Another server operation is in progress');
    try {
      return await withRestoreExclusion(path.join(this.servers, id), () => this.restoreExclusive(id, snapshotId));
    } finally { release(); }
  }

  private async restoreExclusive(id: string, snapshotId: string) {
    if (this.pending.has(id)) await this.recover(id);
    await this.requireStopped(id);
    const data = await this.data(id);
    const root = await this.root(id);
    await checkedPath(root, snapshotId);
    const snapshot = await readSnapshot(root, snapshotId).catch((error) => { if (absent(error)) throw new NotFoundException('Snapshot not found'); throw error; });
    const worlds = await checkedPath(data, 'worlds');
    // A world restore may follow a data clear. Recreate the parent under the game
    // mount and give it the same ownership as the other game-managed directories.
    if (!(await exists(worlds))) {
      const owner = await fs.stat(data);
      await fs.mkdir(worlds);
      if (process.getuid() !== owner.uid || process.getgid() !== owner.gid) await fs.chown(worlds, owner.uid, owner.gid);
      await syncDirectory(data);
    }
    const target = await checkedPath(data, 'worlds', snapshot.world);
    const hadPrevious = await exists(target);
    const owner = await fs.stat(hadPrevious ? target : worlds);
    const stageId = randomUUID();
    const stage = await checkedPath(data, 'worlds', '.restore-' + stageId);
    const replacement = path.join(stage, 'new');
    const previousPath = hadPrevious ? path.posix.join('mc-data', 'worlds', '.restore-' + stageId, 'previous') : null;
    await this.remember(id, { type: 'restore', id: stageId, world: snapshot.world, hadPrevious });
    try {
      await fs.mkdir(stage, { mode: 0o700 });
      await fs.mkdir(replacement);
      for (const file of snapshot.files) {
        const source = await checkedPath(root, snapshotId, 'world', file.path);
        const dest = await checkedPath(data, 'worlds', '.restore-' + stageId, 'new', file.path);
        const digest = await copyPrefix(root, source, dest, file.size, owner, true);
        if (digest !== file.sha256) throw new BadRequestException('Snapshot checksum mismatch');
      }
      // BDS also needs write access to the LevelDB directories when it next starts.
      const dirs = new Set([replacement]);
      for (const f of snapshot.files) {
        let folder = path.dirname(path.join(replacement, f.path));
        while (folder !== replacement && !dirs.has(folder)) { dirs.add(folder); folder = path.dirname(folder); }
      }
      for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
        if (process.getuid() !== owner.uid || process.getgid() !== owner.gid) await fs.chown(dir, owner.uid, owner.gid);
        await syncDirectory(dir);
      }
      await syncDirectory(stage);
      await syncDirectory(worlds);
      await this.requireStopped(id);
      if (await exists(target) !== hadPrevious) throw new ConflictException('The world changed during restore');
      if (hadPrevious) {
        await fs.rename(target, path.join(stage, 'previous'));
        await syncDirectory(stage);
        await syncDirectory(worlds);
      }
      await fs.rename(replacement, target);
    } catch (error) {
      await this.recover(id);
      throw error;
    }
    // Recovery durably records the rollback and prunes its predecessor. Any failure keeps the start fence.
    try {
      await syncDirectory(worlds);
      await syncDirectory(stage);
      await this.recover(id);
    } catch {
      this.logger.warn(`Bedrock world installed for ${id}; restore cleanup pending`);
      return { success: true, world: snapshot.world, previousPath, cleanupPending: true };
    }
    return { success: true, world: snapshot.world, previousPath, cleanupPending: false };
  }
}
