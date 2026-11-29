import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { openDb, pruneStaleGroups, deleteEmptyGroups, MIGRATIONS } from '../server/db.js';
import { createStore } from '../server/groups.js';
import { getFestival, listFestivals, DEFAULT_FESTIVAL_SLUG, LEGACY_FESTIVAL_SLUG } from '../shared/festivals/index.js';
import { festivalStartsAt, hasFestivalEnded } from '../shared/festival.js';

const festival = getFestival(DEFAULT_FESTIVAL_SLUG);
const setId = (n = 0) => festival.SCHEDULE[n].id;

// Each test gets its own database so ordering never matters.
function fresh() {
  const db = openDb(':memory:');
  return { db, store: createStore(db) };
}

function groupWithMember(store, opts = {}) {
  const group = store.createGroup({ groupName: 'Test Crew', ...opts });
  const { member } = store.joinGroup(group.id, 'Alex');
  return { group, member };
}

test('a new group is bound to the default festival', () => {
  const { store } = fresh();
  const group = store.createGroup({ groupName: 'Crew' });
  assert.equal(group.festivalSlug, DEFAULT_FESTIVAL_SLUG);
  assert.equal(store.getGroupMeta(group.id).festivalSlug, DEFAULT_FESTIVAL_SLUG);
});

test('an alias is stored as its canonical slug', (t) => {
  // Otherwise the same festival could be recorded under two names and a
  // vote's festival check would depend on which URL created the group.
  // createGroup refuses a festival that has ended, so pin the clock to the
  // day before Portola opens — this test is about aliasing, not the calendar.
  const opens = festivalStartsAt(getFestival('portola-2026')).getTime();
  mock.timers.enable({ apis: ['Date'], now: opens - 24 * 60 * 60 * 1000 });
  t.after(() => mock.timers.reset());
  const { store } = fresh();
  const group = store.createGroup({ groupName: 'Crew', festivalSlug: 'portola' });
  assert.equal(group.festivalSlug, 'portola-2026');
});

test('an unknown festival is rejected rather than defaulted', () => {
  const { store } = fresh();
  assert.deepEqual(
    store.createGroup({ groupName: 'Crew', festivalSlug: 'nope-2099' }),
    { error: 'unknown_festival' },
  );
});

// outside-lands-2026 ran August 7-9, 2026, so by the time any of us are
// running this it's permanently in the past — a stable "already ended"
// fixture with no date injection needed.
test('writes are rejected once a festival has ended', () => {
  const { db, store } = fresh();
  assert.deepEqual(
    store.createGroup({ groupName: 'Crew', festivalSlug: 'outside-lands-2026' }),
    { error: 'festival_ended' },
  );

  // A group made while the festival was still live still exists after it
  // ends — insert one directly, bypassing createGroup's own (correct) block,
  // to check that joining and voting are rejected on an existing group too.
  const groupId = 'testgroup1';
  const now = Date.now();
  db.prepare(
    'INSERT INTO groups (id, name, created_at, last_active, creator_ip, festival_slug) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(groupId, 'Old Crew', now, now, null, 'outside-lands-2026');

  assert.deepEqual(store.joinGroup(groupId, 'Alex'), { error: 'festival_ended' });

  db.prepare(
    'INSERT INTO members (group_id, member_key, display_name, joined_at, last_seen, creator_ip) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(groupId, 'alex', 'Alex', now, now, null);
  const setId = getFestival('outside-lands-2026').SCHEDULE[0].id;
  assert.deepEqual(store.setVote(groupId, 'alex', setId, 3), { error: 'festival_ended' });
});

test('votes round-trip', () => {
  const { store } = fresh();
  const { group, member } = groupWithMember(store);

  assert.deepEqual(store.setVote(group.id, member.key, setId(0), 3), { ok: true });
  assert.deepEqual(store.getMyVotes(group.id, member.key), { [setId(0)]: 3 });

  // Re-voting updates in place rather than inserting a second row.
  store.setVote(group.id, member.key, setId(0), 1);
  assert.deepEqual(store.getMyVotes(group.id, member.key), { [setId(0)]: 1 });

  // Score 0 clears.
  store.setVote(group.id, member.key, setId(0), 0);
  assert.deepEqual(store.getMyVotes(group.id, member.key), {});
});

test('a vote for another festival is refused', () => {
  // The whole point of namespacing set ids: this must be detectable.
  const { db, store } = fresh();
  const { group, member } = groupWithMember(store);
  db.prepare('UPDATE groups SET festival_slug = ? WHERE id = ?')
    .run('some-other-fest', group.id);

  assert.deepEqual(
    store.setVote(group.id, member.key, setId(0), 3),
    { error: 'wrong_festival' },
  );
  assert.deepEqual(store.getMyVotes(group.id, member.key), {});
});

test('a vote for an unknown set is refused', () => {
  const { store } = fresh();
  const { group, member } = groupWithMember(store);
  for (const bad of ['fri-landsend-0', 'outside-lands-2026:nope', '', 'x']) {
    assert.deepEqual(
      store.setVote(group.id, member.key, bad, 3),
      { error: 'invalid_artist' },
      bad,
    );
  }
});

test('bare pre-namespace ids no longer resolve', () => {
  // Guards the id format change: the old scheme must not silently work.
  const { store } = fresh();
  const { group, member } = groupWithMember(store);
  assert.deepEqual(
    store.setVote(group.id, member.key, 'fri-landsend-0', 3),
    { error: 'invalid_artist' },
  );
});

test('invalid scores and non-members are refused', () => {
  const { store } = fresh();
  const { group, member } = groupWithMember(store);
  for (const bad of [2, 4, -1, 'x', null]) {
    assert.equal(store.setVote(group.id, member.key, setId(0), bad).error, 'invalid_score', String(bad));
  }
  assert.equal(store.setVote(group.id, 'nobody', setId(0), 3).error, 'not_a_member');
  assert.equal(store.setVote('nogroup123', member.key, setId(0), 3).error, 'group_not_found');
});

test('joining twice under the same name reuses the member', () => {
  const { store } = fresh();
  const group = store.createGroup({ groupName: 'Crew' });
  const a = store.joinGroup(group.id, 'Alex').member;
  const b = store.joinGroup(group.id, '  alex  ').member;
  assert.equal(a.key, b.key, 'name match should recover the same identity');
  assert.equal(store.listMembers(group.id).length, 1);
});

test('renaming a member keeps their votes', () => {
  const { store } = fresh();
  const { group, member } = groupWithMember(store);
  store.setVote(group.id, member.key, setId(0), 3);
  store.updateMemberDisplayName(group.id, member.key, 'Alexandra');
  assert.deepEqual(store.getMyVotes(group.id, member.key), { [setId(0)]: 3 });
});

test('getAllVotes groups voters by set', () => {
  const { store } = fresh();
  const group = store.createGroup({ groupName: 'Crew' });
  const a = store.joinGroup(group.id, 'Alex').member;
  const b = store.joinGroup(group.id, 'Bo').member;
  store.setVote(group.id, a.key, setId(0), 3);
  store.setVote(group.id, b.key, setId(0), 1);
  store.setVote(group.id, b.key, setId(1), 3);

  const { members, perArtist } = store.getAllVotes(group.id);
  assert.equal(members.length, 2);
  assert.equal(perArtist[setId(0)].length, 2);
  assert.equal(perArtist[setId(1)].length, 1);
  assert.deepEqual(
    perArtist[setId(0)].map((v) => v.score).sort(),
    [1, 3],
  );
});

test('leaving removes the member, their votes, and (as the last member) the group', () => {
  const { store } = fresh();
  const { group, member } = groupWithMember(store);
  store.setVote(group.id, member.key, setId(0), 3);
  assert.deepEqual(store.removeMember(group.id, member.key), { ok: true, groupDeleted: true });
  assert.equal(store.getGroupMeta(group.id), null);
});

test('a group survives until its last active member leaves', () => {
  const { db, store } = fresh();
  const group = store.createGroup({ groupName: 'Crew' });
  const first = store.joinGroup(group.id, 'Alex').member;
  const second = store.joinGroup(group.id, 'Bo').member;
  store.setVote(group.id, first.key, setId(0), 3);
  store.setVote(group.id, second.key, setId(0), 1);

  assert.deepEqual(store.removeMember(group.id, first.key), { ok: true });
  assert.ok(store.getGroupMeta(group.id));
  assert.deepEqual(store.listMembers(group.id).map((m) => m.displayName), ['Bo']);

  assert.deepEqual(store.removeMember(group.id, second.key), { ok: true, groupDeleted: true });
  assert.equal(store.getGroupMeta(group.id), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM members WHERE group_id = ?').get(group.id).cnt, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM votes   WHERE group_id = ?').get(group.id).cnt, 0);
});

test('deleteEmptyGroups sweeps groups with no members and spares the rest', () => {
  const { db, store } = fresh();

  const now = Date.now();
  db.prepare(
    'INSERT INTO groups (id, name, created_at, last_active, creator_ip, festival_slug) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('emptygrp1', 'Ghost Crew', now, now, null, DEFAULT_FESTIVAL_SLUG);

  const { group } = groupWithMember(store);

  assert.equal(deleteEmptyGroups(db), 1);
  assert.equal(store.getGroupMeta('emptygrp1'), null);
  assert.ok(store.getGroupMeta(group.id));
});

test('a database predating the festival column is migrated and backfilled', () => {
  // Simulates the real production shape: create the old schema by hand, insert
  // a row, then let openDb's migration run over it.
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE groups (
      id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL, last_active INTEGER NOT NULL
    );
  `);
  db.prepare('INSERT INTO groups (id, name, created_at, last_active) VALUES (?,?,?,?)')
    .run('legacy1234', 'Old Crew', 1, 1);

  const cols = () => db.prepare('PRAGMA table_info(groups)').all().map((c) => c.name);
  assert.ok(!cols().includes('festival_slug'), 'precondition: column absent');

  // The real statements openDb applies, imported rather than restated — a
  // copy here would keep passing while the migration itself drifted. Only the
  // `groups` ones: this fixture is a groups table on its own, so the members
  // migrations have nothing to run against.
  const groupMigrations = MIGRATIONS.filter((sql) => /ALTER TABLE groups\b/.test(sql));
  assert.ok(groupMigrations.length >= 2, 'found the groups migrations to run');
  for (const sql of groupMigrations) {
    try { db.exec(sql); } catch (e) {
      if (!/duplicate column name/i.test(e.message)) throw e;
    }
  }

  assert.ok(cols().includes('festival_slug'));
  const row = db.prepare('SELECT festival_slug FROM groups WHERE id = ?').get('legacy1234');
  // Specifically the edition that predates multi-festival support, not
  // whichever festival happens to be current — see LEGACY_FESTIVAL_SLUG.
  assert.equal(row.festival_slug, LEGACY_FESTIVAL_SLUG, 'existing rows backfill');
  assert.equal(LEGACY_FESTIVAL_SLUG, 'outside-lands-2026', 'and it is frozen to it');
});

test('migrations are idempotent', () => {
  const { db } = fresh();
  const before = db.prepare('PRAGMA table_info(groups)').all().length;
  const again = openDb(':memory:'); // fresh handle, same statements
  assert.equal(again.prepare('PRAGMA table_info(groups)').all().length, before);
});

test('pruning removes stale groups and their rows, and spares active ones', () => {
  const { db, store } = fresh();
  const stale = groupWithMember(store);
  store.setVote(stale.group.id, stale.member.key, setId(0), 3);
  const active = groupWithMember(store);

  const ancient = Date.now() - 200 * 24 * 60 * 60 * 1000;
  db.prepare('UPDATE groups SET last_active = ? WHERE id = ?').run(ancient, stale.group.id);

  assert.equal(pruneStaleGroups(db), 1);
  assert.equal(store.getGroupMeta(stale.group.id), null);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM votes WHERE group_id = ?').get(stale.group.id).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM members WHERE group_id = ?').get(stale.group.id).c, 0);
  assert.ok(store.getGroupMeta(active.group.id), 'active group survives');
});

test('group ids look like group codes', () => {
  const { store } = fresh();
  for (let i = 0; i < 20; i++) {
    assert.match(store.createGroup({}).id, /^[23456789abcdefghjkmnpqrstuvwxyz]{10}$/);
  }
});

/* ─── Group-creation rate limit ──────────────────────────────────────────── */

test('an IP is capped at 25 new groups', () => {
  const { store } = fresh();
  for (let i = 0; i < 25; i++) {
    assert.ok(store.createGroup({ groupName: 'Crew', creatorIp: '1.2.3.4' }).id, `group ${i}`);
  }
  assert.deepEqual(
    store.createGroup({ groupName: 'Crew', creatorIp: '1.2.3.4' }),
    { error: 'rate_limited' },
  );
});

test('the cap is per IP, not global', () => {
  const { store } = fresh();
  for (let i = 0; i < 25; i++) store.createGroup({ groupName: 'Crew', creatorIp: '1.2.3.4' });
  assert.ok(store.createGroup({ groupName: 'Crew', creatorIp: '5.6.7.8' }).id);
});

// Some festival in the registry whose last day has passed, for groups the
// limit should no longer count. createGroup refuses an ended festival, so
// these rows go straight into the table.
const endedFestival = listFestivals().find((f) => hasFestivalEnded(f));
function insertEndedGroup(db, ip, n = 1) {
  const ins = db.prepare('INSERT INTO groups (id, name, created_at, last_active, creator_ip, festival_slug) VALUES (?, ?, ?, ?, ?, ?)');
  const ids = [];
  for (let i = 0; i < n; i++) {
    const id = `ended${ip.replace(/\D/g, '')}x${i}`;
    ins.run(id, 'Old Crew', Date.now(), Date.now(), ip, endedFestival.slug);
    ids.push(id);
  }
  return ids;
}

test('the cap counts only groups on festivals that have not ended', { skip: !endedFestival }, () => {
  // Last season's crews must not use up this season's allowance: groups only
  // prune after 90 days of inactivity, so they'd otherwise sit in the count.
  const { db, store } = fresh();
  insertEndedGroup(db, '1.2.3.4', 40);
  for (let i = 0; i < 25; i++) {
    assert.ok(store.createGroup({ groupName: 'Crew', creatorIp: '1.2.3.4' }).id, `group ${i}`);
  }
  assert.deepEqual(
    store.createGroup({ groupName: 'Crew', creatorIp: '1.2.3.4' }),
    { error: 'rate_limited' },
    'live groups still count',
  );
});

test('the cap is not a time window: old groups on a live festival still count', () => {
  const { db, store } = fresh();
  for (let i = 0; i < 25; i++) store.createGroup({ groupName: 'Crew', creatorIp: '1.2.3.4' });
  db.prepare('UPDATE groups SET created_at = ?').run(Date.now() - 30 * 24 * 60 * 60 * 1000);
  assert.deepEqual(
    store.createGroup({ groupName: 'Crew', creatorIp: '1.2.3.4' }),
    { error: 'rate_limited' },
  );
});

test('the member cap counts only groups on festivals that have not ended', { skip: !endedFestival }, () => {
  const { db, store } = fresh();
  const ins = db.prepare('INSERT INTO members (group_id, member_key, display_name, joined_at, last_seen, creator_ip) VALUES (?, ?, ?, ?, ?, ?)');
  insertEndedGroup(db, '9.9.9.9', 30).forEach((gid, i) => ins.run(gid, `k${i}`, `Old ${i}`, 0, 0, '1.2.3.4'));
  const group = store.createGroup({ groupName: 'Crew' });
  for (let i = 0; i < 25; i++) {
    assert.ok(store.joinGroup(group.id, `Friend ${i}`, '1.2.3.4').member, `member ${i}`);
  }
  assert.deepEqual(store.joinGroup(group.id, 'One too many', '1.2.3.4'), { error: 'rate_limited' });
});

test('a request with no IP is not rate limited', () => {
  // Local dev and tests hit createGroup without a client IP; the limit is
  // skipped rather than treating "unknown" as one shared bucket.
  const { store } = fresh();
  for (let i = 0; i < 30; i++) assert.ok(store.createGroup({ groupName: 'Crew' }).id);
});
