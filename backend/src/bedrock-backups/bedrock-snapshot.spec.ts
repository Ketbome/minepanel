import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { copyPrefix, readSnapshot } from './bedrock-snapshot';

describe('Bedrock snapshot files', () => {
  let directory: string;
  let root: string;
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(tmpdir(), 'snapshot-file-'));
    root = path.join(directory, 'snapshots');
    await fs.mkdir(root);
  });
  afterEach(() => fs.rm(directory, { recursive: true, force: true }));

  it('opens nested regular files and rejects linked parents, linked leaves, and sibling paths', async () => {
    const directoryInside = path.join(root, 'world');
    await fs.mkdir(directoryInside);
    const file = path.join(directoryInside, 'level.dat');
    await fs.writeFile(file, 'level');
    const copy = path.join(directory, 'copy');
    await copyPrefix(root, file, copy, 3);
    expect(await fs.readFile(copy, 'utf8')).toBe('lev');

    await fs.symlink(directoryInside, path.join(root, 'linked-world'));
    await fs.symlink(file, path.join(root, 'level-link'));
    for (const source of [path.join(root, 'linked-world', 'level.dat'), path.join(root, 'level-link'), copy]) {
      const destination = path.join(directory, 'rejected');
      await expect(copyPrefix(root, source, destination, 1)).rejects.toThrow();
      await expect(fs.stat(destination)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  it('validates the timestamp type before returning snapshot metadata', async () => {
    const id = randomUUID();
    await fs.mkdir(path.join(root, id));
    const createdAt = '2026-12-03T08:20:00.000Z';
    const snapshot = {
      id, world: 'World', bytes: 0, createdAt,
      files: ['level.dat', 'db/CURRENT'].map((name) => ({ path: name, size: 0, sha256: 'a'.repeat(64) })),
    };
    const metadata = path.join(root, id, 'metadata.json');
    await fs.writeFile(metadata, JSON.stringify(snapshot));
    await expect(readSnapshot(root, id)).resolves.toEqual(snapshot);
    for (const invalid of [[createdAt], 1, 'invalid']) {
      await fs.writeFile(metadata, JSON.stringify({ ...snapshot, createdAt: invalid }));
      await expect(readSnapshot(root, id)).rejects.toThrow('Invalid snapshot metadata');
    }
  });
});
