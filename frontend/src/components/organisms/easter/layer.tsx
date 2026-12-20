'use client';

import { useEffect } from 'react';
import { useSeasonStore } from '@/lib/store/season-store';
import { Hunt } from './hunt';
import { useHuntStore } from './hunt-store';
import './easter.css';

// Mounted once while the season is on: recolors the panel and runs the egg hunt, which only
// starts when someone pokes the bunny.
export function Layer() {
  const year = useSeasonStore((s) => s.date.getFullYear());
  const load = useHuntStore((s) => s.load);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.season = 'easter';
    return () => {
      delete root.dataset.season;
    };
  }, []);

  useEffect(() => load(year), [load, year]);

  return <Hunt />;
}
