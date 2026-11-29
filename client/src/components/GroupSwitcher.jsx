import React, { useState, useRef, useEffect } from 'react';
import { useFestival } from '../festival-context.jsx';
import { hasFestivalEnded } from '../../../shared/festival.js';
import {
  getGroupHistory, getCreatorToken, clearCreatorToken, clearIdentity, clearActiveGroup,
  removeGroupFromHistory,
} from '../storage.js';
import { api } from '../api.js';
import { toast } from '../toast.js';
import { groupUrlPath, festivalPath } from '../../../shared/routes.js';
import CreateGroupModal from './CreateGroupModal.jsx';
import Modal from './Modal.jsx';
import Button from './Button.jsx';

// Same "navigate from outside the router" trick as CreateGroupModal.
function navigateTo(path) {
  history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function ChevronIcon() {
  return (
    <svg viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"
      style={{ width: 9, height: 9, opacity: 0.6, flexShrink: 0 }}>
      <path d="M2 4l4 4 4-4z" />
    </svg>
  );
}

/*
 * Turns the group-name header into a switcher: every other group this
 * browser has opened for the same festival (most-recently-viewed first),
 * plus a "Create group" option to start a second crew from scratch. Plain
 * anchors for existing groups, same as FestivalSwitcher, so App.jsx's
 * same-origin click interceptor handles the actual navigation.
 */
// "(4)" after the group name — how many people are in it.
function MemberCount({ count }) {
  if (count == null) return null;
  return (
    <span className="brand-title-count" aria-label={`${count} ${count === 1 ? 'member' : 'members'}`}>
      ({count})
    </span>
  );
}

export default function GroupSwitcher({ groupId, groupName, memberCount, disabled }) {
  const festival = useFestival();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Only the browser that created a guest-made all-day event holds its
  // secret, so only its creator is offered the delete.
  const creatorToken = festival.customDays ? getCreatorToken(groupId) : null;

  async function deleteEvent() {
    if (deleting) return;
    setDeleting(true);
    try {
      await api.deleteGroup(groupId, creatorToken);
    } catch (e) {
      // Already gone is as good as deleted; anything else stops here.
      if (e.status !== 404) {
        setDeleting(false);
        toast(e.offline ? 'You’re offline — deleting needs a connection.' : `Couldn’t delete it: ${e.message}`);
        return;
      }
    }
    clearCreatorToken(groupId);
    clearIdentity(groupId);
    clearActiveGroup(festival.slug);
    removeGroupFromHistory(festival.slug, groupId);
    toast(`Deleted “${groupName}”.`);
    navigateTo(festivalPath(festival.slug));
  }
  const rootRef = useRef(null);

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

  if (disabled) {
    return <div className="brand-title">{groupName} <MemberCount count={memberCount} /></div>;
  }

  const others = getGroupHistory(festival.slug).filter((g) => g.groupId !== groupId);

  return (
    <div className="brand-title-wrap" ref={rootRef}>
      <button
        type="button"
        className="brand-title brand-title-btn"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {groupName}
        <MemberCount count={memberCount} />
        <ChevronIcon />
      </button>
      {open && (
        <div className="brand-title-dropdown" role="listbox">
          <span className="brand-title-option current" aria-current="true">{groupName}</span>
          {others.map((g) => (
            <a
              key={g.groupId}
              href={groupUrlPath(festival.slug, g.groupId)}
              className="brand-title-option"
              onClick={() => setOpen(false)}
            >
              {g.name || 'Unnamed crew'}
            </a>
          ))}
          {/* A party (userSets event, see shared/festivals/lucky-13.js) is one
              shared group — there's no second crew to start. */}
          {!hasFestivalEnded(festival) && !festival.userSets && (
            <>
              <div className="brand-title-divider" />
              {/* A guest-made all-day event needs its dates picked, which the
                  setup page does — the crew-name modal can't. */}
              {festival.customDays ? (
                <a href={festivalPath(festival.slug)} className="brand-title-option create"
                  onClick={() => setOpen(false)}>
                  + Plan another event
                </a>
              ) : (
                <button
                  type="button"
                  className="brand-title-option create"
                  onClick={() => { setOpen(false); setCreating(true); }}
                >
                  + Create group
                </button>
              )}
            </>
          )}
          {creatorToken && (
            <>
              <div className="brand-title-divider" />
              <button
                type="button"
                className="brand-title-option is-danger"
                onClick={() => { setOpen(false); setConfirmingDelete(true); }}
              >
                Delete event
              </button>
            </>
          )}
        </div>
      )}
      {confirmingDelete && (
        <Modal onClose={() => !deleting && setConfirmingDelete(false)} label="Delete this event?"
          className="modal-card" backdropClassName="is-centered">
          <div className="modal-title">Delete “{groupName}”?</div>
          <p className="modal-lede">
            This removes the event and everyone&rsquo;s votes for good. Anyone with the link
            will find it gone. This can&rsquo;t be undone.
          </p>
          <div className="modal-actions">
            <Button variant="danger" disabled={deleting} onClick={deleteEvent}>
              {deleting ? 'Deleting…' : 'Delete event'}
            </Button>
            <Button variant="ghost" disabled={deleting} onClick={() => setConfirmingDelete(false)}>Cancel</Button>
          </div>
        </Modal>
      )}
      {creating && (
        <CreateGroupModal festivalSlug={festival.slug} onClose={() => setCreating(false)} />
      )}
    </div>
  );
}
