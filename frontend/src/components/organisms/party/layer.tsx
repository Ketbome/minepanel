'use client';

import { useCallback, useEffect, useState } from 'react';
import { Confetti } from './confetti';
import './party.css';

export const PARTY_EVENT = 'minepanel:party';

// the cake and the logo announce a celebration with this event; the layer throws the confetti
export const celebrate = (message: string) => window.dispatchEvent(new CustomEvent(PARTY_EVENT, { detail: message }));

const MESSAGE_MS = 6500;

// Mounted once while the season is on: tints the panel and throws confetti when the cake or
// the logo asks for it.
export function Layer() {
  const [party, setParty] = useState<{ id: number; message: string } | null>(null);
  const clear = useCallback(() => setParty(null), []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.season = 'party';
    const onParty = (e: Event) => setParty({ id: Date.now(), message: (e as CustomEvent<string>).detail });
    window.addEventListener(PARTY_EVENT, onParty);
    return () => {
      delete root.dataset.season;
      window.removeEventListener(PARTY_EVENT, onParty);
    };
  }, []);

  useEffect(() => {
    if (!party) return;
    const timer = window.setTimeout(clear, MESSAGE_MS);
    return () => window.clearTimeout(timer);
  }, [party, clear]);

  if (!party) return null;
  return (
    <>
      <Confetti key={party.id} onDone={clear} />
      <button type="button" className="pa-news font-minecraft" onClick={clear} role="status">
        {party.message}
      </button>
    </>
  );
}
