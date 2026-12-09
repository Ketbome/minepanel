import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, Clock3 } from 'lucide-react';
import { nextBackupOccurrence } from '@/lib/server-config/backup-cron';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useLanguage } from '@/lib/hooks/useLanguage';
import type { ServerConfig } from '@/lib/types/types';

const modes = {
  interval: 'tasksScheduleInterval',
  daily: 'backupDaily',
  weekly: 'backupWeekly',
  custom: 'backupCustomCron',
} as const;

type Mode = keyof typeof modes;
const weekdays = [1, 2, 3, 4, 5, 6, 0];

function readSchedule(cron: string) {
  const fields = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-6](?:,[0-6])*)$/.exec(cron);
  if (!fields || +fields[1] > 59 || +fields[2] > 23) return { mode: cron ? 'custom' : 'interval', time: '04:00', days: [1] } as const;
  return {
    mode: fields[3] === '*' ? 'daily' : 'weekly',
    time: fields[2].padStart(2, '0') + ':' + fields[1].padStart(2, '0'),
    days: fields[3] === '*' ? [1] : fields[3].split(',').map(Number),
  } as const;
}

interface Props {
  config: ServerConfig;
  running: boolean;
  draft: string | null;
  setDraft: (value: string | null) => void;
  updateConfig: <K extends keyof ServerConfig>(key: K, value: ServerConfig[K]) => void;
}

export function BackupSchedule({ config, running, updateConfig, draft, setDraft }: Props) {
  const { t, language } = useLanguage();
  const cron = config.backupCron ?? '';
  const saved = readSchedule(cron);
  const [mode, setMode] = useState<Mode>(draft !== null ? 'custom' : saved.mode);
  const [time, setTime] = useState(saved.time);
  const [days, setDays] = useState<readonly number[]>(saved.days);
  const [custom, setCustom] = useState(draft ?? (saved.mode === 'custom' ? cron : ''));
  const cronInput = useRef<HTMLInputElement>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const expression = mode === 'custom' ? custom.trim() : cron;
  const next = useMemo(() => nextBackupOccurrence(expression, now), [expression, now]);
  useEffect(() => {
    cronInput.current?.setCustomValidity(next ? '' : t('backupInvalidCron'));
  }, [next, t, mode]);
  const localTime = next?.toLocaleString(language, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });

  function clockCron(clock: string, selectedDays: readonly number[], weekly: boolean) {
    const [hour, minute] = clock.split(':').map(Number);
    return `${minute} ${hour} * * ${weekly ? selectedDays.join(',') : '*'}`;
  }

  function choose(value: Mode) {
    if (value === mode) return;
    setMode(value);
    if (value === 'custom') {
      const expression = (custom || cron || clockCron(time, days, false)).trim();
      setCustom(expression);
      setDraft(expression);
      if (nextBackupOccurrence(expression, now)) updateConfig('backupCron', expression);
    } else {
      setDraft(null);
      updateConfig('backupCron', value === 'interval' ? '' : clockCron(time, days, value === 'weekly'));
    }
  }

  return <section className="min-w-0 rounded-md border border-gray-700 bg-gray-900/80 p-3 sm:p-5" aria-labelledby="backup-schedule-heading">
    <h3 id="backup-schedule-heading" className="mb-4 flex items-center gap-2 text-base font-semibold">
      <CalendarClock size={18} aria-hidden="true" className="text-emerald-400" />{t('backupScheduleTitle')}
    </h3>
    <fieldset disabled={running} className="min-w-0 space-y-4">
      <legend className="sr-only">{t('tasksScheduleKind')}</legend>
      <div className="flex flex-wrap gap-1.5" id="backupSchedule" tabIndex={-1}>
        {(Object.keys(modes) as Mode[]).map(value => <button type="button" key={value} aria-pressed={mode === value} onClick={() => choose(value)}
          className="rounded border border-gray-600 px-3 py-2 text-sm text-gray-300 enabled:hover:bg-gray-800 focus-visible:outline-2 focus-visible:outline-emerald-400 aria-pressed:border-emerald-400 aria-pressed:bg-emerald-950 aria-pressed:font-semibold aria-pressed:text-emerald-200">
          {t(modes[value])}
        </button>)}
      </div>
      {mode === 'interval' && <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5"><Label htmlFor="backupInterval">{t('backupInterval')}</Label>
          <Input id="backupInterval" value={config.backupInterval ?? '24h'} placeholder="24h" aria-describedby="backup-interval-hint" onChange={e => updateConfig('backupInterval', e.target.value)} />
          <p id="backup-interval-hint" className="text-xs text-gray-400">{t('backupIntervalDesc')}</p>
        </div>
        <div className="space-y-1.5"><Label htmlFor="backupInitialDelay">{t('backupInitialDelay')}</Label>
          <Input id="backupInitialDelay" value={config.backupInitialDelay ?? '2m'} placeholder="2m" onChange={e => updateConfig('backupInitialDelay', e.target.value)} />
        </div>
      </div>}
      {(mode === 'daily' || mode === 'weekly') && <div className="space-y-3">
        <div className="max-w-44 space-y-1.5"><Label htmlFor="backup-clock">{t('time')} (UTC)</Label>
          <Input id="backup-clock" type="time" required value={time} onChange={e => {
            if (!e.target.value) return;
            setTime(e.target.value);
            updateConfig('backupCron', clockCron(e.target.value, days, mode === 'weekly'));
          }} />
        </div>
        {mode === 'weekly' && <fieldset className="flex flex-wrap gap-1.5">
          <legend className="mb-1.5 text-sm font-medium">{t('backupDays')}</legend>
          {weekdays.map(day => {
            const date = new Date(Date.UTC(2024, 0, 7 + day));
            const checked = days.includes(day);
            return <button type="button" key={day} aria-label={date.toLocaleDateString(language, {weekday:'long', timeZone:'UTC'})}
              aria-pressed={checked} disabled={checked && days.length === 1}
              className="rounded border border-gray-600 px-2.5 py-1.5 text-sm text-gray-300 aria-pressed:border-emerald-400 aria-pressed:text-emerald-200 aria-pressed:bg-emerald-950 focus-visible:outline-2 focus-visible:outline-emerald-400"
              onClick={() => {
                const picked = weekdays.filter(d => d === day ? !checked : days.includes(d));
                setDays(picked);
                updateConfig('backupCron', clockCron(time, picked, true));
              }}>{date.toLocaleDateString(language, {weekday:'short', timeZone:'UTC'})}</button>;
          })}
        </fieldset>}
      </div>}
      {mode === 'custom' && <div className="space-y-1.5">
        <Label htmlFor="backupCron">{t('tasksCron')} (UTC)</Label>
        <Input id="backupCron" ref={cronInput} className="font-mono" required maxLength={100} value={custom} aria-invalid={!next}
          aria-describedby="backup-cron-hint" onChange={e => {
            setCustom(e.target.value);
            setDraft(e.target.value);
            if (nextBackupOccurrence(e.target.value.trim(), now)) updateConfig('backupCron', e.target.value.trim());
          }} />
        <p id="backup-cron-hint" className="text-sm text-gray-300">{t('backupCronExample')}</p>
      </div>}
    </fieldset>
    {mode !== 'interval' && <div className="mt-4 flex items-start gap-2 border-t border-gray-700 pt-3 text-sm" role="status">
      <Clock3 size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-emerald-400" />
      {next ? <div><span className="text-gray-400">{t('backupNextLocal')}</span>{' '}
        <time className="font-medium" dateTime={next.toISOString()}>{localTime}</time></div> :
        <span className="text-amber-300">{t('backupInvalidCron')}</span>}
    </div>}
  </section>;
}
