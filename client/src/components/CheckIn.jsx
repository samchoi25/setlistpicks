import React, { useState } from 'react';
import { api } from '../api.js';
import { toast } from '../toast.js';
import { useOnline } from '../net-status.js';

/*
 * Check-in, in the long-press popup: "I made it to this set." While the set
 * is on (checkInOpenFor in shared/festival.js) the guest can check in, then
 * add a photo of where they're standing or their view of the stage — an
 * ordinary set photo, taken with the popup's camera. Whoever has checked in
 * is listed for the whole group, during the set and after.
 */

const ERRORS = {
  check_in_closed: 'Check-in is only open while this set is on.',
  not_a_member: 'Join the group to check in.',
};

function PinIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" />
      <circle cx="12" cy="10" r="2.4" />
    </svg>
  );
}

const fmtClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export default function CheckIn({
  setId, groupId, memberKey, checkIns = [], open, hasPhoto, canTakePhoto,
  onChange, onAddPhoto,
}) {
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const mine = checkIns.find((c) => c.key === memberKey);
  const others = checkIns.filter((c) => c.key !== memberKey);

  async function run(fn) {
    if (!online) { toast("You're offline — check-in needs a connection."); return; }
    setBusy(true);
    try {
      const { checkIns: next } = await fn();
      onChange?.(next ?? {});
      return true;
    } catch (e) {
      toast(ERRORS[e.data?.error] ?? 'Couldn’t check in — try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function checkIn() {
    if (await run(() => api.checkIn(groupId, memberKey, setId)) && canTakePhoto && !hasPhoto) onAddPhoto?.();
  }

  if (!open && !checkIns.length) return null;

  return (
    <div className="checkin">
      {open && !mine && groupId && (
        <button type="button" className="btn checkin-btn" onClick={checkIn} disabled={busy}>
          <PinIcon />
          {busy ? 'Checking in…' : 'Check in'}
        </button>
      )}
      {mine && (
        <div className="checkin-mine">
          <span className="checkin-mine-label"><PinIcon /> You checked in at {fmtClock(mine.at)}</span>
          <span className="checkin-mine-actions">
            {canTakePhoto && (
              <button type="button" className="btn small" onClick={onAddPhoto}>
                {hasPhoto ? 'Retake photo' : 'Add a photo'}
              </button>
            )}
            {open && (
              <button type="button" className="link-button" disabled={busy}
                onClick={() => run(() => api.undoCheckIn(groupId, memberKey, setId))}>Undo</button>
            )}
          </span>
        </div>
      )}
      {others.length > 0 && (
        <div className="checkin-who">
          <PinIcon />
          <span>
            {others.map((c) => c.displayName).join(', ')}
            {open ? (others.length === 1 ? ' is here' : ' are here') : ' checked in'}
          </span>
        </div>
      )}
    </div>
  );
}
