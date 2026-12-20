'use client';

import { useEffect, useRef } from 'react';

const COLORS = ['#9dff3f', '#4aa8ff', '#ffd34d', '#ff6b6b', '#c3a6f2', '#f7a8c8'];
const PIECES = 300;
const RAIN_MS = 6000;

const pick = (min: number, max: number) => min + Math.random() * (max - min);

// Square paper pieces raining over the panel, flipping as they fall; clicks go through. Under
// reduced motion a still scatter shows and fades.
export function Confetti({ onDone }: { readonly onDone: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);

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

    const pieces = Array.from({ length: PIECES }, () => ({
      x: pick(0, width),
      y: pick(-height * 0.6, -10),
      vx: pick(-0.6, 0.6),
      vy: pick(1.6, 3.4),
      flip: pick(0, Math.PI * 2),
      spin: pick(0.08, 0.2),
      size: pick(5, 8),
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
    }));

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const p of pieces) {
        ctx.fillStyle = p.color;
        ctx.fillRect(Math.round(p.x), Math.round(pick(0, height)), p.size, p.size);
      }
      el.classList.add('is-fading');
      const done = window.setTimeout(onDone, 2600);
      return () => window.clearTimeout(done);
    }

    const started = performance.now();
    let last = started;
    let frame = 0;
    const tick = (now: number) => {
      const dt = Math.min(3, (now - last) / 16.7);
      last = now;
      ctx.clearRect(0, 0, width, height);
      let falling = 0;
      for (const p of pieces) {
        p.flip += p.spin * dt;
        p.x += (p.vx + Math.sin(p.flip * 0.5) * 0.4) * dt;
        p.y += p.vy * dt;
        if (p.y > height) {
          // keep it raining until the time is up
          if (now - started > RAIN_MS) continue;
          p.y = -10;
          p.x = pick(0, width);
        }
        falling++;
        ctx.fillStyle = p.color;
        const h = Math.max(1, Math.round(p.size * Math.abs(Math.cos(p.flip))));
        ctx.fillRect(Math.round(p.x), Math.round(p.y), p.size, h);
      }
      if (!falling) {
        onDone();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [onDone]);

  return <canvas ref={canvas} className="pa-confetti" aria-hidden="true" />;
}
