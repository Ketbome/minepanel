import { oneOf, pick, prefersStill, stage } from './stage.js';

const COLORS = ['#9dff3f', '#4aa8ff', '#ffd34d', '#ff6b6b', '#c3a6f2', '#f7a8c8'];
const PER_SIDE = 80;
const MAX_PIECES = 900;

// paper has a lit side and a shaded one
const shade = (hex, by) => `rgb(${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * by)).join(' ')})`;
const PAPER = COLORS.map((color) => ({ lit: color, dark: shade(color, 0.62) }));

const paper = (x, y, vx, vy) => ({ x, y, vx, vy, paper: oneOf(PAPER), width: pick(6, 11), length: pick(5, 14), flip: pick(0, 6.3), spin: pick(0.1, 0.26), turn: pick(0, 6.3), turning: pick(-0.05, 0.05), sway: pick(0.5, 1.6) });

// Two cannons in the bottom corners shoot paper that slows down, then tumbles to the floor.
// fire() shoots again while it lasts; onDone comes when the last piece is gone. Reduced motion
// gets a still scatter that fades.
export function confetti(canvas, { onDone = () => {} } = {}) {
  const pieces = [];
  const volleys = [];
  let clock = 0;
  const draw = (ctx, ratio, p) => {
    const tilt = Math.cos(p.flip);
    const cos = Math.cos(p.turn) * ratio;
    const sin = Math.sin(p.turn) * ratio;
    ctx.setTransform(cos, sin, -sin, cos, p.x * ratio, p.y * ratio);
    ctx.fillStyle = tilt > 0 ? p.paper.lit : p.paper.dark;
    const h = Math.max(1, p.length * Math.abs(tilt));
    ctx.fillRect(-p.width / 2, -h / 2, p.width, h);
  };

  if (prefersStill()) {
    const stop = stage(canvas, (ctx, { width, height, ratio }) => {
      for (let i = 0; i < 160; i++) draw(ctx, ratio, paper(pick(0, width), pick(0, height), 0, 0));
      return false;
    });
    const fade = canvas.animate({ opacity: [1, 1, 0] }, { duration: 2600, fill: 'forwards' });
    fade.onfinish = onDone;
    return {
      fire: () => {},
      stop: () => {
        fade.cancel();
        stop();
      },
    };
  }

  const fire = () => {
    volleys.push(clock, clock + 260, clock + 620);
  };

  const stop = stage(canvas, (ctx, { width, height, ratio }, dt, elapsed) => {
    clock = elapsed;
    for (let i = volleys.length - 1; i >= 0; i--) {
      if (volleys[i] > elapsed) continue;
      volleys.splice(i, 1);
      for (let k = 0; k < PER_SIDE && pieces.length < MAX_PIECES; k++) {
        for (const side of [1, -1]) {
          const angle = pick(0.9, 1.45);
          const force = pick(0.35, 1) ** 0.7 * 0.05;
          pieces.push(paper(side > 0 ? -10 : width + 10, height * 0.96, side * Math.cos(angle) * force * Math.max(width, 700) * 1.15, -Math.sin(angle) * force * height * 1.05));
        }
      }
    }

    for (let i = pieces.length - 1; i >= 0; i--) {
      const p = pieces[i];
      const drag = 0.955 ** dt;
      p.vx *= drag;
      p.vy = p.vy * drag + 0.11 * dt;
      p.flip += p.spin * dt;
      p.turn += p.turning * dt;
      p.x += (p.vx + Math.sin(p.flip * 0.6) * p.sway) * dt;
      p.y += p.vy * dt;
      if (p.y > height + 14 && p.vy > 0) pieces.splice(i, 1);
      else draw(ctx, ratio, p);
    }

    if (pieces.length || volleys.length) return true;
    onDone();
    return false;
  });

  return { fire, stop };
}
