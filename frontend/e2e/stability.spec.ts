import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { SCREENS } from "./screens";

// Nothing may jump when data arrives (D42 in DECISIONS.md). Every data request is held back a
// little, so that each loading state is really drawn, and the browser reports every element that
// moved without the owner having touched anything.

interface Moved {
  value: number;
  what: string[];
}

/** The most a screen may shift while it loads, as a layout-shift score. One line of text moving is about 0.01. */
const LIMIT = 0.001;
const HELD_BACK = 400;

/** Record layout shifts from the first paint on, and make the API slow enough for loading states to be drawn. */
async function watch(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const moved: { value: number; what: string[] }[] = [];
    Object.assign(window, { __moved: moved });
    const name = (node: Node | null): string => {
      if (!(node instanceof Element)) return String(node?.nodeName);
      const label = node.getAttribute("aria-label");
      const classes = typeof node.className === "string" ? node.className.split(/\s+/).slice(0, 3).join(".") : "";
      return `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""}${classes ? `.${classes}` : ""}${label ? `[${label.slice(0, 40)}]` : ""}`;
    };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean; sources?: { node: Node | null }[] }[]) {
        if (!entry.hadRecentInput) moved.push({ value: entry.value, what: (entry.sources ?? []).map((s) => name(s.node)) });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    // The session itself is not held back: the question is what happens while the lists load.
    if (request.method() === "GET" && !request.url().includes("/auth/me")) await new Promise((done) => setTimeout(done, HELD_BACK));
    await route.continue();
  });
}

/** What moved, as a total and as a report that says which elements. */
async function shifts(page: Page): Promise<{ total: number; report: string }> {
  // Lists that wait for one another (the pending actions wait for the plan) arrive a little later.
  await page.waitForTimeout(3 * HELD_BACK);
  const moved = await page.evaluate(() => (window as unknown as { __moved: Moved[] }).__moved);
  const total = moved.reduce((sum, m) => sum + m.value, 0);
  return { total, report: moved.map((m) => `${m.value.toFixed(4)}: ${m.what.join(", ")}`).join("\n") || "nothing moved" };
}

/**
 * The app scrolls inside its columns; the page itself never does. A page scrollbar takes width from
 * the window and pushes the drawer sideways. Text meant only for screen readers is positioned, and
 * escaped a column that was not a positioning context: it made Insights 2,307 pixels tall.
 */
async function pageOverflow(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const doc = document.scrollingElement ?? document.documentElement;
    const over = doc.scrollHeight > doc.clientHeight + 1 || doc.scrollWidth > doc.clientWidth + 1;
    return over ? `the page is ${doc.scrollWidth}x${doc.scrollHeight} in a ${doc.clientWidth}x${doc.clientHeight} window` : null;
  });
}

for (const [size, viewport] of [
  ["a desktop window", { width: 1440, height: 900 }],
  ["a phone-sized window", { width: 390, height: 844 }],
] as const) {
  test.describe(`nothing jumps while a screen loads, in ${size}`, () => {
    test.use({ viewport });

    for (const screen of SCREENS) {
      test(screen.name, async ({ jarvis, page }) => {
        await watch(page);
        await jarvis.open(screen.path);
        await expect(screen.ready(page)).toBeVisible();
        const { total, report } = await shifts(page);
        expect(total, report).toBeLessThan(LIMIT);
        expect(await pageOverflow(page)).toBeNull();
      });
    }

    test("Sign-in", async ({ page }) => {
      await watch(page);
      await page.goto("/login");
      await expect(page.getByRole("button", { name: "Open the demo workspace" })).toBeVisible();
      const { total, report } = await shifts(page);
      expect(total, report).toBeLessThan(LIMIT);
    });
  });
}
