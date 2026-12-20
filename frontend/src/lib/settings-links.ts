import type { LucideIcon } from 'lucide-react';
import { AlertTriangle, KeyRound, KeySquare, Network, Palette, ScrollText, Shield, SlidersHorizontal, User } from 'lucide-react';
import type { TranslationKey } from '@/lib/translations';
import type { User as CurrentUser } from '@/services/users/users.service';

export interface SettingsLink {
  href: string;
  label: TranslationKey;
  icon: LucideIcon;
}

// The settings pages a user may open: the settings nav and the command palette both list these,
// so neither offers a page the other hides.
export function settingsLinks(user: CurrentUser | null): SettingsLink[] {
  const admin = user?.role === 'ADMIN';
  const can = (permission: keyof CurrentUser['access']['permissions']) => admin || !!user?.access.permissions[permission];
  return [
    { href: '/dashboard/settings/account', label: 'settingsNavAccount', icon: User },
    ...(can('manageUsers')
      ? [
          { href: '/dashboard/settings/access', label: 'settingsNavAccess' as const, icon: Shield },
          { href: '/dashboard/settings/audit', label: 'settingsNavAudit' as const, icon: ScrollText },
        ]
      : []),
    ...(can('accessAllServers') ? [{ href: '/dashboard/settings/integrations', label: 'settingsNavIntegrations' as const, icon: KeyRound }] : []),
    ...(can('useApiTokens') ? [{ href: '/dashboard/settings/api-tokens', label: 'settingsNavApiTokens' as const, icon: KeySquare }] : []),
    { href: '/dashboard/settings/preferences', label: 'settingsNavPreferences', icon: Palette },
    ...(can('accessAllServers')
      ? [
          { href: '/dashboard/settings/network', label: 'settingsNavNetwork' as const, icon: Network },
          { href: '/dashboard/settings/defaults', label: 'settingsNavDefaults' as const, icon: SlidersHorizontal },
        ]
      : []),
    { href: '/dashboard/settings/danger', label: 'settingsNavDanger', icon: AlertTriangle },
  ];
}
