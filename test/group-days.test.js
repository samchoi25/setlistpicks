import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createStore } from '../server/groups.js';
import { getFestival } from '../shared/festivals/index.js';
import { validateEventDates, withGroupDays, festivalEndsAt, hasFestivalEnded } from '../shared/festival.js';

/*
 * Guest-made all-day events (shared/festivals/all-day.js): the dates live on
 * the group, the server validates them, and votes and end dates follow them.
 */

const NOW = new Date('2026-11-29T12:00:00Z');
const shell = getFestival('all-day');

function fresh(t) {
  mock.timers.enable({ apis: ['Date'], now: NOW.getTime() });
  t.after(() => mock.timers.reset());
  return createStore(openDb(':memory:'));
}

test('validateEventDates sorts and de-duplicates, with no limit on how far apart', () => {
  assert.deepEqual(
    validateEventDates(['2026-12-10', '2026-12-03', '2026-12-10'], NOW),
    { dates: ['2026-12-03', '2026-12-10'] },
  );
  assert.deepEqual(
    validateEventDates(['2027-06-14', '2026-12-01', '2027-01-02'], NOW).dates,
    ['2026-12-01', '2027-01-02', '2027-06-14'],
  );
  assert.equal(validateEventDates([], NOW).error, 'no_dates');
  assert.equal(validateEventDates('2026-12-01', NOW).error, 'no_dates');
  assert.equal(validateEventDates(['2026-02-30'], NOW).error, 'bad_date');
  assert.equal(validateEventDates(['2026-11-20'], NOW).error, 'date_in_past');
  assert.equal(validateEventDates(['2028-06-01'], NOW).error, 'date_too_far');
  // A day of slack for timezones: yesterday (UTC) still counts as today somewhere.
  assert.ok(validateEventDates(['2026-11-28'], NOW).dates);
});

test('withGroupDays turns the shell into the group\'s own calendar, across New Year too', () => {
  const f = withGroupDays(shell, ['2026-12-30', '2027-01-02']);
  assert.deepEqual(f.SCHEDULE.map((s) => s.id), ['all-day:2026-12-30-day', 'all-day:2027-01-02-day']);
  assert.deepEqual(f.SCHEDULE.map((s) => s.artist), ['Wed, Dec 30', 'Sat, Jan 2']);
  assert.equal(festivalEndsAt(f).toISOString(), '2027-01-03T11:59:59.000Z');
  assert.equal(withGroupDays(shell, null), shell);
  assert.equal(withGroupDays(getFestival('lucky-13'), ['2026-12-01']), getFestival('lucky-13'));
});

test('a guest-made event must come with valid dates, which are stored and returned', (t) => {
  const store = fresh(t);
  assert.equal(store.createGroup({ groupName: 'Lake', festivalSlug: 'all-day' }).error, 'no_dates');
  assert.equal(store.createGroup({ groupName: 'Lake', festivalSlug: 'all-day', dates: ['2026-12-01', '2027-13-01'] }).error, 'bad_date');
  const spread = store.createGroup({ groupName: 'Year', festivalSlug: 'all-day', dates: ['2026-12-31', '2027-01-01', '2027-08-01'], now: NOW });
  assert.deepEqual(spread.dates, ['2026-12-31', '2027-01-01', '2027-08-01']);
  const g = store.createGroup({ groupName: 'Lake', festivalSlug: 'all-day', dates: ['2026-12-05', '2026-12-04'], now: NOW });
  assert.deepEqual(g.dates, ['2026-12-04', '2026-12-05']);
  assert.deepEqual(store.getGroupMeta(g.id).dates, ['2026-12-04', '2026-12-05']);
});

test('ordinary groups ignore dates and report none', (t) => {
  const store = fresh(t);
  const g = store.createGroup({ groupName: 'Crew', festivalSlug: 'lucky-13', dates: ['2026-12-05'] });
  assert.equal(g.dates, undefined);
  assert.equal(store.getGroupMeta(g.id).dates, undefined);
});

test('votes are accepted only for the group\'s own dates', (t) => {
  const store = fresh(t);
  const g = store.createGroup({ groupName: 'Lake', festivalSlug: 'all-day', dates: ['2026-12-04', '2026-12-05'], now: NOW });
  const { member } = store.joinGroup(g.id, 'Alex');
  assert.deepEqual(store.setVote(g.id, member.key, 'all-day:2026-12-04-day', 1), { ok: true });
  assert.deepEqual(store.getMyVotes(g.id, member.key), { 'all-day:2026-12-04-day': 1 });
  assert.equal(store.setVote(g.id, member.key, 'all-day:2026-12-06-day', 1).error, 'invalid_artist');
  assert.equal(store.setVote(g.id, member.key, 'all-day:placeholder-day', 1).error, 'invalid_artist');
  // Another group's dates are not this group's.
  const other = store.createGroup({ groupName: 'Other', festivalSlug: 'all-day', dates: ['2026-12-20'], now: NOW });
  assert.equal(store.setVote(g.id, member.key, `all-day:2026-12-20-day`, 1).error, 'invalid_artist');
  assert.ok(other.id);
});

test('voting and joining close after the group\'s last date, not the shell\'s', (t) => {
  const store = fresh(t);
  const g = store.createGroup({ groupName: 'Lake', festivalSlug: 'all-day', dates: ['2026-12-04'], now: NOW });
  const { member } = store.joinGroup(g.id, 'Alex');
  assert.equal(hasFestivalEnded(shell, NOW), false);
  mock.timers.setTime(new Date('2026-12-06T00:00:00Z').getTime());
  assert.equal(store.setVote(g.id, member.key, 'all-day:2026-12-04-day', 1).error, 'festival_ended');
  assert.equal(store.joinGroup(g.id, 'Sam').error, 'festival_ended');
});

test('only the creator\'s secret deletes a guest-made event, and it takes everything with it', (t) => {
  const store = fresh(t);
  const g = store.createGroup({ groupName: 'Lake', festivalSlug: 'all-day', dates: ['2026-12-04'], now: NOW });
  assert.match(g.creatorToken, /^[a-z0-9]{32}$/);
  // The secret goes back to the creator once and is never shown again.
  assert.equal(store.getGroupMeta(g.id).creatorToken, undefined);
  const { member } = store.joinGroup(g.id, 'Alex');
  store.setVote(g.id, member.key, 'all-day:2026-12-04-day', 1);

  assert.equal(store.deleteEvent(g.id, 'wrong').error, 'not_allowed');
  assert.equal(store.deleteEvent(g.id, undefined).error, 'not_allowed');
  assert.equal(store.deleteEvent(g.id, { token: g.creatorToken }).error, 'not_allowed');
  assert.ok(store.getGroupMeta(g.id));

  assert.deepEqual(store.deleteEvent(g.id, g.creatorToken), { ok: true });
  assert.equal(store.getGroupMeta(g.id), null);
  assert.deepEqual(store.getMyVotes(g.id, member.key), {});
  assert.equal(store.deleteEvent(g.id, g.creatorToken).error, 'group_not_found');
});

test('festival groups get no creator secret and can\'t be deleted this way', (t) => {
  const store = fresh(t);
  const g = store.createGroup({ groupName: 'Crew', festivalSlug: 'lucky-13' });
  assert.equal(g.creatorToken, undefined);
  assert.equal(store.deleteEvent(g.id, 'anything').error, 'not_allowed');
});

test('a guest-made event counts toward the per-network cap only until its own dates are over', (t) => {
  const store = fresh(t);
  const ip = '9.9.9.9';
  for (let i = 0; i < 25; i++) {
    assert.ok(store.createGroup({ groupName: `E${i}`, festivalSlug: 'all-day', dates: ['2026-12-04'], creatorIp: ip, now: NOW }).id);
  }
  assert.equal(
    store.createGroup({ groupName: 'One more', festivalSlug: 'all-day', dates: ['2026-12-10'], creatorIp: ip, now: NOW }).error,
    'rate_limited',
  );
  // Once Dec 4 is over everywhere, those 25 no longer count.
  const later = new Date('2026-12-06T00:00:00Z');
  mock.timers.setTime(later.getTime());
  const g = store.createGroup({ groupName: 'Next', festivalSlug: 'all-day', dates: ['2026-12-10'], creatorIp: ip, now: later });
  assert.ok(g.id);
  // Members are counted the same way.
  assert.ok(store.joinGroup(g.id, 'Alex', ip).member);
});
