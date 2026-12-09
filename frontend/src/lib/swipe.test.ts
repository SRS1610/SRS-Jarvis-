import { afterEach, describe, expect, it, vi } from "vitest";
import { ownsSidewaysTouch, SWIPE_DISTANCE, SWIPE_MS, swipeDirection } from "./swipe";

describe("swipeDirection", () => {
  it("moves to the next panel when the finger goes left, and back when it goes right", () => {
    expect(swipeDirection(-80, 5, 200)).toBe(1);
    expect(swipeDirection(80, -5, 200)).toBe(-1);
    expect(swipeDirection(-SWIPE_DISTANCE, 0, SWIPE_MS)).toBe(1);
  });

  it("ignores a nudge, a slow drag and a scroll that wandered sideways", () => {
    expect(swipeDirection(-(SWIPE_DISTANCE - 1), 0, 200)).toBe(0);
    expect(swipeDirection(-200, 0, SWIPE_MS + 1)).toBe(0);
    expect(swipeDirection(-80, 60, 200)).toBe(0);
    expect(swipeDirection(-80, -60, 200)).toBe(0);
    expect(swipeDirection(0, 300, 200)).toBe(0);
  });
});

/** Just enough of an element for the walk up the tree. */
function el(over: { matches?: boolean; scrollWidth?: number; clientWidth?: number; overflowX?: string; parent?: object | null } = {}) {
  return {
    matches: () => over.matches ?? false,
    scrollWidth: over.scrollWidth ?? 100,
    clientWidth: over.clientWidth ?? 100,
    overflowX: over.overflowX ?? "visible",
    parentElement: over.parent ?? null,
  };
}

describe("ownsSidewaysTouch", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = () => vi.stubGlobal("getComputedStyle", (e: { overflowX: string }) => ({ overflowX: e.overflowX }));

  it("leaves text fields and sliders alone", () => {
    stub();
    const root = el();
    const field = el({ matches: true, parent: root });
    const inside = el({ parent: field });
    expect(ownsSidewaysTouch(inside as unknown as Element, root as unknown as Element)).toBe(true);
  });

  it("leaves a strip that scrolls sideways alone, but not one that merely overflows", () => {
    stub();
    const root = el();
    const strip = el({ scrollWidth: 400, clientWidth: 300, overflowX: "auto", parent: root });
    const chip = el({ parent: strip });
    expect(ownsSidewaysTouch(chip as unknown as Element, root as unknown as Element)).toBe(true);
    const clipped = el({ scrollWidth: 400, clientWidth: 300, overflowX: "hidden", parent: root });
    expect(ownsSidewaysTouch(el({ parent: clipped }) as unknown as Element, root as unknown as Element)).toBe(false);
  });

  it("lets a touch on ordinary content change the panel, and stops looking at the panel's edge", () => {
    stub();
    // The panel itself scrolls sideways on some layouts; only what is inside it counts.
    const root = el({ scrollWidth: 900, clientWidth: 300, overflowX: "auto" });
    const text = el({ parent: el({ parent: root }) });
    expect(ownsSidewaysTouch(text as unknown as Element, root as unknown as Element)).toBe(false);
    expect(ownsSidewaysTouch(null, root as unknown as Element)).toBe(false);
  });
});
