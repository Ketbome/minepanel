import { pick, prefersStill, stage } from './stage.js';

const AREA_PER_FLAKE = 2100;
const MAX_FLAKES = 800;
const REACH = 150;

// A storm of square flakes, each at its own depth, blown by gusts and pushed aside by the
// pointer. Returns stop() and puff(x, y), which kicks up snow where something lands. Reduced
// motion shows no snow at all.
export function snow(canvas) {
  if (prefersStill()) return { stop: () => {}, puff: () => {} };

  const flakes = [];
  const powder = [];
  const pointer = { x: -999, y: -999, vx: 0, vy: 0 };
  const fall = (width, height, anywhere) => {
    const depth = Math.random() ** 1.6;
    return { x: pick(-0.2 * width, width), y: anywhere ? pick(-0.2 * height, height) : -8, vx: 0, vy: 0, depth, size: 1.5 + depth * 4, phase: pick(0, 6.3), sway: pick(0.3, 1.1) };
  };
  const onMove = (e) => {
    pointer.vx = Math.max(-40, Math.min(40, e.clientX - pointer.x));
    pointer.vy = Math.max(-40, Math.min(40, e.clientY - pointer.y));
    pointer.x = e.clientX;
    pointer.y = e.clientY;
  };
  window.addEventListener('pointermove', onMove);

  const stop = stage(canvas, (ctx, { width, height }, dt, elapsed) => {
    const t = elapsed / 1000;
    const wind = 2.2 + 1.4 * Math.sin(t * 0.5) + 0.8 * Math.sin(t * 1.27 + 1);
    const count = Math.min(MAX_FLAKES, (width * height) / AREA_PER_FLAKE);
    while (flakes.length < count) flakes.push(fall(width, height, true));

    ctx.fillStyle = '#fff';
    for (const flake of flakes) {
      const near = Math.hypot(flake.x - pointer.x, flake.y - pointer.y);
      if (near < REACH) {
        const push = (1 - near / REACH) * 0.09 * dt;
        flake.vx += pointer.vx * push;
        flake.vy += pointer.vy * push;
      }
      flake.vx *= 0.95 ** dt;
      flake.vy *= 0.95 ** dt;
      const speed = 0.5 + flake.depth;
      flake.x += (wind * speed + Math.sin(t * 1.6 + flake.phase) * flake.sway + flake.vx) * dt;
      flake.y += (3 * speed + flake.vy) * dt;
      if (flake.y > height + 8 || flake.x > width + 30) Object.assign(flake, fall(width, height, false), flake.x > width + 30 && { x: -8, y: pick(0, height) });
      ctx.globalAlpha = 0.3 + flake.depth * 0.65;
      ctx.fillRect(flake.x, flake.y, flake.size, flake.size);
    }
    pointer.vx *= 0.8 ** dt;
    pointer.vy *= 0.8 ** dt;

    for (let i = powder.length - 1; i >= 0; i--) {
      const bit = powder[i];
      bit.vx *= 0.94 ** dt;
      bit.vy = bit.vy * 0.96 ** dt + 0.14 * dt;
      bit.x += (bit.vx + wind * 0.2) * dt;
      bit.y += bit.vy * dt;
      bit.life -= 0.02 * dt;
      if (bit.life <= 0) {
        powder.splice(i, 1);
        continue;
      }
      ctx.globalAlpha = Math.min(1, bit.life * 1.4);
      ctx.fillRect(bit.x, bit.y, bit.size, bit.size);
    }
  });

  return {
    stop: () => {
      stop();
      window.removeEventListener('pointermove', onMove);
    },
    puff: (x, y) => {
      for (let i = 0; i < 26; i++) {
        const side = i % 2 ? 1 : -1;
        powder.push({ x: x + side * pick(4, 30), y: y - pick(0, 6), vx: side * pick(0.6, 4.4), vy: -pick(0.6, 3.6), size: pick(2, 6), life: pick(0.6, 1) });
      }
    },
  };
}
