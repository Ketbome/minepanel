'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { settingsLinks } from '@/lib/settings-links';
import { getCurrentUser, type User as CurrentUser } from '@/services/users/users.service';

const iconClassName = 'h-4 w-4 shrink-0';

export function SettingsNav() {
  const pathname = usePathname();
  const { t } = useLanguage();
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);

  useEffect(() => {
    getCurrentUser()
      .then(setCurrentUser)
      .catch(() => setCurrentUser(null));
  }, []);

  const items = settingsLinks(currentUser).map((link) => ({ ...link, label: t(link.label) }));

  return (
    <aside className="mc-panel h-fit p-3">
      <div className="mb-3 px-3 pt-2">
        <p className="font-minecraft text-xs uppercase tracking-[0.08em] text-gray-500">{t('settingsTitle')}</p>
        <p className="mt-2 text-sm text-gray-400">{t('settingsNavDescription')}</p>
      </div>
      <nav className="space-y-1">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = pathname === item.href;

          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                'flex items-center gap-3 px-3 py-3 text-sm font-minecraft transition-colors',
                isActive
                  ? 'bg-emerald-600/25 text-emerald-300 border-2 border-[var(--mc-frame)] shadow-[inset_2px_2px_0_rgba(255,255,255,0.12),inset_-2px_-2px_0_rgba(0,0,0,0.4)]'
                  : 'border-2 border-transparent text-gray-300 hover:bg-black/40 hover:text-gray-100',
              )}
            >
              <Icon className={iconClassName} />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
