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

  it('restores an absolute /data/data include at the correct level and keeps other live entries', async () => {
    const live = path.join(dir, 'mc-data');
    const stage = path.join(dir, 'stage');
    await fs.mkdir(path.join(stage, 'data/data'), { recursive: true });
    await fs.mkdir(path.join(live, 'data'));
    await fs.writeFile(path.join(live, 'data', 'excluded'), 'keep');
    await fs.writeFile(path.join(stage, 'data/data/marker'), 'restored');
    await fs.symlink('original', path.join(live, 'link'));
    await installRestore(dir, stage, ['/data/data']);
    expect(await fs.readFile(path.join(live, 'data/marker'), 'utf8')).toBe('restored');
    expect(await fs.readFile(path.join(live, 'data/excluded'), 'utf8')).toBe('keep');
    expect(await fs.readFile(path.join(live, 'original'), 'utf8')).toBe('old');
    expect(await fs.readlink(path.join(live, 'link'))).toBe('original');
  });

  it('reports the swap error even when recovery itself fails', async () => {
    await fs.writeFile(path.join(dir, 'stage', 'world'), 'restored');
    const realRename = fs.rename;
    const original = new Error('swap failed');
    const spy = jest.spyOn(jest.requireActual<typeof fs>('node:fs/promises'), 'rename')
      .mockImplementationOnce(realRename).mockRejectedValueOnce(original).mockRejectedValueOnce(new Error('recovery failed'));
    try {
      await expect(installRestore(dir, path.join(dir, 'stage'), ['/data'])).rejects.toBe(original);
    } finally {
      spy.mockRestore();
    }
    await recoverRestore(dir);
    expect(await fs.readFile(path.join(dir, 'mc-data/original'), 'utf8')).toBe('old');
  });

  it('rejects empty restores and recovers the previous directory after an interruption', async () => {
    await expect(installRestore(dir, path.join(dir, 'stage'), ['/data'])).rejects.toThrow('Empty');
    await fs.rename(path.join(dir, 'mc-data'), path.join(dir, '.restore-previous'));
    await fs.mkdir(path.join(dir, 'mc-data'));
    await recoverRestore(dir);
    expect(await fs.readdir(path.join(dir, 'mc-data'))).toEqual(['original']);
  });
});
