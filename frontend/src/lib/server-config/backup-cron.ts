// Backup schedules in cron mode, used by the DTO, the overdue-backup probe and the Backups tab.
// This file is duplicated byte-for-byte at backend/src/common/compose/backup-cron.ts and
// frontend/src/lib/server-config/backup-cron.ts; backup-cron.spec.ts fails if they drift.

import { CronExpressionParser } from 'cron-parser';

// mc-backup writes this value into a BusyBox crontab, which silently never runs what it cannot
// parse: names, `5/15` steps and 7 as Sunday are rejected here even though cron-parser takes them.
export function isValidBackupCron(value: unknown): boolean {
  if (value === '') return true;
  if (typeof value !== 'string' || value.length > 100 || !/^[\d*,/-]+(?: [\d*,/-]+){4}$/.test(value)) return false;
  if (/(?:^|[ ,])\d+\//.test(value) || /(?:^|[,-])0*7(?!\d)/.test(value.split(' ')[4])) return false;
  try {
    CronExpressionParser.parse(value);
    return true;
  } catch {
    return false;
  }
}

// An unknown timezone falls back to UTC, as it does inside the container.
export function nextBackupRun(cron: string, after: number, tz?: string): number {
  try {
    return CronExpressionParser.parse(cron, { currentDate: after, tz: tz || 'UTC' }).next().getTime();
  } catch {
    return CronExpressionParser.parse(cron, { currentDate: after, tz: 'UTC' }).next().getTime();
  }
}
