'use client';

import { EGG_NAMES, Voxel } from './voxel';

const GAP = 64;
// enough for a 2560px header; the rest is clipped
const EGGS = Array.from({ length: 40 }, (_, i) => i);

// A string of painted eggs along the bottom of the dashboard header, swaying out of step
export function Eggs() {
  return (
    <div className="ea-string" aria-hidden="true">
      {EGGS.map((i) => (
        <span key={i} className="ea-hanging" style={{ left: i * GAP + GAP / 2, animationDelay: `${-((i * 7) % 11) * 0.37}s` }}>
          <Voxel name={EGG_NAMES[i % EGG_NAMES.length]} />
        </span>
      ))}
    </div>
  );
}
