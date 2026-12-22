import { oneOf, pick, prefersStill, stage } from './stage.js';

const COLORS = ['#ffd34d', '#ff4a5c', '#5dff8a', '#4aa8ff', '#ff7ab6', '#c08bff'];
const GOLD = '#ffd98a';
const MAX_SPARKS = 1800;
const LIFT = 0.075;

const CREEPER = ['........', '........', '.##..##.', '.##..##.', '...##...', '..####..', '..####..', '..#..#..'];
const DIGITS = ['###|#.#|#.#|#.#|###', '.#.|##.|.#.|.#.|###', '###|..#|###|#..|###', '###|..#|###|..#|###', '#.#|#.#|###|..#|..#', '###|#..|###|..#|###', '###|#..|###|#.#|###', '###|..#|.#.|.#.|.#.', '###|#.#|###|#.#|###', '###|#.#|###|..#|###'];

// Sparks lose speed fast and then hang, like the real ones: with this drag one travels
// speed / (1 - drag) pixels in all.
const spark = (vx, vy, color, more) => ({ x: 0, y: 0, vx, vy, color, drag: 0.955, gravity: 0.03, decay: pick(0.009, 0.014), life: 1, size: 4, trail: 4, crackle: false, ...more });

// a sphere seen from the front: more sparks near the rim, none in a perfect line
const ball = (count, speed, make) =>
  Array.from({ length: count }, () => {
    const angle = pick(0, Math.PI * 2);
    const depth = pick(-1, 1);
    const reach = speed * Math.sqrt(1 - depth * depth) * pick(0.92, 1.05);
    return make(Math.cos(angle) * reach, Math.sin(angle) * reach);
  });

// a drawing made of cells: every spark flies to its own place in it, `per` by `per` to a cell
const drawing = (cells, cell, per, color, more) => {
  const spots = Array.from({ length: per }, (_, i) => (i + 0.5) / per - 0.5);
  return cells.flatMap(([cx, cy]) =>
    spots.flatMap((dx) => spots.map((dy) => spark((cx + dx) * cell * 0.045, (cy + dy) * cell * 0.045, color, { gravity: 0.008, decay: pick(0.006, 0.008), size: (cell / per) * 0.62, trail: 0, ...more }))),
  );
};

const SHELLS = {
  peony: (s, color) => [...ball(120, 7.6 * s, (x, y) => spark(x, y, color)), ...ball(36, 3.2 * s, (x, y) => spark(x, y, '#fff1b8', { trail: 1 }))],
  chrysanthemum: (s, color) => ball(100, 8.4 * s, (x, y) => spark(x, y, color, { trail: 9, crackle: true, decay: pick(0.011, 0.015) })),
  willow: (s) => ball(84, 6.8 * s, (x, y) => spark(x, y - 0.8, GOLD, { trail: 14, drag: 0.965, gravity: 0.045, decay: pick(0.006, 0.009), size: 3 })),
  ring: (s, color) => {
    const tilt = pick(0.35, 0.9);
    const turn = pick(0, Math.PI);
    const hoop = Array.from({ length: 60 }, (_, i) => {
      const a = (i / 60) * Math.PI * 2;
      const x = Math.cos(a) * 7.4 * s;
      const y = Math.sin(a) * 7.4 * s * tilt;
      return spark(x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn), color, { trail: 4, decay: 0.012 });
    });
    return [...hoop, ...ball(30, 3 * s, (x, y) => spark(x, y, '#f2f6fc', { trail: 1 }))];
  },
  creeper: (s) => {
    const cells = CREEPER.flatMap((row, y) => [...row].flatMap((c, x) => (c === '.' ? [[x - 3.5, y - 3.5]] : [])));
    return drawing(cells, 27 * s, 2, '#5dff6a');
  },
};
const KINDS = ['peony', 'peony', 'chrysanthemum', 'chrysanthemum', 'willow', 'ring', 'creeper'];

const digit = (n, cell) => {
  const rows = DIGITS[n].split('|');
  return drawing(rows.flatMap((row, y) => [...row].flatMap((c, x) => (c === '#' ? [[x - 1, y - 2]] : []))), cell, 3, GOLD, { decay: pick(0.0045, 0.0055) });
};

const move = (p, dt) => {
  p.vx *= p.drag ** dt;
  p.vy = p.vy * p.drag ** dt + p.gravity * dt;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  p.life -= p.decay * dt;
};

// A New Year's show: `showMs` of shells of several kinds, then the year written in gold. Returns
// launch(x, y) for one more shell at that spot, and stop(). Reduced motion gets one still frame
// of open bursts instead, and never calls onDone.
export function fireworks(canvas, { year, showMs = 8000, onPop = () => {}, onDone = () => {} }) {
  const still = prefersStill();
  const rockets = [];
  const sparks = [];
  const glows = [];
  let bounds = { width: canvas.clientWidth || window.innerWidth, height: canvas.clientHeight || window.innerHeight };
  let next = 0;
  let finale = false;

  const scale = () => Math.max(0.55, Math.min(1.15, Math.min(bounds.width, bounds.height) / 850));

  const burst = (x, y, load, color) => {
    for (const p of load.slice(0, MAX_SPARKS - sparks.length)) sparks.push({ ...p, x, y });
    glows.push({ x, y, color, life: 1 });
  };

  const send = (x, y, load, color) => {
    const top = Math.min(Math.max(y, 0), bounds.height * 0.9);
    const rise = bounds.height - top;
    const at = Math.min(Math.max(x, 0), bounds.width);
    const vy = -Math.sqrt(2 * LIFT * rise);
    const drift = pick(-0.5, 0.5);
    rockets.push({ x: at + (drift * vy) / LIFT, y: bounds.height, vx: drift, vy, top, load, color, exhaust: 0 });
  };

  const launch = (x, y, kind = oneOf(KINDS)) => {
    if (still) return;
    const color = oneOf(COLORS);
    send(x, y, SHELLS[kind](scale() * pick(0.85, 1.15), color), kind === 'willow' ? GOLD : color);
  };

  const writeYear = () => {
    const digits = [...String(year)];
    const cell = Math.min(bounds.width / (digits.length * 5), bounds.height / 14, 30);
    digits.forEach((n, i) => send(bounds.width / 2 + (i - (digits.length - 1) / 2) * cell * 4.2, bounds.height * 0.34, digit(Number(n), cell), GOLD));
  };

  const paint = (ctx) => {
    ctx.globalCompositeOperation = 'lighter';
    for (const glow of glows) {
      const reach = 210 * scale();
      const light = ctx.createRadialGradient(glow.x, glow.y, 0, glow.x, glow.y, reach);
      light.addColorStop(0, glow.color);
      light.addColorStop(1, 'transparent');
      ctx.globalAlpha = 0.24 * glow.life ** 2;
      ctx.fillStyle = light;
      ctx.fillRect(glow.x - reach, glow.y - reach, reach * 2, reach * 2);
    }
    for (const p of sparks) {
      const fade = Math.min(1, p.life * 1.6);
      ctx.fillStyle = p.life > 0.9 ? '#fffbe6' : p.color;
      ctx.globalAlpha = fade;
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      // the tail retraces the flight backwards, so it bends with it
      let { x, y, vx, vy } = p;
      for (let i = 1; i <= p.trail; i++) {
        x -= vx;
        y -= vy;
        vx /= p.drag;
        vy = (vy - p.gravity) / p.drag;
        const thin = p.size * (1 - i / (p.trail + 2));
        ctx.globalAlpha = fade * 0.55 * (1 - i / (p.trail + 1));
        ctx.fillRect(x - thin / 2, y - thin / 2, thin, thin);
      }
    }
  };

  const stop = stage(canvas, (ctx, size, dt, elapsed) => {
    bounds = size;
    if (still) {
      sparks.length = 0;
      ['peony', 'ring', 'creeper', 'willow', 'chrysanthemum'].forEach((kind, i) => burst(size.width * (0.12 + i * 0.19), size.height * (i % 2 ? 0.24 : 0.4), SHELLS[kind](scale() * 0.8, COLORS[i]), COLORS[i]));
      for (let i = 0; i < 34; i++) sparks.forEach((p) => move(p, 1));
      paint(ctx);
      return false;
    }

    if (elapsed < showMs && elapsed >= next) {
      launch(size.width * pick(0.12, 0.88), size.height * pick(0.12, 0.42));
      next = elapsed + pick(430, 800);
    }
    if (!finale && elapsed >= showMs + 700) {
      finale = true;
      writeYear();
    }

    for (let i = rockets.length - 1; i >= 0; i--) {
      const rocket = rockets[i];
      rocket.vy += LIFT * dt;
      rocket.x += rocket.vx * dt;
      rocket.y += rocket.vy * dt;
      rocket.exhaust += dt;
      if (rocket.exhaust > 1.4 && sparks.length < MAX_SPARKS) {
        rocket.exhaust = 0;
        sparks.push({ ...spark(pick(-0.4, 0.4), pick(0.3, 1.2), GOLD, { decay: pick(0.03, 0.05), size: 2, trail: 0 }), x: rocket.x, y: rocket.y, life: 0.85 });
      }
      if (rocket.vy >= -0.4 || rocket.y <= rocket.top) {
        rockets.splice(i, 1);
        burst(rocket.x, rocket.y, rocket.load, rocket.color);
        onPop();
        continue;
      }
      ctx.fillStyle = '#fff1b8';
      ctx.fillRect(rocket.x - 1.5, rocket.y, 3, 7);
    }

    for (let i = sparks.length - 1; i >= 0; i--) {
      const p = sparks[i];
      move(p, dt);
      if (p.crackle && p.life < 0.22) {
        p.crackle = false;
        if (Math.random() < 0.6 && sparks.length < MAX_SPARKS) {
          for (let k = 0; k < 3; k++) sparks.push({ ...spark(pick(-1.6, 1.6), pick(-1.6, 1.2), '#fff6d0', { decay: pick(0.03, 0.06), size: 2, trail: 0 }), x: p.x, y: p.y, life: 0.88 });
        }
      }
      if (p.life <= 0) sparks.splice(i, 1);
    }
    for (let i = glows.length - 1; i >= 0; i--) {
      glows[i].life -= 0.03 * dt;
      if (glows[i].life <= 0) glows.splice(i, 1);
    }
    paint(ctx);

    if (!finale || rockets.length || sparks.length) return true;
    onDone();
    return false;
  });

  return { launch, stop };
}
