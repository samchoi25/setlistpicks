import React, { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useFestivalSuggestions } from '../components/FestivalSearchModal.jsx';
import { api } from '../api.js';
import { getActiveGroup, getGroupHistory, getIdentity } from '../storage.js';
import { hasFestivalEnded, festivalStartsAt } from '../../../shared/festival.js';
import { suggestAnnounced } from '../../../shared/festival-search.js';
import { listAnnouncedFestivals } from '../../../shared/festivals/announced.js';
import { getSetById, listPublicFestivals } from '../../../shared/festivals/index.js';
import { groupUrlPath, festivalPath } from '../../../shared/routes.js';
import { DEFAULT_THEME_COLOR } from '../../../shared/theme.js';
import '../landing.css';

const HOME_TITLE = 'Setlist Picks | Plan your festival sets with your crew';
const DAY_MS = 24 * 60 * 60 * 1000;

/*
 * The landing page at `/`: the visitor's next festival (when this browser has
 * a crew at one that hasn't happened yet), then what Setlist Picks is, then
 * every public festival with a search box over them. Filtering is
 * shared/festival-search.js, the same forgiving matcher as the festival
 * lookup (initials, venue, city…).
 *
 * Rendered outside FestivalProvider, so it clears whatever festival palette
 * was last applied — arriving here from a themed festival via back/forward
 * should not leave its colours behind. The next FestivalProvider to mount
 * rewrites the element again.
 */
function useSiteTheme() {
  useLayoutEffect(() => {
    const el = document.getElementById('festival-theme');
    if (el) el.textContent = '';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = DEFAULT_THEME_COLOR;
    // Festival pages get their title baked in by the server and never set it
    // client-side, so hand back whatever was there when leaving.
    const prevTitle = document.title;
    document.title = HOME_TITLE;
    return () => { if (prevTitle !== HOME_TITLE) document.title = prevTitle; };
  }, []);
}

// Back to the crew this browser already has at a festival, else its page.
function targetFor(slug) {
  const stored = getActiveGroup(slug);
  return stored ? groupUrlPath(slug, stored) : festivalPath(slug);
}

// The festival's own primary colour, for the bookmark stripe down each card.
function accentOf(festival) {
  return festival.theme?.tokens?.['--btn-primary'] ?? festival.theme?.tokens?.['--ink'] ?? 'var(--crew-accent)';
}

function actCount(festival) {
  return festival.SCHEDULE?.length ?? 0;
}

function seasonOf(festival) {
  const m = festivalStartsAt(festival).getMonth();
  if (m >= 2 && m <= 4) return 'Spring';
  if (m >= 5 && m <= 7) return 'Summer';
  if (m >= 8 && m <= 10) return 'Fall';
  return 'Winter';
}

function initials(name) {
  return name.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
}

const MEMBER_COLORS = ['#E8452E', '#2B5B84', '#1F6E50', '#7A4FA3', '#D2652F', '#14788C'];

// ── Icons (inline: the app ships no icon library) ─────────────────────────
const Icon = {
  calendar: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  ),
  pin: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" />
    </svg>
  ),
  arrow: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  ),
  down: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 5v14M6 13l6 6 6-6" />
    </svg>
  ),
  search: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
    </svg>
  ),
  check: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  ),
  sparkle: (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2l1.9 6.1L20 10l-6.1 1.9L12 18l-1.9-6.1L4 10l6.1-1.9z" />
    </svg>
  ),
};

// ── Your next festival ───────────────────────────────────────────────────

// The soonest public festival that hasn't ended and that this browser has a
// crew at (getActiveGroup is set whenever a crew page loads).
function findNextFestival(now = new Date()) {
  const mine = listPublicFestivals()
    .filter((f) => !hasFestivalEnded(f, now) && getActiveGroup(f.slug))
    .sort((a, b) => festivalStartsAt(a) - festivalStartsAt(b));
  if (mine.length === 0) return null;
  const [festival, ...later] = mine;
  const groupId = getActiveGroup(festival.slug);
  const crewName = getGroupHistory(festival.slug).find((h) => h.groupId === groupId)?.name;
  return { festival, groupId, crewName, later };
}

// The crew's votes, summarised for the card. Fails quietly (offline, a crew
// that's since been deleted): the card still shows the festival and the link.
function useCrewSummary(groupId) {
  const [summary, setSummary] = useState(null);
  useEffect(() => {
    if (!groupId) return undefined;
    let live = true;
    const me = getIdentity(groupId)?.key;
    api.allVotes(groupId).then((data) => {
      if (!live) return;
      const members = data.members ?? [];
      let mine = 0;
      let must = 0;
      let matches = 0;
      const ranked = [];
      for (const [setId, voters] of Object.entries(data.perArtist ?? {})) {
        const set = getSetById(setId);
        const yes = voters.filter((v) => v.score > 0);
        if (!set || yes.length === 0) continue;
        const myVote = yes.find((v) => v.key === me)?.score ?? 0;
        const others = yes.filter((v) => v.key !== me);
        if (myVote > 0) mine += 1;
        if (myVote === 3) must += 1;
        if (myVote > 0 && others.length > 0) matches += 1;
        ranked.push({ set, myVote, others, weight: yes.reduce((n, v) => n + v.score, 0) });
      }
      ranked.sort((a, b) => b.weight - a.weight || a.set.artist.localeCompare(b.set.artist));
      setSummary({ members, me, mine, must, matches, top: ranked.slice(0, 6) });
    }).catch(() => {});
    return () => { live = false; };
  }, [groupId]);
  return summary;
}

function daysUntil(festival, now = new Date()) {
  return Math.ceil((festivalStartsAt(festival) - now) / DAY_MS);
}

function countdownLabel(festival) {
  const d = daysUntil(festival);
  if (d <= 0) return 'Happening now';
  if (d === 1) return 'Tomorrow';
  return `In ${d} days`;
}

function PickTile({ set, myVote, others, dayName }) {
  const cls = myVote === 3 ? ' is-must' : myVote > 0 ? ' is-want' : others.length > 0 ? ' is-crew' : '';
  return (
    <div className={`lp-tile${cls}`}>
      <div className="lp-tile-top">
        <span className="lp-tile-name">{set.artists.join(' b2b ')}</span>
        {myVote === 3 ? <span className="lp-tile-stamp">🔥</span>
          : myVote > 0 ? <span className="lp-tile-stamp">{Icon.check}</span>
          : dayName && <span className="lp-tile-day">{dayName}</span>}
      </div>
      {others.length > 0 && (
        <div className="lp-tile-crew">
          {others.slice(0, 3).map((v) => (
            <span key={v.key} className="lp-tile-tag">{v.score === 3 ? '🔥' : '✓'} {v.displayName.split(' ')[0]}</span>
          ))}
          {others.length > 3 && <span className="lp-tile-tag">+{others.length - 3}</span>}
          {myVote > 0 && <span className="lp-tile-match">· Match</span>}
        </div>
      )}
    </div>
  );
}

function NextFestival({ next }) {
  const { festival, groupId, crewName, later } = next;
  const summary = useCrewSummary(groupId);
  const dayName = (set) => festival.days.find((d) => d.id === set.dayId)?.name.slice(0, 3);
  const href = groupUrlPath(festival.slug, groupId);

  return (
    <section className="lp-wrap lp-next" aria-labelledby="lp-next-heading">
      <div className="lp-next-card" style={{ '--accent': accentOf(festival) }}>
        <div className="lp-next-main">
          <div className="lp-eyebrow">
            <span className="lp-eyebrow-dot" />
            Your next festival
            <span className="lp-eyebrow-sep">·</span>
            <span className="lp-mono">{countdownLabel(festival)}</span>
          </div>
          <h2 id="lp-next-heading" className="lp-next-title">{festival.shortName}</h2>
          <div className="lp-meta">
            <span>{Icon.calendar}{festival.dateRange}</span>
            {festival.venue && <span>{Icon.pin}{festival.venue}</span>}
          </div>

          <div className="lp-crew-row">
            {crewName && <span className="lp-crew-pill">{crewName}</span>}
            {summary?.members.length > 0 && (
              <span className="lp-avatars" aria-label={`${summary.members.length} in your crew`}>
                {summary.members.slice(0, 6).map((m, i) => (
                  <span key={m.key} className={`lp-avatar${m.key === summary.me ? ' is-you' : ''}`}
                    style={{ background: MEMBER_COLORS[i % MEMBER_COLORS.length] }} title={m.displayName}>
                    {initials(m.displayName)}
                  </span>
                ))}
                {summary.members.length > 6 && <span className="lp-avatar is-more">+{summary.members.length - 6}</span>}
              </span>
            )}
          </div>

          {summary && (
            <div className="lp-stats lp-mono">
              <span><strong>{summary.mine}</strong> {summary.mine === 1 ? 'pick' : 'picks'}</span>
              <span className="lp-dim">·</span>
              <span><strong>{summary.must}</strong> must-see</span>
              <span className="lp-dim">·</span>
              <span className="lp-match-count"><strong>{summary.matches}</strong> crew {summary.matches === 1 ? 'match' : 'matches'}</span>
            </div>
          )}

          <div className="lp-actions">
            <a className="lp-btn" href={href}>Open your crew&rsquo;s schedule {Icon.arrow}</a>
          </div>

          {later.length > 0 && (
            <p className="lp-later">
              Also coming up:{' '}
              {later.slice(0, 3).map((f, i) => (
                <React.Fragment key={f.slug}>
                  {i > 0 && ', '}
                  <a href={targetFor(f.slug)}>{f.shortName}</a>
                </React.Fragment>
              ))}
            </p>
          )}
        </div>

        <div className="lp-next-board">
          <div className="lp-board-head">
            <span>Your crew&rsquo;s top picks</span>
          </div>
          {summary?.top.length > 0 ? (
            <div className="lp-tiles">
              {summary.top.map(({ set, myVote, others }) => (
                <PickTile key={set.id} set={set} myVote={myVote} others={others} dayName={dayName(set)} />
              ))}
            </div>
          ) : (
            <div className="lp-board-empty">
              <p>{summary ? 'Nobody has picked anything yet.' : 'Loading your crew…'}</p>
              {summary && <a href={href}>Start picking {Icon.arrow}</a>}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

// ── Hero demo board: tap-to-cycle on a real lineup, nothing saved ─────────

const DEMO_CREW = [
  { key: 'demo-a', displayName: 'Maya' },
  { key: 'demo-b', displayName: 'Jules' },
];

function demoActs(festival) {
  // Headliners first (as billed), then the rest of the schedule, 9 in all.
  const byName = new Map();
  for (const s of festival.SCHEDULE ?? []) if (!byName.has(s.artist)) byName.set(s.artist, s);
  const picked = [];
  for (const name of festival.headliners ?? []) {
    const s = byName.get(name);
    if (s && picked.length < 9) picked.push(s);
  }
  for (const s of byName.values()) {
    if (picked.length >= 9) break;
    if (!picked.includes(s) && s.artists.join(' ').length <= 26) picked.push(s);
  }
  return picked;
}

// A fixed sprinkle of crew picks so the board shows what matches look like.
const DEMO_SEED = [[1, 0], [3, 1], [], [1, 1], [], [3, 0], [], [1, 0], []];
const DEMO_START = { 0: 1, 1: 3, 3: 1 };

function DemoBoard({ festival }) {
  const acts = useMemo(() => demoActs(festival), [festival]);
  const [picks, setPicks] = useState(DEMO_START);
  const touched = picks !== DEMO_START;
  const cycle = (i) => setPicks((p) => ({ ...p, [i]: p[i] === 1 ? 3 : p[i] === 3 ? 0 : 1 }));
  const dayName = (set) => festival.days.find((d) => d.id === set.dayId)?.name.slice(0, 3);

  const crewFor = (i) => (DEMO_SEED[i] ?? []).length
    ? [{ ...DEMO_CREW[DEMO_SEED[i][1]], score: DEMO_SEED[i][0] }]
    : [];
  const mine = acts.filter((_, i) => picks[i] > 0).length;
  const must = acts.filter((_, i) => picks[i] === 3).length;
  const matches = acts.filter((_, i) => picks[i] > 0 && crewFor(i).length > 0).length;

  return (
    <div className="lp-board">
      <div className="lp-board-top">
        <div className="lp-board-fest">
          <span className="lp-board-dot" style={{ background: accentOf(festival) }} />
          <span className="lp-board-name">{festival.shortName}</span>
          <span className="lp-crew-pill is-small">Demo crew</span>
        </div>
        <div className="lp-board-people">
          {DEMO_CREW.map((m, i) => (
            <span key={m.key} className="lp-person">
              <span className="lp-avatar is-small" style={{ background: MEMBER_COLORS[i + 1] }}>{m.displayName[0]}</span>
              {m.displayName}
            </span>
          ))}
          <span className="lp-person is-you">
            <span className="lp-avatar is-small" style={{ background: MEMBER_COLORS[0] }}>Y</span>You
          </span>
        </div>
      </div>

      <div className="lp-board-legend">
        <span>Try tapping:</span>
        <span className="lp-key">Skip</span>
        <span className="lp-key is-want">✓ Want</span>
        <span className="lp-key is-must">🔥 Must See</span>
        {touched && <button type="button" className="lp-reset" onClick={() => setPicks(DEMO_START)}>Reset</button>}
      </div>

      <div className="lp-tiles is-demo">
        {acts.map((set, i) => (
          <button key={set.id} type="button" className="lp-tile-btn" onClick={() => cycle(i)}>
            <PickTile set={set} myVote={picks[i] ?? 0} others={crewFor(i)} dayName={dayName(set)} />
          </button>
        ))}
      </div>

      <div className="lp-board-foot">
        <span className="lp-summary-pill">
          <span className="lp-summary-dot" />
          You: <strong className="lp-mono">{mine}</strong>
          <span className="lp-summary-must">🔥 <span className="lp-mono">{must}</span></span>
          <span className="lp-summary-match">{matches} Crew {matches === 1 ? 'Match' : 'Matches'}</span>
        </span>
        <a className="lp-link-arrow" href={targetFor(festival.slug)}>
          Open {actCount(festival)}-act schedule {Icon.arrow}
        </a>
      </div>
    </div>
  );
}

// ── Directory ────────────────────────────────────────────────────────────

function FestivalCard({ festival, ended }) {
  const groupId = getActiveGroup(festival.slug);
  const crewName = groupId && getGroupHistory(festival.slug).find((h) => h.groupId === groupId)?.name;
  return (
    <li>
      <a className={`lp-card${ended ? ' is-ended' : ''}`} href={targetFor(festival.slug)} style={{ '--accent': accentOf(festival) }}>
        <div className="lp-card-main">
          <div className="lp-card-title-row">
            <span className="lp-card-name">{festival.shortName}</span>
            {groupId && (
              <span className="lp-crew-badge"><span className="lp-crew-badge-dot" />{crewName || 'Your crew'}</span>
            )}
          </div>
          <div className="lp-meta">
            <span>{Icon.calendar}{festival.dateRange}</span>
            {festival.venue && <span>{Icon.pin}{festival.venue}</span>}
          </div>
          {festival.headliners?.length > 0 && (
            <p className="lp-card-acts">{festival.headliners.join(' · ')}</p>
          )}
        </div>
        <div className="lp-card-side">
          <div className="lp-card-pills">
            {actCount(festival) > 0 && <span className="lp-count lp-mono">{actCount(festival)} acts</span>}
            <span className="lp-days">{festival.days.length} {festival.days.length === 1 ? 'day' : 'days'}</span>
          </div>
          <span className="lp-card-cta">{ended ? 'See picks' : 'Open schedule'} {Icon.arrow}</span>
        </div>
      </a>
    </li>
  );
}

// A festival that's coming but has no page yet — shown, not linked.
function AnnouncedCard({ festival }) {
  return (
    <li>
      <div className="lp-card is-announced">
        <div className="lp-card-main">
          <div className="lp-card-title-row">
            <span className="lp-card-name">{festival.shortName}</span>
            <span className="lp-soon">Lineup soon</span>
          </div>
          <div className="lp-meta">
            <span>{Icon.calendar}{festival.dateRange}</span>
            {festival.venue && <span>{Icon.pin}{festival.venue}</span>}
          </div>
          {festival.headliners?.length > 0 && (
            <p className="lp-card-acts">{festival.headliners.join(' · ')}</p>
          )}
        </div>
      </div>
    </li>
  );
}

const STEPS = [
  { stamp: 'Pick', cls: 'is-want', copy: 'a festival below and mark the acts you want or must see.' },
  { stamp: 'Share', cls: 'is-must', copy: 'your crew’s link. Friends join with one tap, no account.' },
  { stamp: 'Plan', cls: 'is-crew', copy: 'the day from one grid that shows who wants to see what.' },
  { stamp: 'Check in', cls: 'is-green', copy: 'when you make it to a set, and add a photo of your view of the stage.' },
];

export default function LandingView() {
  useSiteTheme();
  const { query, setQuery, results } = useFestivalSuggestions('', { limit: Infinity });
  const [filter, setFilter] = useState('All');

  // Read once per visit: what this browser's crews are doesn't change while
  // the landing page is open.
  const next = useMemo(() => findNextFestival(), []);
  const allUpcoming = useMemo(() => listPublicFestivals().filter((f) => !hasFestivalEnded(f)), []);

  const { upcoming, past } = useMemo(() => {
    const now = new Date();
    const groups = { upcoming: [], past: [] };
    for (const f of results) (hasFestivalEnded(f, now) ? groups.past : groups.upcoming).push(f);
    return groups;
  }, [results]);

  const filters = useMemo(() => {
    const counts = { All: upcoming.length, 'Your crews': 0, Spring: 0, Summer: 0, Fall: 0, Winter: 0 };
    for (const f of upcoming) {
      counts[seasonOf(f)] += 1;
      if (getActiveGroup(f.slug)) counts['Your crews'] += 1;
    }
    return Object.entries(counts).filter(([k, n]) => k === 'All' || n > 0);
  }, [upcoming]);

  const shown = useMemo(() => upcoming.filter((f) => {
    if (filter === 'All') return true;
    if (filter === 'Your crews') return !!getActiveGroup(f.slug);
    return seasonOf(f) === filter;
  }), [upcoming, filter]);

  // Read once per visit; it only changes when an entry's last day passes.
  const announcedAll = useMemo(() => listAnnouncedFestivals(), []);
  const announced = useMemo(() => suggestAnnounced(query, { festivals: announcedAll }), [query, announcedAll]);

  // The demo board plays the visitor's own next festival if they have one,
  // else the soonest one on the calendar.
  const demoFestival = next?.festival
    ?? [...allUpcoming].sort((a, b) => festivalStartsAt(a) - festivalStartsAt(b))[0];
  const totalActs = allUpcoming.reduce((n, f) => n + actCount(f), 0);
  const filtering = filter !== 'All';

  return (
    <div className="lp">
      <header className="lp-topbar lp-wrap">
        <a className="lp-brand" href="/"><span className="lp-brand-note">♪</span>Setlist Picks</a>
        <a className="lp-topbar-link" href="#festivals">Festivals</a>
      </header>

      {next && <NextFestival next={next} />}

      <section className="lp-wrap lp-hero">
        <div className="lp-hero-copy">
          <span className="lp-chip">{Icon.sparkle} Festival season · setlistpicks.com</span>
          <h1 className="lp-title">Setlist Picks</h1>
          <p className="lp-lede">
            Plan a music festival with your friends. Pick the sets you want to see,
            share one link with your crew, and see everyone&rsquo;s picks together
            on the festival schedule.
          </p>
          <div className="lp-actions">
            <a className="lp-btn" href="#festivals">Browse festivals {Icon.down}</a>
            <a className="lp-btn is-ghost" href="/all-day">Plan an all-day event {Icon.arrow}</a>
          </div>
          <div className="lp-hero-stats lp-mono">
            <span><strong>{allUpcoming.length}</strong> festivals</span>
            <span className="lp-dim">·</span>
            {totalActs > 0 && <><span><strong>{totalActs.toLocaleString()}+</strong> acts</span><span className="lp-dim">·</span></>}
            <span className="lp-green">No account needed</span>
          </div>
        </div>
        {demoFestival && <div className="lp-hero-board"><DemoBoard festival={demoFestival} /></div>}
      </section>

      <section className="lp-wrap lp-steps" aria-label="How it works">
        {STEPS.map((s, i) => (
          <div key={s.stamp} className="lp-step">
            <div className="lp-step-top">
              <span className={`lp-stamp ${s.cls}`}>{s.stamp}</span>
              <span className="lp-mono lp-dim">0{i + 1}</span>
            </div>
            <p>{s.copy}</p>
          </div>
        ))}
      </section>

      <section id="festivals" className="lp-wrap lp-directory" aria-labelledby="landing-festivals-heading">
        <div className="lp-dir-head">
          <div>
            <h2 id="landing-festivals-heading" className="lp-dir-title">
              Upcoming festivals <span className="lp-dir-sub">{upcoming.length} on the calendar</span>
            </h2>
            <p className="lp-dir-lede">Pick a festival to mark sets, spot crew matches, or start a crew link.</p>
          </div>
          <label className="lp-search">
            {Icon.search}
            <input
              type="text"
              placeholder="Search festival, city or venue"
              aria-label="Search festivals"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        </div>

        {upcoming.length > 0 && (
          <div className="lp-filters" role="group" aria-label="Filter festivals">
            {filters.map(([key, n]) => (
              <button key={key} type="button" className={`lp-filter${filter === key ? ' is-active' : ''}`}
                aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {key} <span className="lp-mono">{n}</span>
              </button>
            ))}
          </div>
        )}

        {results.length === 0 && announced.length === 0 && (
          <p className="lp-empty">No festivals match &ldquo;{query.trim()}&rdquo;.</p>
        )}

        {shown.length > 0 && (
          <ul className="lp-grid">
            {shown.map((f) => <FestivalCard key={f.slug} festival={f} />)}
          </ul>
        )}

        {!filtering && announced.length > 0 && (
          <>
            <h3 className="lp-subhead">Coming soon</h3>
            <p className="lp-note">Not on Setlist Picks yet. Each one gets a page once its lineup is out.</p>
            <ul className="lp-grid">
              {announced.map((f) => <AnnouncedCard key={f.id} festival={f} />)}
            </ul>
          </>
        )}

        {/* Guest-made all-day events (shared/festivals/all-day.js) — not a
            festival, so they get their own way in rather than a list row. */}
        <a href="/all-day" className="lp-slip">
          <div>
            <span className="lp-slip-tag lp-mono">Planning something else?</span>
            <span className="lp-slip-title">Plan an all-day event</span>
            <span className="lp-slip-text">Pick a few possible days and let your crew vote on which one works.</span>
          </div>
          <span className="lp-btn">Start planning {Icon.arrow}</span>
        </a>

        {!filtering && past.length > 0 && (
          <>
            <h3 className="lp-subhead">Past</h3>
            <ul className="lp-grid">
              {past.map((f) => <FestivalCard key={f.slug} festival={f} ended />)}
            </ul>
          </>
        )}
      </section>

      <footer className="lp-wrap lp-footer">
        <span>Made with <span className="lp-heart">♥</span> in San Francisco <span className="lp-dim">·</span> <span className="lp-mono">setlistpicks.com</span></span>
        <span className="lp-footer-links">
          <a href="#festivals">All festivals</a>
          <a href="/all-day">Plan an all-day event</a>
        </span>
      </footer>
    </div>
  );
}
