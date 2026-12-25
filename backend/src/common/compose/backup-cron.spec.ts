import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isValidBackupCron, nextBackupRun } from './backup-cron';

describe('backup cron', () => {
  it.each(['', '0 4 * * *', '*/15 1-4 * * 1,5', '0 4 1-10/3 * *', '30 23 * * 0', '0 4 * * */7'])('accepts "%s"', (value) => expect(isValidBackupCron(value)).toBe(true));

  it.each([undefined, 4, '0/15 * * * *', '1,2/3 * * * *', '99 4 * * *', '0 4 * *', '0 4 * * *\n', '* * * * * bad', '* * * * *\n* * * * *', '@daily', '0 4 * * MON', '0 4 * * 7', '0 4 * * 5-7', '0 4 * * 1,7', '0 4 * * 07', '0 4 * * 5-07', '0 4 * * 1,07', '0 0 31 2 *'])(
    'rejects %j',
    (value) => expect(isValidBackupCron(value)).toBe(false),
  );

  it('computes the next run in the server timezone and falls back to UTC', () => {
    const after = Date.parse('2026-12-24T12:00:00Z');
    expect(new Date(nextBackupRun('0 4 * * *', after, 'America/Santiago')).toISOString()).toBe('2026-12-25T07:00:00.000Z');
    expect(new Date(nextBackupRun('0 4 * * *', after)).toISOString()).toBe('2026-12-25T04:00:00.000Z');
    expect(new Date(nextBackupRun('0 4 * * *', after, 'Not/AZone')).toISOString()).toBe('2026-12-25T04:00:00.000Z');
  });

  it('matches the frontend copy', () => {
    const root = join(__dirname, '../../../..');
    expect(readFileSync(join(root, 'frontend/src/lib/server-config/backup-cron.ts'), 'utf8')).toBe(readFileSync(join(__dirname, 'backup-cron.ts'), 'utf8'));
  });
});
