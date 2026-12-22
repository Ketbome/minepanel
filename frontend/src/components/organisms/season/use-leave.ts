import { useCallback, useEffect, useRef, useState } from 'react';

// Lets a full-screen surprise play its way out: leave() sets the flag its CSS fades on, and
// onDone unmounts it `ms` later.
export function useLeave(onDone: () => void, ms: number) {
  const [leaving, setLeaving] = useState(false);
  const timer = useRef(0);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const leave = useCallback(() => {
    if (timer.current) return;
    setLeaving(true);
    timer.current = window.setTimeout(onDone, ms);
  }, [onDone, ms]);

  return [leaving, leave] as const;
}
