import { useEffect, useRef, useState } from 'react';
import { Archive, History } from 'lucide-react';
import { isAxiosError } from 'axios';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { getBackupSnapshots, runBackup, type ResticSnapshot } from '@/services/docker/fetchs';
import { getCurrentUser } from '@/services/users/users.service';

interface BackupActionsProps {
  serverId: string;
  running: boolean;
  enabled: boolean;
  restic: boolean;
}

export function BackupActions({ serverId, running, enabled, restic }: BackupActionsProps) {
  const { t } = useLanguage();
  const [canRestore, setCanRestore] = useState(false);
  const [snapshots, setSnapshots] = useState<ResticSnapshot[] | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    let active = true;
    getCurrentUser().then(user => {
      if (active) setCanRestore(user.role === 'ADMIN' || user.access.permissions.useServerFiles);
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  async function perform(action: 'list' | 'backup' | 'restore', snapshot?: ResticSnapshot) {
    if (!enabled || pending.current || (action === 'restore' && (!snapshot || running))) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (action === 'list') {
        const result = await getBackupSnapshots(serverId);
        if (!result.success) throw new Error();
        setSnapshots(result.snapshots.slice().sort((a, b) => b.time.localeCompare(a.time)));
      } else {
        await runBackup(serverId, snapshot?.id);
        if (action === 'backup') setSnapshots(null);
        setMessage(action === 'backup' ? t('backupCreated') : t('backupRestored'));
      }
    } catch (error) {
      if (action === 'list') setSnapshots(null);
      const detail = isAxiosError(error) && error.response?.data?.message;
      setMessage(typeof detail === 'string' ? detail : t(action === 'list' ? 'snapshotsUnavailable' : 'backupActionFailed'));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <section className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="minepanel" type="button" disabled={busy || !enabled || !running}
        aria-describedby={!enabled || !running ? 'backup-run-hint' : undefined} onClick={() => perform('backup')}>
        <Archive aria-hidden="true" />{t('backupNow')}
      </Button>
      {restic && <Button type="button" variant="outline" disabled={busy} onClick={() => perform('list')}><History aria-hidden="true" />{t('refreshSnapshots')}</Button>}
    </div>
    {(!enabled || !running) && <p id="backup-run-hint" className="text-sm text-gray-400">
      {t(enabled ? 'backupStartHint' : 'backupEnableHint')}
    </p>}
    {snapshots && restic && <div>
      <h3 className="font-medium">{t('backupSnapshots')}</h3>
      {snapshots.length === 0 && <p>{t('noSnapshotsYet')}</p>}
      {snapshots.length > 0 && running && canRestore && <p id="restore-stop-hint" className="text-sm text-gray-300">{t('backupStopToRestore')}</p>}
      <ul className="max-h-64 overflow-auto divide-y divide-gray-700">
        {snapshots.map(snapshot => <li key={snapshot.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
          <time dateTime={snapshot.time}>{new Date(snapshot.time).toLocaleString()}</time>
          <code>{snapshot.shortId}</code>
          <span className="break-all text-gray-300">{snapshot.tags.join(', ')}</span>
          {canRestore && <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" size="sm" variant="minepanelOutline" disabled={busy || running} aria-describedby={running ? "restore-stop-hint" : undefined}
                aria-label={t('propertiesRestore') + ' ' + snapshot.shortId}>{t('propertiesRestore')}</Button>
            </AlertDialogTrigger>
            <AlertDialogContent className="max-h-[90dvh] overflow-auto border-gray-700 bg-gray-900 text-gray-100">
              <AlertDialogHeader>
                <AlertDialogTitle>{t('propertiesReviewRestore')}</AlertDialogTitle>
                <AlertDialogDescription asChild>
                  <div className="space-y-2 text-gray-300">
                    <p className="break-all font-medium text-gray-100">{serverId} · {snapshot.shortId} · {new Date(snapshot.time).toLocaleString()}</p>
                    <p>{t(snapshot.paths.includes('/data') ? 'backupRestoreEffect' : 'backupPartialRestoreEffect')}</p>
                  </div>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
                <AlertDialogAction disabled={busy || running} className="bg-red-700 text-white hover:bg-red-800" onClick={() => perform('restore', snapshot)}>
                  {t('propertiesRestore')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>}
        </li>)}
      </ul>
    </div>}
    <p role="status" className="text-sm empty:hidden">{busy ? t('loading') : message}</p>
  </section>;
}
