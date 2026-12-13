import { expect, test, type Argus } from "./fixtures";

test.use({ workspace: "empty" });

interface Me {
  owner: { prefs: { onboarded: boolean; onboarding_step: number; working_hours: { start: string } } };
}
const prefs = async (jarvis: Argus) => (await jarvis.api<Me>("GET", "/auth/me")).owner.prefs;

test.describe("first-run setup", () => {
  test("five steps from an empty workspace to the first brief", async ({ jarvis, page }) => {
    // A new owner is taken to setup, whichever address they open.
    await page.goto("/inbox");
    await expect(page).toHaveURL(/\/onboarding$/);
    await expect(page.getByText("Step 1 of 5")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Connect Google" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Setup steps" })).toBeVisible();
    expect((await prefs(jarvis)).onboarded).toBe(false);

    // 1. Google: what it allows is spelled out before anything is connected.
    await expect(page.getByRole("heading", { name: "What this allows" })).toBeVisible();
    await page.getByRole("button", { name: "Connect Google" }).click();
    await expect(page.getByText("Google is connected", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();

    // 2. WhatsApp Business (the official API only).
    const whatsapp = page.getByRole("heading", { level: 1, name: "Connect WhatsApp Business" });
    await expect(whatsapp).toBeFocused();
    await expect(page.getByText("Step 2 of 5")).toBeVisible();
    await page.getByRole("button", { name: "Connect the demo number" }).click();
    await expect(page.getByText("WhatsApp Business is connected", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();

    // 3. The working day.
    await expect(page.getByRole("heading", { level: 1, name: "Your working day" })).toBeFocused();
    await page.getByLabel("Working hours: from").fill("08:30");
    await page.getByLabel("Working hours: from").blur();
    await expect.poll(async () => (await prefs(jarvis)).working_hours.start).toBe("08:30");
    await page.getByRole("button", { name: "Continue" }).click();

    // 4. Voice and look. Going back and reloading keeps the place.
    await expect(page.getByRole("heading", { level: 1, name: "Voice and look" })).toBeFocused();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Your working day" })).toBeVisible();
    await page.reload();
    // A reload starts the whole page again; on a slow runner that takes longer than a click does.
    await expect(page.getByRole("heading", { level: 1, name: "Your working day" })).toBeVisible({ timeout: 25_000 });
    await expect(page.getByLabel("Working hours: from")).toHaveValue("08:30");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Continue" }).click();

    // 5. The first brief: Argus introduces itself, says how it works, then goes through the day.
    await expect(page.getByRole("heading", { level: 1, name: "Your first brief" })).toBeFocused();
    await expect(page.getByText("Step 5 of 5")).toBeVisible();
    await expect(page.getByText("Argus can now read Google and WhatsApp Business.", { exact: false })).toBeVisible();
    await expect(page.getByText("It drafts. Nothing is sent and no event is changed until you press Confirm on that action.")).toBeVisible();
    await page.getByRole("button", { name: "Meet Argus and hear the brief" }).click();
    const brief = page.getByRole("log", { name: "Argus's introduction and first brief" });
    await expect(brief.getByText("I am Argus, your chief of staff.", { exact: false })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: /^Stop/ })).toHaveCount(0, { timeout: 30_000 });
    await expect(brief).toContainText(/priorit/i);
    expect((await prefs(jarvis)).onboarded).toBe(true);
    const plan = (await jarvis.api<{ plan: { priorities: unknown[] } | null }>("GET", "/plan/today")).plan;
    expect(plan?.priorities.length).toBeGreaterThan(0);

    await page.getByRole("button", { name: "Open Argus" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(jarvis.status("Ready")).toBeVisible({ timeout: 30_000 });
    // The introduction is in the conversation, like anything else Argus has said.
    await page.getByRole("tab", { name: "Conversation" }).click();
    await expect(jarvis.log.getByText("I am Argus, your chief of staff.", { exact: false })).toBeVisible();

    // Setup does not come back. A full page load and a redirect: as long as the other loads above allow.
    // Should it fail, the message says what the server held and what the page showed.
    await page.goto("/onboarding");
    await expect(page).toHaveURL(/\/$/, { timeout: 30_000 }).catch(async (error: unknown) => {
      const onboarded = (await prefs(jarvis)).onboarded;
      const shown = (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
      throw new Error(`Still at ${page.url()}. The server says onboarded=${onboarded}. The page shows: ${shown}`, { cause: error });
    });
  });

  test("every connection is optional: setup can be finished with nothing connected", async ({ jarvis, page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/onboarding$/);
    for (const title of ["Connect Google", "Connect WhatsApp Business", "Your working day", "Voice and look"]) {
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await page.getByRole("button", { name: /^(Continue|Skip for now)$/ }).last().click();
    }
    await expect(page.getByRole("heading", { level: 1, name: "Your first brief" })).toBeVisible();
    await expect(page.getByText("Nothing is connected yet, so Argus has little to work with.", { exact: false })).toBeVisible();
    const connections = await jarvis.api<{ providers: { connection: unknown }[] }>("GET", "/connections");
    expect(connections.providers.every((p) => p.connection === null)).toBe(true);
  });

  test("a refused Google permission is explained on the step, and setup carries on", async ({ jarvis, page }) => {
    await jarvis.page.goto("/onboarding?error=denied");
    await expect(page.getByRole("alert").filter({ hasText: /declined|did not complete/i })).toBeVisible();
    await expect(page).toHaveURL(/\/onboarding$/);
    await expect(page.getByRole("button", { name: "Connect Google" })).toBeEnabled();
  });
});
