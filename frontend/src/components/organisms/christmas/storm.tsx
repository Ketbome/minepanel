'use client';

import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { aurora } from '@/lib/season-fx/aurora';
import { snow } from '@/lib/season-fx/snow';
import { cn } from '@/lib/utils';
import { useLeave } from '../season/use-leave';
import { blizzard, chime, jingle } from './sound';
import { Voxel } from './voxel';

const COLORS = ['Red', 'Green', 'Blue'] as const;
const COUNT = 6;
const SPARK_COLORS = ['#ffd34d', '#ff4a5c', '#5dff8a', '#4aa8ff'];
const SPARKS = Array.from({ length: 12 }, (_, i) => {
  const angle = ((i + 0.5) / 12) * Math.PI - Math.PI;
  const reach = 46 + (i % 3) * 24;
  return {
    '--sx': `${Math.cos(angle) * reach}px`,
    '--sy': `${Math.sin(angle) * reach - 20}px`,
    '--c': SPARK_COLORS[i % 4],
  } as CSSProperties;
});

// the steps of .xm-drift's outline: [right edge, how far down its top is], as fractions
const BANK_HEIGHT = 215;
const BANK = [[0.06, 0.3], [0.14, 0.18], [0.22, 0.26], [0.31, 0.12], [0.4, 0.22], [0.49, 0.08], [0.58, 0.2], [0.67, 0.14], [0.75, 0.28], [0.84, 0.1], [0.92, 0.22], [1, 0.16]];
const depthAt = (at: number) => BANK.find(([edge]) => at <= edge)?.[1] ?? 0.16;

const pick = (min: number, max: number) => min + Math.random() * (max - min);

// A snowstorm under the northern lights: gifts drop, bounce and settle in the snow. Opening them
// all, Esc or the button clears the sky.
export function Storm({ onDone }: { readonly onDone: () => void }) {
  const { t } = useLanguage();
  const button = useRef<HTMLButtonElement>(null);
  const lights = useRef<HTMLCanvasElement>(null);
  const flakes = useRef<HTMLCanvasElement>(null);
  const storm = useRef<ReturnType<typeof snow> | null>(null);
  const [opened, setOpened] = useState<number[]>([]);
  const [leaving, leave] = useLeave(onDone, 700);

  useEffect(() => {
    if (!lights.current || !flakes.current) return;
    const dim = aurora(lights.current);
    storm.current = snow(flakes.current);
    return () => {
      dim();
      storm.current?.stop();
    };
  }, []);

  const gifts = useMemo(() => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const size = Math.max(56, Math.min(96, w / 12));
    const lane = (w - size) / COUNT;
    return Array.from({ length: COUNT }, (_, i) => {
      const x = lane * (i + pick(0.2, 0.8));
      return {
        color: COLORS[i % COLORS.length],
        size,
        x,
        // sunk a little into the snow under its middle
        land: h - BANK_HEIGHT * (1 - depthAt((x + size / 2) / w)) - size * 0.66,
        delay: `${(0.3 + i * 0.32 + pick(0, 0.25)).toFixed(2)}s`,
      };
    });
  }, []);

  useEffect(() => {
    jingle();
    const stop = blizzard();
    button.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') leave();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      stop();
      window.removeEventListener('keydown', onKey);
    };
  }, [leave]);

  useEffect(() => {
    if (opened.length < COUNT) return;
    jingle();
    const done = window.setTimeout(leave, 2600);
    return () => window.clearTimeout(done);
  }, [opened, leave]);

  const open = (i: number) => {
    if (opened.includes(i)) return;
    chime();
    setOpened((list) => [...list, i]);
  };

  return (
    <div className={cn('xm-storm', leaving && 'is-leaving')} role="dialog" aria-modal="true" aria-label={t('christmasStorm')}>
      <canvas ref={lights} className="xm-aurora" aria-hidden="true" />
      <canvas ref={flakes} className="xm-blizzard" aria-hidden="true" />
      <div className="xm-drift" aria-hidden="true" />

      {gifts.map(({ color, size, x, land, delay }, i) => {
        const isOpen = opened.includes(i);
        return (
          <button
            key={i}
            type="button"
            className={cn('xm-gift', isOpen && 'is-open')}
            style={{ left: x, width: size, ['--land' as string]: `${land}px`, ['--wait' as string]: delay }}
            // the squash starts as the gift touches the snow
            onAnimationStart={(e) => e.animationName === 'xm-gift-land' && storm.current?.puff(x + size / 2, land + size * 0.72)}
            onClick={() => open(i)}
            disabled={isOpen}
            aria-label={t('christmasGift')}
          >
            {isOpen ? (
              <>
                <span className="xm-gift__light" />
                <Voxel name={`gift${color}Open`} />
                <Voxel name={`gift${color}Lid`} className="xm-gift__lid" />
                {SPARKS.map((style, k) => (
                  <span key={k} className="xm-spark" style={style}>
                    <i />
                  </span>
                ))}
              </>
            ) : (
              <Voxel name={`gift${color}`} />
            )}
          </button>
        );
      })}

      <div className="xm-storm__hud font-minecraft">
        <p className="text-sm">{opened.length === COUNT ? t('christmasAllOpened') : t('christmasStorm')}</p>
        <p className="mp-tag text-xs">{t('christmasOpened').replace('{n}', String(opened.length)).replace('{total}', String(COUNT))}</p>
        <button ref={button} type="button" onClick={leave} className="mc-btn px-3 py-1.5 text-xs">
          {t('christmasClearSky')}
        </button>
      </div>
    </div>
  );
}
