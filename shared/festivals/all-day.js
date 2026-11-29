// Guest-made all-day events — "which of these days works for everyone?"
//
// Not a real event: a shell that every guest-made one shares. Someone opens
// /all-day, picks a name and any number of candidate dates in the
// setup page (client/src/views/EventSetupView.jsx), and that creates a group
// whose dates are stored on the group itself (groups.event_dates in
// server/db.js). withGroupDays in shared/festival.js then turns this shell
// into that group's own event, and its crew votes on the dates in the
// calendar (CalendarGrid.jsx).
//
// Flags only this definition uses:
//   customDays — the days come from each group, not from this file. The one
//                day below is a placeholder that keeps the shared festival
//                machinery (end dates, listings) working on the shell
//                itself; it is never shown and never votable. It is far in
//                the future so the shell never counts as ended — a group's
//                own last date decides that (see groups.js).
//
// utcOffset is the last timezone on Earth, so voting stays open until a
// chosen day is over everywhere: the event's own location isn't known.

export default {
  slug: 'all-day',
  name: 'All-day event',
  shortName: 'All-day event',
  year: 2099,
  venue: 'Anywhere',
  place: { name: 'Anywhere', addressCountry: 'US' },
  utcOffset: '-12:00',
  dateRange: 'Dates picked by the host',
  officialUrl: 'https://setlistpicks.com/all-day',
  headliners: [],
  stages: [],
  days: [{ id: 'placeholder', name: 'Placeholder', date: 'Dec 31' }],
  sets: {},
  allDay: true,
  customDays: true,
  unlisted: true,
  entryNoun: 'day',
  groupNames: ['Our big day', 'Save the date', 'Day out', 'The plan'],
};
