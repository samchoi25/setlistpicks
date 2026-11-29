import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { LEGACY_FESTIVAL_SLUG } from '../shared/festivals/index.js';

const DEFAULT_DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(process.cwd(), 'data', 'setlistpicks.db');

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS groups (
    id            TEXT    PRIMARY KEY,
    name          TEXT    NOT NULL DEFAULT '',
    created_at    INTEGER NOT NULL,
    last_active   INTEGER NOT NULL,
    creator_ip    TEXT,
    -- Which festival's lineup this group is voting on. Defaulted so a database
    -- created before multi-festival support backfills to the original one —
    -- that edition specifically, not whichever festival is current.
    festival_slug TEXT    NOT NULL DEFAULT '${LEGACY_FESTIVAL_SLUG}'
  );

  CREATE TABLE IF NOT EXISTS members (
    group_id     TEXT    NOT NULL REFERENCES groups(id),
    member_key   TEXT    NOT NULL,
    display_name TEXT    NOT NULL,
    joined_at    INTEGER NOT NULL,
    last_seen    INTEGER NOT NULL,
    creator_ip   TEXT,
    PRIMARY KEY (group_id, member_key)
  );

  CREATE TABLE IF NOT EXISTS votes (
    group_id   TEXT    NOT NULL,
    member_key TEXT    NOT NULL,
    artist_id  TEXT    NOT NULL,
    score      INTEGER NOT NULL CHECK(score IN (1, 3)),
    PRIMARY KEY (group_id, member_key, artist_id),
    FOREIGN KEY (group_id, member_key) REFERENCES members(group_id, member_key)
  );

  CREATE INDEX IF NOT EXISTS idx_votes_group ON votes(group_id);
  CREATE INDEX IF NOT EXISTS idx_members_group ON members(group_id);
  CREATE INDEX IF NOT EXISTS idx_groups_last_active ON groups(last_active);
  CREATE INDEX IF NOT EXISTS idx_groups_festival ON groups(festival_slug);

  /*
   * Where visitors arrive from. One row per server-reached navigation.
   *
   * Every column here is either a verdict from a fixed set (see
   * shared/traffic.js) or a bare hostname — there is deliberately no IP, no
   * user agent, no session id, no cookie and no raw URL, so the table cannot
   * identify anyone and nothing needs to be redacted before reading it.
   *
   * creator_ip on groups/members is a separate thing with a narrower job:
   * it exists only for the per-IP creation limits in groups.js. It is not to
   * be joined against this table — doing so would turn two innocuous records
   * into a per-person browsing history, which is exactly what leaving it out
   * of here is meant to prevent.
   */
  CREATE TABLE IF NOT EXISTS visits (
    id            INTEGER PRIMARY KEY,
    ts            INTEGER NOT NULL,
    -- group-link | search | social | referral | direct | internal | unknown
    source        TEXT    NOT NULL,
    -- An allowlisted label ('google', 'reddit') or a bare referring hostname.
    detail        TEXT,
    -- parsePath()'s kind: home | festival | group | legacy-group | unknown
    landing_kind  TEXT    NOT NULL,
    festival_slug TEXT,
    -- Crawlers are flagged rather than dropped: knowing Googlebot is coming
    -- back is worth something on a site built to be indexed. The admin view
    -- excludes them by default, and the user agent itself is never stored.
    bot           INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_visits_ts ON visits(ts);

  /*
   * Sets entered by guests, for a festival whose definition says userSets
   * (a party voting on cocktails — see shared/festivals/lucky-13.js). They are
   * ordinary sets once merged in: votes on them live in \`votes\` under the id
   * userSetId() derives from this row's id. group_id/member_key record who
   * entered it, so they can take it back; the set itself belongs to the
   * festival, not the group, and survives that group being pruned.
   */
  CREATE TABLE IF NOT EXISTS user_sets (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    festival_slug TEXT    NOT NULL,
    artist        TEXT    NOT NULL,
    submitted_by  TEXT    NOT NULL,
    group_id      TEXT,
    member_key    TEXT,
    created_at    INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_user_sets_festival ON user_sets(festival_slug);

  /*
   * Photos guests attach to a set (a festival with photos: true — Lucky 13's
   * cocktails). The image itself is a file in PHOTO_DIR named by id; this row
   * says which set it belongs to and who took it.
   */
  CREATE TABLE IF NOT EXISTS set_photos (
    id            TEXT    PRIMARY KEY,
    festival_slug TEXT    NOT NULL,
    set_id        TEXT    NOT NULL,
    group_id      TEXT,
    member_key    TEXT,
    uploaded_by   TEXT    NOT NULL,
    mime          TEXT    NOT NULL,
    bytes         INTEGER NOT NULL,
    created_at    INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_set_photos_set ON set_photos(festival_slug, set_id);

  /*
   * Check-ins: a member saying they made it to a set (see checkInOpenFor in
   * shared/festival.js). One per member per set. The photo they add with it
   * is an ordinary set photo (set_photos) — this row only records that, and
   * when, they were there.
   */
  CREATE TABLE IF NOT EXISTS check_ins (
    group_id   TEXT    NOT NULL,
    member_key TEXT    NOT NULL,
    set_id     TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, member_key, set_id),
    FOREIGN KEY (group_id, member_key) REFERENCES members(group_id, member_key)
  );

  CREATE INDEX IF NOT EXISTS idx_check_ins_group ON check_ins(group_id);
`;

// Indexes over columns the MIGRATIONS below add — they cannot live in SCHEMA,
// which runs first and would reference a column that isn't there yet on an
// existing database. Serve the per-IP creation limits (countGroupsByIp and
// countMembersByIp in groups.js), which look rows up by IP.
const POST_MIGRATION_INDEXES = `
  CREATE INDEX IF NOT EXISTS idx_groups_creator_window ON groups(creator_ip, created_at);
  CREATE INDEX IF NOT EXISTS idx_members_creator ON members(creator_ip);
`;

// Columns added after the original schema shipped. Re-running is harmless:
// SQLite rejects a duplicate column and we swallow that specific case.
export const MIGRATIONS = [
  'ALTER TABLE groups  ADD COLUMN creator_ip TEXT',
  'ALTER TABLE members ADD COLUMN creator_ip TEXT',
  `ALTER TABLE groups  ADD COLUMN festival_slug TEXT NOT NULL DEFAULT '${LEGACY_FESTIVAL_SLUG}'`,
  // left_at (soft-delete for "leave but keep my picks") is gone — leaving
  // always deletes the member's votes now, so an empty group is deleted
  // outright rather than tracked. Drops the column on any database that
  // still has it from before.
  'ALTER TABLE members DROP COLUMN left_at',
  // A guest-made all-day event's candidate dates, as a JSON array of ISO
  // 'YYYY-MM-DD' strings (see shared/festivals/all-day.js). NULL for every
  // other group: their days come from the festival definition.
  'ALTER TABLE groups  ADD COLUMN event_dates TEXT',
  // SHA-256 of the secret handed to whoever created a guest-made all-day
  // event, which lets them delete it (see deleteEvent in groups.js). Only
  // the hash is kept: the database can't be used to delete anyone's event.
  'ALTER TABLE groups  ADD COLUMN creator_token_hash TEXT',
];

/*
 * Open a database and bring it up to the current schema.
 *
 * Takes a path so tests can use ':memory:' — the module used to resolve
 * DB_PATH at import time, which made isolation impossible.
 */
// Uploaded photos live beside the database — on Fly that's the persistent
// /data volume, so they survive deploys the same way the votes do.
export const PHOTO_DIR = process.env.PHOTO_DIR
  ? path.resolve(process.env.PHOTO_DIR)
  : path.join(path.dirname(DEFAULT_DB_PATH), 'photos');

export function openDb(dbPath = DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);

  // WAL mode: concurrent readers + one writer, no blocking.
  db.pragma('journal_mode = WAL');
  // NORMAL sync is safe with WAL — only risks data loss on OS crash, not DB corruption.
  db.pragma('synchronous = NORMAL');
  // 16 MB in-process page cache.
  db.pragma('cache_size = -16000');
  db.pragma('foreign_keys = ON');

  db.exec(SCHEMA);
  for (const sql of MIGRATIONS) {
    try {
      db.exec(sql);
    } catch (e) {
      if (!/duplicate column name|no such column/i.test(e.message)) throw e;
    }
  }
  db.exec(POST_MIGRATION_INDEXES);
  return db;
}

// Deletes a group and everything under it, in FK-safe order, in one
// transaction. Shared by the stale-group prune below, the empty-group sweep,
// groups.js's removeMember (a group with no members left has nothing to
// keep), and the admin "delete group" action.
export function deleteGroupCascade(db, groupId) {
  db.transaction(() => {
    db.prepare('DELETE FROM votes     WHERE group_id = ?').run(groupId);
    db.prepare('DELETE FROM check_ins WHERE group_id = ?').run(groupId);
    db.prepare('DELETE FROM members   WHERE group_id = ?').run(groupId);
    db.prepare('DELETE FROM groups  WHERE id = ?').run(groupId);
  })();
}

// A group with nobody in it (everyone left, or it was created and never
// joined) is useless to keep around. removeMember already deletes a group
// the instant its last member leaves, so this only exists to sweep up
// leftovers from before that existed — run once at boot, not on a timer.
export function deleteEmptyGroups(db) {
  const empty = db.prepare(
    'SELECT id FROM groups WHERE id NOT IN (SELECT DISTINCT group_id FROM members)'
  ).all();
  for (const { id } of empty) deleteGroupCascade(db, id);
  return empty.length;
}

// Remove groups that have had no activity for 90 days.
const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

export function pruneStaleGroups(db, now = Date.now()) {
  const cutoff = now - NINETY_DAYS_MS;
  const stale = db.prepare('SELECT id FROM groups WHERE last_active < ?').all(cutoff);
  for (const { id } of stale) deleteGroupCascade(db, id);
  return stale.length;
}

// Visit rows are tiny and append-only, so they'd otherwise accumulate for
// ever. Half a year is long enough to compare this festival season against
// the last one, which is the longest comparison anyone actually makes here.
const ONE_EIGHTY_DAYS_MS = 180 * 24 * 60 * 60 * 1000;

export function pruneOldVisits(db, now = Date.now()) {
  const cutoff = now - ONE_EIGHTY_DAYS_MS;
  return db.prepare('DELETE FROM visits WHERE ts < ?').run(cutoff).changes;
}

// The process-wide database. Tests build their own with openDb(':memory:'),
// so pruning is scheduled here rather than inside openDb.
export const db = openDb();

function prune() {
  const groups = pruneStaleGroups(db);
  if (groups) console.log(`[db] pruned ${groups} stale group(s)`);
  const visits = pruneOldVisits(db);
  if (visits) console.log(`[db] pruned ${visits} old visit(s)`);
}

prune();
setInterval(prune, 6 * 60 * 60 * 1000).unref(); // every 6 hours, non-blocking

// One-time sweep, not a recurring job — going forward, removeMember deletes
// a group the moment it empties, so this only mops up anything already
// empty (e.g. from before that existed).
const emptied = deleteEmptyGroups(db);
if (emptied) console.log(`[db] deleted ${emptied} empty group(s)`);

console.log(`[db] SQLite open at ${DEFAULT_DB_PATH}`);
