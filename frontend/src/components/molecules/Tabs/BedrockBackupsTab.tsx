import { useEffect, useRef, useState } from 'react';
import { Archive, RefreshCw } from 'lucide-react';
import { isAxiosError } from 'axios';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { formatBytes } from '@/services/system/system.service';
import { mcToast } from '@/lib/utils/minecraft-toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { createBedrockSnapshot, deleteBedrockSnapshot, listBedrockSnapshots, restoreBedrockSnapshot, type BedrockSnapshot } from '@/services/docker/bedrock-backups';

interface Props {
  serverId: string;
  status: string;
  canManage: boolean;
  canRestore: boolean;
}

type SnapshotAction = { type: 'restore' | 'delete'; snapshot: BedrockSnapshot };

export function BedrockBackupsTab({ serverId, status, canManage, canRestore }: Props) {
  const { t, language } = useLanguage();
  const [snapshots, setSnapshots] = useState<BedrockSnapshot[]>([]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<SnapshotAction | null>(null);
  const [previousPath, setPreviousPath] = useState<string | null>(null);
  const pending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    listBedrockSnapshots(serverId, controller.signal)
      .then((rows) => { if (!controller.signal.aborted) setSnapshots(rows); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [serverId, revision]);

  const run = async (action?: SnapshotAction) => {
    if (pending.current) return;
    if (action?.type === 'restore' ? !canRestore || status !== 'stopped' : !canManage) return;
    if (!action && status !== 'running') return;
    pending.current = true;
    setBusy(true);
    setSelected(null);
    try {
      if (action?.type === 'delete') {
        await deleteBedrockSnapshot(serverId, action.snapshot.id);
        mcToast.success(t('bedrockSnapshotDeleted'));
      } else if (action) {
        const result = await restoreBedrockSnapshot(serverId, action.snapshot.id);
        setPreviousPath(result.previousPath);
        if (result.cleanupPending) mcToast.warning(t('bedrockRestoreCleanup'));
        else mcToast.success(t('bedrockRestoreDone'));
      } else {
        await createBedrockSnapshot(serverId);
        mcToast.success(t('bedrockBackupDone'));
      }
    } catch (error) {
      const reason = isAxiosError(error) && error.response?.data?.message;
      mcToast.error(typeof reason === 'string' ? reason : t('error'));
    } finally {
      pending.current = false;
      setBusy(false);
      setRevision((value) => value + 1);
    }
  };

  const date = (snapshot: BedrockSnapshot) => new Date(snapshot.createdAt).toLocaleString(language);
  const actionLabel = selected?.type === 'delete' ? t('delete') : t('bedrockRestore');
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Archive aria-hidden="true" />{t('backups')}</CardTitle>
        <CardDescription>{t('bedrockBackupHelp')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4" aria-busy={busy}>
        <div className="flex flex-wrap items-center gap-2">
          {canManage && <Button type="button" variant="minepanel" disabled={busy || status !== 'running'} onClick={() => void run()}>{t('bedrockBackupNow')}</Button>}
          <Button type="button" variant="outline" disabled={loading || busy} onClick={() => setRevision((value) => value + 1)}><RefreshCw aria-hidden="true" />{t('refresh')}</Button>
        </div>
        {!loading && !failed && <p className="text-sm">{t('bedrockSnapshotSize')} · {formatBytes(snapshots.reduce((sum, row) => sum + row.bytes, 0))}</p>}
        {previousPath && <p role="status" className="break-all text-sm">{t('bedrockPreviousWorld')} <code>{previousPath}</code></p>}
        {busy && <p role="status">{t('bedrockBackupWorking')}</p>}
        {loading ? <p role="status">{t('loading')}</p> : failed ? <p role="alert">{t('bedrockBackupListError')}</p> : snapshots.length === 0 ? <p>{t('bedrockBackupEmpty')}</p> : (
          <ul className="divide-y divide-gray-700" aria-label={t('backupSnapshots')}>
            {snapshots.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="break-all font-medium">{row.world}</p>
                  <p className="text-sm text-gray-400"><time dateTime={row.createdAt}>{date(row)}</time> · {formatBytes(row.bytes)}</p>
                </div>
                {canRestore && <Button type="button" variant="outline" aria-label={`${t('bedrockRestore')} · ${row.world} · ${date(row)}`} disabled={busy || status !== 'stopped'} onClick={() => setSelected({ type: 'restore', snapshot: row })}>{t('bedrockRestore')}</Button>}
                {canManage && <Button type="button" variant="outline" aria-label={`${t('delete')} · ${row.world} · ${date(row)}`} disabled={busy} onClick={() => setSelected({ type: 'delete', snapshot: row })}>{t('delete')}</Button>}
              </li>
            ))}
          </ul>
        )}
        <AlertDialog open={!!selected} onOpenChange={(open) => { if (!open) setSelected(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{actionLabel}</AlertDialogTitle>
              <AlertDialogDescription>{selected && t(selected.type === 'delete' ? 'bedrockDeleteConfirm' : 'bedrockRestoreConfirm').replace(/\{(world|date)\}/g, (_, key: string) => key === 'world' ? selected.snapshot.world : date(selected.snapshot))}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction disabled={busy || (selected?.type === 'restore' && status !== 'stopped')} onClick={() => { if (selected) void run(selected); }}>{actionLabel}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}
