// Sideways swipes between panels on a touch screen. The tabs above the panels do the same job
// with a tap, so nothing depends on the gesture.

/** How far the finger has to travel, in CSS pixels, before a movement counts as a swipe. */
export const SWIPE_DISTANCE = 56;
/** A swipe is one movement: a finger that takes longer than this is resting, reading or selecting. */
export const SWIPE_MS = 1000;

/**
 * Which way to move for a finger that travelled (dx, dy) in `ms` milliseconds:
 * 1 for the next panel (finger moved left), -1 for the previous one, 0 for no swipe.
 */
export function swipeDirection(dx: number, dy: number, ms: number): -1 | 0 | 1 {
  if (ms > SWIPE_MS) return 0;
  if (Math.abs(dx) < SWIPE_DISTANCE) return 0;
  // Mostly sideways: a diagonal drag is a scroll that wandered.
  if (Math.abs(dx) < Math.abs(dy) * 1.6) return 0;
  return dx < 0 ? 1 : -1;
}

/**
 * True when the touch started on something that uses sideways movement itself: a text field,
 * a slider, or a strip that scrolls horizontally. Swiping there must not change the panel.
 */
export function ownsSidewaysTouch(target: Element | null, root: Element): boolean {
  for (let el = target; el && el !== root; el = el.parentElement) {
    if (el.matches("input, textarea, select, [contenteditable='true'], [role='slider']")) return true;
    if (el.scrollWidth > el.clientWidth + 1) {
      const overflow = getComputedStyle(el).overflowX;
      if (overflow === "auto" || overflow === "scroll") return true;
    }
  }
  return false;
}
