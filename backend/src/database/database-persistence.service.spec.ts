import { open, rename } from 'node:fs/promises';
import { DATABASE_SAVE_INTERVAL_MS, DatabasePersistenceService } from './database-persistence.service';

jest.mock('node:fs/promises', () => ({ open: jest.fn(), rename: jest.fn() }));

describe('DatabasePersistenceService', () => {
  let changes: number;
  let file: { writeFile: jest.Mock; sync: jest.Mock; close: jest.Mock };
  let driver: {
    options: { location: string };
    databaseConnection: { exec: jest.Mock; export: jest.Mock };
    queryRunner?: { isTransactionActive: boolean };
  };
  let dataSource: { driver: typeof driver; query: jest.Mock };
  let service: DatabasePersistenceService;

  beforeEach(() => {
    jest.useFakeTimers();
    changes = 0;
    file = { writeFile: jest.fn(async () => undefined), sync: jest.fn(async () => undefined), close: jest.fn(async () => undefined) };
    (open as jest.Mock).mockReset().mockResolvedValue(file);
    (rename as jest.Mock).mockReset().mockResolvedValue(undefined);
    // Like sql.js, an export reopens the database and resets total_changes().
    driver = {
      options: { location: '/data/minepanel.db' },
      databaseConnection: {
        exec: jest.fn(),
        export: jest.fn(() => {
          changes = 0;
          return new Uint8Array([1, 2, 3]);
        }),
      },
      queryRunner: { isTransactionActive: false },
    };
    dataSource = { driver, query: jest.fn(async () => [{ changes }]) };
    service = new DatabasePersistenceService(dataSource as any);
  });

  afterEach(() => jest.useRealTimers());

  it('saves once on boot, then only when something was written', async () => {
    await service.onApplicationBootstrap();
    expect(driver.databaseConnection.export).toHaveBeenCalledTimes(1);

    await service.flush();
    expect(driver.databaseConnection.export).toHaveBeenCalledTimes(1);

    changes = 3;
    await jest.advanceTimersByTimeAsync(DATABASE_SAVE_INTERVAL_MS);
    expect(driver.databaseConnection.export).toHaveBeenCalledTimes(2);

    await service.beforeApplicationShutdown();
    expect(driver.databaseConnection.export).toHaveBeenCalledTimes(2);
  });

  it('turns foreign keys back on after every export', async () => {
    await service.flush();
    expect(driver.databaseConnection.exec).toHaveBeenCalledWith('PRAGMA foreign_keys = ON');
    expect(driver.databaseConnection.exec.mock.invocationCallOrder[0]).toBeGreaterThan(driver.databaseConnection.export.mock.invocationCallOrder[0]);
  });

  it('flushes pending writes on shutdown and stops the timer', async () => {
    await service.onApplicationBootstrap();
    changes = 1;
    await service.beforeApplicationShutdown();
    expect(driver.databaseConnection.export).toHaveBeenCalledTimes(2);

    changes = 1;
    await jest.advanceTimersByTimeAsync(DATABASE_SAVE_INTERVAL_MS * 2);
    expect(driver.databaseConnection.export).toHaveBeenCalledTimes(2);
  });

  it('waits for an open transaction to finish', async () => {
    driver.queryRunner!.isTransactionActive = true;
    await service.flush();
    expect(driver.databaseConnection.export).not.toHaveBeenCalled();

    driver.queryRunner!.isTransactionActive = false;
    await service.flush();
    expect(driver.databaseConnection.export).toHaveBeenCalledTimes(1);
  });

  it('shares a save in progress and retries after a failure', async () => {
    await Promise.all([service.flush(), service.flush()]);
    expect(driver.databaseConnection.export).toHaveBeenCalledTimes(1);

    file.writeFile.mockRejectedValueOnce(new Error('disk full'));
    changes = 2;
    await service.flush();
    expect(driver.databaseConnection.export).toHaveBeenCalledTimes(2);

    changes = 0;
    await service.flush();
    expect(driver.databaseConnection.export).toHaveBeenCalledTimes(3);
  });

  it('rejects a required flush during a transaction and reports its own atomic write failure', async () => {
    driver.queryRunner!.isTransactionActive = true;
    await expect(service.flushRequired()).rejects.toThrow('transaction');
    expect(open).not.toHaveBeenCalled();
    driver.queryRunner!.isTransactionActive = false;
    file.sync.mockRejectedValueOnce(new Error('sync failed'));
    const first = service.flushRequired();
    const next = service.flushRequired();
    await expect(first).rejects.toThrow('sync failed');
    await expect(next).resolves.toBeUndefined();
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it('writes a synced temp file and renames it over the database', async () => {
    await service.flush();
    expect(open).toHaveBeenCalledWith('/data/minepanel.db.tmp', 'w');
    expect(file.writeFile).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
    expect(file.sync).toHaveBeenCalled();
    expect(file.close).toHaveBeenCalled();
    expect(rename).toHaveBeenCalledWith('/data/minepanel.db.tmp', '/data/minepanel.db');
    expect((rename as jest.Mock).mock.invocationCallOrder[0]).toBeGreaterThan(file.sync.mock.invocationCallOrder[0]);
  });

  it('leaves the database file alone when the temp write fails', async () => {
    file.sync.mockRejectedValueOnce(new Error('EIO'));
    await service.flush();
    expect(file.close).toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
  });
});
