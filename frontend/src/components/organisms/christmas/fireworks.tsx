'use client';

import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { fireworks } from '@/lib/season-fx/fireworks';
import { cn } from '@/lib/utils';
import { useLeave } from '../season/use-leave';
import { jingle, pop } from './sound';

// New Year's take on the storm: shells of several kinds burst for a few seconds and the year is
// written in gold at the end. A click sends one more to that spot, the launch button one at
// random. Esc or the end button ends it. With reduced motion the bursts are drawn once.
export function Fireworks({ year, onDone }: { readonly year: number; readonly onDone: () => void }) {
  const { t } = useLanguage();
  const canvas = useRef<HTMLCanvasElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const launch = useRef<(x: number, y: number) => void>(() => {});
  const [still] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [leaving, leave] = useLeave(onDone, 500);

  useEffect(() => {
    if (!canvas.current) return;
    jingle();
    button.current?.focus();
    const show = fireworks(canvas.current, { year, onPop: pop, onDone: leave });
    launch.current = show.launch;
    return show.stop;
  }, [year, leave]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') leave();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [leave]);

  return (
    <div className={cn('xm-fireworks', leaving && 'is-leaving')} role="dialog" aria-modal="true" aria-label={t(still ? 'newYearFireworksStill' : 'newYearFireworks')}>
      <canvas ref={canvas} onPointerDown={(e) => launch.current(e.clientX, e.clientY)} />
      <div className="xm-storm__hud font-minecraft">
        <p className="text-base text-[#ffd34d]">{t('newYearGreeting').replace('{year}', String(year))}</p>
        <p className="text-xs">{t(still ? 'newYearFireworksStill' : 'newYearFireworks')}</p>
        {!still && (
          <button type="button" onClick={() => launch.current(window.innerWidth * (0.12 + Math.random() * 0.76), window.innerHeight * (0.12 + Math.random() * 0.33))} className="mc-btn px-3 py-1.5 text-xs">
            {t('newYearLaunch')}
          </button>
        )}
        <button ref={button} type="button" onClick={leave} className="mc-btn px-3 py-1.5 text-xs">
          {t('newYearEnd')}
        </button>
      </div>
    </div>
  );
}
