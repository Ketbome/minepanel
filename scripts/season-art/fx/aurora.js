import { prefersStill, stage } from './stage.js';

// Northern lights: three folding curtains, drawn as vertical rays on a small canvas that the
// browser scales up, which is what makes them soft. Reduced motion gets one still frame.
const CURTAINS = [
  { base: 0.62, sway: 0.13, height: 0.62, speed: 1, strength: 0.62, phase: 0 },
  { base: 0.48, sway: 0.1, height: 0.5, speed: -0.7, strength: 0.4, phase: 2.1 },
  { base: 0.8, sway: 0.08, height: 0.42, speed: 0.55, strength: 0.34, phase: 4.4 },
];
const RAY = 64;

function ray() {
  const strip = document.createElement('canvas');
  strip.width = 1;
  strip.height = RAY;
  const ctx = strip.getContext('2d');
  const light = ctx.createLinearGradient(0, 0, 0, RAY);
  light.addColorStop(0, 'rgba(150, 90, 255, 0)');
  light.addColorStop(0.35, 'rgba(140, 100, 255, 0.3)');
  light.addColorStop(0.65, 'rgba(60, 200, 235, 0.55)');
  light.addColorStop(0.9, 'rgba(93, 255, 150, 1)');
  light.addColorStop(1, 'rgba(93, 255, 150, 0)');
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, 1, RAY);
  return strip;
}

export function aurora(canvas) {
  const still = prefersStill();
  const strip = ray();
  const step = 7;
  return stage(
    canvas,
    (ctx, { width, height }, dt, elapsed) => {
      const t = still ? 40 : 40 + elapsed / 1000;
      const rise = still ? 1 : Math.min(1, elapsed / 1800);
      ctx.globalCompositeOperation = 'lighter';
      for (const { base, sway, height: tall, speed, strength, phase } of CURTAINS) {
        for (let x = 0; x < width; x += step) {
          const u = x / width;
          const fold = Math.sin(u * 5.2 + t * 0.21 * speed + phase) + 0.45 * Math.sin(u * 13 - t * 0.34 * speed + phase * 2);
          const rays = 0.5 + 0.5 * Math.sin(u * 95 + 5 * fold + t * 0.8 * speed) * Math.sin(u * 31 - t * 0.45 + phase);
          const glow = 0.55 + 0.45 * Math.sin(u * 7 - t * 0.3 * speed + phase * 3);
          const h = height * tall * (0.55 + 0.45 * rays) * rise;
          ctx.globalAlpha = strength * rise * Math.sin(Math.PI * Math.min(1, u * 1.04)) * glow * (0.35 + 0.65 * rays);
          ctx.drawImage(strip, 0, 0, 1, RAY, x, height * (base + sway * fold) - h, step + 1, h);
        }
      }
      return !still;
    },
    { cell: 4 },
  );
}
