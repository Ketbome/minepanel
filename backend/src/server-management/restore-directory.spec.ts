import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { installRestore, recoverRestore } from './restore-directory';

describe('restore directory swap', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-test-'));
    await fs.mkdir(path.join(dir, 'mc-data'));
    await fs.writeFile(path.join(dir, 'mc-data', 'original'), 'old');
    await fs.mkdir(path.join(dir, 'stage'));
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it('retains the old data and replaces the live directory', async () => {
    await fs.writeFile(path.join(dir, 'stage', 'world'), 'restored');
    await installRestore(dir, path.join(dir, 'stage'), ['/data']);
    expect(await fs.readdir(path.join(dir, 'mc-data'))).toEqual(['world']);
    const previous = (await fs.readdir(dir)).find(name => name.startsWith('mc-data-before-restore-'))!;
    expect(await fs.readFile(path.join(dir, previous, 'original'), 'utf8')).toBe('old');
  });

  it('unwraps the absolute /data backup and retains a relative data-only include', async () => {
    for (const source of ['/data', '/data/data']) {
      const stage = await fs.mkdtemp(path.join(dir, 'staged-'));
      await fs.mkdir(path.join(stage, 'data'));
      await fs.writeFile(path.join(stage, 'data', 'marker'), source);
      await installRestore(dir, stage, [source]);
      const target = source === '/data' ? 'marker' : 'data/marker';
      expect(await fs.readFile(path.join(dir, 'mc-data', target), 'utf8')).toBe(source);
    }
  });

  it('rejects empty restores and recovers the previous directory after an interruption', async () => {
    await expect(installRestore(dir, path.join(dir, 'stage'), ['/data'])).rejects.toThrow('Empty');
    await fs.rename(path.join(dir, 'mc-data'), path.join(dir, '.restore-previous'));
    await fs.mkdir(path.join(dir, 'mc-data'));
    await recoverRestore(dir);
    expect(await fs.readdir(path.join(dir, 'mc-data'))).toEqual(['original']);
  });
});
