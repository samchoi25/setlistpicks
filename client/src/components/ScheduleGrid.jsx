import React, { useRef, useEffect, useCallback } from 'react';
import { ShowBlock } from './ShowBlock.jsx';
import { LineupBlock } from './LineupBlock.jsx';
import CalendarGrid from './CalendarGrid.jsx';
import { watchWordFit } from '../fitWords.js';
import { useFestival } from '../festival-context.jsx';
import { stageHeaderColor } from '../../../shared/theme.js';

function timeAxisLabel(slotIndex, { startMin, totalSlots }, SLOT_MINS) {
  const totalMin = startMin + slotIndex * SLOT_MINS;
  const hour = Math.floor(totalMin / 60);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const suffix = hour % 24 >= 12 ? ' PM' : ' AM';
  // Label the two ends with the meridiem for orientation; the rest are bare
  // hour numbers so the narrow axis stays readable.
  if (slotIndex === 0 || slotIndex === totalSlots) {
    return <>{h12}<span className="time-pm">{suffix}</span></>;
  }
  return String(h12);
}

function ordinalSuffix(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

// Every act block, whichever grid it renders in, needs the same per-set vote
// data plus the handful of callbacks passed straight down from GroupView.
// Bundled into one helper so each grid body just spreads `voteProps(s)`.
// One shared empty list, so a block with no check-ins keeps a stable prop.
const NO_CHECKINS = [];

function makeVoteProps({ myVotes, perArtistRaw, checkIns, memberKey, memberDisplayName, groupId, onVoteChange, onLongPress, onNotMember, maxPicks }) {
  // A maxPicks event (see shared/festivals/lucky-13.js) caps how many sets a
  // guest can vote for; at the cap, an unvoted block refuses a new vote.
  const atPickLimit = maxPicks
    ? Object.values(myVotes).filter((v) => v > 0).length >= maxPicks
    : false;
  return (s) => ({
    myVote: myVotes[s.id] || 0,
    atPickLimit,
    groupVotes: perArtistRaw[s.id] || [],
    checkIns: checkIns?.[s.id] || NO_CHECKINS,
    memberKey, memberDisplayName, groupId, onVoteChange, onLongPress, onNotMember,
  });
}

/*
 * The stage-name header row, kept OUTSIDE .schedule-wrap on purpose.
 *
 * .schedule-wrap needs overflow-x:auto for wide days to scroll sideways, but
 * per the CSS overflow spec, any non-visible overflow on an ancestor makes
 * that ancestor the element's sticky positioning reference — not the
 * viewport. A header row placed inside it can never stick to the top of the
 * page; it can only "stick" to a box that never itself scrolls vertically,
 * which looks identical to not being sticky at all.
 *
 * So this row lives beside .schedule-wrap instead of inside it, which lets
 * `position: sticky` bind to the real viewport — DayGrid mirrors
 * .schedule-wrap's scrollLeft onto this row's transform on every scroll so
 * the labels still track their columns sideways.
 */
// A day with more stages than a phone fits scrolls sideways anyway, so its
// columns can afford a wider floor that leaves room for the stage names.
function crowdedClass(stages) {
  return stages.length > 5 ? ' is-crowded' : '';
}

function HeaderBar({ variant, stages, flowColumns, colGap, headerRowRef }) {
  return (
    <div className="day-header-bar">
      <div
        ref={headerRowRef}
        className={`day-header-bar-row day-header-bar-row--${variant}${crowdedClass(stages)}`}
        style={{ '--stage-count': stages.length, '--flow-count': flowColumns, '--col-gap': colGap }}
      >
        {stages.map((stage) => (
          // The same colour has to be a block fill with text on top of it AND
          // this label as text on --bg, and a pale poster colour cannot do
          // both — so the label reads the stage's -header token (or a
          // festival's own headerColor). See stageHeaderColor.
          <div key={stage.id} className="stage-header" data-stage={stage.id}
            style={{ gridColumn: stage.col, color: stageHeaderColor(stage) }}
            title={stage.name}>
            {/* One span per word, so a word too long for its column is cut
                with an ellipsis instead of running into the next stage. */}
            {stage.name.split(/\s+/).map((word, i) => (
              <span key={i} className="stage-header-word">{word}</span>
            ))}
          </div>
        ))}
        {flowColumns > 0 && (
          <div className="stage-header stage-header--tba"
            style={{ gridColumn: `${stages.length + 2} / span ${flowColumns}` }}>
            Stage TBA
          </div>
        )}
      </div>
    </div>
  );
}

function TimedDayBody({ festival, day, stages, daySets, stageById, voteProps }) {
  const { SLOTS_PER_HOUR, SLOT_MINS } = festival;
  // Usually the festival-wide range; a gridPerDay festival trims each day.
  const bounds = festival.gridBoundsForDay(day.id);
  const TOTAL_SLOTS = bounds.totalSlots;
  return (
    // --stage-count drives the column template, so the grid widens to
    // whatever this day's stage list holds.
    <div
      className={`schedule-grid${crowdedClass(stages)}`}
      style={{
        '--stage-count': stages.length,
        '--total-slots': TOTAL_SLOTS,
        // Tighten the gutters once the day is crowded, so eight stages
        // still fit a desktop window instead of forcing a sideways scroll.
        '--col-gap': stages.length > 6 ? '10px' : '20px',
      }}
    >
      {/* Opaque strip behind the sticky time axis, so stage columns
          scrolling past it don't show through the gaps between labels. */}
      <div className="time-axis-backdrop" style={{ gridColumn: 1, gridRow: `1 / -1` }} />

      {/* Time axis labels — one per hour, whatever the slot size */}
      {Array.from(
        { length: TOTAL_SLOTS / SLOTS_PER_HOUR + 1 },
        (_, i) => i * SLOTS_PER_HOUR,
      ).map((slot) => (
        <div key={slot} className="time-label"
          style={{ gridColumn: 1, gridRow: slot + 2 }}>
          {timeAxisLabel(slot, bounds, SLOT_MINS)}
        </div>
      ))}

      {/* Show blocks */}
      {daySets.map((s) => (
        <ShowBlock key={s.id} s={s} stage={stageById[s.stageId]} bounds={bounds} {...voteProps(s)} />
      ))}
    </div>
  );
}

// At least one stage's lineup is announced, times aren't: named-stage
// columns keep the flyer's own act order (see buildUntimedDay). Acts not
// placed on any stage flow alphabetically into the leftover columns, capped
// so the row stays around 7 columns wide total same as a stageless day.
// (Column headers for both are rendered by the sibling HeaderBar, not here.)
function StagedLineupBody({ stages, staged, unstaged, flowColumns, stageById, voteProps }) {
  return (
    <div
      className={`lineup-grid${crowdedClass(stages)}`}
      style={{
        '--stage-count': stages.length,
        '--flow-count': flowColumns,
        '--col-gap': stages.length > 6 ? '10px' : '20px',
      }}
    >
      {staged.map((s) => (
        <LineupBlock key={s.id} s={s} stage={stageById[s.stageId]} {...voteProps(s)} />
      ))}
      {unstaged.map((s, i) => (
        <LineupBlock
          key={s.id}
          s={s}
          flowColumn={stages.length + 2 + (i % flowColumns)}
          flowRow={2 + Math.floor(i / flowColumns)}
          {...voteProps(s)}
        />
      ))}
    </div>
  );
}

// Nothing announced but the artist names yet: no stages to group by, so the
// whole day's lineup flows alphabetically into a grid capped around 7
// columns wide (see .lineup-flow), narrowing on smaller screens.
function FlowLineupBody({ daySets, voteProps }) {
  return (
    <div className="lineup-flow">
      {daySets.map((s) => (
        <LineupBlock key={s.id} s={s} {...voteProps(s)} />
      ))}
    </div>
  );
}

function DayGrid({ day, myVotes, perArtistRaw, checkIns, memberKey, memberDisplayName, groupId, onVoteChange, onLongPress, onNotMember }) {
  const festival = useFestival();
  const { SCHEDULE } = festival;
  const daySets = SCHEDULE.filter((s) => s.dayId === day.id);
  const stages = festival.stagesForDay(day.id);
  const stageById = Object.fromEntries(stages.map((st) => [st.id, st]));
  const mode = festival.dayMode(day.id);
  const [dayMonth, dayNumStr] = day.date.split(' ');
  const dayNum = parseInt(dayNumStr, 10);
  // `dateLabel` overrides the derived "Oct 4th" form for a day that isn't one
  // calendar day — a lineup announced with no day split yet is one pseudo-day
  // covering the whole run (see hardly-strictly-bluegrass-2026.js), and its
  // own `date` is only the last day so the end-of-festival maths stays right.
  const dayDate = day.dateLabel ?? `${dayMonth} ${dayNum}${ordinalSuffix(dayNum)}`;

  const voteProps = makeVoteProps({
    myVotes, perArtistRaw, checkIns, memberKey, memberDisplayName, groupId, onVoteChange, onLongPress, onNotMember,
    maxPicks: festival.maxPicks,
  });

  const staged = mode === 'untimed' ? daySets.filter((s) => s.stageId) : [];
  const unstaged = mode === 'untimed' ? daySets.filter((s) => !s.stageId) : [];
  const flowColumns = unstaged.length ? Math.max(1, 7 - stages.length) : 0;
  const colGap = stages.length > 6 ? '10px' : '20px';

  // Mirror .schedule-wrap's horizontal scroll onto the frozen header row so
  // its labels stay lined up with their columns. A ref, not state — this
  // fires on every scroll tick and would otherwise re-render the whole day.
  const wrapRef = useRef(null);
  const headerRowRef = useRef(null);
  const onWrapScroll = useCallback(() => {
    if (headerRowRef.current && wrapRef.current) {
      headerRowRef.current.style.transform = `translateX(${-wrapRef.current.scrollLeft}px)`;
    }
  }, []);

  return (
    <div data-day={day.id}>
      <div className="day-heading">
        <span className="day-festival">{festival.shortName}</span>
        <span className="day-name">{day.name}</span>
        <span className="day-date">{dayDate}</span>
      </div>
      {stages.length > 0 && (
        <HeaderBar
          variant={mode === 'timed' ? 'timed' : 'lineup'}
          stages={stages}
          flowColumns={flowColumns}
          colGap={colGap}
          headerRowRef={headerRowRef}
        />
      )}
      <div className="schedule-wrap" ref={wrapRef} onScroll={onWrapScroll}>
        {mode === 'timed' && (
          <TimedDayBody festival={festival} day={day} stages={stages} daySets={daySets} stageById={stageById} voteProps={voteProps} />
        )}
        {mode === 'untimed' && (
          stages.length > 0
            ? <StagedLineupBody stages={stages} staged={staged} unstaged={unstaged} flowColumns={flowColumns} stageById={stageById} voteProps={voteProps} />
            : <FlowLineupBody daySets={daySets} voteProps={voteProps} />
        )}
      </div>
    </div>
  );
}

// Scroll position is per festival — restoring a position from a different
// lineup's grid would land somewhere arbitrary.
const lastScrollKey = (slug) => `brsp.lastScroll.v2.${slug}`;

export default function ScheduleGrid({
  myVotes, perArtistRaw, checkIns, memberKey, memberDisplayName,
  groupId, activeDay, setActiveDay, onVoteChange, onLongPress, onNotMember,
}) {
  const festival = useFestival();
  const { DAYS, slug } = festival;
  const LAST_SCROLL_KEY = lastScrollKey(slug);
  const bodyRef = useRef(null);
  const observerRef = useRef(null);

  // Scale down any word too wide for its column (see fitWords). Runs once the
  // grid is laid out, then again on resize and after webfonts land.
  useEffect(() => watchWordFit(), []);

  // Restore saved scroll position after first paint.
  // Using rAF ensures the page has laid out before we scroll, which avoids
  // confusing iOS Safari's viewport after a pull-to-refresh.
  useEffect(() => {
    const saved = localStorage.getItem(LAST_SCROLL_KEY);
    if (!saved) return;
    const y = parseInt(saved, 10);
    if (!isNaN(y) && y > 0) {
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'instant' }));
    }
  }, []); // eslint-disable-line

  // Save scroll position on every scroll
  useEffect(() => {
    const onScroll = () => localStorage.setItem(LAST_SCROLL_KEY, String(Math.round(window.scrollY)));
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // IntersectionObserver: track which day is most visible → update active tab
  useEffect(() => {
    if (!bodyRef.current) return;
    observerRef.current?.disconnect();
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.3) {
            const dayId = entry.target.dataset.day;
            if (dayId) setActiveDay(dayId);
          }
        }
      },
      { threshold: 0.3 },
    );
    bodyRef.current.querySelectorAll('[data-day]').forEach((el) => obs.observe(el));
    observerRef.current = obs;
    return () => obs.disconnect();
  }, []); // eslint-disable-line

  return (
    <div ref={bodyRef}>
      {/* An allDay event votes on the days themselves — one calendar in
          place of a grid per day (see shared/festival.js). */}
      {festival.allDay && (
        <CalendarGrid voteProps={makeVoteProps({
          myVotes, perArtistRaw, memberKey, memberDisplayName, groupId, onVoteChange, onLongPress, onNotMember,
          maxPicks: festival.maxPicks,
        })} />
      )}
      {!festival.allDay && DAYS.map((day) => (
        <DayGrid
          key={day.id}
          day={day}
          myVotes={myVotes}
          perArtistRaw={perArtistRaw}
          checkIns={checkIns}
          memberKey={memberKey}
          memberDisplayName={memberDisplayName}
          groupId={groupId}
          onVoteChange={onVoteChange}
          onLongPress={onLongPress}
          onNotMember={onNotMember}
        />
      ))}
      <footer className="site-footer">
        <a href="https://stuffbydan.com" target="_blank" rel="noopener noreferrer">
          Made with ♥ in San Francisco
        </a>
        {/* <div style={{
          marginTop: '20px',
          fontSize: '0.7rem',
          color: 'var(--ink-dim)',
          lineHeight: 1.6,
          maxWidth: '600px',
          marginLeft: 'auto',
          marginRight: 'auto',
        }}>
          We collect IP addresses for rate limiting and the names you enter. No tracking, marketing, or data sharing.
        </div> */}
      </footer>
    </div>
  );
}
