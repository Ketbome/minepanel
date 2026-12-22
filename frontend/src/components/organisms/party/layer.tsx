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
  // a new object per celebration, so the same text twice still gets its full time
  const [message, setMessage] = useState<{ text: string } | null>(null);
  // the paper outlasts the message: it leaves when the last piece lands
  const [shot, setShot] = useState(0);
  const dismiss = useCallback(() => setMessage(null), []);
  const swept = useCallback(() => setShot(0), []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.season = 'party';
    const onParty = (e: Event) => {
      setMessage({ text: (e as CustomEvent<string>).detail });
      setShot((n) => n + 1);
    };
    window.addEventListener(PARTY_EVENT, onParty);
    return () => {
      delete root.dataset.season;
      window.removeEventListener(PARTY_EVENT, onParty);
    };
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(dismiss, MESSAGE_MS);
    return () => window.clearTimeout(timer);
  }, [message, dismiss]);

  return (
    <>
      {shot > 0 && <Confetti shot={shot} onDone={swept} />}
      {message && (
        <button type="button" className="pa-news font-minecraft" onClick={dismiss} role="status">
          {message.text}
        </button>
      )}
    </>
  );
}
