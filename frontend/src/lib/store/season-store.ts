import { create } from 'zustand';
import { getPublicEnv } from '@/lib/public-env';
import { SEASONS as CALENDAR_SEASONS, seasonOn } from '@/lib/season-calendar';

export type Season = 'halloween' | 'christmas' | 'easter' | 'party';
export type SeasonPhase = 'advent' | 'newYear' | 'minecraft' | 'minepanel' | null;

const SEASONS = CALENDAR_SEASONS as Season[];

// by the viewer's own clock: the server's timezone is not theirs. The dates live in
// scripts/season-art/calendar.mjs, copied into the panel and the docs.
export const seasonOf = (now: Date) => seasonOn(now) as { season: Season; phase: SeasonPhase } | null;

// ?season-date=YYYY-MM-DD pretends today is that day (phases, next year's checks)
function today(params: URLSearchParams) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(params.get('season-date') ?? '');
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date();
}

interface SeasonState {
  season: Season | null;
  phase: SeasonPhase;
  date: Date;
  enabled: boolean;
  init: () => void;
  toggle: () => void;
}

export const useSeasonStore = create<SeasonState>()((set, get) => ({
  season: null,
  phase: null,
  date: new Date(),
  enabled: false,

  init: () => {
    if (getPublicEnv('NEXT_PUBLIC_SEASONAL_THEME') === 'false') return;
    // ?halloween=1 or ?christmas=1 shows that season any day (previews, next year's checks);
    // =0 hides the current one
    const params = new URLSearchParams(window.location.search);
    const date = today(params);
    const forced = SEASONS.find((s) => params.get(s) === '1');
    const current = seasonOf(date);
    const season = forced ?? (current && params.get(current.season) !== '0' ? current.season : null);
    let off = false;
    try {
      off = !!season && localStorage.getItem(`minepanel-${season}`) === 'off';
    } catch {}
    set({ season, phase: current?.season === season ? current.phase : null, date, enabled: !!season && (!!forced || !off) });
  },

  toggle: () => {
    const { season, enabled } = get();
    try {
      localStorage.setItem(`minepanel-${season}`, enabled ? 'off' : 'on');
    } catch {}
    set({ enabled: !enabled });
  },
}));
