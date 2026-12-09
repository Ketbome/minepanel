import { ConflictException } from '@nestjs/common';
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
