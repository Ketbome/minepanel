import { useRef, useState } from 'react';
import { Archive } from 'lucide-react';
import { isAxiosError } from 'axios';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { runBackup } from '@/services/docker/fetchs';

interface BackupActionsProps {
  serverId: string;
  running: boolean;
  enabled: boolean;
}

export function BackupActions({ serverId, running, enabled }: BackupActionsProps) {
  const { t } = useLanguage();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  async function handleBackup() {
    if (!enabled || !running || pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      await runBackup(serverId);
      setMessage(t('backupCreated'));
    } catch (error) {
      const detail = isAxiosError(error) && error.response?.data?.message;
      setMessage(typeof detail === 'string' ? detail : t('backupActionFailed'));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <section className="space-y-2">
    <Button variant="minepanel" type="button" disabled={busy || !enabled || !running}
      aria-describedby={!enabled || !running ? 'backup-run-hint' : undefined} onClick={handleBackup}>
      <Archive aria-hidden="true" />{t('backupNow')}
    </Button>
    {(!enabled || !running) && <p id="backup-run-hint" className="text-sm text-gray-400">
      {t(enabled ? 'backupStartHint' : 'backupEnableHint')}
    </p>}
    <p role="status" className="text-sm empty:hidden">{busy ? t('loading') : message}</p>
  </section>;
}
