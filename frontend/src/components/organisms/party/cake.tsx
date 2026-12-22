'use client';

import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { useSeasonStore } from '@/lib/store/season-store';
import { cn } from '@/lib/utils';
import { celebrate } from './layer';
import { puff, song } from './sound';
import { anchorAt, Voxel } from './voxel';
import { minecraftYears } from './years';

const CANDLES = 5;
const RELIGHT_MS = 5000;

// Each poke blows out one candle; with the last one out, confetti for Minecraft's birthday. The
// candles light again a few seconds later.
export function Cake({ collapsed }: { readonly collapsed: boolean }) {
  const { t } = useLanguage();
  const years = useSeasonStore((s) => minecraftYears(s.date));
  const [out, setOut] = useState(0);
  const [poked, setPoked] = useState(false);
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const later = (fn: () => void, ms: number) => timers.current.push(window.setTimeout(fn, ms));

  const poke = () => {
    setPoked(true);
    later(() => setPoked(false), 120);
    if (out >= CANDLES) return;
    puff();
    setOut(out + 1);
    if (out + 1 < CANDLES) return;
    song();
    celebrate(t('partyMinecraft').replace('{years}', String(years)));
    later(() => setOut(0), RELIGHT_MS);
  };

  return (
    <button
      type="button"
      onClick={poke}
      aria-label={t('partyCake')}
      className={cn('pa-cake', poked && 'is-poked')}
      style={{ width: collapsed ? 40 : 76, ...Object.fromEntries(Array.from({ length: out }, (_, i) => [`--f${i}`, 0])) }}
    >
      <Voxel name="cake" />
      {Array.from({ length: out }, (_, i) => (
        <span key={i} className="pa-smoke" style={anchorAt('cake', `f${i}`)}>
          <i />
          <i />
          <i />
        </span>
      ))}
    </button>
  );
}
