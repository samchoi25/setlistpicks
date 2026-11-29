import React, { useMemo, useState, useRef, useEffect } from 'react';
import { api } from '../api.js';
import { getActiveGroup, setCreatorToken } from '../storage.js';
import { useFestival } from '../festival-context.jsx';
import FestivalSwitcher from '../components/FestivalSwitcher.jsx';
import Button from '../components/Button.jsx';
import {
  MAX_PLAN_AHEAD_DAYS, isoDate, validateEventDates,
} from '../../../shared/festival.js';
import { groupUrlPath } from '../../../shared/routes.js';

/*
 * Setting up a guest-made all-day event (shared/festivals/all-day.js): name
 * it, then tap the days it could be on. Those become the only days the crew
 * votes on, in the same calendar as any other all-day event (CalendarGrid).
 * Tapping here just toggles a date in or out — there's no Want / Must See
 * at this stage.
 *
 * One month shows at a time; the arrows and the strip of month names above
 * it move through this month and the next twelve, across New Year. Picks
 * are kept across months, and needn't be consecutive or close together —
 * any number of dates, anywhere in that range.
 *
 * Dates that can't be picked are greyed out: anything before today or past
 * the planning horizon. The server checks the same rules
 * (validateEventDates).
 *
 * Like the voting calendar, whole weeks and weekdays can be toggled at once:
 * the marker in the left margin stands for its week row, each weekday
 * heading for that column of the month on screen. Hovering one highlights
 * the dates it covers; clicking picks all of them, or, when they're all
 * picked already, unpicks them (see bulkPlan).
 */
const WEEKDAY_HEADS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS_AHEAD = 12;

const ERRORS = {
  no_dates: 'Pick at least one day.',
  date_in_past: 'One of those days has already passed.',
  date_too_far: 'That’s too far ahead to plan.',
  bad_date: 'One of those dates didn’t look right.',
};

// Today in the guest's own timezone, as a UTC-midnight Date — the setup
// page works in calendar dates, where only the guest's own "today" matters.
function localToday() {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

const fmtShort = (d) => `${MONTH_NAMES[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}`;

/*
 * What a bulk click on a week or weekday does. `dates` are the ones it
 * covers that are pickable at all (not past, not beyond the horizon): pick
 * whichever aren't picked yet, or, when they all are, unpick them all.
 */
function bulkPlan(dates, picked) {
  const isos = dates.map(isoDate);
  const add = isos.filter((iso) => !picked.has(iso));
  return add.length ? { add, remove: [] } : { add: [], remove: isos };
}

// Same "navigate from outside the router" trick as CreateGroupModal.
function navigateTo(path) {
  history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export default function EventSetupView() {
  const festival = useFestival();
  const today = useMemo(localToday, []);
  const lastPlannable = today.getTime() + MAX_PLAN_AHEAD_DAYS * DAY_MS;
  // First of each month on offer: this one and the next twelve.
  const months = useMemo(() => Array.from({ length: MONTHS_AHEAD + 1 }, (_, i) => (
    new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + i, 1))
  )), [today]);

  const [monthIndex, setMonthIndex] = useState(0);
  const [picked, setPicked] = useState(() => new Set()); // ISO dates
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState(null);
  // { kind: 'week' | 'col', index } while a marker or heading is hovered.
  const [hover, setHover] = useState(null);
  const stripRef = useRef(null);
  const nameRef = useRef(null);
  // Set when Create was pressed without a name, so the field can show it.
  const [nameMissing, setNameMissing] = useState(false);
  const resumeId = getActiveGroup(festival.slug);

  // Keep the chosen month's chip in view as the arrows move through them.
  useEffect(() => {
    stripRef.current?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [monthIndex]);

  const pickedTimes = useMemo(() => [...picked].map((iso) => Date.parse(`${iso}T00:00:00Z`)).sort((a, b) => a - b), [picked]);
  const first = pickedTimes[0];
  const last = pickedTimes[pickedTimes.length - 1];

  const monthStart = months[monthIndex];
  const cells = useMemo(() => {
    const y = monthStart.getUTCFullYear();
    const m = monthStart.getUTCMonth();
    const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const lead = monthStart.getUTCDay();
    return [
      ...Array.from({ length: lead }, () => null),
      ...Array.from({ length: daysInMonth }, (_, i) => new Date(Date.UTC(y, m, i + 1))),
    ];
  }, [monthStart]);

  // The month as week rows, each padded to seven cells.
  const weeks = useMemo(() => {
    const out = [];
    for (let i = 0; i < cells.length; i += 7) {
      const row = cells.slice(i, i + 7);
      while (row.length < 7) row.push(null);
      out.push(row);
    }
    return out;
  }, [cells]);

  // Leaving a month drops a hover that belonged to its layout.
  useEffect(() => setHover(null), [monthIndex]);

  const pickable = (d) => d && d.getTime() >= today.getTime() && d.getTime() <= lastPlannable;
  const datesFor = (kind, index) => (
    kind === 'week' ? weeks[index] : weeks.map((w) => w[index])
  ).filter(pickable);

  const monthLabel = MONTH_NAMES[monthStart.getUTCMonth()];
  const describe = (kind, index) => (kind === 'week'
    ? `the week of ${fmtShort(datesFor(kind, index)[0] ?? weeks[index].find(Boolean))}`
    : `every ${WEEKDAY_NAMES[index]} in ${monthLabel}`);
  const bulkLabel = (kind, index) => {
    const plan = bulkPlan(datesFor(kind, index), picked);
    return `${plan.add.length ? 'Pick' : 'Unpick'} ${describe(kind, index)}`;
  };

  function bulkToggle(kind, index) {
    const plan = bulkPlan(datesFor(kind, index), picked);
    setPicked((prev) => {
      const next = new Set(prev);
      for (const iso of plan.add) next.add(iso);
      for (const iso of plan.remove) next.delete(iso);
      return next;
    });
    setMessage(null);
  }

  const isHighlighted = (weekIndex, col) => hover !== null
    && (hover.kind === 'week' ? hover.index === weekIndex : hover.index === col);
  // Hover and keyboard focus both preview what a click would cover.
  const previewProps = (kind, index) => ({
    onMouseEnter: () => setHover({ kind, index }),
    onMouseLeave: () => setHover(null),
    onFocus: () => setHover({ kind, index }),
    onBlur: () => setHover(null),
  });

  // How many picked days fall in each month, for the dots on the strip.
  const pickedPerMonth = useMemo(() => {
    const counts = {};
    for (const iso of picked) counts[iso.slice(0, 7)] = (counts[iso.slice(0, 7)] ?? 0) + 1;
    return counts;
  }, [picked]);

  function toggle(d) {
    const iso = isoDate(d);
    setMessage(null);
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(iso)) next.delete(iso);
      else next.add(iso);
      return next;
    });
  }

  async function create(e) {
    e.preventDefault();
    if (submitting) return;
    const checked = validateEventDates([...picked], new Date());
    if (checked.error) { setMessage(ERRORS[checked.error] ?? 'Those dates didn’t work.'); return; }
    // The button stays pressable without a name so this can say so — the
    // name field is often scrolled out of view by the time days are picked.
    if (!name.trim()) {
      setMessage('Give your event a name.');
      setNameMissing(true);
      nameRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      nameRef.current?.focus({ preventScroll: true });
      return;
    }
    setSubmitting(true);
    try {
      const group = await api.createGroup(name.trim(), festival.slug, checked.dates);
      // Makes this browser the event's creator, able to delete it later.
      if (group.creatorToken) setCreatorToken(group.id, group.creatorToken);
      navigateTo(groupUrlPath(festival.slug, group.id));
    } catch (err) {
      setSubmitting(false);
      setMessage(
        err.offline ? 'You’re offline — creating an event needs a connection.'
        : err.status === 429 ? 'Too many groups created from this network. Try again later.'
        : ERRORS[err.data?.error] ?? `Couldn’t create it: ${err.message}`,
      );
    }
  }

  // Years shown only when the picks run across New Year.
  const crossesYear = pickedTimes.length
    && new Date(first).getUTCFullYear() !== new Date(last).getUTCFullYear();
  const fmtEnd = (t) => `${fmtShort(new Date(t))}${crossesYear ? `, ${new Date(t).getUTCFullYear()}` : ''}`;
  const summary = pickedTimes.length
    ? `${picked.size} day${picked.size === 1 ? '' : 's'} · ${fmtEnd(first)}${picked.size > 1 ? ` – ${fmtEnd(last)}` : ''}`
    : 'No days picked yet';

  return (
    <div className="app event-setup">
      <div className="brand">
        <FestivalSwitcher />
        <div><div className="brand-title">Setlist Picks</div></div>
      </div>

      <form className="card stack event-setup-card" onSubmit={create}>
        <div>
          <h1 className="event-setup-title">Plan an all-day event</h1>
          <p className="event-setup-lede">
            Pick the days it could happen — as many as you like, in any months.
            Your crew marks which ones work for them.
          </p>
        </div>

        <label className="event-setup-field">
          <span className="event-setup-label">Event name</span>
          <input ref={nameRef} type="text" value={name} maxLength={100} placeholder="e.g. Lake weekend"
            className={nameMissing ? 'is-missing' : undefined} aria-invalid={nameMissing || undefined}
            onChange={(e) => { setName(e.target.value); setMessage(null); setNameMissing(false); }} />
        </label>

        <div className="event-setup-picker">
          <span className="event-setup-label">Possible days</span>

          <div className="month-strip" ref={stripRef} role="tablist" aria-label="Months">
            {months.map((m, i) => {
              const key = isoDate(m).slice(0, 7);
              const showYear = i === 0 || m.getUTCMonth() === 0;
              return (
                <button key={key} type="button" role="tab"
                  className={`month-chip${i === monthIndex ? ' is-current' : ''}`}
                  aria-current={i === monthIndex ? 'true' : undefined}
                  aria-selected={i === monthIndex}
                  onClick={() => setMonthIndex(i)}>
                  {MONTH_NAMES[m.getUTCMonth()].slice(0, 3)}
                  {showYear && <span className="month-chip-year">{m.getUTCFullYear()}</span>}
                  {pickedPerMonth[key] > 0 && <span className="month-chip-dot" aria-label={`${pickedPerMonth[key]} picked`} />}
                </button>
              );
            })}
          </div>

          <div className="month-nav">
            <button type="button" className="month-nav-btn" aria-label="Previous month"
              disabled={monthIndex === 0} onClick={() => setMonthIndex((i) => i - 1)}>‹</button>
            <span className="month-nav-title">
              {MONTH_NAMES[monthStart.getUTCMonth()]} <em>{monthStart.getUTCFullYear()}</em>
            </span>
            <button type="button" className="month-nav-btn" aria-label="Next month"
              disabled={monthIndex === months.length - 1} onClick={() => setMonthIndex((i) => i + 1)}>›</button>
          </div>

          <div className="setup-grid" role="grid">
            <div aria-hidden="true" />
            {WEEKDAY_HEADS.map((w, col) => (
              datesFor('col', col).length ? (
                <button key={w} type="button" role="columnheader"
                  className={`calendar-weekday is-bulk${hover?.kind === 'col' && hover.index === col ? ' is-active' : ''}`}
                  aria-label={bulkLabel('col', col)} title={bulkLabel('col', col)}
                  onClick={() => bulkToggle('col', col)} {...previewProps('col', col)}>
                  {w}
                </button>
              ) : (
                <div key={w} className="calendar-weekday" role="columnheader">{w}</div>
              )
            ))}
            {weeks.map((week, weekIndex) => (
              <React.Fragment key={weekIndex}>
                {datesFor('week', weekIndex).length ? (
                  <button type="button"
                    className={`calendar-week-marker${hover?.kind === 'week' && hover.index === weekIndex ? ' is-active' : ''}`}
                    aria-label={bulkLabel('week', weekIndex)} title={bulkLabel('week', weekIndex)}
                    onClick={() => bulkToggle('week', weekIndex)} {...previewProps('week', weekIndex)}>
                    <span className="calendar-week-tick" aria-hidden="true" />
                  </button>
                ) : (
                  <div className="calendar-week-marker is-empty" aria-hidden="true" />
                )}
                {week.map((d, col) => {
                  if (!d) return <div key={`pad-${weekIndex}-${col}`} aria-hidden="true" />;
                  const t = d.getTime();
                  const iso = isoDate(d);
                  const on = picked.has(iso);
                  const outOfRange = !pickable(d);
                  const lit = !outOfRange && isHighlighted(weekIndex, col);
                  return (
                    <button key={iso} type="button"
                      className={`setup-day${on ? ' is-picked' : ''}${t === today.getTime() ? ' is-today' : ''}${lit ? ' is-highlighted' : ''}`}
                      aria-pressed={on}
                      aria-label={fmtShort(d)}
                      disabled={outOfRange}
                      onClick={() => toggle(d)}>
                      {d.getUTCDate()}
                    </button>
                  );
                })}
              </React.Fragment>
            ))}
          </div>

          <div className="event-setup-summary">
            <span>{summary}</span>
            {picked.size > 0 && (
              <button type="button" className="link-button" onClick={() => setPicked(new Set())}>Clear</button>
            )}
          </div>
        </div>

        {message && <p className="event-setup-message" role="status">{message}</p>}

        {/* Disabled only with no days picked, which the summary just above
            already says; a missing name is explained on press instead. */}
        <Button type="submit" disabled={submitting || !picked.size}>
          {submitting ? 'Creating…' : 'Create event'}
        </Button>
        {resumeId && (
          <a className="event-setup-resume" href={groupUrlPath(festival.slug, resumeId)}>
            Back to your last event →
          </a>
        )}
      </form>
    </div>
  );
}
