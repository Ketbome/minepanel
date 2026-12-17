'use client';

import { useState } from 'react';
import Image from 'next/image';
import { PHOTOS, type PhotoKey } from './lettering';

const ORDER: PhotoKey[] = ['petals', 'blue', 'cloud', 'tv', 'cliff'];

// A click flips to the next photo: user action only, no timers.
export function SidebarPhoto({ collapsed }: { readonly collapsed: boolean }) {
  const [index, setIndex] = useState(0);
  if (collapsed) return null;
  const p = PHOTOS[ORDER[index]];

  return (
    <button
      type="button"
      onClick={() => setIndex((i) => (i + 1) % ORDER.length)}
      aria-label="Next photo"
      className="group relative mx-3 mb-2 block h-44 w-[calc(100%-1.5rem)] overflow-hidden rounded-2xl border border-white/15 shadow-[0_12px_30px_-12px_rgba(255,159,208,0.6)]"
    >
      <Image key={p.src} src={p.src} alt={p.alt} fill sizes="232px" className="animate-fade-in object-cover object-top transition-transform duration-500 group-hover:scale-105" />
      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-gray-950/90 to-transparent px-3 pb-2 pt-8 text-left font-[family-name:var(--font-display)] text-lg leading-none text-white">
        Taylor&apos;s Version
      </span>
    </button>
  );
}
