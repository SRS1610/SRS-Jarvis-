import { expect, test } from "./fixtures";
import { fakeVoice } from "./voice-stubs";

test.describe("the avatar", () => {
  test.use({ portrait: "living" });

  test("the living portrait loads after the page, reports its frame rate, and never blocks the screen", async ({ jarvis, page }) => {
    await jarvis.open("/");
    const avatar = page.locator("[data-avatar]").first();
    // The page is usable before the portrait is: status and dock are there while it loads.
    await expect(jarvis.input).toBeEnabled();
    await expect(avatar).toHaveAttribute("data-avatar", "3d", { timeout: 60_000 });
    await expect(avatar.locator("canvas").first()).toBeAttached();
    await expect.poll(() => page.evaluate(() => window.__jarvisAvatar?.fps ?? 0), { timeout: 20_000 }).toBeGreaterThan(0);
    const stats = await page.evaluate(() => window.__jarvisAvatar!);
    // Desktop aims for 60 frames a second. The quality is the fixed one, at its full resolution.
    expect(stats.target).toBe(60);
    expect(stats.tier).toBe("low");
    expect(stats.dpr).toBe(1);
    await expect(avatar).not.toHaveAttribute("data-stand-in");
    // It is a picture: assistive technology meets one image called Jarvis, not a canvas, and it takes no clicks.
    await expect(page.getByRole("img", { name: "Jarvis" }).first()).toBeVisible();
    expect(await avatar.locator("canvas").first().evaluate((c) => c.closest("[aria-hidden='true']") !== null)).toBe(true);
    expect(await avatar.locator("canvas").first().evaluate((c) => getComputedStyle(c).pointerEvents)).toBe("none");
  });

  test("its state is always said in words: ready, thinking, speaking, and back", async ({ jarvis, page }) => {
    await page.addInitScript(fakeVoice, 40);
    await jarvis.api("PATCH", "/settings", { prefs: { voice: { provider: "auto", voice_id: "", muted: false, hands_free: false, rate: 1 } } });
    await jarvis.open("/");
    const seen: string[] = [];
    await page.exposeFunction("__state", (s: string) => {
      if (seen.at(-1) !== s) seen.push(s);
    });
    await page.evaluate(() => {
      const pill = [...document.querySelectorAll("[role='status']")].find((n) => /^(Ready|Starting up)$/.test(n.textContent ?? ""))!;
      const report = () => void (window as unknown as { __state: (s: string) => void }).__state(pill.textContent ?? "");
      new MutationObserver(report).observe(pill, { childList: true, characterData: true, subtree: true });
      report();
    });
    await jarvis.input.fill("What needs a reply?");
    await jarvis.input.press("Enter");
    await jarvis.replied();
    await expect(jarvis.status("Ready")).toBeVisible();
    await expect.poll(() => seen.join(" > ")).toBe("Ready > Thinking > Speaking > Ready");
  });

  test("one avatar for the whole app: the same canvas moves with the owner from Today to the other screens", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await expect(page.locator("[data-avatar='3d']")).toBeVisible({ timeout: 60_000 });
    await page.evaluate(() => document.querySelector("[data-avatar] canvas")!.setAttribute("data-mark", "same"));
    await jarvis.go("Inbox");
    await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
    const tile = page.getByRole("complementary").getByRole("region", { name: "Jarvis", exact: true });
    await expect(tile.locator("canvas[data-mark='same']")).toBeVisible();
    await expect(page.locator("[data-avatar]")).toHaveCount(1);
    await jarvis.go("Jarvis, today");
    await expect(page.locator("#main canvas[data-mark='same']")).toBeVisible();
  });

  test("without WebGL the simple portrait takes over and everything else works the same", async ({ jarvis, page }) => {
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        if (/webgl/i.test(type)) return null;
        return (original as (...a: unknown[]) => unknown).call(this, type, ...rest);
      } as typeof original;
    });
    await jarvis.open("/");
    const avatar = page.locator("[data-avatar]").first();
    await expect(avatar).toHaveAttribute("data-avatar", "2d");
    await expect(avatar).toHaveAttribute("data-stand-in", "no-webgl");
    await expect(avatar).toBeVisible();
    await jarvis.ask("What needs a reply?");
    await expect(jarvis.log.getByText("Searched your inbox")).toBeVisible();
    await expect(page.getByTestId("captions").first()).toContainText(/\w+/);
    await expect(avatar).toHaveAttribute("data-avatar", "2d");
  });

  test("the look is the owner's choice: living portrait, simple portrait or voice ring", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    const avatar = page.locator("[data-avatar]").first();
    await expect(avatar).toHaveAttribute("data-avatar", "3d", { timeout: 60_000 });
    await page.locator("#look").getByText("Voice ring", { exact: true }).click();
    await expect(avatar).toHaveAttribute("data-avatar", "minimal");
    await expect(page.getByLabel("Portrait quality on this device")).toHaveCount(0);
    await page.locator("#look").getByText("Simple portrait", { exact: true }).click();
    await expect(avatar).toHaveAttribute("data-avatar", "2d");
    await page.locator("#look").getByText("Living portrait", { exact: true }).click();
    await expect(avatar).toHaveAttribute("data-avatar", "3d", { timeout: 60_000 });

    // Another quality can be fixed on this device, and is used at once.
    await expect(page.getByLabel("Portrait quality on this device")).toHaveValue("low");
    await page.getByLabel("Portrait quality on this device").selectOption("medium");
    await expect.poll(() => page.evaluate(() => window.__jarvisAvatar?.tier), { timeout: 20_000 }).toBe("medium");
    expect(await page.evaluate(() => localStorage.getItem("jarvis-avatar-quality"))).toBe("medium");
    await expect(avatar).toHaveAttribute("data-avatar", "3d", { timeout: 60_000 });
  });

  test("reduced motion: the device's setting and the app's own switch both calm the interface", async ({ jarvis, page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await jarvis.open("/settings");
    // With the device asking for less motion, animations do not run (they are cut to nothing).
    const duration = () =>
      page.evaluate(() => {
        const probe = document.createElement("div");
        probe.className = "animate-pulse";
        document.body.appendChild(probe);
        const d = getComputedStyle(probe).animationDuration;
        probe.remove();
        return parseFloat(d) * (d.endsWith("ms") ? 1 : 1000);
      });
    expect(await duration()).toBeLessThan(1);

    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect(await duration()).toBeGreaterThan(100);
    await page.getByRole("switch", { name: "Reduce motion" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-motion", "reduced");
    expect(await duration()).toBeLessThan(1);
    await expect.poll(async () => (await jarvis.api<{ owner: { prefs: { reduced_motion: boolean } } }>("GET", "/auth/me")).owner.prefs.reduced_motion).toBe(true);
  });
});

test.describe("the avatar where graphics are slow", () => {
  // Quality on "automatic", which is how the app starts on every device.

  test("with no graphics chip the simple portrait stands in, Settings says why, and a fixed quality brings the living one back", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    const avatar = page.locator("[data-avatar]").first();
    const look = page.locator("#look");
    const quality = page.getByLabel("Portrait quality on this device");
    // The owner's choice is still the living portrait; this machine gets the simple one, and no canvas is started.
    await expect(avatar).toHaveAttribute("data-avatar", "2d");
    await expect(avatar).toHaveAttribute("data-stand-in", "software");
    await expect(page.locator("canvas")).toHaveCount(0);
    await expect(quality).toHaveValue("auto");
    await expect(look.getByText("Simple portrait in use")).toBeVisible();
    await expect(look.getByText(/without a graphics chip.*choose a fixed quality/i)).toBeVisible();

    await quality.selectOption("low");
    await expect(avatar).toHaveAttribute("data-avatar", "3d", { timeout: 60_000 });
    await expect(avatar).not.toHaveAttribute("data-stand-in");
    await expect(look.getByText("Measured on this device")).toBeVisible();
    await expect(look.getByText(/\d+ frames per second \(target 60\), low quality/)).toBeVisible({ timeout: 20_000 });

    await quality.selectOption("auto");
    await expect(avatar).toHaveAttribute("data-stand-in", "software");
    await expect(avatar).toHaveAttribute("data-avatar", "2d");
    await expect(page.locator("canvas")).toHaveCount(0);
    // Everything else is as it was: Jarvis answers, with captions.
    await jarvis.go("Jarvis, today");
    await jarvis.ask("What needs a reply?");
    await expect(jarvis.log.getByText("Searched your inbox")).toBeVisible();
    await expect(page.getByTestId("captions").first()).toContainText(/\w+/);
  });

  test("the sign-in page does the same", async ({ page }) => {
    await page.goto("/login");
    const avatar = page.locator("[data-avatar]").first();
    await expect(avatar).toHaveAttribute("data-stand-in", "software");
    await expect(avatar).toHaveAttribute("data-avatar", "2d");
    await expect(page.locator("canvas")).toHaveCount(0);
  });

  test("a graphics chip that cannot keep up: the living portrait is measured, given up, and not tried again on every page", async ({ jarvis, page }) => {
    await page.addInitScript(() => {
      // By its name this is a graphics chip…
      const real = WebGL2RenderingContext.prototype.getParameter;
      WebGL2RenderingContext.prototype.getParameter = function (this: WebGL2RenderingContext, name: number) {
        return name === 0x9246 ? "ANGLE (Test, Slow Graphics 1000)" : real.call(this, name);
      } as typeof real;
      // …and it shows eight frames a second at the very most, whatever is asked of it.
      let waiting: [number, FrameRequestCallback][] = [];
      let ids = 0;
      window.requestAnimationFrame = (callback) => {
        ids += 1;
        waiting.push([ids, callback]);
        return ids;
      };
      window.cancelAnimationFrame = (id) => {
        waiting = waiting.filter(([n]) => n !== id);
      };
      setInterval(() => {
        const frame = waiting;
        waiting = [];
        const now = performance.now();
        for (const [, callback] of frame) callback(now);
      }, 125);
    });
    await jarvis.open("/settings");
    const avatar = page.locator("[data-avatar]").first();
    const look = page.locator("#look");
    // It starts, like on any graphics chip…
    await expect(avatar).toHaveAttribute("data-avatar", "3d", { timeout: 60_000 });
    // …is measured at its lowest resolution too, and then hands over.
    await expect(avatar).toHaveAttribute("data-stand-in", "slow", { timeout: 30_000 });
    await expect(avatar).toHaveAttribute("data-avatar", "2d");
    await expect(page.locator("canvas")).toHaveCount(0);
    await expect(look.getByText(/reached only \d frames? per second on this device, so the simple portrait took over/)).toBeVisible();

    // The next page of the same visit does not go through that again.
    await page.reload();
    await expect(jarvis.status("Ready")).toBeVisible({ timeout: 30_000 });
    await expect(avatar).toHaveAttribute("data-stand-in", "slow");
    await expect(page.locator("canvas")).toHaveCount(0);
    await expect(look.getByText(/too slow on this device earlier in this visit/)).toBeVisible();

    // The owner can still have it: a fixed quality is used as chosen, slow or not.
    await page.getByLabel("Portrait quality on this device").selectOption("low");
    await expect(avatar).toHaveAttribute("data-avatar", "3d", { timeout: 60_000 });
    await expect(look.getByText(/\d+ frames per second \(target 60\), low quality/)).toBeVisible({ timeout: 20_000 });
    await expect(avatar).not.toHaveAttribute("data-stand-in");
  });
});
