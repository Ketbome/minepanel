import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

async function exists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

// If the panel stopped between renames, put the previous data back before
// Compose can create an empty bind source. Completed restores retain that copy.
export async function recoverRestore(serverDir: string): Promise<void> {
  const pending = path.join(serverDir, '.restore-previous');
  if (!(await exists(pending))) return;
  const live = path.join(serverDir, 'mc-data');
  // Compose or a config save can recreate an empty mount point after a crash.
  if (await exists(live) && (await fs.readdir(live)).length === 0) await fs.rmdir(live);
  const destination = await exists(live) ? path.join(serverDir, 'mc-data-before-restore-' + randomUUID()) : live;
  await fs.rename(pending, destination);
}

export async function installRestore(serverDir: string, stage: string, paths: string[]): Promise<void> {
  // mc-backup archives /data when INCLUDES is unset, but runs from /data
  // and archives relative paths when INCLUDES is "." or a list of files.
  const entries = await fs.readdir(stage, { withFileTypes: true });
  const onlyData = entries.length === 1 && entries[0].name === 'data' && entries[0].isDirectory();
  const relativeData = paths.every(p => p === '/data/data' || p.startsWith('/data/data/'));
  const restored = onlyData && !relativeData ? path.join(stage, 'data') : stage;
  if (!(await fs.readdir(restored)).length) throw new Error('Empty snapshot');
  const live = path.join(serverDir, 'mc-data');
  const pending = path.join(serverDir, '.restore-previous');
  const current = await fs.lstat(live);
  if (!current.isDirectory()) throw new Error('Invalid server data directory');
  const target = await fs.stat(restored);
  if (current.uid !== target.uid || current.gid !== target.gid) await fs.chown(restored, current.uid, current.gid);
  await fs.chmod(restored, current.mode & 0o7777);
  await fs.rename(live, pending);
  try {
    await fs.rename(restored, live);
  } finally {
    await recoverRestore(serverDir);
  }
}
