import { BeforeApplicationShutdown, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { open, rename } from 'node:fs/promises';
import { DataSource } from 'typeorm';

export const DATABASE_SAVE_INTERVAL_MS = 5_000;

// The parts of TypeORM's SqljsDriver used here; the class is not exported by the package.
type SqljsDriver = {
  options: { location: string };
  databaseConnection: { exec(sql: string): unknown; export(): Uint8Array };
  queryRunner?: { isTransactionActive: boolean };
};

// sql.js keeps the database in memory and TypeORM's autoSave exports and rewrites the
// whole file after every write, blocking the event loop. Writes are batched here into at
// most one save per interval, plus one on shutdown.
@Injectable()
export class DatabasePersistenceService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(DatabasePersistenceService.name);
  private timer?: NodeJS.Timeout;
  private saving?: Promise<void>;
  // total_changes() at the last save; null forces the next one (schema sync is not counted).
  private savedChanges: number | null = null;

  constructor(private readonly dataSource: DataSource) {}

  async onApplicationBootstrap() {
    await this.flush();
    this.timer = setInterval(() => void this.flush(), DATABASE_SAVE_INTERVAL_MS);
    this.timer.unref();
  }

  // Before, not on, application shutdown: TypeORM closes the connection in its own
  // onApplicationShutdown, and a closed sql.js database can no longer be exported.
  async beforeApplicationShutdown() {
    clearInterval(this.timer);
    await this.flush();
  }

  flush(): Promise<void> {
    this.saving ??= this.save().finally(() => (this.saving = undefined));
    return this.saving.catch(() => undefined);
  }

  // A required flush must include this caller's writes, even when another save is in flight.
  async flushRequired(): Promise<void> {
    while (this.saving) await this.saving.catch(() => undefined);
    this.saving = this.save(true).finally(() => (this.saving = undefined));
    await this.saving;
  }

  private async save(required = false) {
    const driver = this.dataSource.driver as unknown as SqljsDriver;
    try {
      const [{ changes }] = await this.dataSource.query('SELECT total_changes() AS changes');
      // export() ends an open transaction, so never save in the middle of one.
      if (driver.queryRunner?.isTransactionActive) {
        if (required) throw new Error('Database transaction still active');
        return;
      }
      if (changes === this.savedChanges) return;
      // export() reopens the database, which resets total_changes() to 0 and turns foreign
      // keys off; restore them before any query runs.
      const data = driver.databaseConnection.export();
      driver.databaseConnection.exec('PRAGMA foreign_keys = ON');
      this.savedChanges = 0;
      await writeAtomic(driver.options.location, data);
    } catch (error) {
      this.savedChanges = null;
      this.logger.error('Could not save the database', error);
      if (required) throw error;
    }
  }
}

// TypeORM's driver.save() truncates the file and rewrites it in place, so a crash mid-write
// leaves a partial database. A rename over it is atomic: the file is either old or new.
async function writeAtomic(path: string, data: Uint8Array) {
  const tmp = `${path}.tmp`;
  const file = await open(tmp, 'w');
  try {
    await file.writeFile(data);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(tmp, path);
}
