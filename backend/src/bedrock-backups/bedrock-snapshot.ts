import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface WorldFile { path: string; size: number }
export interface SnapshotInfo { id: string; world: string; createdAt: string; bytes: number }
export interface Snapshot extends SnapshotInfo { files: Array<WorldFile & { sha256: string }> }
export const MAX_METADATA_BYTES = 16 * 1024 * 1024;
export const SNAPSHOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const safeSegment = (part: string) => part.length > 0 && part !== '.' && part !== '..' && !/[\\/:,]/.test(part) && !Array.from(part).some((c) => c.charCodeAt(0) < 32);
export const validWorld = (name: unknown): name is string => typeof name === 'string' && !name.startsWith('.') && safeSegment(name);
export const validFile = (file: WorldFile) => typeof file?.path === 'string' && file.path.split('/').every(safeSegment) && Number.isSafeInteger(file.size) && file.size >= 0;

export function parseSaveQuery(logs: string): { world: string; files: WorldFile[] } | undefined {
  const lines = logs.split(/\r?\n/);
  let ready = lines.length - 1;
  while (ready >= 0 && !/^\[[^\]]+ INFO\] Data saved\. Files are now ready to be copied\.?\s*$/.test(lines[ready])) ready--;
  if (ready < 0 || !lines[ready + 1]?.trim()) return undefined;
  const manifest = lines[ready + 1].replace(/^\[[^\]]+ INFO\] /, '').trim();
  let world: string;
  const paths = new Set<string>();
  const files = manifest.split(/,\s*/).map((item) => {
    const match = /^([^/]+)\/(.+):(\d+)$/.exec(item);
    if (!match || !validWorld(match[1]) || (world && world !== match[1])) throw new BadRequestException('Invalid Bedrock save manifest');
    world = match[1];
    const entry = { path: match[2], size: Number(match[3]) };
    if (!validFile(entry) || paths.has(entry.path)) throw new BadRequestException('Invalid Bedrock save file');
    paths.add(entry.path);
    return entry;
  });
  if (!paths.has('level.dat') || !files.some((file) => file.path.startsWith('db/'))) throw new BadRequestException('Incomplete Bedrock save manifest');
  return { world, files };
}

export function snapshotInfo({ id, world, createdAt, bytes }: SnapshotInfo): SnapshotInfo {
  return { id, world, createdAt, bytes };
}

async function openSnapshotFile(root: string, source: string): Promise<fs.FileHandle> {
  const relative = path.relative(root, source);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new BadRequestException('Invalid Bedrock snapshot path');
  }

  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  if (process.platform === 'darwin') {
    // macOS may alias the panel-managed parent (e.g. /var); XNU's O_NOFOLLOW_ANY
    // atomically rejects symlinks throughout the remaining path, including the root.
    const parent = await fs.realpath(path.dirname(root));
    const O_NOFOLLOW_ANY = 0x20000000;
    return fs.open(path.join(parent, path.basename(root), relative), constants.O_RDONLY | constants.O_NONBLOCK | O_NOFOLLOW_ANY);
  }
  if (process.platform !== 'linux') throw new Error('Secure Bedrock snapshot reads require Linux or macOS');

  // Node does not expose openat(2). procfs pins the parent directory while the
  // kernel resolves exactly one untrusted component with O_NOFOLLOW per open.
  let directory = await fs.open(root, flags | constants.O_DIRECTORY);
  try {
    const parts = relative.split(path.sep);
    for (const part of parts.slice(0, -1)) {
      const child = await fs.open(`/proc/self/fd/${directory.fd}/${part}`, flags | constants.O_DIRECTORY);
      const parent = directory;
      directory = child;
      await parent.close();
    }
    return await fs.open(`/proc/self/fd/${directory.fd}/${parts[parts.length - 1]}`, flags);
  } finally {
    await directory.close();
  }
}

// A snapshot can contain a growing LevelDB file. BDS specifies the exact prefix to copy.
export async function copyPrefix(root: string, source: string, destination: string, size: number, owner?: { uid: number; gid: number }, exact = false): Promise<string> {
  const input = await openSnapshotFile(root, source);
  try {
    const before = await input.stat();
    if (!before.isFile() || before.size < size) throw new Error('Bedrock save file is incomplete');
    const folder = path.dirname(destination);
    await fs.mkdir(folder, { recursive: true });
    const output = await fs.open(destination, 'wx', 0o600);
    try {
      const hash = createHash('sha256');
      const buffer = Buffer.allocUnsafe(Math.min(size, 256 * 1024));
      let remaining = size;
      while (remaining > 0) {
        const { bytesRead } = await input.read(buffer, 0, Math.min(remaining, buffer.length), null);
        if (!bytesRead) throw new Error('Bedrock save file changed while copying');
        hash.update(buffer.subarray(0, bytesRead));
        await output.writeFile(buffer.subarray(0, bytesRead));
        remaining -= bytesRead;
      }
      if (exact) {
        const after = await input.stat();
        if (after.size !== size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error('Bedrock world file changed while copying');
      }
      if (owner && (process.getuid() !== owner.uid || process.getgid() !== owner.gid)) await output.chown(owner.uid, owner.gid);
      await output.sync();
      return hash.digest('hex');
    } finally {
      await output.close();
    }
  } finally {
    await input.close();
  }
}

export async function readSnapshot(root: string, id: string): Promise<Snapshot> {
  if (!SNAPSHOT_ID.test(id)) throw new BadRequestException('Invalid snapshot ID');
  const meta = path.join(root, id, 'metadata.json');
  const handle = await openSnapshotFile(root, meta);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_METADATA_BYTES) throw new Error('Invalid snapshot metadata');
    const snap: Snapshot = JSON.parse(await handle.readFile('utf8'));
    if (snap?.id !== id || !validWorld(snap.world) || typeof snap.createdAt !== 'string' || !Number.isFinite(Date.parse(snap.createdAt)) || !Array.isArray(snap.files)) {
      throw new Error('Invalid snapshot metadata');
    }
    const names = new Set<string>();
    let bytes = 0;
    for (const file of snap.files) {
      if (!validFile(file) || !/^[a-f0-9]{64}$/.test(file.sha256) || names.has(file.path)) throw new Error('Invalid snapshot file');
      names.add(file.path);
      bytes += file.size;
    }
    if (!names.has('level.dat') || !snap.files.some((f) => f.path.startsWith('db/')) || !Number.isSafeInteger(bytes) || snap.bytes !== bytes) {
      throw new Error('Incomplete Bedrock snapshot');
    }
    return snap;
  } finally {
    await handle.close();
  }
}
