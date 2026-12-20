'use client';

import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/lib/hooks/useLanguage';
import { jingle, pop } from './sound';

const COLORS = ['#ffd34d', '#ff4a5c', '#5dff8a', '#4aa8ff', '#ff7ab6', '#f2f6fc'];
const SHOW_MS = 8_000;
const MAX_SPARKS = 900;
const SPARKS_PER_BURST = 64;

interface Rocket {
  x: number;
  y: number;
  vy: number;
  top: number;
  color: string;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
}

const pick = (min: number, max: number) => min + Math.random() * (max - min);
const color = () => COLORS[Math.floor(Math.random() * COLORS.length)];

// New Year's take on the storm: rockets rise from the bottom and burst in square pixels for a
// few seconds; a click sends one more to that spot, the launch button one at random. Esc or the
// end button ends it. With reduced
// motion the bursts are drawn once, without rockets.
export function Fireworks({ year, onDone }: { readonly year: number; readonly onDone: () => void }) {
  const { t } = useLanguage();
  const canvas = useRef<HTMLCanvasElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const launch = useRef<(x: number, y: number) => void>(() => {});
  const [still] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    el.width = width * ratio;
    el.height = height * ratio;
    ctx.scale(ratio, ratio);

    const rockets: Rocket[] = [];
    const sparks: Spark[] = [];

    const burst = (x: number, y: number, tint: string) => {
      for (let i = 0; i < SPARKS_PER_BURST && sparks.length < MAX_SPARKS; i++) {
        const angle = (i / SPARKS_PER_BURST) * Math.PI * 2;
        const speed = pick(1.2, 4.2);
        sparks.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, life: 1, color: i % 5 === 0 ? '#fff1b8' : tint });
      }
    };

    jingle();
    button.current?.focus();

    if (still) {
      // the moment each burst opens, frozen
      for (let k = 0; k < 5; k++) {
        const x = width * (0.15 + k * 0.175);
        const y = height * pick(0.2, 0.45);
        const tint = color();
        for (let i = 0; i < SPARKS_PER_BURST; i++) {
          const angle = (i / SPARKS_PER_BURST) * Math.PI * 2;
          ctx.fillStyle = tint;
          ctx.fillRect(Math.round(x + Math.cos(angle) * 60), Math.round(y + Math.sin(angle) * 60), 3, 3);
        }
      }
      launch.current = () => {};
      return;
    }

    // kept inside the first frame's size: a click below it (the window grew) would give NaN
    launch.current = (x, y) => {
      const top = Math.min(Math.max(y, 0), height * 0.9);
      rockets.push({ x: Math.min(Math.max(x, 0), width), y: height, vy: -Math.sqrt(2 * 0.06 * (height - top)), top, color: color() });
    };

    const started = performance.now();
    let last = started;
    let nextLaunch = started;
    let frame = 0;

    const tick = (now: number) => {
      const dt = Math.min(3, (now - last) / 16.7);
      last = now;
      if (now - started < SHOW_MS && now >= nextLaunch) {
        launch.current(width * pick(0.12, 0.88), height * pick(0.12, 0.45));
        nextLaunch = now + pick(320, 650);
      }

      ctx.clearRect(0, 0, width, height);
      for (let i = rockets.length - 1; i >= 0; i--) {
        const rocket = rockets[i];
        rocket.vy += 0.06 * dt;
        rocket.y += rocket.vy * dt;
        ctx.fillStyle = '#fff1b8';
        ctx.fillRect(Math.round(rocket.x), Math.round(rocket.y), 3, 6);
        if (rocket.vy >= 0 || rocket.y <= rocket.top) {
          rockets.splice(i, 1);
          burst(rocket.x, rocket.y, rocket.color);
          pop();
        }
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const spark = sparks[i];
        spark.vx *= 0.985 ** dt;
        spark.vy = spark.vy * 0.985 ** dt + 0.04 * dt;
        spark.x += spark.vx * dt;
        spark.y += spark.vy * dt;
        spark.life -= 0.011 * dt;
        if (spark.life <= 0) {
          sparks.splice(i, 1);
          continue;
        }
        ctx.globalAlpha = spark.life;
        ctx.fillStyle = spark.color;
        ctx.fillRect(Math.round(spark.x), Math.round(spark.y), 3, 3);
      }
      ctx.globalAlpha = 1;

      if (now - started >= SHOW_MS && rockets.length === 0 && sparks.length === 0) {
        onDone();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [onDone, still]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDone();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDone]);

  return (
    <div className="xm-fireworks" role="dialog" aria-modal="true" aria-label={t(still ? 'newYearFireworksStill' : 'newYearFireworks')}>
      <canvas ref={canvas} onPointerDown={(e) => launch.current(e.clientX, e.clientY)} />
      <div className="xm-storm__hud font-minecraft">
        <p className="text-base text-[#ffd34d]">{t('newYearGreeting').replace('{year}', String(year))}</p>
        <p className="text-xs">{t(still ? 'newYearFireworksStill' : 'newYearFireworks')}</p>
        {!still && (
          <button type="button" onClick={() => launch.current(window.innerWidth * (0.12 + Math.random() * 0.76), window.innerHeight * (0.12 + Math.random() * 0.33))} className="mc-btn px-3 py-1.5 text-xs">
            {t('newYearLaunch')}
          </button>
        )}
        <button ref={button} type="button" onClick={onDone} className="mc-btn px-3 py-1.5 text-xs">
          {t('newYearEnd')}
        </button>
      </div>
    </div>
  );
}
