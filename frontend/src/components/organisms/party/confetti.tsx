'use client';

import { useEffect, useRef } from 'react';
import { confetti } from '@/lib/season-fx/confetti';

// Paper shot from both bottom corners over the panel; clicks go through. Each new `shot` fires
// again into the same air.
export function Confetti({ shot, onDone }: { readonly shot: number; readonly onDone: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const party = useRef<ReturnType<typeof confetti> | null>(null);

  useEffect(() => {
    if (!canvas.current) return;
    party.current = confetti(canvas.current, { onDone });
    return () => party.current?.stop();
  }, [onDone]);

  useEffect(() => {
    party.current?.fire();
  }, [shot]);

  return <canvas ref={canvas} className="pa-confetti" aria-hidden="true" />;
}
