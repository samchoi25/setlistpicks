/*
 * Turns a festival definition (shared/festivals/*.js) into everything the grid
 * and the SEO pass need: placed blocks, lane assignments, per-day stage lists
 * and grid bounds.
 *
 * This used to be top-level code in shared/schedule.js, which meant exactly one
 * festival could exist per build. It is now a function of its input, so any
 * number of festivals can be loaded side by side.
 *
 * buildFestival is memoised by slug: the result is treated as immutable and is
 * compared by identity in React, so it must be the same object every call.
 */

// 'HH:MM' → minutes since midnight. Hours run past 23 for sets after midnight
// ('25:15' is 1:15 AM the next morning), so a late-night set stays on the day
// people think of it as part of and sorts after that evening's sets.
const toMin = (s) => {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
};

// Every published set time in the current lineups lands on a 5-minute boundary,
// so a 5-minute slot places all of them exactly. A coarser 15-minute slot
// rounded 124 of Outside Lands' 157 sets — up to 10 minutes each — which both
// misplaced blocks and shrank short sets below the height their name needs.
export const SLOT_MINS = 5;
export const SLOTS_PER_HOUR = 60 / SLOT_MINS;

// Display name for a stage on a given day.
export function stageName(stage, dayId) {
  return stage.namesByDay?.[dayId] ?? stage.name;
}

// Format 'HH:MM' (24h, or past 24 after midnight) into 'H:MMa/p' friendly form.
export function fmtTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const ampm = h % 24 >= 12 ? 'p' : 'a';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12}${ampm}` : `${h12}:${String(m).padStart(2, '0')}${ampm}`;
}

const MONTHS = {
  Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
  Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12,
};

// The year a day falls in. A day's `date` ('Dec 31') carries none, so it is
// normally the festival's own; a day can name its own `year` instead, which
// is how a guest-made all-day event (see withGroupDays) runs across New Year.
export function dayYear(festival, day) {
  return day.year ?? festival.year;
}

// Midnight-to-midnight of the festival's last day, in its own timezone —
// used to decide whether it still belongs in "upcoming" listings (see the
// festival switcher in Header.jsx). Calendar-day granularity: an untimed
// lineup (see dayModeOf) has no real closing time to be more precise than
// this, and a day-level cutoff is precise enough for that decision either way.
export function festivalEndsAt(festival) {
  const lastDay = festival.days[festival.days.length - 1];
  const [mon, day] = lastDay.date.split(' ');
  const month = String(MONTHS[mon]).padStart(2, '0');
  const dayPad = String(day).padStart(2, '0');
  return new Date(`${dayYear(festival, lastDay)}-${month}-${dayPad}T23:59:59${festival.utcOffset}`);
}

// Gates open on the first day. Paired with festivalEndsAt so callers can rank
// festivals by which one is coming up next rather than which finishes first —
// two festivals can share an end date while one started days earlier.
export function festivalStartsAt(festival) {
  const [mon, day] = festival.days[0].date.split(' ');
  const month = String(MONTHS[mon]).padStart(2, '0');
  const dayPad = String(day).padStart(2, '0');
  return new Date(`${dayYear(festival, festival.days[0])}-${month}-${dayPad}T00:00:00${festival.utcOffset}`);
}

// What a tap on a set changes its vote to: Skip → Want → Must See → Skip.
// A maxPicks event (see shared/festivals/lucky-13.js) is a plain yes/no
// instead — vote ↔ no vote.
export function nextScore(cur, { maxPicks } = {}) {
  if (maxPicks) return cur > 0 ? 0 : 1;
  if (cur === 3) return 0;
  if (cur === 1) return 3;
  return 1;
}

// Local midnight at the start of one of the festival's days.
export function dayStartsAt(festival, day) {
  const [mon, num] = day.date.split(' ');
  const month = String(MONTHS[mon]).padStart(2, '0');
  const dayPad = String(num).padStart(2, '0');
  return new Date(`${dayYear(festival, day)}-${month}-${dayPad}T00:00:00${festival.utcOffset}`);
}

/*
 * Photos of an act open on the act's own day: from local midnight until 6am
 * the next morning, so a set that runs past midnight still counts as its day.
 * An event with photosAnytime (Lucky 13 — its "acts" are cocktails at one
 * party) is open for its whole run instead. The client uses this to show the
 * camera; the server uses it to accept the upload.
 */
export const PHOTO_LATE_HOURS = 6;
const HOUR_MS = 60 * 60 * 1000;

export function photosOpenFor(festival, dayId, now = new Date()) {
  if (!festival?.photos) return false;
  if (festival.photosAnytime) return !hasFestivalEnded(festival, now);
  const day = festival.days.find((d) => d.id === dayId);
  if (!day) return false;
  const start = dayStartsAt(festival, day).getTime();
  const t = now.getTime();
  return t >= start && t < start + (24 + PHOTO_LATE_HOURS) * HOUR_MS;
}

// When an event's photos are swept from the server: its end, plus the same
// late-night grace a last-night set gets.
export function photosExpireAt(festival) {
  return new Date(festivalEndsAt(festival).getTime() + PHOTO_LATE_HOURS * HOUR_MS);
}

/*
 * Check-in: a guest says "I made it" to a set, and can add a photo of where
 * they're standing. Open from a little before the set starts until a little
 * after it ends, by the festival's own clock — early enough to claim a spot,
 * late enough to check in on the walk out. An act with no published time
 * (an untimed lineup) is open its whole day, like its photos.
 *
 * Not for a party (userSets — Lucky 13's "acts" are cocktails): there's no
 * set to be at. The client uses this to show the button; the server uses it
 * to accept the check-in.
 */
export const CHECKIN_EARLY_MIN = 30;
export const CHECKIN_LATE_MIN = 30;
const MIN_MS = 60 * 1000;

export function checkInsEnabled(festival) {
  return Boolean(festival) && !festival.userSets && festival.checkIns !== false;
}

export function checkInOpenFor(festival, set, now = new Date()) {
  if (!checkInsEnabled(festival) || !set) return false;
  const day = festival.days.find((d) => d.id === set.dayId);
  if (!day) return false;
  if (!set.timed) return photosOpenFor({ ...festival, photos: true, photosAnytime: false }, set.dayId, now);
  const midnight = dayStartsAt(festival, day).getTime();
  const t = now.getTime();
  return t >= midnight + (set.startMin - CHECKIN_EARLY_MIN) * MIN_MS
      && t <  midnight + (set.endMin + CHECKIN_LATE_MIN) * MIN_MS;
}

/*
 * An event with votingOpensOn ('Dec 5' — Lucky 13) runs in two phases:
 * until local midnight that day guests can only add their entries, and from
 * then on they can only vote. Without it, voting is open the whole time and
 * a userSets event takes entries until it ends.
 */
export function votingOpensAt(festival) {
  if (!festival?.votingOpensOn) return null;
  return dayStartsAt(festival, { date: festival.votingOpensOn });
}

export function isVotingOpen(festival, now = new Date()) {
  const opens = votingOpensAt(festival);
  return !opens || now.getTime() >= opens.getTime();
}

export function areEntriesOpen(festival, now = new Date()) {
  if (!festival?.userSets || hasFestivalEnded(festival, now)) return false;
  const opens = votingOpensAt(festival);
  return !opens || now.getTime() < opens.getTime();
}

export function hasFestivalEnded(festival, now = new Date()) {
  return now.getTime() > festivalEndsAt(festival).getTime();
}

// Most stages run strictly back-to-back, but a stage can double-book (the
// Saturday Dolores' 16:45 slot). Assign each set a `lane` so colliding sets sit
// side by side inside the stage column instead of stacking on top of each
// other, and a `laneCount` — the width to divide by, computed per run of
// overlapping sets so an isolated collision doesn't narrow the whole day.
function assignLanes(list) {
  const laneFreeAt = [];
  for (const s of list) {
    let lane = laneFreeAt.findIndex((end) => end <= s.startMin);
    if (lane === -1) lane = laneFreeAt.length;
    laneFreeAt[lane] = s.endMin;
    s.lane = lane;
  }

  // Walk the sets in start order, grouping any that transitively overlap.
  let cluster = [];
  let clusterEnd = -Infinity;
  const closeCluster = () => {
    const laneCount = Math.max(...cluster.map((s) => s.lane)) + 1;
    for (const s of cluster) s.laneCount = laneCount;
    cluster = [];
    clusterEnd = -Infinity;
  };
  for (const s of list) {
    if (cluster.length && s.startMin >= clusterEnd) closeCluster();
    cluster.push(s);
    clusterEnd = Math.max(clusterEnd, s.endMin);
  }
  if (cluster.length) closeCluster();
}

// Two acts billed on the same stage for the exact same slot (the Saturday
// Dolores' 16:45, one DJ under two banners) become one block listing both
// names over a single time range, rather than two half-width columns.
// Partial overlaps are left alone — assignLanes still splits those.
function mergeSimultaneous(list) {
  const out = [];
  for (const s of list) {
    const prev = out[out.length - 1];
    if (prev && prev.startMin === s.startMin && prev.endMin === s.endMin) {
      prev.artists.push(...s.artists);
    } else {
      out.push({ ...s, artists: [...s.artists] });
    }
  }
  return out;
}

// A day's `sets` entries come in two shapes, distinguished by their own
// arity — no separate flag is needed:
//   [stageId, start, end, artist, meta?]  fully timed (4-5 elements)
//   [stageId, artist]                     untimed — stage known (2 elements).
//     `artist` is a name, or an array of names for a B2B slot sharing one
//     container (e.g. ['Erika', 'SF Cowboy']).
//   'Artist'                              untimed — nothing known but the
//     name (a bare string): not yet placed on any stage.
// A day must be entirely timed, or entirely untimed — a lineup announcement
// doesn't reveal set times for some acts and not others. Untimed days can
// freely mix the staged and unstaged shapes, though: a per-stage flyer rarely
// places every act on the bill, and the rest still need to show up somewhere.
function entryKind(entry) {
  if (typeof entry === 'string') return 'unstaged';
  if (entry.length === 2) return 'staged';
  return 'timed';
}

function dayModeOf(entries) {
  if (!entries || !entries.length) return 'timed';
  const kinds = new Set(entries.map(entryKind));
  if (kinds.has('timed')) {
    if (kinds.size > 1) {
      throw new Error(`mixed timed and untimed entries within one day`);
    }
    return 'timed';
  }
  return 'untimed';
}

// Alphabetical sort used for every untimed listing, so the same act name
// always lands in the same place regardless of the order it was typed in.
const byName = (a, b) => a.localeCompare(b);

function buildTimedDay(slug, day, stages, entries) {
  const all = [];
  const byStage = {};
  for (const stage of stages) byStage[stage.id] = [];
  // The optional fifth element carries per-set metadata (currently just
  // `asl` for interpreted performances). Kept out of the tuple's required
  // shape so the vast majority of sets stay four short fields.
  //
  // `artist` is normalized to an array up front — it's a single name for
  // almost every set, but a B2B slot's tuple carries an array of names
  // (e.g. ['Erika', 'SF Cowboy']), same as the untimed shape. Doing this
  // here, rather than in mergeSimultaneous below, keeps a B2B pair's names
  // flat (['Erika', 'SF Cowboy']) instead of nested (e.g. [['Erika', 'SF
  // Cowboy']]), which is what every consumer of `artists` expects.
  for (const [stageId, start, end, artist, meta] of entries) {
    if (!byStage[stageId]) {
      throw new Error(`${slug}: unknown stage '${stageId}' on ${day.id}`);
    }
    const artists = Array.isArray(artist) ? artist : [artist];
    byStage[stageId].push({ stageId, start, end, artists, ...meta });
  }
  for (const stage of stages) {
    const raw = byStage[stage.id];
    for (const cur of raw) {
      cur.startMin = toMin(cur.start);
      cur.endMin = toMin(cur.end);
    }
    // Sort by start then end so identical time ranges land next to each
    // other; the sort is stable, so co-billed acts keep their listed order.
    raw.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
    const list = mergeSimultaneous(raw);
    assignLanes(list);
    // Flag sets that start exactly when the previous one on the same stage
    // ends. Stages like SOMA run back-to-back all day, and since every block
    // in a column shares one colour they otherwise read as a single slab —
    // the grid draws a divider on these. Tracked per lane so a partial
    // overlap doesn't count as following the block beside it.
    const lastEndByLane = {};
    for (const cur of list) {
      cur.followsPrevious = lastEndByLane[cur.lane] === cur.startMin;
      lastEndByLane[cur.lane] = cur.endMin;
    }
    for (let i = 0; i < list.length; i++) {
      const cur = list[i];
      // Namespaced by festival so an id is meaningful on its own — every
      // festival would otherwise generate 'fri-landsend-0'. Index is per
      // stage, so adding a stage never renumbers another's ids.
      const id = `${slug}:${day.id}-${stage.id}-${i}`;
      all.push({
        id,
        festivalSlug: slug,
        dayId: day.id,
        stageId: stage.id,
        artists: cur.artists,
        // Single-string form for places that need one label: popups,
        // long-press, SEO markup.
        artist: cur.artists.join(' b2b '),
        start: cur.start,
        startMin: cur.startMin,
        endMin: cur.endMin,
        end: cur.end,
        lane: cur.lane,
        laneCount: cur.laneCount,
        followsPrevious: cur.followsPrevious,
        timed: true,
        ...(cur.asl ? { asl: true } : null),
      });
    }
  }
  return all;
}

// No set times yet. Acts placed on a stage (see entryKind) keep the flyer's
// own order down that stage's column — that ordering is the only signal a
// per-stage flyer gives about how the day unfolds, so re-alphabetizing it
// would throw that away. Acts not yet placed on any stage have no such
// signal, so they fall back to one alphabetical pool, stageless.
function buildUntimedDay(slug, day, stages, entries) {
  const all = [];
  const byStage = {};
  for (const stage of stages) byStage[stage.id] = [];
  const unstaged = [];
  for (const entry of entries) {
    if (typeof entry === 'string') {
      unstaged.push(entry);
      continue;
    }
    const [stageId, artistOrArtists] = entry;
    if (!byStage[stageId]) {
      throw new Error(`${slug}: unknown stage '${stageId}' on ${day.id}`);
    }
    byStage[stageId].push(Array.isArray(artistOrArtists) ? artistOrArtists : [artistOrArtists]);
  }
  for (const stage of stages) {
    byStage[stage.id].forEach((artists, i) => {
      all.push({
        id: `${slug}:${day.id}-${stage.id}-${i}`,
        festivalSlug: slug,
        dayId: day.id,
        stageId: stage.id,
        artists,
        artist: artists.join(' b2b '),
        timed: false,
        order: i,
      });
    });
  }
  [...unstaged].sort(byName).forEach((artist, i) => {
    all.push({
      id: `${slug}:${day.id}-lineup-${i}`,
      festivalSlug: slug,
      dayId: day.id,
      stageId: null,
      artists: [artist],
      artist,
      timed: false,
      order: i,
    });
  });
  return all;
}

/*
 * An allDay event: each day is the thing being voted on, not a set inside it —
 * "which of these days can you make?" rather than "which acts do you want to
 * see?". The client draws it as a calendar (CalendarGrid.jsx) instead of the
 * schedule grid.
 *
 * Its definition lists days and no sets. Each day becomes one untimed,
 * stageless set whose id is derived from the day's own id, so adding or
 * removing a day never moves votes onto a different date. A day may carry an
 * optional `label` ("Opening night"), shown in its calendar cell; without one
 * the set is named after its date.
 *
 * The days needn't be consecutive (a run of weekends, a few dates across
 * months) and there's no limit on how far apart they are; the calendar skips
 * weeks with none of them in (see CalendarGrid.jsx).
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_ABBR = Object.keys(MONTHS);

// 'Dec 1' in a given year → a UTC-midnight Date. Used for calendar maths
// only (weekday, day counts), where the festival's own offset is irrelevant.
export function calendarDate(year, dateStr) {
  const [mon, num] = dateStr.split(' ');
  if (!MONTHS[mon] || !Number.isInteger(Number(num))) {
    throw new Error(`bad date '${dateStr}' (expected e.g. 'Dec 1')`);
  }
  return new Date(Date.UTC(year, MONTHS[mon] - 1, Number(num)));
}

/*
 * The `days` list for an allDay event, every date from `start` to `end`
 * inclusive: calendarDays(2026, 'Dec 1', 'Dec 21', { 'Dec 5': 'Kickoff' }).
 * An `end` earlier in the calendar than `start` is in the following year.
 * Ids are 'dec-01' style so they stay unique across a month boundary and
 * sort in date order. Hand-written day lists work too, for a run with gaps.
 */
export function calendarDays(year, start, end, labels = {}) {
  const first = calendarDate(year, start);
  let last = calendarDate(year, end);
  // An end that comes before the start in the calendar is in the next year:
  // calendarDays(2026, 'Dec 28', 'Jan 3') runs across New Year.
  if (last < first) last = calendarDate(year + 1, end);
  const days = [];
  for (let t = first.getTime(); t <= last.getTime(); t += DAY_MS) {
    const d = new Date(t);
    const mon = MONTH_ABBR[d.getUTCMonth()];
    const date = `${mon} ${d.getUTCDate()}`;
    // Days past New Year carry their own year (see dayYear), and it goes in
    // their id too so a run longer than a year can't repeat one.
    const later = d.getUTCFullYear() !== year;
    days.push({
      id: `${mon.toLowerCase()}-${String(d.getUTCDate()).padStart(2, '0')}${later ? `-${d.getUTCFullYear()}` : ''}`,
      name: WEEKDAYS[d.getUTCDay()],
      date,
      ...(later ? { year: d.getUTCFullYear() } : null),
      ...(labels[date] ? { label: labels[date] } : null),
    });
  }
  return days;
}

function validateAllDay(def) {
  const { slug, days, year } = def;
  if (!days.length) throw new Error(`${slug}: allDay event has no days`);
  if (Object.values(def.sets ?? {}).some((list) => list?.length)) {
    throw new Error(`${slug}: allDay event lists sets — its days are what get voted on`);
  }
  let prev = null;
  for (const day of days) {
    const t = calendarDate(day.year ?? year, day.date).getTime();
    // A date carries no year unless the day names one, so a day past New
    // Year without its own `year` reads as going backwards — caught here
    // rather than silently mis-sorted.
    if (prev !== null && t <= prev) {
      throw new Error(
        `${slug}: allDay days must be in date order, one per date (${day.date}) — `
        + 'a day after New Year needs its own `year`, which calendarDays adds',
      );
    }
    prev = t;
  }
}

function buildAllDaySchedule(def) {
  return def.days.map((day) => {
    const d = calendarDate(day.year ?? def.year, day.date);
    const name = day.label ?? `${WEEKDAYS[d.getUTCDay()].slice(0, 3)}, ${day.date}`;
    return {
      id: `${def.slug}:${day.id}-day`,
      festivalSlug: def.slug,
      dayId: day.id,
      stageId: null,
      artists: [name],
      artist: name,
      timed: false,
      allDay: true,
      order: 0,
    };
  });
}

function buildSchedule(def) {
  const { slug, stages, days, sets = {} } = def;
  if (def.allDay) {
    validateAllDay(def);
    return buildAllDaySchedule(def);
  }
  const all = [];
  for (const day of days) {
    const entries = sets[day.id] ?? [];
    const mode = dayModeOf(entries);
    if (mode === 'timed') all.push(...buildTimedDay(slug, day, stages, entries));
    else all.push(...buildUntimedDay(slug, day, stages, entries));
  }
  return all;
}

function build(def) {
  const schedule = buildSchedule(def);
  // A userSets event (see shared/festivals/lucky-13.js) starts with nothing:
  // its guests add the sets at runtime, merged in by withUserSets below.
  if (!schedule.length && !def.userSets) throw new Error(`${def.slug}: festival has no sets`);

  // Stages that actually have sets on a given day, in canonical order, each
  // carrying the grid column it occupies (column 1 is the time axis, or an
  // empty gutter of the same width on an untimed day). Built once per day so
  // React can compare stage objects by identity.
  const stagesByDay = Object.fromEntries(
    def.days.map((day) => {
      const active = new Set(
        schedule.filter((s) => s.dayId === day.id && s.stageId).map((s) => s.stageId),
      );
      const list = def.stages
        .filter((stage) => active.has(stage.id))
        .map((stage, i) => ({ ...stage, name: stageName(stage, day.id), col: i + 2 }));
      return [day.id, list];
    }),
  );

  // Whether each day is positioned by time or not (see dayModeOf) — the grid
  // uses this to pick a layout. A day with no stages announced either (see
  // stagesByDay above) renders as one flowing alphabetical list instead of
  // columns; see ScheduleGrid.jsx.
  const modeByDay = Object.fromEntries(
    def.days.map((day) => {
      if (def.allDay) return [day.id, 'allDay'];
      return [day.id, def.userSets ? 'untimed' : dayModeOf(def.sets[day.id] ?? [])];
    }),
  );

  // Grid bounds come from the timed sets only — an untimed day contributes no
  // start/end minutes, so it can't skew the grid built for the timed ones.
  const timedSchedule = schedule.filter((s) => s.timed);
  const allMins = timedSchedule.flatMap((s) => [s.startMin, s.endMin]);
  const gridStartMin = allMins.length ? Math.floor(Math.min(...allMins) / 60) * 60 : 0;
  const gridEndMin = allMins.length ? Math.ceil(Math.max(...allMins) / 60) * 60 : 0;
  const festivalBounds = Object.freeze({
    startMin: gridStartMin, endMin: gridEndMin, totalSlots: (gridEndMin - gridStartMin) / SLOT_MINS,
  });

  // The time range each day's grid draws. Normally every day shares the
  // festival-wide range above, so the same clock time sits at the same height
  // on every day. A `gridPerDay` festival (Big Ears: a 10 AM raga day on
  // Saturday, 6 PM starts on Thursday) instead trims each day to its own
  // first and last set, whole hours either side, so a late-starting day
  // doesn't open on hours of empty grid. Frozen per day so React can compare
  // it by identity.
  const boundsByDay = Object.fromEntries(def.days.map((day) => {
    if (!def.gridPerDay) return [day.id, festivalBounds];
    const mins = timedSchedule.filter((s) => s.dayId === day.id).flatMap((s) => [s.startMin, s.endMin]);
    if (!mins.length) return [day.id, festivalBounds];
    const startMin = Math.floor(Math.min(...mins) / 60) * 60;
    const endMin = Math.ceil(Math.max(...mins) / 60) * 60;
    return [day.id, Object.freeze({ startMin, endMin, totalSlots: (endMin - startMin) / SLOT_MINS })];
  }));

  return Object.freeze({
    ...def,
    SCHEDULE: schedule,
    SCHEDULE_BY_ID: Object.fromEntries(schedule.map((s) => [s.id, s])),
    STAGES: def.stages,
    DAYS: def.days,
    stagesForDay: (dayId) => stagesByDay[dayId] ?? [],
    // 'timed' | 'untimed' | 'allDay' — whether a day is positioned by time,
    // or is itself the thing voted on (an allDay event's calendar).
    dayMode: (dayId) => modeByDay[dayId] ?? 'timed',
    // { startMin, endMin, totalSlots } for a day's timed grid — see boundsByDay.
    gridBoundsForDay: (dayId) => boundsByDay[dayId] ?? festivalBounds,
    SLOT_MINS,
    SLOTS_PER_HOUR,
    GRID_START_MIN: gridStartMin,
    GRID_END_MIN: gridEndMin,
    TOTAL_SLOTS: (gridEndMin - gridStartMin) / SLOT_MINS,
  });
}

/*
 * Guest-entered sets for a userSets event. Each row is one stored set
 * (server/db.js user_sets): { id, artist, submittedBy }.
 *
 * The id comes from the database row, not the set's position like a
 * hardcoded untimed set's does — those are renumbered by an alphabetical
 * sort, so a new entry landing earlier in the alphabet would shift every
 * later id and move votes onto the wrong set.
 */
export const userSetId = (slug, dayId, rowId) => `${slug}:${dayId}-user-${rowId}`;

export function userSetRowId(festival, setId) {
  const prefix = `${festival.slug}:${festival.days[0].id}-user-`;
  if (typeof setId !== 'string' || !setId.startsWith(prefix)) return null;
  const n = Number(setId.slice(prefix.length));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/*
 * The festival with its guest-entered sets merged in, as untimed stageless
 * sets on the first (only) day — the grid flows those alphabetically. Not
 * memoised: callers hold the result for as long as the rows are unchanged,
 * since the rows themselves change at runtime.
 */
export function withUserSets(festival, rows = []) {
  if (!festival.userSets) return festival;
  const dayId = festival.days[0].id;
  const added = rows
    .map((r) => ({
      id: userSetId(festival.slug, dayId, r.id),
      festivalSlug: festival.slug,
      dayId,
      stageId: null,
      artists: [r.artist],
      artist: r.artist,
      submittedBy: r.submittedBy ?? null,
      timed: false,
    }))
    .sort((a, b) => byName(a.artist, b.artist))
    .map((s, i) => ({ ...s, order: i }));
  const schedule = [...festival.SCHEDULE, ...added];
  return Object.freeze({
    ...festival,
    SCHEDULE: schedule,
    SCHEDULE_BY_ID: Object.fromEntries(schedule.map((s) => [s.id, s])),
  });
}

/*
 * Guest-made all-day events. The `customDays` festival definition
 * (shared/festivals/all-day.js) is only a shell: each group picks its own
 * dates in the setup page (EventSetupView.jsx), the server stores them on
 * the group, and withGroupDays turns the shell into that group's event.
 *
 * Dates travel as ISO 'YYYY-MM-DD' strings. They become days whose id is
 * the date itself, so a set id ('all-day:2026-12-03-day') says exactly which
 * date it is, and each day carries its own `year` so a run across New Year
 * works.
 */
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isoToUtc(iso) {
  const m = ISO_DATE_RE.exec(iso ?? '');
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  // Rejects 2026-02-30 and friends, which Date.UTC would roll over.
  return d.toISOString().slice(0, 10) === iso ? d : null;
}

export function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

// How far ahead an event can be planned: the setup page offers this year's
// remaining months and the next twelve.
export const MAX_PLAN_AHEAD_DAYS = 400;

/*
 * Checks a guest's chosen dates. Shared by the setup page (to grey out what
 * can't be picked) and the server (which has the final say). Returns
 * { dates } sorted and de-duplicated, or { error }.
 *
 * "Not in the past" is judged a day leniently, since the server's today and
 * a guest's today can differ across timezones.
 */
export function validateEventDates(dates, now = new Date()) {
  if (!Array.isArray(dates) || !dates.length) return { error: 'no_dates' };
  const unique = [...new Set(dates)];
  const parsed = unique.map(isoToUtc);
  if (parsed.some((d) => !d)) return { error: 'bad_date' };
  parsed.sort((a, b) => a - b);
  const earliest = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - DAY_MS;
  if (parsed[0].getTime() < earliest) return { error: 'date_in_past' };
  if (parsed[parsed.length - 1].getTime() > earliest + (MAX_PLAN_AHEAD_DAYS + 1) * DAY_MS) {
    return { error: 'date_too_far' };
  }
  return { dates: parsed.map(isoDate) };
}

// ISO dates → an allDay event's `days` (see buildAllDaySchedule).
export function groupEventDays(dates) {
  return dates.map((iso) => {
    const d = isoToUtc(iso);
    return {
      id: iso,
      name: WEEKDAYS[d.getUTCDay()],
      date: `${MONTH_ABBR[d.getUTCMonth()]} ${d.getUTCDate()}`,
      year: d.getUTCFullYear(),
    };
  });
}

/*
 * A customDays festival made into one group's event, given the dates stored
 * on that group. Anything else (an ordinary festival, or no dates yet) comes
 * back unchanged. Not memoised: callers hold the result while the dates are
 * unchanged.
 */
export function withGroupDays(festival, dates) {
  if (!festival?.customDays || !dates?.length) return festival;
  const days = groupEventDays(dates);
  return build({ ...festival, days, year: days[0].year });
}

const cache = new Map();

export function buildFestival(def) {
  if (!cache.has(def.slug)) cache.set(def.slug, build(def));
  return cache.get(def.slug);
}
