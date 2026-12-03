import { CronExpressionParser } from 'cron-parser';

// mc-backup writes this value directly into a crontab. Accept only numeric,
// five-field schedules understood by its BusyBox crond.
export function validBackupCron(value: unknown): boolean {
  if (value === '') return true;
  if (typeof value !== 'string' || value.length > 100 || /(?:^|[ ,])\d+\//.test(value) || !/^[0-9*,/-]+(?: [0-9*,/-]+){4}$/.test(value) || /[\r\n]/.test(value)) return false;
  try {
    CronExpressionParser.parse(value);
    return true;
  } catch {
    return false;
  }
}
