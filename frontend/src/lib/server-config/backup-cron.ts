import { CronExpressionParser } from 'cron-parser';

export function nextBackupOccurrence(expression: string, now: number) {
  if (/(?:^|[ ,])\d+\//.test(expression) || /[\r\n]/.test(expression) || expression.length > 100 || !/^[0-9*,/-]+(?: [0-9*,/-]+){4}$/.test(expression)) return null;
  try {
    return CronExpressionParser.parse(expression, { tz: 'UTC', currentDate: now }).next().toDate();
  } catch {
    return null;
  }
}
