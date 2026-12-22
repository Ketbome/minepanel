'use client';

import Image from 'next/image';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { getStatusIcon } from '@/lib/utils/server-status';

const PENDING = new Set(['loading', 'unknown']);

// The server's status icon in its slot. It pops once when a known status changes, so a start or
// a stop is noticed; the first status to arrive after loading does not count as a change.
export function StatusSlot({ status, alt, className }: { readonly status: string; readonly alt: string; readonly className?: string }) {
  const [seen, setSeen] = useState({ status, changes: 0 });
  if (seen.status !== status) setSeen({ status, changes: PENDING.has(seen.status) ? seen.changes : seen.changes + 1 });

  return (
    <div className={cn('mc-slot relative w-10 h-10 flex items-center justify-center shrink-0', className)}>
      {seen.changes > 0 && <span key={seen.changes} className={cn('mc-status-ring', status === 'running' && 'text-[var(--mc-emerald)]')} aria-hidden="true" />}
      <Image key={`icon-${seen.changes}`} src={getStatusIcon(status)} alt={alt} width={26} height={26} className={cn('pixelated object-contain', seen.changes > 0 && 'mc-status-pop')} />
    </div>
  );
}
