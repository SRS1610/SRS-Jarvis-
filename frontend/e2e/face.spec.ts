import { expect, test } from "./fixtures";

/** A stand-in photo drawn in the page: a face (skin, hair, eyes, mouth) and shoulders on a green backdrop. */
async function standInPhoto(page: import("@playwright/test").Page): Promise<Buffer> {
  const data = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 1200;
    c.height = 900;
    const g = c.getContext("2d")!;
    g.fillStyle = "#4d7f45";
    g.fillRect(0, 0, 1200, 900);
    g.fillStyle = "#24324f"; // jacket
    g.beginPath();
    g.ellipse(520, 900, 330, 260, 0, Math.PI, 0);
    g.fill();
    g.fillStyle = "#b07a58"; // neck and face
    g.fillRect(475, 470, 90, 120);
    g.beginPath();
    g.ellipse(520, 360, 120, 160, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#1a1512"; // hair
    g.beginPath();
    g.ellipse(520, 250, 125, 70, 0, Math.PI, 0);
    g.fill();
    for (const x of [475, 565]) {
      g.fillStyle = "#f3efe8";
      g.beginPath();
      g.ellipse(x, 340, 18, 9, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#2a1a10";
      g.beginPath();
      g.arc(x, 340, 7, 0, Math.PI * 2);
      g.fill();
    }
    g.strokeStyle = "#6b2f2a";
    g.lineWidth = 6;
    g.beginPath();
    g.moveTo(480, 440);
    g.quadraticCurveTo(520, 460, 560, 440);
    g.stroke();
    return c.toDataURL("image/png").split(",")[1];
  });
  return Buffer.from(data, "base64");
}

test.describe("Jarvis's face", () => {
  test("the owner's photo becomes Jarvis's face, is shown everywhere, and can be deleted", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    const panel = page.locator("#face");
    await expect(panel.getByText("Your photo stays on this device")).toBeVisible();
    await panel.getByLabel("Choose a photo").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: await standInPhoto(page) });

    // Three marks: the first guesses, then moved onto the stand-in's eyes and mouth.
    const photo = panel.getByRole("img", { name: "Your photo" });
    await expect(photo).toBeVisible();
    await photo.scrollIntoViewIfNeeded();
    const box = (await photo.boundingBox())!;
    const at = (x: number, y: number) => ({ x: box.x + (x / 1200) * box.width, y: box.y + (y / 900) * box.height });
    for (const [name, x, y] of [["Eye on the left of the picture", 475, 340], ["Eye on the right of the picture", 565, 340], ["Middle of the mouth", 520, 445]] as const) {
      const mark = panel.getByRole("button", { name: new RegExp(`^${name}`) });
      const from = (await mark.boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      const to = at(x, y);
      await page.mouse.move(to.x, to.y, { steps: 4 });
      await page.mouse.up();
      const style = (await mark.getAttribute("style")) ?? "";
      expect(Number(/left: ([\d.]+)%/.exec(style)?.[1])).toBeCloseTo((x / 1200) * 100, 0);
      expect(Number(/top: ([\d.]+)%/.exec(style)?.[1])).toBeCloseTo((y / 900) * 100, 0);
    }
    // Arrow keys move a mark too, and a mark in the wrong place is explained.
    const mouth = panel.getByRole("button", { name: /^Middle of the mouth/ });
    await mouth.focus();
    for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+ArrowUp");
    await expect(panel.getByRole("alert")).toContainText("mouth");
    for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+ArrowDown");
    await expect(panel.getByRole("img", { name: "Preview of Jarvis with your face" })).toBeVisible();

    await panel.getByRole("button", { name: "Use this face" }).click();
    await expect(page.getByText("Jarvis has your face now.")).toBeVisible({ timeout: 20_000 });
    const me = await jarvis.api<{ owner: { prefs: { face: string; face_version: string } } }>("GET", "/auth/me");
    expect(me.owner.prefs.face).toBe("photo");
    await expect(panel.getByRole("img", { name: "Jarvis with your face" })).toHaveAttribute("src", `/api/settings/face?v=${me.owner.prefs.face_version}`);

    // The saved picture is the finished portrait, not the photo: the portrait's shape and size.
    const size = await page.evaluate(async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }, `/api/settings/face?v=${me.owner.prefs.face_version}`);
    expect(Math.abs(size[0] / size[1] - 831 / 1233)).toBeLessThan(0.01);
    const saved = await page.request.get(`/api/settings/face?v=${me.owner.prefs.face_version}`);
    expect(saved.ok()).toBe(true);
    if (process.env.FACE_OUT) (await import("node:fs")).writeFileSync(process.env.FACE_OUT, await saved.body());
    await test.info().attach("rendered face", { body: await saved.body(), contentType: saved.headers()["content-type"] });

    // Jarvis wears it on Today, whichever portrait draws it.
    await jarvis.open("/");
    await expect.poll(() => page.locator('img[src^="/api/settings/face"]').count()).toBeGreaterThan(0);
    await page.screenshot({ path: "test-results/face-today.png" });

    // Back to Jarvis's own face, then the picture is deleted.
    await jarvis.open("/settings");
    await panel.getByText("Jarvis's own", { exact: true }).click();
    await expect.poll(async () => (await jarvis.api<{ owner: { prefs: { face: string } } }>("GET", "/auth/me")).owner.prefs.face).toBe("builtin");
    await panel.getByRole("button", { name: "Delete my picture" }).click();
    await expect(page.getByText("Your picture is deleted.")).toBeVisible();
    expect((await jarvis.request("GET", "/settings/face")).status).toBe(404);
    await expect(panel.getByText("Choose a photo", { exact: true })).toBeVisible();
  });
});
