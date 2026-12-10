import { expect, test, type Argus } from "./fixtures";

interface Prefs {
  working_hours: { start: string; end: string };
  working_days: number[];
  brief_time: string;
  focus_preference: string;
  retention_days: number;
  theme: string;
  reduced_motion: boolean;
  avatar_style: string;
  energy_checkin_times: string[];
  evening_review?: boolean;
  importance_weights: Record<string, number>;
  voice: { muted: boolean; rate: number; hands_free: boolean };
}
const owner = async (jarvis: Argus) => (await jarvis.api<{ owner: { name: string; prefs: Prefs } }>("GET", "/auth/me")).owner;

test.describe("settings", () => {
  test("changes are saved as they are made and are still there after a reload", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    const saved = page.getByRole("status").filter({ hasText: /^Saved$/ });

    await page.getByLabel("Working hours: from").fill("08:30");
    await page.getByLabel("Working hours: until").fill("17:30");
    await page.getByLabel("Working hours: until").blur();
    await expect(saved).toBeVisible();
    await page.getByLabel("Morning brief ready from").fill("06:45");
    await page.getByLabel("Morning brief ready from").blur();
    await page.getByRole("button", { name: "Sun", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sun", exact: true })).toHaveAttribute("aria-pressed", "false");
    await page.getByText("Afternoon", { exact: true }).click();
    await page.locator("#checkins").getByLabel("Add a time").fill("14:30");
    await page.locator("#checkins").getByRole("button", { name: "Add" }).click();
    await expect(page.locator("#checkins").getByRole("button", { name: "Remove the 14:30 check-in" })).toBeVisible();

    await expect
      .poll(async () => {
        const p = (await owner(jarvis)).prefs;
        return [p.working_hours.start, p.working_hours.end, p.brief_time, p.working_days.includes(6), p.focus_preference, p.energy_checkin_times.join()].join("|");
      })
      .toBe("08:30|17:30|06:45|false|afternoon|14:30");

    await page.reload();
    await expect(page.getByLabel("Working hours: from")).toHaveValue("08:30");
    await expect(page.getByLabel("Working hours: until")).toHaveValue("17:30");
    await expect(page.getByLabel("Morning brief ready from")).toHaveValue("06:45");
    await expect(page.getByRole("button", { name: "Sun", exact: true })).toHaveAttribute("aria-pressed", "false");
    // Every change is on the record.
    expect((await jarvis.audit()).some((r) => r.kind === "data" && r.name === "settings_changed")).toBe(true);
  });

  test("a value that makes no sense is refused with a reason, and nothing is saved", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    const before = await owner(jarvis);

    const name = page.getByLabel("Name", { exact: true });
    await name.fill("");
    await name.blur();
    await expect(page.getByText("Enter a name.")).toBeVisible();

    await page.getByLabel("Working hours: until").fill("05:00");
    await page.getByLabel("Working hours: until").blur();
    await expect(page.getByText("The end has to be after the start.")).toBeVisible();

    const keep = page.getByLabel("Keep message text for (days)");
    await keep.fill("0");
    await keep.blur();
    await expect(page.getByText("Enter a number of days from 1 to 365.")).toBeVisible();

    const after = await owner(jarvis);
    expect(after.name).toBe(before.name);
    expect(after.prefs.working_hours).toEqual(before.prefs.working_hours);
    expect(after.prefs.retention_days).toBe(before.prefs.retention_days);
  });

  test("the importance weights and the people who matter most belong to the owner", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    const before = (await owner(jarvis)).prefs.importance_weights.vip!;
    const vip = page.getByRole("slider", { name: "VIP" });
    await vip.focus();
    await vip.press("ArrowLeft");
    await expect.poll(async () => (await owner(jarvis)).prefs.importance_weights.vip).toBeCloseTo(before - 0.05, 5);
    expect(await vip.getAttribute("aria-valuetext")).toMatch(/%$/);

    await page.getByLabel("Email address or phone number").fill("dana@northwind.example");
    await page.getByLabel("Name (optional)").fill("Dana Cole");
    await page.getByLabel("Counts as").selectOption("vip");
    await page.locator("#priorities").getByRole("button", { name: "Add" }).click();
    await expect(jarvis.toast("Dana Cole added. The next plan will use it.")).toBeVisible();
    await expect(page.getByLabel("How much Dana Cole matters")).toHaveValue("vip");
    await page.getByLabel("How much Dana Cole matters").selectOption("team");
    await expect(jarvis.toast("Dana Cole updated. The next plan will use it.")).toBeVisible();
    const contacts = (await jarvis.api<{ contacts: { address: string; tier: string }[] }>("GET", "/contacts")).contacts;
    expect(contacts.find((c) => c.address === "dana@northwind.example")?.tier).toBe("team");
  });

  test("the light theme applies at once, is remembered, and the first paint already has it", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.locator("#look").getByText("Light", { exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect.poll(async () => (await owner(jarvis)).prefs.theme).toBe("light");

    // On the next visit the theme is set before anything is drawn (no dark flash): check the document as served.
    let early: string | undefined;
    await page.exposeFunction("__early", (t: string) => {
      early ??= t;
    });
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => void (window as unknown as { __early: (t: string) => void }).__early(document.documentElement.dataset.theme ?? ""));
    });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(early).toBe("light");

    // The rail's switch does the same job from anywhere.
    await page.getByRole("button", { name: "Switch to the dark theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect.poll(async () => (await owner(jarvis)).prefs.theme).toBe("dark");
  });

  test("without a mail server the Email section says how to set one, and a test email is refused with a reason", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    const email = page.getByRole("region", { name: "Email" });
    await expect(email.getByText(/No mail server is set, so Argus cannot email you/)).toBeVisible();
    await expect(email.getByText("SMTP_URL", { exact: true })).toBeVisible();
    await expect(email.getByRole("button", { name: "Send a test email" })).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Email" })).toHaveAttribute("href", "#email");
    const refused = await jarvis.request("POST", "/settings/test-email");
    expect(refused.status).toBe(409);
    expect(refused.body).toMatch(/No mail server is set/);
  });

  test("the evening review reminder can be turned off, and the weekly email waits for a mail server", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    const reviews = page.getByRole("region", { name: "Reviews and summaries" });
    const evening = reviews.getByRole("switch", { name: "Evening review reminder" });
    await expect(evening).toHaveAttribute("aria-checked", "true");
    await evening.click();
    await expect(evening).toHaveAttribute("aria-checked", "false");
    await expect.poll(async () => (await owner(jarvis)).prefs.evening_review).toBe(false);
    const weekly = reviews.getByRole("switch", { name: "Weekly summary email" });
    await expect(weekly).toBeDisabled();
    await expect(weekly).toHaveAttribute("aria-checked", "false");
    await expect(reviews).toContainText("Needs a mail server");
  });

  test("the audit log is intact, readable and can be narrowed to one kind of record", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await jarvis.ask("Draft a reply to Maria");
    await jarvis.go("Settings");
    const audit = page.locator("#audit");
    await expect(audit.getByText("Record intact")).toBeVisible();
    await expect(audit.getByText("Nothing is sent or changed without a “Confirmed” record from you.")).toBeVisible();

    await audit.getByLabel("Show").selectOption("actions");
    const what = audit.locator("tbody tr td:nth-child(3)");
    await expect(what.first()).toContainText("Prepared, waiting for your OK");
    await audit.getByLabel("Show").selectOption("tools");
    await expect(audit.locator("tbody tr").first()).toBeVisible();
    // Each test starts from a reset workspace, and the reset is the first thing on the new record.
    await audit.getByLabel("Show").selectOption("data");
    await expect(audit.locator("tbody tr").last()).toContainText("Reset the demo");
    await expect(audit.locator("tbody tr").last()).toContainText("You");
    // The sign-in happened before that reset, so there is nothing of that kind, and the log says so.
    await audit.getByLabel("Show").selectOption("auth");
    await expect(audit.getByText("No records of this kind yet.")).toBeVisible();
    expect((await jarvis.api<{ chain_ok: boolean }>("GET", "/audit?limit=50")).chain_ok).toBe(true);
  });

  test("everything can be exported, without any access tokens in it", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    const download = page.waitForEvent("download");
    await page.locator("#data").getByRole("link", { name: "Export everything" }).click();
    const file = await (await download).path();
    const text = (await import("node:fs")).readFileSync(file, "utf8");
    const data = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(data).length).toBeGreaterThan(3);
    expect(text).toContain("alex@acme.example");
    expect(text).toContain("Contract renewal: need your sign-off today");
    expect(text).not.toMatch(/access_token|refresh_token|ciphertext|wrapped_key|token_enc/i);
    expect((await jarvis.audit()).some((r) => r.kind === "data" && r.name === "export")).toBe(true);
  });

  test("another signed-in device can be signed out from here", async ({ jarvis, page, browser, baseURL }) => {
    const other = await browser.newContext({ baseURL });
    const phone = await other.newPage();
    await phone.goto("/login");
    await phone.getByRole("button", { name: "Open the demo workspace" }).click();
    await expect(phone).toHaveURL(/\/$/);

    await jarvis.open("/settings");
    const devices = page.locator("#devices").getByRole("listitem");
    const others = devices.filter({ hasNotText: "This device" });
    const before = await others.count();
    expect(before).toBeGreaterThan(0);
    // The newest one is the page that was just opened.
    await others.first().getByRole("button", { name: /^Sign out / }).click();
    await expect(jarvis.toast(/is signed out\.$/)).toBeVisible();
    await expect(others).toHaveCount(before - 1);
    expect(((await (await phone.request.get("/api/auth/me")).json()) as { authenticated: boolean }).authenticated).toBe(false);
    await other.close();
  });

  test("deleting the workspace needs the word typed out, then removes everything and signs out", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    await page.locator("#data").getByRole("button", { name: "Delete everything" }).click();
    const dialog = page.getByRole("dialog", { name: "Delete everything?" });
    const confirm = dialog.getByRole("button", { name: "Delete everything" });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("Type DELETE to confirm").fill("delete");
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("button", { name: "Keep my workspace" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await owner(jarvis)).name).toBe("Alex Rivera");

    await page.locator("#data").getByRole("button", { name: "Delete everything" }).click();
    await dialog.getByLabel("Type DELETE to confirm").fill("DELETE");
    await confirm.click();
    await expect(page).toHaveURL(/\/login$/);
    expect(((await (await page.request.get("/api/auth/me")).json()) as { authenticated: boolean }).authenticated).toBe(false);
    expect((await page.request.get("/api/items")).status()).toBe(401);

    // Signing in again starts from nothing: first-run setup, no messages, no connections.
    await page.getByRole("button", { name: "Start from onboarding" }).click();
    await expect(page).toHaveURL(/\/onboarding$/);
    const fresh = (await (await page.request.get("/api/connections")).json()) as { providers: { connection: unknown }[] };
    expect(fresh.providers.every((p) => p.connection === null)).toBe(true);
    expect(((await (await page.request.get("/api/items?filter=inbox")).json()) as { items: unknown[] }).items).toHaveLength(0);
  });
});
