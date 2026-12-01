/*
 * Marks each .day-heading with `data-stuck` while it's pinned at the top of
 * the viewport, so styles.css can extend it upward over the strip mobile
 * Safari paints behind the status bar (see `.day-heading[data-stuck]`).
 * A data attribute rather than a class so React re-renders never clear it.
 */
function update() {
  for (const el of document.querySelectorAll('.day-heading')) {
    const { top, bottom } = el.getBoundingClientRect();
    // A stuck heading sits at top 0; once its day scrolls away it rides up
    // past the top, and the buffer above it is then off-screen anyway.
    const stuck = top <= 0.5 && bottom > 0 && window.scrollY > 0;
    if (stuck) el.setAttribute('data-stuck', '');
    else el.removeAttribute('data-stuck');
  }
}

let queued = false;
function schedule() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; update(); });
}

export function watchStuckHeadings() {
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  schedule();
}
