import { isAxiosError } from 'axios';
import { useRef, useState } from 'react';
import { restoreBackupSnapshot, type ResticSnapshot } from '@/services/docker/fetchs';
import { useLanguage } from './useLanguage';

export function useBackupRestore(serverId: string) {
  const { t } = useLanguage();
  const pending = useRef(false);
  const [restoring, setRestoring] = useState('');
  const [restoreStatus, setRestoreStatus] = useState('');

  const restore = async (snapshot: ResticSnapshot) => {
    if (pending.current || !window.confirm(t('restoreBackupConfirm').replace('{snapshot}', snapshot.shortId))) return;
    pending.current = true;
    setRestoring(snapshot.id);
    setRestoreStatus(`${t('restoringBackup')} ${snapshot.shortId}`);
    try {
      const result = await restoreBackupSnapshot(serverId, snapshot.id).catch(async error => {
        if (!isAxiosError(error) || error.response?.data?.code !== 'RESTORE_LAYOUT_REQUIRED') throw error;
        const source = window.prompt(t('restoreBackupLayout'));
        if (source !== '.' && source !== '/data') return null;
        return restoreBackupSnapshot(serverId, snapshot.id, source === '.' ? 'relative' : 'absolute');
      });
      if (!result) { setRestoreStatus(''); return; }
      const { previousData } = result;
      setRestoreStatus(previousData ? t('restoreBackupDone').replace('{directory}', previousData) : t('restoreBackupRecovered'));
    } catch (error) {
      setRestoreStatus(isAxiosError(error) && typeof error.response?.data?.message === 'string'
        ? error.response.data.message : t('restoreBackupFailed'));
    } finally {
      pending.current = false;
      setRestoring('');
    }
  };

  return { restoring, restoreStatus, restore };
}
