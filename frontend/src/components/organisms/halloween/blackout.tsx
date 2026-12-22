'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { cn } from '@/lib/utils';
import { useLeave } from '../season/use-leave';
import { chime, click, screech, wind } from './sound';
import { Voxel } from './voxel';

type Creature = 'spider' | 'eyes' | 'rake';

const ALL: Creature[] = ['spider', 'eyes', 'rake'];
const LAMP = 170;
const LEAVE_MS = 800;

const pick = (min: number, max: number) => min + Math.random() * (max - min);

// Lights out: the pointer drags a lantern that swings behind it, and three things hide in the
// dark. Esc, the button, or finding all three brings the lights back, spreading from the lantern.
export function Blackout({ onDone }: { readonly onDone: () => void }) {
  const { t } = useLanguage();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [found, setFound] = useState<Creature[]>([]);
  const foundRef = useRef<Creature[]>([]);
  const [leaving, leave] = useLeave(onDone, LEAVE_MS);
  const leavingAt = useRef(0);

  const spots = useMemo(() => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const left = Math.random() < 0.5;
    const rakeHeight = Math.min(h * 0.62, 520);
    return {
      spider: { x: pick(0.2, 0.8) * w, y: pick(0.25, 0.45) * h },
      eyes: { x: pick(0.12, 0.88) * w, y: pick(0.55, 0.75) * h },
      rake: { x: left ? w * 0.06 : w * 0.94, y: h - rakeHeight * 0.82, left, height: rakeHeight },
    };
  }, []);

  useEffect(() => {
    click();
    const stop = wind();
    button.current?.focus();
    const el = root.current;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const target = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const lamp = { ...target, vx: 0, vy: 0, swing: 0, spin: 0 };
    let frame = 0;
    let last = performance.now();

    const light = (now: number) => {
      const dt = Math.min(3, (now - last) / 16.67);
      last = now;
      if (still) {
        lamp.x = target.x;
        lamp.y = target.y;
      } else {
        // a stiff spring to the pointer, and a loose pendulum hanging from it
        const before = lamp.vx;
        lamp.vx = (lamp.vx + (target.x - lamp.x) * 0.09 * dt) * 0.66 ** dt;
        lamp.vy = (lamp.vy + (target.y - lamp.y) * 0.09 * dt) * 0.66 ** dt;
        lamp.x += lamp.vx * dt;
        lamp.y += lamp.vy * dt;
        lamp.spin = (lamp.spin + (lamp.vx - before) * 0.55 - lamp.swing * 0.03 * dt) * 0.95 ** dt;
        lamp.swing = Math.max(-48, Math.min(48, lamp.swing + lamp.spin * dt));
      }

      // a candle breathes slowly and gutters now and then
      const t = now / 1000;
      const flame = still ? 0 : 7 * Math.sin(t * 2.3) + 5 * Math.sin(t * 7.1 + 1) + 4 * Math.sin(t * 17.3) * Math.max(0, Math.sin(t * 0.9));
      const gone = leavingAt.current && !still ? Math.min(1, (now - leavingAt.current) / (LEAVE_MS * 0.9)) : 0;
      el?.style.setProperty('--x', `${lamp.x.toFixed(1)}px`);
      el?.style.setProperty('--y', `${lamp.y.toFixed(1)}px`);
      el?.style.setProperty('--swing', `${lamp.swing.toFixed(1)}deg`);
      el?.style.setProperty('--r', `${(LAMP + flame + gone ** 2 * 2.4 * Math.hypot(window.innerWidth, window.innerHeight)).toFixed(1)}px`);

      for (const name of ALL) {
        if (leavingAt.current || foundRef.current.includes(name)) continue;
        // the Rake is caught by the face, not the feet
        const spot = name === 'rake' ? { x: spots.rake.x, y: spots.rake.y + spots.rake.height * 0.1 } : spots[name];
        if (Math.hypot(lamp.x - spot.x, lamp.y - spot.y) > LAMP * 0.6) continue;
        foundRef.current = [...foundRef.current, name];
        setFound(foundRef.current);
        if (name === 'rake') screech();
        else chime();
      }
      frame = requestAnimationFrame(light);
    };
    frame = requestAnimationFrame(light);

    const onMove = (e: PointerEvent) => {
      target.x = e.clientX;
      target.y = e.clientY;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') leave();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('keydown', onKey);
    return () => {
      stop();
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('keydown', onKey);
    };
  }, [leave, spots]);

  // the switch clicks as the light starts to spread
  useEffect(() => {
    if (!leaving) return;
    leavingAt.current = performance.now();
    click();
  }, [leaving]);

  useEffect(() => {
    if (found.length < ALL.length) return;
    const done = window.setTimeout(leave, 2600);
    return () => window.clearTimeout(done);
  }, [found, leave]);

  const seen = (name: Creature) => found.includes(name);
  const { spider, eyes, rake } = spots;

  return (
    <div ref={root} className={cn('hw-blackout', leaving && 'is-leaving')} role="dialog" aria-modal="true" aria-label={t('halloweenBlackout')}>
      <div
        className={cn('hw-creature', seen('spider') && 'is-found')}
        style={{ left: spider.x, top: 0, translate: seen('spider') ? `0 -${spider.y + 60}px` : undefined }}
      >
        <div className="absolute left-0 top-0 w-px bg-[rgba(220,210,240,0.45)]" style={{ height: spider.y - 14 }} />
        <div className={cn('hw-frames absolute', seen('spider') && 'is-moving')} style={{ left: -24, top: spider.y - 22, width: 48 }}>
          <Voxel name="spider" />
          <Voxel name="spiderStep" />
        </div>
      </div>

      <div
        className={cn('hw-creature hw-rake', seen('rake') && 'is-found')}
        style={{
          left: rake.x,
          top: rake.y,
          height: rake.height,
          translate: seen('rake') ? `-50% ${rake.height}px` : '-50% 0',
          scale: rake.left ? '1 1' : '-1 1',
        }}
      >
        <Voxel name={seen('rake') ? 'rakeCover' : 'rake'} style={{ height: '100%', width: 'auto' }} />
      </div>

      <div className="hw-blackout__dark" />

      <div className={cn('hw-dark-eyes', seen('eyes') && 'is-found')} style={{ left: eyes.x - 19, top: eyes.y - 3 }}>
        <i />
        <i />
      </div>

      <div className="hw-blackout__lamp">
        <Voxel name="lantern" className="hw-lit" />
      </div>

      <div className="hw-blackout__hud font-minecraft">
        <p className="text-sm">
          {found.length === ALL.length ? t('halloweenAllFound') : t('halloweenBlackout')}
        </p>
        <p className="mp-tag text-xs">{t('halloweenFound').replace('{n}', String(found.length)).replace('{total}', String(ALL.length))}</p>
        <button ref={button} type="button" onClick={leave} className="mc-btn px-3 py-1.5 text-xs">
          {t('halloweenLightsOn')}
        </button>
      </div>
    </div>
  );
}
