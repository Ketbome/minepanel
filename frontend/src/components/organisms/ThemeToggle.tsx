'use client';

import { useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import { Moon, Sun } from 'lucide-react';
import { useLanguage } from '@/lib/hooks/useLanguage';

// Flips between Dark and Light; Preferences also offers System.
export function ThemeToggle() {
  const { t } = useLanguage();
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const light = mounted && resolvedTheme === 'light';
  const label = t(light ? 'themeSwitchToDark' : 'themeSwitchToLight');
  return (
    <button
      type="button"
      onClick={() => setTheme(light ? 'dark' : 'light')}
      className="mc-slot hidden h-11 w-11 items-center justify-center text-gray-400 transition-colors hover:text-[var(--mc-emerald)] sm:flex"
      aria-label={label}
      title={label}
    >
      {light ? <Moon className="h-5 w-5" /> : <Sun className="h-5 w-5" />}
    </button>
  );
}
