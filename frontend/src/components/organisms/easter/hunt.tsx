'use client';

import { usePathname } from 'next/navigation';
import { type CSSProperties, useEffect, useState } from 'react';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { cn } from '@/lib/utils';
import { EGG_PAGES, type EggPage, useHuntStore } from './hunt-store';
import { fanfare, found as foundSound } from './sound';
import { colorsOf, EGG_NAMES, Voxel } from './voxel';

function pageOf(path: string): EggPage | null {
  if (path === '/dashboard' || path.startsWith('/dashboard/home')) return 'home';
  if (path === '/dashboard/servers') return 'servers';
  if (path.startsWith('/dashboard/servers/')) return 'server';
  if (path.startsWith('/dashboard/files')) return 'files';
  if (path.startsWith('/dashboard/world-library')) return 'worlds';
  if (path.startsWith('/dashboard/templates')) return 'templates';
  return null;
}

// Each egg peeks in from the right edge of the window: pages keep at least 15px of padding
// there, so it never sits on a control, and content scrolls past it. The height changes every
// year but stays put for the whole season.
const SPOTS: CSSProperties[] = ['24%', '36%', '48%', '60%', '72%', '84%'].map((top, i) => ({ top, rotate: `${i % 2 ? -14 : -24}deg` }));

const NEWS_MS = { start: 5000, found: 2500, done: 6500 };

const POP_MS = 700;
// shells fly up and away from the window's edge, then fall
const SHELLS = Array.from({ length: 14 }, (_, i) => {
  const angle = Math.PI * (0.55 + (i / 13) * 0.75);
  const reach = 34 + ((i * 7) % 5) * 11;
  return { '--sx': `${Math.cos(angle) * reach}px`, '--sy': `${-Math.sin(angle) * reach - 14}px`, '--turn': `${(i % 2 ? 1 : -1) * (140 + i * 20)}deg` } as CSSProperties;
});

function Egg({ page, year }: { readonly page: EggPage; readonly year: number }) {
  const { t } = useLanguage();
  const find = useHuntStore((s) => s.find);
  const [popping, setPopping] = useState(false);
  const index = EGG_PAGES.indexOf(page);
  const spot = SPOTS[(year + index * 5) % SPOTS.length];

  const pick = () => {
    if (popping) return;
    setPopping(true);
    foundSound();
    window.setTimeout(() => find(page), POP_MS);
  };

  return (
    <button
      type="button"
      className={cn('ea-egg', popping && 'is-popping')}
      style={spot}
      onClick={pick}
      aria-label={t('easterEgg')}
    >
      <Voxel name={EGG_NAMES[index]} />
      {popping &&
        SHELLS.map((shell, i) => {
          const paints = colorsOf(EGG_NAMES[index]);
          return (
            <span key={i} className="ea-shell" style={shell}>
              <i style={{ background: paints[(i * 5) % paints.length] }} />
            </span>
          );
        })}
    </button>
  );
}

export function Hunt() {
  const { t } = useLanguage();
  const path = usePathname();
  const { year, active, found, news, dismiss } = useHuntStore();
  const page = pageOf(path);

  useEffect(() => {
    if (!news) return;
    if (news === 'done') fanfare();
    const timer = window.setTimeout(dismiss, NEWS_MS[news]);
    return () => window.clearTimeout(timer);
  }, [news, found.length, dismiss]);

  const total = EGG_PAGES.length;
  const text =
    news === 'start'
      ? t('easterHuntStart').replace('{total}', String(total))
      : news === 'done'
        ? t('easterAllFound')
        : t('easterFound').replace('{n}', String(found.length)).replace('{total}', String(total));

  return (
    <>
      {active && page && !found.includes(page) && <Egg key={page} page={page} year={year} />}
      {news && (
        <button type="button" className="ea-news font-minecraft" onClick={dismiss} role="status">
          <Voxel name={news === 'done' ? 'basketFull' : news === 'start' ? 'basket' : EGG_NAMES[EGG_PAGES.indexOf(found.at(-1) ?? 'home')]} className={news === 'found' ? 'w-6' : 'w-12'} />
          <span>{text}</span>
        </button>
      )}
    </>
  );
}
