'use client';

import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { cn } from '@/lib/utils';
import { EGG_PAGES, useHuntStore } from './hunt-store';
import { hop } from './sound';
import { Voxel } from './voxel';

// The sidebar bunny hops when poked. With no hunt running, the poke hides six eggs across the
// panel; while one runs it shows how many are found.
export function Bunny({ collapsed }: { readonly collapsed: boolean }) {
  const { t } = useLanguage();
  const { active, found, news, start } = useHuntStore();
  const [hopping, setHopping] = useState(false);
  const timer = useRef(0);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const jump = () => {
    setHopping(false);
    window.requestAnimationFrame(() => setHopping(true));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setHopping(false), 650);
  };

  // it cheers when the basket fills, wherever the last egg was
  useEffect(() => {
    if (news === 'done') jump();
  }, [news]);

  const poke = () => {
    hop();
    jump();
    if (!active) start();
  };

  const count = `${found.length}/${EGG_PAGES.length}`;
  const label = active ? `${t('easterBunny')}. ${t('easterFound').replace('{n}', String(found.length)).replace('{total}', String(EGG_PAGES.length))}` : t('easterBunny');

  return (
    <button type="button" onClick={poke} aria-label={label} className={cn('ea-bunny', hopping && 'is-hopping')} style={{ width: collapsed ? 36 : 64 }}>
      <Voxel name="bunny" />
      {active && (
        <span className="ea-count font-minecraft" aria-hidden="true">
          {count}
        </span>
      )}
    </button>
  );
}
