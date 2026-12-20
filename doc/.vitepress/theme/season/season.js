import { ref } from 'vue';
import { SEASONS, seasonOn } from './calendar';

// by the reader's own clock; the dates live in scripts/season-art/calendar.mjs
export const season = ref(null);
export const phase = ref(null);
export const date = ref(new Date());
export const enabled = ref(false);

// ?season-date=YYYY-MM-DD pretends today is that day (phases, next year's checks)
function today(params) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(params.get('season-date') ?? '');
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date();
}

export function initSeason() {
  // ?halloween=1 or ?christmas=1 shows that season any day (previews, next year's checks);
  // =0 hides the current one
  const params = new URLSearchParams(window.location.search);
  const forced = SEASONS.find((s) => params.get(s) === '1');
  date.value = today(params);
  const current = seasonOn(date.value);
  season.value = forced ?? (current && params.get(current.season) !== '0' ? current.season : null);
  phase.value = current?.season === season.value ? current.phase : null;
  let off = false;
  try {
    off = !!season.value && localStorage.getItem(`minepanel-${season.value}`) === 'off';
  } catch {}
  enabled.value = !!season.value && (!!forced || !off);
}

export function toggleSeason() {
  enabled.value = !enabled.value;
  try {
    localStorage.setItem(`minepanel-${season.value}`, enabled.value ? 'on' : 'off');
  } catch {}
}
