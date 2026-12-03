import { validBackupCron } from './backup-cron';

describe('backup cron', () => {
  it.each(['', '0 4 * * *', '*/15 1-4 * * 1,5'])('accepts %s', value => expect(validBackupCron(value)).toBe(true));
  it.each(['0/15 * * * *', '1,2/3 * * * *', '99 4 * * *', '0 4 * *', '0 4 * * *\n', '* * * * * bad', '* * * * *\n* * * * *', '@daily'])('rejects %s', value => expect(validBackupCron(value)).toBe(false));
});
