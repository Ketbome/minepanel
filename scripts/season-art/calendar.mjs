// When each season theme runs, by the viewer's own clock. Plain JS with no imports: the panel,
// the docs and `node --test` all run this same file.

const day = (year, month, date) => new Date(year, month, date);

// month is 0-based; a range whose end month comes first ends the next year
const fixed = (fromMonth, fromDay, toMonth, toDay) => (year) => [day(year, fromMonth, fromDay), day(toMonth < fromMonth ? year + 1 : year, toMonth, toDay)];

// Anonymous Gregorian algorithm (Meeus/Jones/Butcher)
export function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return day(year, Math.floor(n / 31) - 1, (n % 31) + 1);
}

// Palm Sunday through the Sunday after Easter
const easterWeeks = (year) => {
  const sunday = easterSunday(year);
  return [day(year, sunday.getMonth(), sunday.getDate() - 7), day(year, sunday.getMonth(), sunday.getDate() + 7)];
};

export const CALENDAR = [
  { season: 'easter', range: easterWeeks },
  // Minecraft's first public release was May 17, 2009; Minepanel's first commit, May 20, 2025
  {
    season: 'party',
    range: fixed(4, 13, 4, 26),
    phases: [
      { phase: 'minecraft', range: fixed(4, 13, 4, 19) },
      { phase: 'minepanel', range: fixed(4, 20, 4, 26) },
    ],
  },
  { season: 'halloween', range: fixed(9, 1, 10, 1) },
  {
    season: 'christmas',
    range: fixed(11, 1, 0, 6),
    phases: [
      { phase: 'advent', range: fixed(11, 1, 11, 27) },
      { phase: 'newYear', range: fixed(11, 28, 0, 5) },
    ],
  },
];

export const SEASONS = CALENDAR.map((entry) => entry.season);

// A range that started last year can still be running.
const within = (date, range) =>
  [date.getFullYear() - 1, date.getFullYear()].some((year) => {
    const [from, to] = range(year);
    return date >= from && date <= to;
  });

export function seasonOn(date) {
  const today = day(date.getFullYear(), date.getMonth(), date.getDate());
  const entry = CALENDAR.find(({ range }) => within(today, range));
  if (!entry) return null;
  const phase = entry.phases?.find(({ range }) => within(today, range))?.phase ?? null;
  return { season: entry.season, phase };
}
