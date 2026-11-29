import React, { useMemo, useState, useCallback } from 'react';
import { useFestival } from '../festival-context.jsx';
import { calendarDate, dayYear, hasFestivalEnded, nextScore } from '../../../shared/festival.js';
import { useOnline } from '../net-status.js';
import { toast } from '../toast.js';
import {
  useVoteBlock, WashSvg, GroupVotesEl, scoreClass, washBehindClass, saveVote,
} from './blockShared.jsx';

/*
 * The voting surface for an allDay event (see shared/festival.js): each day
 * is the thing being voted on, laid out as a Sunday-to-Saturday calendar
 * from the week of the first day to the week of the last. Dates around the
 * event's days that aren't part of it are drawn as empty cells so the
 * weekdays line up.
 *
 * The days needn't be close together, so a week with none of them in is
 * left out rather than drawn as a row of blanks; a thin divider marks each
 * jump, naming the month it lands in. A run across New Year shows both
 * years in the heading.
 *
 * Whole weeks and whole weekdays can be picked at once: a small marker in
 * the left margin stands for its week row, and each weekday heading for its
 * column. Hovering (or focusing) one highlights the days it covers; clicking
 * it steps all of them through the same Skip → Want → Must See cycle a tap
 * on one day does (see bulkPlan).
 */
const WEEKDAY_HEADS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const DAY_MS = 24 * 60 * 60 * 1000;

// Every cell of the calendar, Sunday-first, as { date, day?, set? } — `day`
// and `set` only on the event's own dates.
function buildCells(festival) {
  const byTime = new Map();
  for (const day of festival.DAYS) {
    const set = festival.SCHEDULE.find((s) => s.dayId === day.id);
    byTime.set(calendarDate(dayYear(festival, day), day.date).getTime(), { day, set });
  }
  const firstDay = festival.DAYS[0];
  const lastDay = festival.DAYS[festival.DAYS.length - 1];
  const first = calendarDate(dayYear(festival, firstDay), firstDay.date);
  const last = calendarDate(dayYear(festival, lastDay), lastDay.date);
  const start = first.getTime() - first.getUTCDay() * DAY_MS;
  const end = last.getTime() + (6 - last.getUTCDay()) * DAY_MS;
  const cells = [];
  for (let t = start; t <= end; t += DAY_MS) {
    cells.push({ date: new Date(t), ...byTime.get(t) });
  }
  return { cells, first, last };
}

function monthHeading(first, last) {
  const a = MONTH_NAMES[first.getUTCMonth()];
  const b = MONTH_NAMES[last.getUTCMonth()];
  return a === b ? a : `${a} – ${b}`;
}

const CalendarDay = React.memo(function CalendarDay({
  s, day, showMonth, highlighted, myVote, groupVotes, memberKey, memberDisplayName,
  groupId, onVoteChange, onLongPress, onNotMember, atPickLimit,
}) {
  const festival = useFestival();
  const { washDataRef, online, ended, handleClick, startLongPress, cancelLongPress, handlePointerUp, longPressFired } =
    useVoteBlock({ id: s.id, artist: s.artist, artists: s.artists, myVote, groupId, memberKey, memberDisplayName, onVoteChange, onLongPress, onNotMember, atPickLimit });
  const [mon, num] = day.date.split(' ');

  return (
    <button
      type="button"
      className={`show-block calendar-day ${scoreClass(myVote)}${washBehindClass(festival)}${online ? '' : ' offline'}${ended ? ' ended' : ''}${highlighted ? ' is-highlighted' : ''}`}
      data-id={s.id}
      aria-label={`${day.name}, ${day.date}${day.label ? ` — ${day.label}` : ''}`}
      onClick={(longPressFired.current || ended) ? undefined : handleClick}
      onPointerDown={startLongPress}
      onPointerMove={cancelLongPress}
      onPointerUp={handlePointerUp}
      onPointerCancel={cancelLongPress}
    >
      <span className="calendar-date">
        {showMonth && <span className="calendar-month">{mon}</span>}
        {num}
      </span>
      {day.label && <span className="calendar-label">{day.label}</span>}
      <WashSvg data={washDataRef.current} />
      <GroupVotesEl votes={groupVotes} myVote={myVote} memberKey={memberKey} memberDisplayName={memberDisplayName} />
    </button>
  );
}, (prev, next) => (
  prev.myVote === next.myVote &&
  prev.highlighted === next.highlighted &&
  prev.atPickLimit === next.atPickLimit &&
  prev.groupVotes === next.groupVotes &&
  prev.memberDisplayName === next.memberDisplayName &&
  prev.onNotMember === next.onNotMember
));

// What a bulk click does: the group's level is its lowest vote, and every
// day moves to the next step of the usual tap cycle from there — so a fresh
// week goes all Want, then all Must See, then clear. A mixed group (some
// Must See, some unvoted) starts from unvoted and becomes all Want. Only the
// days whose vote actually changes are saved.
const STEP_NAMES = { 1: 'Want', 3: 'Must See' };

function bulkPlan(sets, voteProps, festival) {
  const level = Math.min(...sets.map((set) => voteProps(set).myVote || 0));
  const next = nextScore(level, festival);
  return {
    next,
    changes: sets.filter((set) => (voteProps(set).myVote || 0) !== next).map((set) => [set, next]),
  };
}

export default function CalendarGrid({ voteProps }) {
  const festival = useFestival();
  const online = useOnline();
  const ended = hasFestivalEnded(festival);
  const { cells, first, last } = useMemo(() => buildCells(festival), [festival]);
  // Only weeks holding at least one event day, each flagged when it doesn't
  // follow straight on from the one before (see the divider below).
  const { weeks, gapBefore } = useMemo(() => {
    const out = [];
    const gaps = [];
    let prevStart = null;
    for (let i = 0; i < cells.length; i += 7) {
      const week = cells.slice(i, i + 7);
      if (!week.some((c) => c.set)) continue;
      const startT = week[0].date.getTime();
      gaps.push(prevStart !== null && startT !== prevStart + 7 * DAY_MS);
      prevStart = startT;
      out.push(week);
    }
    return { weeks: out, gapBefore: gaps };
  }, [cells]);

  // { kind: 'week' | 'col', index } while a marker or heading is hovered.
  const [hover, setHover] = useState(null);
  const [busy, setBusy] = useState(false);

  // The event days a week marker or weekday heading stands for.
  const setsFor = useCallback((kind, index) => (
    kind === 'week'
      ? weeks[index].filter((c) => c.set).map((c) => c.set)
      : weeks.map((w) => w[index]).filter((c) => c.set).map((c) => c.set)
  ), [weeks]);

  // A read-only view (an ended event with no group) has no one to vote as.
  const sample = festival.SCHEDULE[0] && voteProps(festival.SCHEDULE[0]);
  const canVote = Boolean(sample?.groupId) && !ended;

  async function bulkVote(kind, index) {
    if (busy || !canVote) return;
    if (!online) {
      toast("You're offline — votes can't be saved right now.");
      return;
    }
    const sets = setsFor(kind, index);
    if (!sets.length) return;
    const { changes } = bulkPlan(sets, voteProps, festival);
    const { maxPicks } = festival;
    if (maxPicks) {
      const mine = festival.SCHEDULE.filter((set) => voteProps(set).myVote > 0).length;
      const adding = changes.filter(([, score]) => score > 0).length;
      if (mine + adding > maxPicks) {
        toast(`You can vote for up to ${maxPicks} — that would be ${mine + adding}.`);
        return;
      }
    }
    setBusy(true);
    const { groupId, memberKey, memberDisplayName, onVoteChange, onNotMember } = sample;
    // Optimistic for the whole batch, then saved one at a time (see saveVote).
    for (const [set, score] of changes) onVoteChange(set.id, score);
    for (let i = 0; i < changes.length; i++) {
      const [set, score] = changes[i];
      try {
        await saveVote({ groupId, memberKey, memberDisplayName, id: set.id, score });
      } catch (e) {
        // Put back everything from this one on — earlier ones did save.
        for (const [rest] of changes.slice(i)) onVoteChange(rest.id, voteProps(rest).myVote);
        if (e.message === 'not_a_member') onNotMember?.();
        else if (e.data?.error === 'festival_ended') toast('Voting is closed — this event has ended.');
        else toast(e.offline ? "You're offline — votes can't be saved right now." : `Save failed: ${e.message}`);
        break;
      }
    }
    setBusy(false);
  }

  const isHighlighted = (weekIndex, colIndex) => (
    hover !== null && (hover.kind === 'week' ? hover.index === weekIndex : hover.index === colIndex)
  );

  // Hover and keyboard focus both preview what a click would cover.
  const previewProps = (kind, index) => ({
    onMouseEnter: () => setHover({ kind, index }),
    onMouseLeave: () => setHover(null),
    onFocus: () => setHover({ kind, index }),
    onBlur: () => setHover(null),
  });

  const label = (kind, index) => {
    const sets = setsFor(kind, index);
    const what = kind === 'week'
      ? `the week of ${weeks[index].find((c) => c.set)?.day.date ?? ''}`
      : `every ${WEEKDAY_NAMES[index]}`;
    const { next } = bulkPlan(sets, voteProps, festival);
    if (!next) return `Clear ${what}`;
    // A maxPicks event votes yes/no, so its "Want" is just a vote.
    if (festival.maxPicks) return `Vote for ${what}`;
    return `Mark ${what} as ${STEP_NAMES[next]}`;
  };

  return (
    <div className="calendar">
      <div className="day-heading">
        <span className="day-festival">{festival.shortName}</span>
        <span className="day-name">{monthHeading(first, last)}</span>
        <span className="day-date">
          {first.getUTCFullYear() === last.getUTCFullYear()
            ? first.getUTCFullYear()
            : `${first.getUTCFullYear()}–${String(last.getUTCFullYear()).slice(2)}`}
        </span>
      </div>
      <div className={`calendar-grid${canVote ? ' can-bulk' : ''}`} role="grid">
        <div className="calendar-corner" aria-hidden="true" />
        {WEEKDAY_HEADS.map((w, col) => {
          const empty = !setsFor('col', col).length;
          return canVote && !empty ? (
            <button key={w} type="button" role="columnheader"
              className={`calendar-weekday is-bulk${hover?.kind === 'col' && hover.index === col ? ' is-active' : ''}`}
              aria-label={label('col', col)} title={label('col', col)} disabled={busy}
              onClick={() => bulkVote('col', col)} {...previewProps('col', col)}>
              {w}
            </button>
          ) : (
            <div key={w} className="calendar-weekday" role="columnheader">{w}</div>
          );
        })}
        {weeks.map((week, weekIndex) => (
          <React.Fragment key={week[0].date.getTime()}>
            {gapBefore[weekIndex] && (
              <div className="calendar-gap" aria-hidden="true">
                <span className="calendar-gap-dots">⋯</span>
                {MONTH_NAMES[week.find((c) => c.set).date.getUTCMonth()]}
              </div>
            )}
            {canVote && setsFor('week', weekIndex).length ? (
              <button type="button"
                className={`calendar-week-marker${hover?.kind === 'week' && hover.index === weekIndex ? ' is-active' : ''}`}
                aria-label={label('week', weekIndex)} title={label('week', weekIndex)} disabled={busy}
                onClick={() => bulkVote('week', weekIndex)} {...previewProps('week', weekIndex)}>
                <span className="calendar-week-tick" aria-hidden="true" />
              </button>
            ) : (
              <div className="calendar-week-marker is-empty" aria-hidden="true" />
            )}
            {week.map(({ date, day, set }, col) => {
              if (!set) {
                return (
                  <div key={date.getTime()} className="calendar-blank" aria-hidden="true">
                    {date.getUTCDate()}
                  </div>
                );
              }
              // Name the month on the run's first day and on each 1st, so a
              // calendar crossing a month boundary reads unambiguously.
              // …and on the first one after a skipped stretch of weeks.
              const firstAfterGap = gapBefore[weekIndex] && set === week.find((c) => c.set).set;
              const showMonth = date.getTime() === first.getTime() || date.getUTCDate() === 1 || firstAfterGap;
              return (
                <CalendarDay key={set.id} s={set} day={day} showMonth={showMonth}
                  highlighted={isHighlighted(weekIndex, col)} {...voteProps(set)} />
              );
            })}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}
