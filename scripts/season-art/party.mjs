// May party art: a tiered birthday cake with five candles, a party hat and a table for the docs.
import { inside, Model, render } from './engine.mjs';

const NIGHT = [20, 30, 34];
const draw = (m, opts) => render(m, { night: NIGHT, ground: '#05090a', ...opts });

const SPONGE = ['#e8b77e', '#dca86c', '#efc28c'];
const CREAM = '#fff3de';
const FROSTING = '#f7a8c8';
const FROSTING_SHADE = '#ec92b6';
const SPRINKLES = ['#9dff3f', '#4aa8ff', '#ffd34d', '#ff6b6b', '#c3a6f2'];
const WAX = ['#4aa8ff', '#9dff3f', '#ffd34d', '#ff6b6b', '#c3a6f2'];
const FLAME = ['#ffd34d', '#fff1b8'];

// one round tier: sponge sides with a cream stripe, a frosted top that drips over the rim
function tier(m, cx, cy, z0, r, height) {
  for (let x = cx - r - 1; x <= cx + r + 1; x++)
    for (let y = cy - r - 1; y <= cy + r + 1; y++) {
      if (!inside([x + 0.5 - cx, y + 0.5 - cy], [r + 0.5, r + 0.5], 2.4)) continue;
      const rim = !inside([x + 0.5 - cx, y + 0.5 - cy], [r - 0.6, r - 0.6], 2.4);
      for (let z = z0; z < z0 + height; z++) {
        const top = z === z0 + height - 1;
        const drip = rim && z === z0 + height - 2 && (x * 3 + y * 5) % 4 !== 0;
        const stripe = z === z0 + Math.floor(height / 2) - 1;
        // sprinkles set into the frosting
        const sprinkle = top && !rim && (x * 7 + y * 11) % 7 === 0;
        const color = sprinkle ? SPRINKLES[(x + y) % SPRINKLES.length] : top || drip ? (rim ? FROSTING_SHADE : FROSTING) : stripe ? CREAM : SPONGE[(x + y * 2 + z) % 3];
        m.set(x, y, z, color, { grain: top || drip ? 0.02 : 0.07 });
      }
    }
}

const CANDLES = [
  [-2, 1],
  [1, -2],
  [0, 0],
  [2, 2],
  [-1, 3],
];

function cake() {
  const m = new Model();
  // a plate under it all
  for (let x = -1; x <= 17; x++)
    for (let y = -1; y <= 17; y++) if (inside([x + 0.5 - 8, y + 0.5 - 8], [9.2, 9.2], 2.2)) m.set(x, y, 0, '#e9eef2', { grain: 0.02 });
  tier(m, 8, 8, 1, 7, 6);
  tier(m, 8, 8, 7, 4, 5);
  // five candles in the top tier, each flame its own part so the panel can blow them out one by one
  CANDLES.forEach(([dx, dy], i) => {
    const [x, y] = [8 + dx, 8 + dy];
    for (let z = 12; z < 16; z++) m.set(x, y, z, z % 2 ? '#ffffff' : WAX[i], { part: `c${i}`, grain: 0 });
    m.set(x, y, 16, FLAME[0], { part: `f${i}`, glow: true });
    m.set(x, y, 17, FLAME[1], { part: `f${i}`, glow: true });
    m.anchors[`f${i}`] = [x + 0.5, y + 0.5, 18];
  });
  return draw(m, { shadow: [2, 0] });
}

// a striped cone with a pom-pom, sized to sit on the logo
function hat() {
  const m = new Model();
  const c = 5;
  for (let z = 0; z < 12; z++) {
    const r = 4.6 * (1 - z / 12) + 0.4;
    for (let x = 0; x <= 2 * c; x++)
      for (let y = 0; y <= 2 * c; y++)
        if (inside([x - c, y - c], [r, r], 2.2)) m.set(x, y, z, z % 4 < 2 ? '#ff6b9a' : '#ffd34d', { grain: 0.04 });
  }
  for (let x = c - 1; x <= c + 1; x++) for (let y = c - 1; y <= c + 1; y++) for (let z = 12; z <= 14; z++) if (Math.abs(x - c) + Math.abs(y - c) + Math.abs(z - 13) <= 2) m.set(x, y, z, '#4aa8ff', { part: 'pom', grain: 0.02 });
  return draw(m);
}

// the docs' landing corner: a table with a checked cloth; the cake or the logo sits on it
function table() {
  const m = new Model();
  for (let x = 0; x < 22; x++)
    for (let y = 0; y < 18; y++)
      for (let z = 0; z < 3; z++) {
        const cloth = z === 2 || ((x === 21 || y === 17) && z === 1);
        const check = (Math.floor(x / 2) + Math.floor(y / 2)) % 2;
        m.set(x, y, z, cloth ? (check ? '#ff6b6b' : '#fff3de') : '#8a5a33', { grain: cloth ? 0.03 : 0.08 });
      }
  m.anchors.seat = [11, 9, 3];
  return draw(m, { shadow: [3, 0] });
}

export const party = { cake: cake(), hat: hat(), table: table() };
