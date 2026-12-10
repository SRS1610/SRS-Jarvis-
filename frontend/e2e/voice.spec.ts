import { expect, test, type Jarvis } from "./fixtures";
import { fakeMicrophone, fakeVoice } from "./voice-stubs";
import type { Page } from "@playwright/test";

// The browser's speech engines are replaced by stand-ins (see voice-stubs.ts); everything from
// the microphone button to the captions is the app's own code.
test.use({ spoken: true });

const captions = (page: Page) => page.getByTestId("captions").first();
const spoken = (page: Page) => page.evaluate(() => window.__spoken);
const voiceBusy = (page: Page) => page.evaluate(() => (window.speechSynthesis as unknown as { speaking: boolean }).speaking);
const squash = (text: string) => text.replace(/\s+/g, " ").trim();
const lastReply = (jarvis: Jarvis) => jarvis.log.locator("p.whitespace-pre-wrap").last();

/** Type a request and return as soon as Jarvis has started to answer aloud. */
async function askAloud(jarvis: Jarvis, text: string): Promise<void> {
  await jarvis.input.fill(text);
  await jarvis.input.press("Enter");
  await expect(jarvis.status("Speaking")).toBeVisible({ timeout: 15_000 });
}

test.describe("voice", () => {
  test("hold Space and ask “What needs my reply today?”: the answer is spoken, captioned, and shown as the same messages", async ({ jarvis, page }) => {
    await page.addInitScript(fakeMicrophone);
    await page.addInitScript(fakeVoice, 30);
    await jarvis.open("/");
    const waiting = (await jarvis.api<{ items: { sender_name: string }[] }>("GET", "/items?filter=needs_reply")).items;

    await page.keyboard.down("Space");
    await expect(jarvis.status("Listening")).toBeVisible();
    await expect(captions(page)).toContainText("I am listening");
    // Words appear as they are heard.
    await page.evaluate(() => window.__hear("What needs my reply", false));
    await expect(captions(page)).toContainText("What needs my reply");
    await page.evaluate(() => window.__hear("What needs my reply today?"));
    await page.keyboard.up("Space");

    await expect(jarvis.status("Speaking")).toBeVisible({ timeout: 15_000 });
    // The sentence being spoken is the caption on screen.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const said = window.__spoken.at(-1) ?? "";
          const shown = document.querySelector("[data-testid='captions']")?.textContent ?? "";
          return said.length > 0 && shown.includes(said);
        }),
      )
      .toBe(true);
    await jarvis.replied();
    await expect(jarvis.status("Ready")).toBeVisible();

    // What was heard is kept as text, and what was spoken is exactly what is written.
    await expect(jarvis.log.getByText("What needs my reply today?", { exact: true })).toBeVisible();
    const written = squash(await lastReply(jarvis).innerText());
    expect(squash((await spoken(page)).join(" "))).toBe(written);
    expect(written).toContain(`${waiting.length} messages need a reply`);
    // The same messages are there as cards.
    for (const item of waiting.slice(0, 4)) await expect(jarvis.log.getByText(item.sender_name).first()).toBeVisible();
    await expect(jarvis.log.getByRole("link", { name: `All ${waiting.length} in the inbox` })).toBeVisible();
  });

  test("the microphone button: tap to start, tap again to send", async ({ jarvis, page }) => {
    await page.addInitScript(fakeMicrophone);
    await page.addInitScript(fakeVoice, 12);
    await jarvis.open("/");
    await page.getByRole("button", { name: /^Talk to Jarvis/ }).click();
    const live = page.getByRole("button", { name: "Stop listening" });
    await expect(live).toHaveAttribute("aria-pressed", "true");
    await expect(jarvis.status("Listening")).toBeVisible();
    await page.evaluate(() => window.__hear("Brief me"));
    await live.click();
    await expect(jarvis.log.getByText("Brief me", { exact: true })).toBeVisible();
    await expect(jarvis.status("Speaking")).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await expect(jarvis.status("Ready")).toBeVisible();
  });

  test("Esc and the Stop button silence Jarvis at once; the words stay in the conversation", async ({ jarvis, page }) => {
    await page.addInitScript(fakeVoice, 60);
    await jarvis.open("/");

    await askAloud(jarvis, "Brief me");
    await expect(page.getByRole("button", { name: "Stop Jarvis" })).toBeVisible();
    expect(await voiceBusy(page)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(jarvis.status("Ready")).toBeVisible();
    expect(await voiceBusy(page)).toBe(false);
    await expect(page.getByRole("button", { name: "Stop Jarvis" })).toHaveCount(0);
    // Stop means stop: the caption goes too, and no further sentence starts.
    await expect(captions(page)).toContainText("to talk");
    const said = (await spoken(page)).length;
    await page.waitForTimeout(1200);
    expect((await spoken(page)).length).toBe(said);
    expect(squash(await lastReply(jarvis).innerText()).split(" ").length).toBeGreaterThan(20);

    await askAloud(jarvis, "What needs a reply?");
    await page.getByRole("region", { name: "Jarvis", exact: true }).getByRole("button", { name: /^Stop/ }).click();
    await expect(jarvis.status("Ready")).toBeVisible();
    expect(await voiceBusy(page)).toBe(false);
  });

  test("barge-in: when the owner starts to talk, Jarvis stops and listens", async ({ jarvis, page }) => {
    await page.addInitScript(fakeMicrophone);
    await page.addInitScript(fakeVoice, 60);
    await jarvis.open("/");
    await askAloud(jarvis, "Brief me");
    const cancelled = await page.evaluate(() => window.__cancelled);

    await page.locator("#main").focus();
    await page.keyboard.down("Space");
    await expect(jarvis.status("Listening")).toBeVisible();
    expect(await voiceBusy(page)).toBe(false);
    expect(await page.evaluate(() => window.__cancelled)).toBeGreaterThan(cancelled);
    await page.evaluate(() => window.__hear("What needs a reply?"));
    await page.keyboard.up("Space");

    await expect(jarvis.log.getByText("What needs a reply?", { exact: true })).toBeVisible();
    await expect(jarvis.log.getByText("Searched your inbox")).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await expect(jarvis.status("Ready")).toBeVisible();
  });

  test("an answer that runs past 20 seconds offers a pause; Pause holds the voice and Resume carries on", async ({ jarvis, page }) => {
    test.slow();
    await page.addInitScript(fakeVoice, 120);
    await jarvis.open("/");
    await askAloud(jarvis, "Brief me");
    const stage = page.getByRole("region", { name: "Jarvis", exact: true });
    // Pause is there from the start; after 20 seconds of speech Jarvis points it out.
    await expect(stage.getByRole("button", { name: "Pause" })).toBeVisible();
    await expect(stage.getByText("This is a long answer.")).toHaveCount(0);
    await expect(stage.getByText("This is a long answer.")).toBeVisible({ timeout: 45_000 });

    await stage.getByRole("button", { name: "Pause" }).click();
    await expect(stage.getByRole("button", { name: "Resume" })).toBeVisible();
    expect(await page.evaluate(() => (window.speechSynthesis as unknown as { paused: boolean }).paused)).toBe(true);
    const held = await captions(page).innerText();
    const count = (await spoken(page)).length;
    await page.waitForTimeout(2500);
    // Nothing moves while paused: same caption, no new sentence.
    expect(await captions(page).innerText()).toBe(held);
    expect((await spoken(page)).length).toBe(count);

    await stage.getByRole("button", { name: "Resume" }).click();
    await expect(stage.getByRole("button", { name: "Pause" })).toBeVisible();
    expect(await page.evaluate(() => (window.speechSynthesis as unknown as { paused: boolean }).paused)).toBe(false);
    await page.keyboard.press("Escape");
    await expect(jarvis.status("Ready")).toBeVisible();
  });

  test("text-only mode: nothing is spoken, the answer is captioned and written, and the choice is remembered", async ({ jarvis, page }) => {
    await page.addInitScript(fakeVoice, 12);
    await jarvis.open("/");
    await page.getByRole("button", { name: "Turn the voice off (text only)" }).click();
    await expect(page.getByText("Voice off").first()).toBeVisible();
    await jarvis.ask("What needs a reply?");
    expect(await spoken(page)).toHaveLength(0);
    await expect(captions(page)).toContainText(/\w+/);
    await expect(lastReply(jarvis)).toContainText("need a reply");
    await expect.poll(async () => (await jarvis.api<{ owner: { prefs: { voice: { muted: boolean } } } }>("GET", "/auth/me")).owner.prefs.voice.muted).toBe(true);

    await page.reload();
    await expect(jarvis.status("Ready")).toBeVisible({ timeout: 30_000 });
    const off = page.getByRole("button", { name: /^Voice is off/ });
    await expect(off).toHaveAttribute("aria-pressed", "true");
    await off.click();
    await askAloud(jarvis, "What needs a reply?");
    expect((await spoken(page)).length).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
  });

  test("hands-free: a pause ends the sentence, and the microphone reopens when Jarvis has finished", async ({ jarvis, page }) => {
    await page.addInitScript(fakeMicrophone);
    await page.addInitScript(fakeVoice, 12);
    await jarvis.open("/");
    await page.getByRole("button", { name: "Turn on hands-free conversation" }).click();
    await expect(jarvis.status("Listening")).toBeVisible();
    await expect(page.getByText("Hands-free", { exact: true }).first()).toBeVisible();
    expect(await page.evaluate(() => window.__micOpened)).toBe(1);

    // No key is held and none is pressed: the sentence is sent after a moment of silence.
    await page.evaluate(() => window.__hear("What needs a reply?"));
    await expect(jarvis.log.getByText("What needs a reply?", { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(jarvis.log.getByText("Searched your inbox")).toBeVisible({ timeout: 15_000 });
    await expect(jarvis.status("Listening")).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => window.__micOpened)).toBe(2);

    await page.getByRole("button", { name: /^Hands-free is on/ }).click();
    await expect(jarvis.status("Ready")).toBeVisible();
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => window.__micOpened)).toBe(2);
  });

  test("a device with no voice still gets the whole answer, as captions, and is told why", async ({ jarvis, page }) => {
    // No stand-in voice here: headless Chromium has none, which is exactly the case.
    await jarvis.open("/");
    await jarvis.input.fill("What needs a reply?");
    await jarvis.input.press("Enter");
    await expect(page.getByText("This device has no voice available. Captions only.").first()).toBeVisible({ timeout: 15_000 });
    await expect(jarvis.status("Speaking")).toBeVisible();
    const first = await captions(page).innerText();
    expect(first).toMatch(/\w+/);
    // Captions keep the pace of speech: the next sentence replaces the first.
    await expect.poll(async () => captions(page).innerText(), { timeout: 20_000 }).not.toBe(first);
    await page.keyboard.press("Escape");
    await expect(jarvis.status("Ready")).toBeVisible();
    await expect(lastReply(jarvis)).toContainText("need a reply");
  });

  test("a blocked microphone is explained, and typing still works", async ({ jarvis, page }) => {
    await page.addInitScript(fakeMicrophone, "not-allowed");
    await page.addInitScript(fakeVoice, 12);
    await jarvis.open("/");
    await page.getByRole("button", { name: /^Talk to Jarvis/ }).click();
    await expect(jarvis.toast("The microphone is blocked for this site. Allow it in the browser's site settings, or type instead.")).toBeVisible();
    await expect(jarvis.status("Ready")).toBeVisible();
    await askAloud(jarvis, "What needs a reply?");
    await page.keyboard.press("Escape");
  });

  test("the voice settings: speed is used, and a sample is spoken and captioned", async ({ jarvis, page }) => {
    await page.addInitScript(fakeVoice, 20);
    await jarvis.open("/settings");
    const speed = page.getByRole("slider", { name: "Speaking speed" });
    await speed.focus();
    await speed.press("ArrowRight");
    await expect.poll(async () => (await jarvis.api<{ owner: { prefs: { voice: { rate: number } } } }>("GET", "/auth/me")).owner.prefs.voice.rate).toBeCloseTo(1.1, 5);
    await page.getByRole("button", { name: "Play a sample" }).click();
    await expect.poll(() => spoken(page)).toContainEqual(expect.stringContaining("This is how I sound."));
    await expect(captions(page)).toContainText("This is how I sound.");
    await page.keyboard.press("Escape");
    await expect(captions(page)).not.toContainText("This is how I sound.");
  });
});
