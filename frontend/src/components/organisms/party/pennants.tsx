'use client';

const GAP = 30;
// enough for a 2560px header; the rest is clipped
const FLAGS = Array.from({ length: 86 }, (_, i) => i);

// A string of paper pennants along the bottom of the dashboard header
export function Pennants() {
  return (
    <div className="pa-pennants" aria-hidden="true">
      {FLAGS.map((i) => (
        <i key={i} style={{ left: i * GAP + 4, animationDelay: `${i * 14}ms` }} />
      ))}
    </div>
  );
}
