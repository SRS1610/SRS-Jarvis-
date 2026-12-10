// Keeping the keyboard focus somewhere sensible when the control that held it goes away.
//
// Confirming a card removes its buttons; closing a dialog that was opened from code leaves the
// browser with nothing to return to. In both cases the focus would fall back to the top of the
// page, and a keyboard or screen-reader user would have to find their place again.

/** The places focus can rest: the nearest card, list row, section or landmark that is still there. */
const LANDING = "article, section, [role='region'], [role='dialog'], main, aside, nav";

/** An element and the path above it, so a place nearby can still be found once it is gone. */
export interface Anchor {
  el: HTMLElement;
  path: HTMLElement[];
}

export function anchor(el: Element | null): Anchor | null {
  if (!(el instanceof HTMLElement) || el === document.body) return null;
  const path: HTMLElement[] = [];
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) path.push(p);
  return { el, path };
}

/**
 * Put the focus back on the element, or on the closest surviving place around it.
 * Returns false when there is nowhere to put it.
 */
export function restore(a: Anchor | null): boolean {
  if (!a) return false;
  if (a.el.isConnected && !a.el.matches(":disabled")) {
    a.el.focus();
    if (document.activeElement === a.el) return true;
  }
  const alive = a.path.find((p) => p.isConnected);
  const place = alive?.closest<HTMLElement>(LANDING);
  if (!place) return false;
  // A container is not a tab stop: it only takes the focus when handed it here.
  if (!place.hasAttribute("tabindex")) place.tabIndex = -1;
  // It is around where the owner already was, so nothing needs to scroll.
  place.focus({ preventScroll: true });
  return document.activeElement === place;
}

/**
 * Watch for the focused control being removed from the page, and hand the focus to the nearest
 * surviving place. Returns the function that stops watching.
 */
export function keepFocus(): () => void {
  let last: Anchor | null = null;
  const onFocus = (e: FocusEvent) => {
    last = anchor(e.target as Element | null);
  };
  const observer = new MutationObserver(() => {
    if (!last || last.el.isConnected) return;
    const lost = last;
    last = null;
    // Anything that moves the focus on purpose (a closing dialog, a form handing it back) goes first.
    window.setTimeout(() => {
      const active = document.activeElement;
      if (!active || active === document.body) restore(lost);
    }, 60);
  });
  document.addEventListener("focusin", onFocus);
  observer.observe(document.body, { childList: true, subtree: true });
  return () => {
    document.removeEventListener("focusin", onFocus);
    observer.disconnect();
  };
}
