'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { useSeasonStore } from '@/lib/store/season-store';
import { cn } from '@/lib/utils';
import { celebrate } from './layer';
import { horn } from './sound';
import { Voxel } from './voxel';
import { minepanelYears } from './years';

// Minepanel's own logo in a party hat, with its age; a poke bounces the hat and throws confetti
export function Logo({ collapsed, still = false }: { readonly collapsed: boolean; readonly still?: boolean }) {
  const { t } = useLanguage();
  const years = useSeasonStore((s) => minepanelYears(s.date));
  const [bounce, setBounce] = useState(false);
  const timer = useRef(0);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const poke = () => {
    horn();
    setBounce(false);
    window.requestAnimationFrame(() => setBounce(true));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setBounce(false), 600);
    celebrate(t('partyMinepanel').replace('{years}', String(years)));
  };

  const age = t('partyYears').replace('{years}', String(years));
  const body = (
    <>
      <Voxel name="hat" className="pa-hat" />
      <Image src="/images/minepanel-logo.svg" alt="" width={64} height={64} className="pa-logo-img" />
      {!collapsed && (
        <span className="pa-age font-minecraft" aria-hidden="true">
          {age}
        </span>
      )}
    </>
  );

  if (still) return <div className="pa-logo">{body}</div>;
  return (
    <button type="button" onClick={poke} aria-label={`${t('partyLogo')}. ${age}`} className={cn('pa-logo', bounce && 'is-bouncing')} style={{ width: collapsed ? 40 : 64 }}>
      {body}
    </button>
  );
}
