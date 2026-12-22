'use client';

import { useEffect, useRef, useState } from 'react';
import { Voxel } from './voxel';

type Pose = 'bunny' | 'bunnyPeek' | 'bunnyCover';

// Beside the login form: it watches the pointer, then puts a paw over its eyes while you type a
// password (one paw while the field is still empty).
export function Peek() {
  const ref = useRef<HTMLDivElement>(null);
  const [pose, setPose] = useState<Pose>('bunny');

  useEffect(() => {
    const el = ref.current;
    const password = () => {
      const active = document.activeElement;
      if (!(active instanceof HTMLInputElement) || active.type !== 'password') return setPose('bunny');
      setPose(active.value ? 'bunnyCover' : 'bunnyPeek');
    };
    let frame = 0;
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!el) return;
        const box = el.getBoundingClientRect();
        const dx = e.clientX - (box.left + box.width / 2);
        const dy = e.clientY - (box.top + box.height * 0.45);
        const len = Math.hypot(dx, dy) || 1;
        const reach = Math.min(1, len / 260);
        el.style.setProperty('--lx', `${(dx / len) * reach * 0.9}px`);
        el.style.setProperty('--ly', `${(dy / len) * reach * 0.6}px`);
      });
    };
    document.addEventListener('focusin', password);
    document.addEventListener('focusout', password);
    document.addEventListener('input', password);
    window.addEventListener('pointermove', onMove);
    return () => {
      document.removeEventListener('focusin', password);
      document.removeEventListener('focusout', password);
      document.removeEventListener('input', password);
      window.removeEventListener('pointermove', onMove);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div ref={ref} className="ea-peek pointer-events-none" aria-hidden="true">
      <Voxel key={pose} name={pose} className="h-auto w-full" />
    </div>
  );
}
