// Generates the voxel art for the season themes (panel + docs), one art.json per season, and
// copies the season calendar and the canvas effects (season-art/fx). Output is committed in both apps because the docs build cannot
// read files outside doc/.
//
//   node scripts/season-art.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { christmas } from './season-art/christmas.mjs';
import { halloween } from './season-art/halloween.mjs';
import { easter } from './season-art/easter.mjs';
import { party } from './season-art/party.mjs';
import { COPIES } from './season-art/copies.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

for (const [season, art] of Object.entries({ halloween, christmas, easter, party })) {
  const json = JSON.stringify(art);
  for (const dir of [`frontend/src/components/organisms/${season}`, `doc/.vitepress/theme/${season}`]) writeFileSync(join(root, dir, 'art.json'), json + '\n');
  console.log(`${season} art: ${Object.keys(art).length} models, ${(json.length / 1024).toFixed(1)} KB`);
}

for (const { path, text } of COPIES) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
console.log(`calendar and effects: ${COPIES.length} copies`);
