import { ConflictException } from '@nestjs/common';
import { lstat, readdir } from 'node:fs/promises';
import * as path from 'node:path';

// The admin file browser can follow aliases anywhere inside the servers root.
// Hold root-scoped writes against every restore in that root.
const writes = new Map<string, Set<Promise<void>>>();
const exclusive = new Map<string, Promise<void>>();

function completion() {
  let resolve: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

export const publicationJournal = '.restic-publication';
export const pendingDirectory = 'mc-data.restore-pending';

async function hasPendingState(directory: string): Promise<boolean> {
  const markers = await Promise.all([publicationJournal, pendingDirectory].map(async name => {
    try {
      await lstat(path.join(directory, name));
      return true;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return false;
    }
  }));
  return markers.some(Boolean);
}

async function checkPendingState(key: string, global: boolean): Promise<void> {
  let dirs = [key];
  if (global) {
    // A root-scoped write can follow an alias into any sibling server.
    const entries = await readdir(key, { withFileTypes: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    // Containment permits aliases within this root; their physical server directories are on this list.
    dirs = entries.filter(entry => entry.isDirectory()).map(entry => path.join(key, entry.name));
  }
  if ((await Promise.all(dirs.map(hasPendingState))).some(Boolean)) {
    throw new ConflictException('Recover the interrupted restore before modifying server files');
  }
}

export async function withFileMutation<T>(serversRoot: string, serverId: string, operation: () => Promise<T>): Promise<T> {
  const root = path.resolve(serversRoot);
  const global = serverId === '_root';
  const key = global ? root : path.join(root, serverId);
  const busy = global ? [...exclusive.keys()].some(dir => path.dirname(dir) === root) : exclusive.has(key);
  if (busy) throw new ConflictException('Server files are busy with restore or recovery');

  const active = writes.get(key) ?? new Set<Promise<void>>();
  writes.set(key, active);
  const done = completion();
  active.add(done.promise);
  try {
    await checkPendingState(key, global);
    return await operation();
  } finally {
    active.delete(done.promise);
    if (!active.size) writes.delete(key);
    done.resolve();
  }
}

export async function withRestoreExclusion<T>(directory: string, operation: () => Promise<T>): Promise<T> {
  const key = path.resolve(directory);
  const previous = exclusive.get(key);
  const done = completion();
  exclusive.set(key, done.promise);
  try {
    await Promise.all([previous, ...(writes.get(key) ?? []), ...(writes.get(path.dirname(key)) ?? [])]);
    return await operation();
  } finally {
    if (exclusive.get(key) === done.promise) exclusive.delete(key);
    done.resolve();
  }
}
