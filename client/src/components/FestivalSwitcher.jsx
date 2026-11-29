import React, { useState, useRef, useEffect } from 'react';
import { useFestival } from '../festival-context.jsx';
import { getActiveGroup } from '../storage.js';
import { listPublicFestivals } from '../../../shared/festivals/index.js';
import { hasFestivalEnded } from '../../../shared/festival.js';
import { groupUrlPath, festivalPath } from '../../../shared/routes.js';

function ChevronIcon() {
  return (
    <svg viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"
      style={{ width: 9, height: 9, opacity: 0.6, flexShrink: 0 }}>
      <path d="M2 4l4 4 4-4z" />
    </svg>
  );
}

// The link a festival's row in the menu should go to: back to the crew this
// browser already has there, or that festival's landing page to start one —
// same resolution App.jsx does for a bare `/<slug>/` visit.
function targetFor(slug) {
  const stored = getActiveGroup(slug);
  return stored ? groupUrlPath(slug, stored) : festivalPath(slug);
}

/*
 * Replaces the plain "Portola"-style wordmark with a switcher once there's
 * another live festival to switch to — lets a crew member with picks
 * in several festivals jump between them. Plain anchors, not a client-side
 * navigate() call: App.jsx already intercepts same-origin link clicks, and
 * this component is used both inside GroupView (which has that context) and
 * in App.jsx's own loading shell (which doesn't have a group yet).
 */
export default function FestivalSwitcher() {
  const festival = useFestival();
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  // Live festivals, plus the one being viewed even if it's over — an ended
  // festival still needs the menu as the way out to whatever's next.
  const options = listPublicFestivals().filter((f) => f.slug === festival.slug || !hasFestivalEnded(f));

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e) => { if (!rootRef.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // An all-day event (a guest-made one, its setup page, or a hand-written
  // one) isn't a festival: switching to a lineup from it makes no sense, and
  // its name would just repeat what the group name already says.
  if (festival.allDay) return null;

  // Nothing else live to switch to — the plain wordmark, no dropdown affordance.
  // An event with its own logo (Lucky 13) shows that image instead.
  if (options.length <= 1) {
    return (
      <div className="brand-logo">
        {festival.logo ? <img className="brand-logo-img" src={festival.logo} alt={festival.shortName} /> : festival.shortName}
      </div>
    );
  }

  return (
    <div className="brand-logo-wrap" ref={rootRef}>
      <button
        type="button"
        className="brand-logo brand-logo-btn"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {festival.shortName}
        <ChevronIcon />
      </button>
      {open && (
        <div className="brand-logo-dropdown" role="listbox">
          {options.map((f) => {
            const isCurrent = f.slug === festival.slug;
            return isCurrent ? (
              <span key={f.slug} className="brand-logo-option current" aria-current="true">
                {f.shortName}
              </span>
            ) : (
              <a
                key={f.slug}
                href={targetFor(f.slug)}
                className="brand-logo-option"
                onClick={() => setOpen(false)}
              >
                {f.shortName}
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}
