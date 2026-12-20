import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CALENDAR, easterSunday, SEASONS, seasonOn } from './calendar.mjs';
import { CALENDAR_COPIES, calendarCopy } from './copies.mjs';

const seasonOnly = (season, date) => {
  const { range } = CALENDAR.find((entry) => entry.season === season);
  return [date.getFullYear() - 1, date.getFullYear()].some((year) => {
    const [from, to] = range(year);
    return date >= from && date <= to;
  });
};

const on = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return seasonOn(new Date(y, m - 1, d, 15, 30));
};

test('Halloween runs all of October through November 1', () => {
  assert.equal(on('2026-09-30'), null);
  assert.deepEqual(on('2026-10-01'), { season: 'halloween', phase: null });
  assert.deepEqual(on('2026-11-01'), { season: 'halloween', phase: null });
  assert.equal(on('2026-11-02'), null);
});

test('Christmas crosses the year end with Advent and New Year phases', () => {
  assert.equal(on('2026-11-30'), null);
  assert.deepEqual(on('2026-12-01'), { season: 'christmas', phase: 'advent' });
  assert.deepEqual(on('2026-12-27'), { season: 'christmas', phase: 'advent' });
  assert.deepEqual(on('2026-12-28'), { season: 'christmas', phase: 'newYear' });
  assert.deepEqual(on('2027-01-01'), { season: 'christmas', phase: 'newYear' });
  assert.deepEqual(on('2027-01-05'), { season: 'christmas', phase: 'newYear' });
  assert.deepEqual(on('2027-01-06'), { season: 'christmas', phase: null });
  assert.equal(on('2027-01-07'), null);
  assert.equal(on('2027-06-15'), null);
});

test('Easter runs from Palm Sunday through the Sunday after Easter', () => {
  for (const [before, from, to, after] of [
    ['2026-03-28', '2026-03-29', '2026-04-12', '2026-04-13'],
    ['2027-03-20', '2027-03-21', '2027-04-04', '2027-04-05'],
    ['2028-04-08', '2028-04-09', '2028-04-23', '2028-04-24'],
  ]) {
    assert.equal(on(before), null, before);
    assert.deepEqual(on(from), { season: 'easter', phase: null }, from);
    assert.deepEqual(on(to), { season: 'easter', phase: null }, to);
    assert.equal(on(after), null, after);
  }
});

test('May has Minecraft\'s birthday week, then Minepanel\'s anniversary week', () => {
  assert.equal(on('2027-05-12'), null);
  assert.deepEqual(on('2027-05-13'), { season: 'party', phase: 'minecraft' });
  assert.deepEqual(on('2027-05-19'), { season: 'party', phase: 'minecraft' });
  assert.deepEqual(on('2027-05-20'), { season: 'party', phase: 'minepanel' });
  assert.deepEqual(on('2027-05-26'), { season: 'party', phase: 'minepanel' });
  assert.equal(on('2027-05-27'), null);
});

test('no two seasons claim the same day', () => {
  for (let year = 2025; year <= 2035; year++) {
    for (let d = new Date(year, 0, 1); d.getFullYear() === year; d.setDate(d.getDate() + 1)) {
      const claims = SEASONS.filter((season) => seasonOnly(season, d));
      assert.ok(claims.length <= 1, `${d.toDateString()}: ${claims.join(', ')}`);
    }
  }
});

test('Easter Sunday matches the published dates', () => {
  const known = { 2025: '04-20', 2026: '04-05', 2027: '03-28', 2028: '04-16', 2029: '04-01', 2030: '04-21', 2031: '04-13', 2032: '03-28', 2033: '04-17', 2034: '04-09', 2035: '03-25', 2038: '04-25', 2285: '03-22' };
  for (const [year, md] of Object.entries(known)) {
    const date = easterSunday(Number(year));
    assert.equal(`${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`, md, `Easter ${year}`);
  }
});

test('the generated copies in the panel and the docs match the source', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  for (const copy of CALENDAR_COPIES) {
    assert.equal(readFileSync(join(root, copy), 'utf8'), calendarCopy(), `${copy} is out of date: run node scripts/season-art.mjs`);
  }
});
