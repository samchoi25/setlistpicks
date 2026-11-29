import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createStore } from '../server/groups.js';
import { getFestival, listFestivals } from '../shared/festivals/index.js';
import { checkInOpenFor, checkInsEnabled, dayStartsAt, CHECKIN_EARLY_MIN, CHECKIN_LATE_MIN } from '../shared/festival.js';

/*
 * Check-ins: a member says they made it to a set (see checkInOpenFor in
 * shared/festival.js and checkIn in server/groups.js).
 */
const MIN = 60 * 1000;

// A festival with a timed set, and the instant that set starts.
const festival = listFestivals().find((f) => checkInsEnabled(f) && f.SCHEDULE.some((s) => s.timed));
const set = festival.SCHEDULE.find((s) => s.timed);
const day = festival.days.find((d) => d.id === set.dayId);
const startsAt = dayStartsAt(festival, day).getTime() + set.startMin * MIN;
const endsAt = dayStartsAt(festival, day).getTime() + set.endMin * MIN;
const at = (ms) => new Date(ms);

function fresh() {
  const db = openDb(':memory:');
  const store = createStore(db);
  // Groups are refused on an ended festival, so place this one directly.
  db.prepare('INSERT INTO groups (id, name, created_at, last_active, festival_slug) VALUES (?, ?, ?, ?, ?)')
    .run('crew', 'Crew', Date.now(), Date.now(), festival.slug);
  db.prepare('INSERT INTO members (group_id, member_key, display_name, joined_at, last_seen) VALUES (?, ?, ?, ?, ?)')
    .run('crew', 'sam', 'Sam', 0, 0);
  db.prepare('INSERT INTO members (group_id, member_key, display_name, joined_at, last_seen) VALUES (?, ?, ?, ?, ?)')
    .run('crew', 'alex', 'Alex', 0, 0);
  return { db, store };
}

test('check-in opens shortly before a set and closes shortly after it', () => {
  assert.equal(checkInOpenFor(festival, set, at(startsAt - (CHECKIN_EARLY_MIN + 1) * MIN)), false, 'too early');
  assert.equal(checkInOpenFor(festival, set, at(startsAt - CHECKIN_EARLY_MIN * MIN)), true, 'early window');
  assert.equal(checkInOpenFor(festival, set, at(startsAt + 5 * MIN)), true, 'during');
  assert.equal(checkInOpenFor(festival, set, at(endsAt + (CHECKIN_LATE_MIN - 1) * MIN)), true, 'walking out');
  assert.equal(checkInOpenFor(festival, set, at(endsAt + CHECKIN_LATE_MIN * MIN)), false, 'too late');
});

test('a party has no check-ins', () => {
  const lucky = getFestival('lucky-13');
  assert.equal(checkInsEnabled(lucky), false);
});

test('a member checks in during a set and the group sees it', () => {
  const { store } = fresh();
  assert.deepEqual(store.checkIn('crew', 'sam', set.id, at(startsAt)), { ok: true });
  assert.deepEqual(store.checkIn('crew', 'sam', set.id, at(startsAt + MIN)), { ok: true }, 'twice is harmless');
  const { checkIns } = store.getAllVotes('crew');
  assert.equal(checkIns[set.id].length, 1);
  assert.equal(checkIns[set.id][0].displayName, 'Sam');
  assert.equal(checkIns[set.id][0].at, startsAt, 'the first check-in stands');
});

test('check-in is refused outside the set, for a stranger, or for another lineup', () => {
  const { store } = fresh();
  assert.deepEqual(store.checkIn('crew', 'sam', set.id, at(startsAt - 3 * 60 * MIN)), { error: 'check_in_closed' });
  assert.deepEqual(store.checkIn('crew', 'nobody', set.id, at(startsAt)), { error: 'not_a_member' });
  const other = listFestivals().find((f) => f.slug !== festival.slug && f.SCHEDULE.length);
  assert.deepEqual(store.checkIn('crew', 'sam', other.SCHEDULE[0].id, at(startsAt)), { error: 'invalid_artist' });
  assert.deepEqual(store.checkIn('nope', 'sam', set.id, at(startsAt)), { error: 'group_not_found' });
});

test('a check-in can be taken back, and leaving the group takes it too', () => {
  const { db, store } = fresh();
  store.checkIn('crew', 'sam', set.id, at(startsAt));
  store.checkIn('crew', 'alex', set.id, at(startsAt));
  assert.deepEqual(store.undoCheckIn('crew', 'sam', set.id), { ok: true });
  assert.deepEqual(store.undoCheckIn('crew', 'sam', set.id), { error: 'not_checked_in' });
  assert.deepEqual(store.getAllVotes('crew').checkIns[set.id].map((c) => c.key), ['alex']);
  store.removeMember('crew', 'alex');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM check_ins').get().c, 0);
});
