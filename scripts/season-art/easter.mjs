// Easter art: a white bunny, painted eggs, a wicker basket and a grass patch, on a dusk sky.
import { front, inside, Model, render } from './engine.mjs';

const DUSK = [46, 34, 72];
const draw = (m, opts) => render(m, { night: DUSK, ground: '#0b0716', ...opts });

const FUR = '#f4efe6';
const FUR_SHADE = '#e2dacd';
const PINK = '#f59ab8';
const EYE = '#1d1622';
const GRASS = ['#5fbf4a', '#53b03f', '#6acb55'];
const DIRT = ['#7a5232', '#6b4528', '#835a38'];
const WICKER = ['#b9814a', '#a8713d', '#c99056'];

// base and pattern colors; the pattern is a band, a zigzag or dots
export const EGGS = {
  Mint: ['#8fe3c0', '#f7f3ff', 'band'],
  Lilac: ['#c3a6f2', '#ffe08a', 'zigzag'],
  Butter: ['#ffe08a', '#f59ab8', 'dots'],
  Sky: ['#92c9ff', '#f7f3ff', 'zigzag'],
  Rose: ['#f59ab8', '#8fe3c0', 'band'],
  Peach: ['#ffbf8f', '#c3a6f2', 'dots'],
};

function paintedEgg(m, ox, oy, oz, [base, accent, pattern], scale = 1) {
  const r = [4.6 * scale, 4.6 * scale, 6.2 * scale];
  const size = Math.ceil(r[0] * 2);
  const height = Math.ceil(r[2] * 2);
  const c = size / 2;
  for (let x = 0; x < size; x++)
    for (let y = 0; y < size; y++)
      for (let z = 0; z < height; z++) {
        // narrower toward the top, like an egg rather than a ball
        const zc = z + 0.5 - r[2];
        const squeeze = zc > 0 ? 1 - (zc / r[2]) * 0.35 : 1;
        if (!inside([x + 0.5 - c, y + 0.5 - c, zc], [r[0] * squeeze, r[1] * squeeze, r[2]], 2)) continue;
        const d = x - y;
        const mid = Math.round(height * 0.42);
        const step = Math.floor((d + 40) / 2) % 2;
        const marked =
          pattern === 'band'
            ? z === mid || z === mid + 1 || z === mid + 4
            : pattern === 'zigzag'
              ? z === mid + step || z === mid + 3 + step
              : (z - mid + 9) % 3 !== 2 && (d + 40 + Math.floor((z - mid + 9) / 3) * 3) % 6 < 2;
        m.set(ox + x, oy + y, oz + z, marked ? accent : base, { grain: 0.03 });
      }
}

function egg(colors) {
  const m = new Model();
  paintedEgg(m, 0, 0, 0, colors);
  return draw(m, { shadow: [1, 0] });
}

// watching (rest), a paw over one eye (peek) or both paws over the eyes (cover)
function bunny(pose = 'rest') {
  const m = new Model();
  const blob = (cx, cy, cz, r, z0, z1, color = FUR) => {
    for (let x = cx - 8; x <= cx + 8; x++)
      for (let y = cy - 8; y <= cy + 8; y++)
        for (let z = z0; z <= z1; z++)
          if (inside([x + 0.5 - cx, y + 0.5 - cy, z + 0.5 - cz], r, 2.3)) m.set(x, y, z, color, { grain: 0.03 });
  };
  // body sits back, head forward toward the viewer's corner
  blob(7, 7, 4, [4.8, 4.8, 4.2], 0, 8);
  blob(10, 10, 10.5, [4.3, 4.3, 4], 6, 15);
  // a shadow where the head meets the body
  for (const c of m.cells.values()) if (c.z === 6 && c.x + c.y > 17) c.color = FUR_SHADE;
  // front paws
  m.box(11, 9, 0, 12, 10, 1, FUR, { grain: 0.03 });
  m.box(9, 11, 0, 10, 12, 1, FUR, { grain: 0.03 });
  // cotton tail at the back
  m.box(2, 2, 3, 3, 3, 5, '#ffffff', { grain: 0.02 });

  // ears: three voxels across the screen (fur, pink, fur), one deep, on the plane just behind the
  // head's center
  const UP = [[15, 19], [16, 19], [17, 19], [18, 19], [19, 19], [20, 19], [21, 19], [22, 19], [23, 19]];
  const ear = (side) => {
    UP.forEach(([z, plane], k) => {
      for (const off of [-2, 0, 2]) {
        // a cell's screen column has the parity of its plane: odd planes shift half a voxel out
        const d = side * 3 + off + ((plane + 3 + off) % 2 ? side : 0);
        const inner = off === 0 && k > 0 && k < UP.length - 1;
        m.set((plane + d) / 2, (plane - d) / 2, z, inner ? PINK : FUR, { part: 'ears', grain: 0.03 });
      }
    });
  };
  const covered = (side) => pose === 'cover' || (pose === 'peek' && side < 0);
  ear(-1);
  ear(1);

  // bead eyes and a nose set one voxel proud of the face, so the rounded head never hides them;
  // a covered eye gets a paw over it instead
  const bead = (d, z, color, part) => {
    const hit = front(m, d, z);
    if (hit) m.set(hit[0] + 1, hit[1] + 1, z, color, { part, grain: 0 });
    return hit;
  };
  for (const d of [-3, 3]) {
    const hit = front(m, d, 12);
    if (!hit) continue;
    if (!covered(d)) {
      bead(d, 12, EYE, 'eyes');
      bead(d, 11, EYE, 'eyes');
      continue;
    }
    for (let z = 10; z <= 13; z++)
      for (const [x, y] of [[hit[0] + 1, hit[1] + 1], [hit[0] + 2, hit[1] + 1], [hit[0] + 1, hit[1] + 2]]) m.set(x, y, z, FUR, { part: 'paws', grain: 0.03 });
  }
  bead(0, 9, PINK, 'face');
  m.anchors.eyes = [10, 10, 12];
  m.anchors.top = [10, 10, 24];
  return draw(m, { shadow: [2, 0] });
}

function wickerBowl(m, ox, oy, oz) {
  const c = 7;
  for (let x = 0; x <= 2 * c; x++)
    for (let y = 0; y <= 2 * c; y++)
      for (let z = 0; z < 6; z++) {
        const r = 5 + z * 0.4;
        if (!inside([x - c, y - c], [r + 0.5, r + 0.5], 2.6)) continue;
        const wall = z === 0 || !inside([x - c, y - c], [r - 0.6, r - 0.6], 2.6);
        if (!wall) continue;
        m.set(ox + x, oy + y, oz + z, WICKER[(x + y + z * 2) % 3], { grain: 0.1 });
      }
  return [ox + c, oy + c, oz + 6];
}

// empty, or with grass and the six eggs nested in it
function basket(full) {
  const m = new Model();
  const [cx, cy, top] = wickerBowl(m, 0, 0, 0);
  // the handle arches across the screen's horizontal
  let last = 0;
  for (let k = -12; k <= 12; k++) {
    const lift = Math.round(Math.sqrt(144 - k * k) * 0.85);
    // fill down to the previous step so the arch has no gaps
    const from = Math.min(lift, last) - 1;
    last = lift;
    for (let z = top + from; z <= top + lift; z++) m.set(cx + Math.ceil(k / 2), cy - Math.floor(k / 2), z, k % 3 ? '#8f5e30' : '#a8713d', { part: 'handle', grain: 0.06 });
  }
  if (full) {
    for (let x = cx - 5; x <= cx + 5; x++)
      for (let y = cy - 5; y <= cy + 5; y++)
        if (inside([x - cx, y - cy], [5.4, 5.4], 2.6)) m.set(x, y, top - 2, GRASS[(x * 3 + y) % 3], { grain: 0.06 });
    const spots = [[-4, -1], [0, -4], [-1, 1], [3, 0], [-4, 3], [1, 4]];
    Object.values(EGGS).forEach((colors, i) => paintedEgg(m, cx + spots[i][0] - 2, cy + spots[i][1] - 2, top - 2, colors, 0.5));
  }
  return draw(m, { shadow: [2, 0] });
}

function grassBlock(m, ox, oy, oz, sx, sy, sz) {
  for (let x = 0; x < sx; x++)
    for (let y = 0; y < sy; y++)
      for (let z = 0; z < sz; z++) {
        const edge = x === sx - 1 || y === sy - 1;
        const fringe = z === sz - 2 && edge && (x * 7 + y * 3) % 3 !== 0;
        const color = z === sz - 1 || fringe ? GRASS[(x * 5 + y * 3) % 3] : DIRT[(x * 5 + y * 3 + z * 7) % 3];
        m.set(ox + x, oy + y, oz + z, color, { grain: z === sz - 1 ? 0.05 : 0.08 });
      }
}

// the docs' landing corner: a grassy block with a few flowers; the bunny and its eggs sit on it
function patch() {
  const m = new Model();
  grassBlock(m, 0, 0, 0, 22, 18, 4);
  const flowers = [[3, 3, '#ffe08a'], [17, 2, '#f59ab8'], [5, 14, '#c3a6f2'], [19, 13, '#f7f3ff'], [12, 4, '#92c9ff']];
  for (const [x, y, color] of flowers) {
    m.set(x, y, 4, '#3f8f34', { grain: 0 });
    m.set(x, y, 5, color, { part: 'flowers', grain: 0 });
  }
  m.anchors.seat = [8, 7, 4];
  m.anchors.nest = [15, 12, 4];
  return draw(m, { shadow: [3, 0] });
}

export const easter = {
  bunny: bunny('rest'),
  bunnyPeek: bunny('peek'),
  bunnyCover: bunny('cover'),
  ...Object.fromEntries(Object.entries(EGGS).map(([name, colors]) => [`egg${name}`, egg(colors)])),
  basket: basket(false),
  basketFull: basket(true),
  patch: patch(),
};
