import type { Page } from "@playwright/test";
import { accessibility, expect, test } from "./fixtures";

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** A one-finger drag, sent the way the device sends it. */
async function swipe(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, ms = 120): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const steps = 6;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }] });
    await page.waitForTimeout(ms / steps);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test.describe("on a phone", () => {
  // Phones have graphics chips, so an owner sees the living portrait there: test with it.
  test.use({ portrait: "living" });

  test("Today: the avatar takes the top 45%, the tabs sit below it, and the dock stays at the bottom", async ({ jarvis, page }) => {
    await jarvis.open("/");
    const view = page.viewportSize()!;
    const stage = (await page.getByRole("region", { name: "Jarvis", exact: true }).boundingBox())!;
    const tabs = (await page.getByRole("tablist", { name: "Jarvis panel" }).boundingBox())!;
    const input = (await jarvis.input.boundingBox())!;

    expect(stage.width).toBeCloseTo(view.width, 0);
    expect(stage.height / view.height).toBeGreaterThan(0.42);
    expect(stage.height / view.height).toBeLessThan(0.48);
    expect(tabs.y).toBeGreaterThanOrEqual(stage.y + stage.height - 1);
    // The dock is pinned to the bottom edge, whatever the panel above it holds.
    expect(input.y + input.height).toBeLessThanOrEqual(view.height);
    expect(input.y + input.height).toBeGreaterThan(view.height - 40);
    await expect(page.getByRole("list", { name: "Quick requests" }).getByRole("button", { name: "Brief me" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Talk to Jarvis/ })).toBeVisible();
    expect(await sideways(page)).toBe(0);
    await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
    expect(await accessibility(page)).toEqual([]);
  });

  test("the tabs under the avatar follow a sideways swipe, and ignore an up-and-down one", async ({ jarvis, page }) => {
    await jarvis.open("/");
    const selected = page.getByRole("tab", { selected: true });
    await expect(selected).toHaveText(/^Now/);
    const panel = (await page.getByRole("tabpanel").first().boundingBox())!;
    const y = Math.round(panel.y + panel.height / 2);

    await swipe(page, { x: 320, y }, { x: 70, y: y + 8 });
    await expect(selected).toHaveText("Conversation");
    await swipe(page, { x: 320, y }, { x: 70, y });
    await expect(selected).toHaveText("Conversation");
    await swipe(page, { x: 200, y: y - 40 }, { x: 212, y: y + 70 });
    await expect(selected).toHaveText("Conversation");
    await swipe(page, { x: 70, y }, { x: 320, y: y - 6 });
    await expect(selected).toHaveText(/^Now/);
    expect(await sideways(page)).toBe(0);
  });

  test("the menu reaches every screen and holds the voice switches", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await page.getByRole("button", { name: "Open the menu" }).click();
    const menu = page.getByRole("dialog", { name: "Menu" });
    await expect(menu.getByRole("navigation", { name: "Main" }).getByRole("link")).toHaveText(["Today", "Inbox", "Calendar", "Plan", "Insights", "Connections", "Settings"]);
    await expect(menu.getByRole("switch", { name: "Spoken replies" })).toBeVisible();
    await expect(menu.getByRole("switch", { name: "Hands-free" })).toBeVisible();
    expect(await accessibility(page)).toEqual([]);
    await menu.getByRole("link", { name: "Plan" }).click();
    await expect(page).toHaveURL(/\/plan$/);
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: "Plan" })).toBeVisible();
  });

  test("away from Today, the round Jarvis button opens a sheet with the avatar, the conversation and the dock", async ({ jarvis, page }) => {
    await jarvis.open("/plan");
    const button = page.getByRole("button", { name: /^Open Jarvis\. Ready/ });
    await expect(button).toBeVisible();
    await button.tap();
    const sheet = page.getByRole("dialog", { name: "Jarvis" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("status").filter({ hasText: /^Ready$/ })).toBeVisible();
    await expect(sheet.getByRole("tablist", { name: "Jarvis panel" })).toBeVisible();
    expect(await accessibility(page)).toEqual([]);

    await sheet.getByRole("button", { name: "What needs a reply?" }).tap();
    await expect(sheet.getByRole("button", { name: "Stop Jarvis" })).toHaveCount(0, { timeout: 30_000 });
    await expect(sheet.getByRole("log", { name: "Conversation with Jarvis" }).getByText("Searched your inbox")).toBeVisible();
    expect(await sideways(page)).toBe(0);

    await sheet.getByRole("button", { name: "Close Jarvis" }).last().tap();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Top priorities" })).toBeVisible();
  });

  test("a draft asked for from a message opens the sheet, and Confirm works by touch", async ({ jarvis, page }) => {
    await jarvis.open("/inbox");
    await page.getByRole("link", { name: /Maria Santos/ }).first().tap();
    const message = page.getByRole("article", { name: /Contract renewal/ });
    await expect(message.getByRole("link", { name: "Back to the list" })).toBeVisible();
    await message.getByRole("button", { name: "Draft a reply" }).tap();
    const sheet = page.getByRole("dialog", { name: "Jarvis" });
    await expect(sheet).toBeVisible();
    const card = jarvis.card(/^Send email/, sheet);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.getByRole("button", { name: "Confirm" }).tap();
    await page.getByRole("dialog", { name: "Your first email through Jarvis" }).getByRole("button", { name: "Yes, send email" }).tap();
    await expect(jarvis.toast(/Email sent/)).toBeVisible();
    expect((await jarvis.actions()).find((a) => a.type === "send_email")?.status).toBe("executed");
  });

  for (const [name, path] of [["Inbox", "/inbox"], ["Calendar", "/calendar"], ["Plan", "/plan"], ["Insights", "/insights"], ["Connections", "/connections"], ["Settings", "/settings"]] as const) {
    test(`${name}: fits the screen and passes the accessibility rules`, async ({ jarvis, page }) => {
      await jarvis.open(path);
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await expect(page.locator("#main [aria-hidden='true'].animate-pulse")).toHaveCount(0);
      expect(await sideways(page)).toBe(0);
      expect(await accessibility(page)).toEqual([]);
      // The dock is still there, without the quick requests (they are one tap away, in the sheet).
      await expect(jarvis.input).toBeVisible();
      await expect(page.getByRole("list", { name: "Quick requests" })).toHaveCount(0);
    });
  }
});
