import React, { useRef, useCallback, useState } from 'react';
import { computeWashData } from '../svgDefs.js';
import { api } from '../api.js';
import { toast } from '../toast.js';
import { useOnline } from '../net-status.js';
import { useFestival } from '../festival-context.jsx';
import { hasFestivalEnded, nextScore, isVotingOpen } from '../../../shared/festival.js';
import { getCachedJson, putJson, applyVotePatch, applyPerArtistPatch } from '../offline-cache.js';

/*
 * A festival whose theme recolors the Want highlighter (--want-wash) gets the
 * wash drawn *under* a block's text rather than over it. Over the text is the
 * default look — a yellow marker turns white text yellow, which stays bright —
 * but a darker themed wash would dim the text to its own colour instead.
 */
export function washBehindClass(festival) {
  return festival?.theme?.tokens?.['--want-wash'] ? ' is-wash-behind' : '';
}

export function scoreClass(score) {
  if (score >= 3) return 'vote-3';
  if (score >= 1) return 'vote-1';
  return 'vote-0';
}

export { nextScore };

export function WashSvg({ data }) {
  const { filterRef, rotation, returnOpacity, p1, p2 } = data;
  return (
    <svg className="wash" viewBox="0 0 100 100" preserveAspectRatio="none"
      aria-hidden="true" style={{ transform: `rotate(${rotation.toFixed(2)}deg)` }}>
      <path d={p1} fill="currentColor" opacity="0.85" filter={filterRef} />
      <path d={p2} fill="currentColor" opacity={returnOpacity} filter={filterRef} />
    </svg>
  );
}

// How many of the group have checked in to a set (see CheckIn.jsx) — a pin
// and a count in the block's corner. Names live in the long-press popup.
export function CheckInBadge({ checkIns }) {
  if (!checkIns?.length) return null;
  const names = checkIns.map((c) => c.displayName).join(', ');
  return (
    <span className="checkin-badge" title={`Checked in: ${names}`} aria-label={`${checkIns.length} checked in`}>
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 22s-7-6-7-12a7 7 0 0 1 14 0c0 6-7 12-7 12zm0-9.2a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6z" />
      </svg>
      {checkIns.length}
    </span>
  );
}

export function GroupVotesEl({ votes, myVote, memberKey, memberDisplayName }) {
  // A maxPicks event (see shared/festivals/lucky-13.js) marks a like with a
  // heart rather than the Want check.
  const { maxPicks } = useFestival();
  const serverOthers = votes.filter((v) => v.key !== memberKey);
  const allVoters = [
    ...serverOthers,
    ...(myVote > 0 ? [{ key: memberKey, displayName: memberDisplayName, score: myVote }] : []),
  ].filter((v) => v.score === 1 || v.score === 3);

  if (!allVoters.length) return null;

  // Up to three voters are listed by name, one per line — side by side they
  // ran past the edge of the block. Beyond three there is no room for names,
  // so the icons stand on their own.
  const showNames = allVoters.length <= 3;
  const fName = (v) => v.displayName.split(' ')[0];
  const icon = (v) => {
    if (v.score === 3) return '🔥';
    if (!maxPicks) return '✓';
    // The same red-filled heart as the legend (svgDefs.js mark-heart).
    return (
      <svg className="gv-heart" viewBox="0 0 28 28" aria-label="liked">
        <use href="#mark-heart" />
      </svg>
    );
  };
  const cls  = (v) => v.score === 3 ? 'gv-fire' : 'gv-check';

  return (
    <div className={`group-votes${showNames ? ' with-names' : ''}`}>
      {allVoters.map((v, i) => (
        showNames ? (
          <span className="gv-row" key={v.key ?? i}>
            <span className={cls(v)}>{icon(v)}</span>
            <span className="gv-name">{fName(v)}</span>
          </span>
        ) : (
          <span className={cls(v)} key={v.key ?? i}>{icon(v)}</span>
        )
      ))}
    </div>
  );
}

/*
 * Saves one vote and patches the offline cache in place rather than
 * refetching — the new score is already known, so there's nothing a round
 * trip would add. Without this, a vote cast while online would look reverted
 * after going offline and reloading, since nothing else refreshes these two
 * cache entries between page loads. Throws whatever api.setVote throws.
 *
 * Callers saving several votes (a calendar's select-a-week) must await each
 * in turn: the cache patch is read-modify-write, so two at once would drop
 * one of the edits.
 */
export async function saveVote({ groupId, memberKey, memberDisplayName, id, score }) {
  await api.setVote(groupId, memberKey, id, score);
  const myVotesUrl = `/api/groups/${groupId}/votes/${encodeURIComponent(memberKey)}`;
  const allVotesUrl = `/api/groups/${groupId}/votes`;
  const [myVotesBody, allVotesBody] = await Promise.all([
    getCachedJson(myVotesUrl), getCachedJson(allVotesUrl),
  ]);
  if (myVotesBody) await putJson(myVotesUrl, applyVotePatch(myVotesBody, id, score));
  if (allVotesBody) await putJson(allVotesUrl, applyPerArtistPatch(allVotesBody, id, memberKey, memberDisplayName, score));
}

// Shared vote-toggle + long-press behavior for any tappable act block
// (ShowBlock's time-positioned version and LineupBlock's untimed one). Both
// only differ in how they're laid out on the grid, not in how a tap or a
// long-press behaves, so that logic lives here once.
export function useVoteBlock({ id, artist, artists, myVote, groupId, memberKey, memberDisplayName, onVoteChange, onLongPress, onNotMember, atPickLimit = false }) {
  // Stable wash data — created once per block instance (useRef)
  const washDataRef = useRef(null);
  if (!washDataRef.current) washDataRef.current = computeWashData(id);

  const [saving, setSaving] = useState(false);
  const online = useOnline();
  const festival = useFestival();
  const ended = hasFestivalEnded(festival);

  const handleClick = useCallback(async () => {
    // Offline: don't even attempt the optimistic update — there's nothing
    // to revert from since the save can't possibly go through. (A festival
    // that's ended never reaches here at all — ShowBlock/LineupBlock drop
    // the onClick handler entirely once `ended`, leaving only long-press.)
    if (saving || !online) {
      toast("You're offline — votes can't be saved right now.");
      return;
    }
    // Clearing the ref here causes it to be recomputed on the very next render
    // (which is triggered by myVote changing). WS-only re-renders never clear
    // it, so peers' votes never disturb your brushstroke.
    // Lucky 13's entry phase: no votes until votingOpensOn.
    if (!isVotingOpen(festival)) {
      toast(`Voting opens ${festival.votingOpensOn} — add your ${festival.entryNoun ?? 'pick'} until then.`);
      return;
    }
    const next = nextScore(myVote, festival);
    if (next > 0 && atPickLimit) {
      toast(`You can vote for up to ${festival.maxPicks} — tap one of yours to free a vote.`);
      return;
    }
    washDataRef.current = null;
    onVoteChange(id, next); // optimistic
    setSaving(true);
    try {
      await saveVote({ groupId, memberKey, memberDisplayName, id, score: next });
    } catch (e) {
      onVoteChange(id, myVote); // revert
      if (e.offline) {
        toast("You're offline — votes can't be saved right now.");
      } else if (e.message === 'not_a_member') {
        onNotMember?.();
      } else if (e.data?.error === 'festival_ended') {
        toast('Voting is closed — this festival has ended.');
      } else if (e.data?.error === 'voting_not_open') {
        toast(`Voting opens ${festival.votingOpensOn}.`);
      } else if (e.data?.error === 'too_many_picks') {
        toast(`You can vote for up to ${festival.maxPicks} — tap one of yours to free a vote.`);
      } else {
        toast(`Save failed: ${e.message}`);
      }
    } finally {
      setSaving(false);
    }
  }, [myVote, saving, online, id, groupId, memberKey, memberDisplayName, onVoteChange, onNotMember, atPickLimit, festival]);

  // Long-press
  const longPressTimer = useRef(null);
  const longPressFired = useRef(false);

  const startLongPress = useCallback(() => {
    longPressFired.current = false;
    longPressTimer.current = setTimeout(() => {
      longPressFired.current = true;
      onLongPress(id, artist, artists);
    }, 500);
  }, [id, artist, artists, onLongPress]);

  const cancelLongPress = useCallback(() => {
    clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
  }, []);

  const handlePointerUp = useCallback(() => {
    cancelLongPress();
  }, [cancelLongPress]);

  // The click that ends a long press is swallowed here, at click time. Reading
  // longPressFired at render time instead (onClick={fired ? undefined : …})
  // left a memoized block with no click handler whenever it re-rendered
  // mid-long-press, and it stayed dead until some prop change re-rendered it.
  const handleTap = useCallback(() => {
    if (longPressFired.current) {
      longPressFired.current = false;
      return;
    }
    handleClick();
  }, [handleClick]);

  return { washDataRef, saving, online, ended, handleTap, startLongPress, cancelLongPress, handlePointerUp };
}

// Word-by-word markup so fitWords can shrink an individual overlong word
// without rescaling the whole name — shared by every act block.
export function ArtistName({ name }) {
  return (
    <span className="artist-name">
      {name.split(/\s+/).map((word, j) => (
        <React.Fragment key={j}>
          {j > 0 ? ' ' : null}
          <span className="word">{word}</span>
        </React.Fragment>
      ))}
    </span>
  );
}

// LineupBlock-only: in the untimed lineup data (shared/festivals/*.js,
// buildUntimedDay), a multi-artist entry only ever comes from an explicit
// `[stageId, [name1, name2]]` B2B tuple in the source flyer data — so "b2b"
// between names is always accurate there. ShowBlock (timed data) doesn't use
// this — its multi-artist blocks can also come from mergeSimultaneous
// coincidentally merging two different, unrelated acts that just share a
// time slot (e.g. one DJ billed under two different stage names for the
// same set), where "b2b" would misdescribe what's actually being shown.
export function ArtistNames({ names }) {
  return names.map((name, i) => (
    <React.Fragment key={i}>
      {i > 0 && <span className="artist-b2b">b2b</span>}
      <ArtistName name={name} />
    </React.Fragment>
  ));
}
