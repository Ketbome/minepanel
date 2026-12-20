'use client';

import { useEffect, useState } from 'react';
import { Bell, Globe, Loader2, Monitor, Moon, Save, ShieldCheck, Sun, SunMoon } from 'lucide-react';
import { useTheme } from 'next-themes';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { LanguageSelector } from '@/components/ui/language-selector';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { mcToast } from '@/lib/utils/minecraft-toast';
import { cn } from '@/lib/utils';
import { getSettings, updateSettings } from '@/services/settings/settings.service';
import { getCurrentUser } from '@/services/users/users.service';

export default function PreferencesSettingsPage() {
  const { t, language } = useLanguage();
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const [isSaving, setIsSaving] = useState(false);
  const [isSavingAudit, setIsSavingAudit] = useState(false);
  const [role, setRole] = useState<string>('USER');
  const [auditRetentionDays, setAuditRetentionDays] = useState('15');

  useEffect(() => {
    Promise.all([getCurrentUser(), getSettings()])
      .then(([user, settings]) => {
        setRole(user.role);
        setAuditRetentionDays(String(settings.auditRetentionDays ?? 15));
      })
      .catch((error) => {
        console.error('Error loading preferences settings:', error);
      });
  }, []);

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await updateSettings({ language });
      mcToast.success(t('settingsSaved'));
    } catch (error) {
      console.error('Error saving settings:', error);
      mcToast.error(t('settingsSaveFailed'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveAuditRetention = async () => {
    setIsSavingAudit(true);
    try {
      await updateSettings({ auditRetentionDays: Number(auditRetentionDays) });
      mcToast.success(t('settingsSaved'));
    } catch (error) {
      console.error('Error saving audit retention:', error);
      mcToast.error(t('settingsSaveFailed'));
    } finally {
      setIsSavingAudit(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card className="border-2 border-gray-700/60 bg-gray-900/80 backdrop-blur-md shadow-xl">
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-600/20">
              <Globe className="h-5 w-5 text-emerald-400" />
            </div>
            <div>
              <CardTitle className="text-gray-100 font-minecraft">{t('appearanceSettings')}</CardTitle>
              <CardDescription className="text-gray-400">{t('languageDesc')}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label className="text-gray-200">{t('language')}</Label>
            <LanguageSelector />
          </div>
          <Button type="button" onClick={handleSave} disabled={isSaving} className="bg-emerald-400 hover:bg-emerald-300 text-gray-950 font-minecraft">
            {isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            {isSaving ? t('saving') : t('saveChanges')}
          </Button>
        </CardContent>
      </Card>

      <Card className="border-2 border-gray-700/60 bg-gray-900/80 backdrop-blur-md shadow-xl">
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-600/20">
              <SunMoon className="h-5 w-5 text-emerald-400" />
            </div>
            <div>
              <CardTitle className="text-gray-100 font-minecraft">{t('themeTitle')}</CardTitle>
              <CardDescription className="text-gray-400">{t('themeDesc')}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {/* Applies at once and is kept per browser, like the season switch */}
          <div role="radiogroup" aria-label={t('themeTitle')} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {([
              ['dark', Moon, 'themeDark'],
              ['light', Sun, 'themeLight'],
              ['system', Monitor, 'themeSystem'],
            ] as const).map(([value, Icon, label]) => {
              const active = mounted && theme === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setTheme(value)}
                  className={cn(
                    'flex items-center gap-3 border-2 px-3 py-3 text-left font-minecraft text-sm transition-colors',
                    active ? 'border-[var(--mc-frame)] bg-emerald-600/25 text-emerald-300' : 'border-gray-700/60 text-gray-300 hover:bg-black/30',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  {t(label)}
                </button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Card className="border-2 border-gray-700/60 bg-gray-900/80 backdrop-blur-md shadow-xl">
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-600/20">
              <Bell className="h-5 w-5 text-emerald-400" />
            </div>
            <div>
              <CardTitle className="text-gray-100 font-minecraft">{t('notificationSettings')}</CardTitle>
              <CardDescription className="text-gray-400">{t('enableNotificationsDesc')}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-200">{t('enableNotifications')}</p>
              <p className="text-xs text-gray-500">{t('enableNotificationsDesc')}</p>
            </div>
            <Button type="button" variant="outline" disabled className="bg-gray-800 border-gray-700 text-gray-400">
              {t('comingSoon')}
            </Button>
          </div>
        </CardContent>
      </Card>

      {role === 'ADMIN' ? (
        <Card className="border-2 border-gray-700/60 bg-gray-900/80 backdrop-blur-md shadow-xl">
          <CardHeader>
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-600/20">
                <ShieldCheck className="h-5 w-5 text-emerald-400" />
              </div>
              <div>
                <CardTitle className="text-gray-100 font-minecraft">{t('auditRetentionTitle')}</CardTitle>
                <CardDescription className="text-gray-400">{t('auditRetentionDesc')}</CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label className="text-gray-200">{t('auditRetentionDays')}</Label>
              <Input type="number" min={1} max={365} value={auditRetentionDays} onChange={(event) => setAuditRetentionDays(event.target.value)} className="bg-gray-800 border-gray-700 text-gray-100" />
            </div>
            <Button type="button" onClick={handleSaveAuditRetention} disabled={isSavingAudit} className="bg-emerald-400 hover:bg-emerald-300 text-gray-950 font-minecraft">
              {isSavingAudit ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              {isSavingAudit ? t('saving') : t('saveChanges')}
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
