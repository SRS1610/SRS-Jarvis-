import { expect, test } from "./fixtures";

// Argus as an app on a phone's home screen: the manifest and icons, the service worker, and the page
// it shows when Argus cannot be reached. Nothing of the owner's may end up in the worker's store.

test.describe("installable on a phone", () => {
  test("the manifest names Argus, opens full screen and is served before signing in", async ({ request }) => {
    const res = await request.get("/manifest.webmanifest");
    expect(res.status()).toBe(200);
    const m = (await res.json()) as { name: string; display: string; start_url: string; icons: { src: string; purpose: string }[] };
    expect(m.name).toBe("Argus");
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/");
    expect(m.icons.map((i) => i.purpose)).toEqual(expect.arrayContaining(["any", "maskable"]));
    for (const icon of [...m.icons.map((i) => i.src), "/apple-icon.png"]) {
      const r = await request.get(icon);
      expect(r.status(), icon).toBe(200);
      expect(r.headers()["content-type"], icon).toContain("image/png");
    }
    expect((await request.get("/sw.js")).status()).toBe(200);
    expect((await request.get("/offline.html")).status()).toBe(200);
  });

  test("the pages link the manifest and the home-screen icon", async ({ page }) => {
    await page.goto("/login");
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", /manifest\.webmanifest/);
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", /apple-icon\.png/);
    await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute("content", "Argus");
  });

  test("the service worker keeps only the app's own files, never pages or the API, and shows its own page offline", async ({ jarvis, page, context }) => {
    await jarvis.open("/inbox");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    // Once it controls the page, use the app a little so it has something to see.
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
    const stored = await page.evaluate(async () => {
      const out: string[] = [];
      for (const name of await caches.keys()) {
        for (const req of await (await caches.open(name)).keys()) out.push(new URL(req.url).pathname);
      }
      return out;
    });
    expect(stored).toContain("/offline.html");
    expect(stored.filter((p) => !/^\/(_next\/static\/|icons\/|avatar\/argus-portrait|offline\.html)/.test(p))).toEqual([]);

    await context.setOffline(true);
    await page.goto("/plan").catch(() => {});
    await expect(page.getByRole("heading", { name: "Argus is out of reach" })).toBeVisible();
    await context.setOffline(false);
    await page.getByRole("link", { name: "Try again" }).click(); // back to Today, once Argus answers again
    await expect(jarvis.status("Ready")).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/$/);
  });

  test("Settings says how to put Argus on the home screen", async ({ jarvis, page }) => {
    await jarvis.open("/settings#install");
    const panel = page.getByRole("region", { name: "Argus on your phone" });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("The phone keeps no messages, plans or settings");
  });
});
