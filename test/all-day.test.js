import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFestival, calendarDays, festivalEndsAt } from '../shared/festival.js';

/*
 * Coverage for allDay events (see validateAllDay / buildAllDaySchedule in
 * shared/festival.js): each day is the thing voted on, drawn as a calendar,
 * with no limit on how many days or how far apart. Synthetic fixtures only.
 */

const baseDef = {
  name: 'All Day Test Fixture',
  shortName: 'All Day Test',
  year: 2099,
  venue: 'Test Grounds',
  place: { name: 'Test Grounds', addressCountry: 'US' },
  utcOffset: '-08:00',
  dateRange: 'December 2099',
  officialUrl: 'https://example.test',
  headliners: [],
  stages: [],
  sets: {},
  allDay: true,
};

let n = 0;
const build = (extra) => buildFestival({ ...baseDef, slug: `all-day-fixture-${n++}`, ...extra });

test('calendarDays lists every date inclusive, with weekday names and sortable ids', () => {
  const days = calendarDays(2026, 'Nov 29', 'Dec 2', { 'Dec 1': 'Kickoff' });
  assert.deepEqual(days, [
    { id: 'nov-29', name: 'Sunday', date: 'Nov 29' },
    { id: 'nov-30', name: 'Monday', date: 'Nov 30' },
    { id: 'dec-01', name: 'Tuesday', date: 'Dec 1', label: 'Kickoff' },
    { id: 'dec-02', name: 'Wednesday', date: 'Dec 2' },
  ]);
});

test('each day becomes one votable set, named by its label or its date', () => {
  const f = build({ year: 2026, days: calendarDays(2026, 'Dec 1', 'Dec 3', { 'Dec 2': 'Opening night' }) });
  assert.equal(f.SCHEDULE.length, 3);
  assert.deepEqual(f.SCHEDULE.map((s) => s.artist), ['Tue, Dec 1', 'Opening night', 'Thu, Dec 3']);
  for (const s of f.SCHEDULE) {
    assert.equal(s.allDay, true);
    assert.equal(s.timed, false);
    assert.equal(s.stageId, null);
    assert.equal(f.dayMode(s.dayId), 'allDay');
    assert.equal(s.id, `${f.slug}:${s.dayId}-day`);
  }
});

test('a set id depends only on its own day, so editing the run keeps votes in place', () => {
  const a = build({ days: calendarDays(2099, 'Dec 1', 'Dec 10') });
  const b = build({ days: calendarDays(2099, 'Dec 3', 'Dec 10') });
  const idOf = (f, dayId) => f.SCHEDULE.find((s) => s.dayId === dayId).id.split(':')[1];
  assert.equal(idOf(a, 'dec-05'), idOf(b, 'dec-05'));
});

test('there is no limit on how long the run is or how far apart its days are', () => {
  assert.equal(build({ days: calendarDays(2099, 'Jan 1', 'Dec 31') }).SCHEDULE.length, 365);
  const scattered = calendarDays(2099, 'Jan 1', 'Dec 31').filter((d) => ['Jan 3', 'Jun 14', 'Dec 30'].includes(d.date));
  assert.deepEqual(build({ days: scattered }).SCHEDULE.map((s) => s.dayId), ['jan-03', 'jun-14', 'dec-30']);
});

test('calendarDays runs across New Year, and those days carry their own year', () => {
  const days = calendarDays(2026, 'Dec 30', 'Jan 2');
  assert.deepEqual(days.map((d) => [d.id, d.date, d.year]), [
    ['dec-30', 'Dec 30', undefined],
    ['dec-31', 'Dec 31', undefined],
    ['jan-01-2027', 'Jan 1', 2027],
    ['jan-02-2027', 'Jan 2', 2027],
  ]);
  const f = build({ year: 2026, days });
  assert.deepEqual(f.SCHEDULE.map((s) => s.artist), ['Wed, Dec 30', 'Thu, Dec 31', 'Fri, Jan 1', 'Sat, Jan 2']);
  // Voting closes at the end of the last day — in 2027, not 2026.
  assert.equal(festivalEndsAt(f).toISOString(), '2027-01-03T07:59:59.000Z');
});

test('days out of order, repeated, or past New Year without a year are rejected', () => {
  const [d1, d2] = calendarDays(2099, 'Dec 1', 'Dec 2');
  assert.throws(() => build({ days: [d2, d1] }), /date order/);
  assert.throws(() => build({ days: [d1, { ...d1, id: 'again' }] }), /date order/);
  assert.throws(() => build({ days: [{ id: 'a', name: 'x', date: 'Dec 31' }, { id: 'b', name: 'y', date: 'Jan 1' }] }), /needs its own `year`/);
  // …and fine once it has one.
  assert.equal(build({ days: [{ id: 'a', name: 'x', date: 'Dec 31' }, { id: 'b', name: 'y', date: 'Jan 1', year: 2100 }] }).SCHEDULE.length, 2);
});

test('an allDay event may not list sets, and needs at least one day', () => {
  assert.throws(() => build({ days: calendarDays(2099, 'Dec 1', 'Dec 2'), sets: { 'dec-01': ['Someone'] } }), /lists sets/);
  assert.throws(() => build({ days: [] }), /no days/);
});
