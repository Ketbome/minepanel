import { FC, useEffect, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { isValidBackupCron, nextBackupRun } from '@/lib/server-config/backup-cron';
import type { TranslationKey } from '@/lib/translations';
import type { ServerConfig } from '@/lib/types/types';

type Mode = 'interval' | 'daily' | 'weekly' | 'custom';

const MODES: Record<Mode, TranslationKey> = {
  interval: 'tasksScheduleInterval',
  daily: 'backupDaily',
  weekly: 'backupWeekly',
  custom: 'backupCustomCron',
};
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
const INPUT_CLASS = 'bg-gray-800/70 text-gray-200 border-gray-700/50 focus:border-emerald-500/50 focus:ring-emerald-500/30';

const readCron = (cron: string): { mode: Mode; time: string; days: number[] } => {
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-6](?:,[0-6])*)$/.exec(cron);
  if (!match) return { mode: cron ? 'custom' : 'interval', time: '04:00', days: [1] };
  const daily = match[3] === '*';
  return {
    mode: daily ? 'daily' : 'weekly',
    time: `${match[2].padStart(2, '0')}:${match[1].padStart(2, '0')}`,
    days: daily ? [1] : match[3].split(',').map(Number),
  };
};

const buildCron = (time: string, days?: number[]) => {
  const [hour, minute] = time.split(':').map(Number);
  return `${minute} ${hour} * * ${days ? days.join(',') : '*'}`;
};

const nextRuns = (cron: string, tz: string) => {
  const runs: number[] = [];
  for (let i = 0; i < 3; i++) runs.push(nextBackupRun(cron, runs.at(-1) ?? Date.now(), tz));
  return runs;
};

interface BackupScheduleProps {
  config: ServerConfig;
  updateConfig: <K extends keyof ServerConfig>(field: K, value: ServerConfig[K]) => void;
}

export const BackupSchedule: FC<BackupScheduleProps> = ({ config, updateConfig }) => {
  const { t, language } = useLanguage();
  const cron = config.backupCron ?? '';
  const saved = readCron(cron);
  // Set while the custom field is in use: half-typed expressions stay here, only valid ones reach the config.
  const [draft, setDraft] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const mode = draft === null ? saved.mode : 'custom';
  const custom = draft ?? cron;
  const customValid = custom.trim() !== '' && isValidBackupCron(custom.trim());
  const tz = config.tz || 'UTC';
  const cronInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    cronInput.current?.setCustomValidity(customValid ? '' : t('backupInvalidCron'));
  }, [mode, customValid, t]);

  const chooseMode = (value: Mode) => {
    setTouched(false);
    if (value === 'custom') {
      const expression = cron || buildCron(saved.time);
      setDraft(expression);
      updateConfig('backupCron', expression);
      return;
    }
    setDraft(null);
    updateConfig('backupCron', value === 'interval' ? '' : buildCron(saved.time, value === 'weekly' ? saved.days : undefined));
  };

  const editCustom = (value: string) => {
    setDraft(value);
    if (value.trim() && isValidBackupCron(value.trim())) updateConfig('backupCron', value.trim());
  };

  const toggleDay = (day: number) => {
    const days = WEEKDAYS.filter((item) => (item === day ? !saved.days.includes(day) : saved.days.includes(item)));
    updateConfig('backupCron', buildCron(saved.time, days));
  };

  const dayName = (day: number, weekday: 'short' | 'long') => new Date(Date.UTC(2024, 0, 7 + day)).toLocaleDateString(language, { weekday, timeZone: 'UTC' });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-2">
          <Label htmlFor="backupSchedule" className="text-gray-200 font-minecraft text-sm">
            {t('backupScheduleTitle')}
          </Label>
          <Select value={mode} onValueChange={(value: Mode) => chooseMode(value)}>
            <SelectTrigger id="backupSchedule" className={INPUT_CLASS}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="bg-gray-800 border-gray-700 text-gray-200">
              {(Object.keys(MODES) as Mode[]).map((value) => (
                <SelectItem key={value} value={value}>
                  {t(MODES[value])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {mode === 'interval' && (
          <>
            <div className="space-y-2">
              <Label htmlFor="backupInterval" className="text-gray-200 font-minecraft text-sm">
                {t('backupInterval')}
              </Label>
              <Input id="backupInterval" value={config.backupInterval || '24h'} onChange={(e) => updateConfig('backupInterval', e.target.value)} placeholder="24h" aria-describedby="backupIntervalHelp" className={INPUT_CLASS} />
              <p id="backupIntervalHelp" className="text-xs text-gray-400">{t('backupIntervalDesc')}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="backupInitialDelay" className="text-gray-200 font-minecraft text-sm">
                {t('backupInitialDelay')}
              </Label>
              <Input id="backupInitialDelay" value={config.backupInitialDelay || '2m'} onChange={(e) => updateConfig('backupInitialDelay', e.target.value)} placeholder="2m" aria-describedby="backupInitialDelayHelp" className={INPUT_CLASS} />
              <p id="backupInitialDelayHelp" className="text-xs text-gray-400">{t('backupInitialDelayDesc')}</p>
            </div>
          </>
        )}

        {(mode === 'daily' || mode === 'weekly') && (
          <div className="space-y-2">
            <Label htmlFor="backupTime" className="text-gray-200 font-minecraft text-sm">
              {t('backupTime')}
            </Label>
            <Input
              id="backupTime"
              type="time"
              value={saved.time}
              onChange={(e) => {
                if (e.target.value) updateConfig('backupCron', buildCron(e.target.value, mode === 'weekly' ? saved.days : undefined));
              }}
              aria-describedby="backupTimezone"
              className={INPUT_CLASS}
            />
          </div>
        )}

        {mode === 'custom' && (
          <div className="space-y-2">
            <Label htmlFor="backupCron" className="text-gray-200 font-minecraft text-sm">
              {t('tasksCron')}
            </Label>
            <Input
              id="backupCron"
              ref={cronInput}
              value={custom}
              onChange={(e) => editCustom(e.target.value)}
              onBlur={() => setTouched(true)}
              placeholder="0 4 * * *"
              maxLength={100}
              aria-invalid={touched && !customValid}
              aria-describedby="backupCronHelp backupCronError"
              className={`${INPUT_CLASS} font-mono`}
            />
            <p id="backupCronHelp" className="text-xs text-gray-400">{t('backupCronHelp')}</p>
            <p id="backupCronError" className="text-xs text-red-300" aria-live="polite">{touched && !customValid ? t('backupInvalidCron') : ''}</p>
          </div>
        )}
      </div>

      {mode === 'weekly' && (
        <fieldset>
          <legend className="mb-2 text-gray-200 font-minecraft text-sm">{t('backupDays')}</legend>
          <div className="flex flex-wrap gap-2">
            {WEEKDAYS.map((day) => {
              const active = saved.days.includes(day);
              return (
                <button
                  type="button"
                  key={day}
                  aria-label={dayName(day, 'long')}
                  aria-pressed={active}
                  disabled={active && saved.days.length === 1}
                  onClick={() => toggleDay(day)}
                  className="rounded-md border border-gray-600 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700/50 focus-visible:outline-2 focus-visible:outline-emerald-400 aria-pressed:border-emerald-500 aria-pressed:bg-emerald-500/20 aria-pressed:text-emerald-300"
                >
                  {dayName(day, 'short')}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      {mode !== 'interval' && (
        <div className="space-y-1 p-3 rounded-md bg-gray-900/50 border border-gray-700/50 text-xs text-gray-400">
          <p id="backupTimezone">{t('backupTimezone').replace('{tz}', tz)}</p>
          {(mode !== 'custom' || customValid) && (
            <>
              <p>{t('backupNextRuns')}</p>
              <ul className="text-gray-200">
                {nextRuns(mode === 'custom' ? custom.trim() : cron, tz).map((run) => (
                  <li key={run}>{new Date(run).toLocaleString(language, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
};
