import { create } from 'zustand';

// Six eggs, one per page. Kept per browser and per year: next Easter starts empty.
export const EGG_PAGES = ['home', 'servers', 'server', 'files', 'worlds', 'templates'] as const;
export type EggPage = (typeof EGG_PAGES)[number];

const KEY = 'minepanel-easter-hunt';

interface Saved {
  year: number;
  active: boolean;
  found: EggPage[];
}

interface HuntState extends Saved {
  // what the hunt just did, for the one message on screen
  news: 'start' | 'found' | 'done' | null;
  load: (year: number) => void;
  start: () => void;
  find: (page: EggPage) => void;
  dismiss: () => void;
}

function save({ year, active, found }: Saved) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ year, active, found }));
  } catch {}
}

export const useHuntStore = create<HuntState>()((set, get) => ({
  year: 0,
  active: false,
  found: [],
  news: null,

  load: (year) => {
    let saved: Partial<Saved> = {};
    try {
      saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    } catch {}
    const current = saved.year === year;
    set({ year, active: current && !!saved.active, found: current ? (saved.found ?? []).filter((p) => EGG_PAGES.includes(p)) : [] });
  },

  start: () => {
    const next = { year: get().year, active: true, found: [] };
    save(next);
    set({ ...next, news: 'start' });
  },

  find: (page) => {
    const { year, active, found } = get();
    if (!active || found.includes(page)) return;
    const next = [...found, page];
    const done = next.length === EGG_PAGES.length;
    save({ year, active: !done, found: next });
    set({ found: next, active: !done, news: done ? 'done' : 'found' });
  },

  dismiss: () => set({ news: null }),
}));
