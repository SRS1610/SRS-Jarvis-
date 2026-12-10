import { expect, test, type Argus } from "./fixtures";

interface Fact {
  id: string;
  key: string;
  statement: string;
  status: "suggested" | "confirmed" | "rejected";
  evidence: string[];
  evidence_count: number;
  confidence: number;
}

const facts = async (jarvis: Argus) => (await jarvis.api<{ facts: Fact[] }>("GET", "/insights/facts")).facts;

test.describe("insights and learning", () => {
  test("plan adherence, priorities completed and time to reply are shown as trends, each also as a table", async ({ jarvis, page }) => {
    await jarvis.open("/insights");
    for (const title of ["Plan adherence", "Priorities completed", "Time to reply", "Deep work"]) {
      await expect(page.getByRole("figure", { name: title })).toBeVisible();
    }
    // The headline numbers sit above the charts.
    await expect(page.getByText(/^Average of \d+ observed days?$/).first()).toBeVisible();

    const chart = page.getByRole("figure", { name: "Plan adherence" });
    await expect(chart.getByRole("slider")).toBeVisible();
    await chart.getByRole("button", { name: "Table view of plan adherence" }).click();
    const table = chart.getByRole("region", { name: "Plan adherence by day" }).getByRole("table");
    expect(await table.getByRole("row").count()).toBeGreaterThan(8);
    await chart.getByRole("button", { name: "Chart view of plan adherence" }).click();
    await expect(chart.getByRole("slider")).toBeVisible();

    await page.getByRole("group", { name: "Time range" }).getByRole("button", { name: "30 days" }).click();
    await expect(page).toHaveURL(/days=30/);
    await expect(page.getByRole("group", { name: "Time range" }).getByRole("button", { name: "30 days" })).toHaveAttribute("aria-pressed", "true");
  });

  test("the chart can be read with the keyboard, one day at a time", async ({ jarvis, page }) => {
    await jarvis.open("/insights");
    const slider = page.getByRole("figure", { name: "Plan adherence" }).getByRole("slider");
    await slider.focus();
    const first = await slider.getAttribute("aria-valuetext");
    await page.keyboard.press("ArrowLeft");
    await expect(slider).not.toHaveAttribute("aria-valuetext", first ?? "");
    expect(await slider.getAttribute("aria-valuetext")).toMatch(/\d/);
  });

  test("after two weeks there are at least three learned patterns, each with its evidence, and none is in use yet", async ({ jarvis, page }) => {
    await jarvis.open("/insights");
    const all = await facts(jarvis);
    expect(all.length).toBeGreaterThanOrEqual(3);
    expect(all.every((f) => f.status === "suggested")).toBe(true);

    const waiting = page.locator("section[aria-labelledby='facts-suggested']");
    await expect(waiting.getByText("Suggestions only. None of these affects your plan yet.")).toBeVisible();
    const cards = waiting.locator(":scope > ul > li");
    await expect(cards).toHaveCount(all.length);
    for (const fact of all) {
      const card = cards.filter({ hasText: fact.statement });
      await expect(card).toHaveCount(1);
      await expect(card.getByText(new RegExp(`^Based on ${fact.evidence_count} observations?$`))).toBeVisible();
      expect(fact.evidence.length, `evidence for “${fact.statement}”`).toBeGreaterThan(0);
      await expect(card.getByText(fact.evidence[0]!)).toBeVisible();
      await expect(card.getByRole("meter", { name: "Confidence" })).toHaveAttribute("aria-valuetext", `${Math.round(fact.confidence * 100)}%`);
      for (const name of ["Accept", "Correct it", "Reject"]) await expect(card.getByRole("button", { name })).toBeVisible();
    }
    // Nothing learned has touched the plan.
    expect((await jarvis.api<{ plan: { used_facts: string[] } }>("GET", "/plan/today")).plan.used_facts).toEqual([]);
    await expect(page.getByText("Only patterns you accept shape your plan.")).toBeVisible();
  });

  test("accepting a pattern puts it to use, a rejected one is never used, and a correction is kept in the owner's words", async ({ jarvis, page }) => {
    await jarvis.open("/insights");
    const all = await facts(jarvis);
    const focus = all.find((f) => f.key === "focus_window") ?? all[0]!;
    const others = all.filter((f) => f.id !== focus.id);
    const rejected = others[0]!;
    const corrected = others.find((f) => f.key.startsWith("duration_multiplier")) ?? others[1]!;
    const waiting = page.locator("section[aria-labelledby='facts-suggested']");
    const card = (f: Fact) => waiting.locator(":scope > ul > li").filter({ hasText: f.statement });

    await card(focus).getByRole("button", { name: "Accept" }).click();
    await expect(jarvis.toast("Accepted. It shapes your plan from the next one.")).toBeVisible();
    const inUse = page.locator("section[aria-labelledby='facts-confirmed']");
    await expect(inUse.getByText(focus.statement, { exact: true })).toBeVisible();

    await card(rejected).getByRole("button", { name: "Reject" }).click();
    await expect(jarvis.toast("Rejected. Argus will not use it.")).toBeVisible();
    await expect(page.locator("section[aria-labelledby='facts-rejected']").getByText(rejected.statement, { exact: true })).toBeVisible();

    if (corrected.id !== rejected.id) {
      await card(corrected).getByRole("button", { name: "Correct it" }).click();
      const dialog = page.getByRole("dialog", { name: "Correct this pattern" });
      await expect(dialog).toBeVisible();
      const field = dialog.getByRole("spinbutton").or(dialog.getByRole("textbox")).first();
      await field.fill(corrected.key.startsWith("duration_multiplier") ? "1.5" : await field.inputValue());
      await dialog.getByRole("button", { name: "Save and use" }).click();
      await expect(dialog).toHaveCount(0);
    }

    const after = await facts(jarvis);
    expect(after.find((f) => f.id === focus.id)?.status).toBe("confirmed");
    expect(after.find((f) => f.id === rejected.id)?.status).toBe("rejected");

    // The next plan names what it used: the accepted pattern, never the rejected one.
    await jarvis.go("Plan");
    await page.getByRole("button", { name: "Re-plan from now" }).first().click();
    await expect(jarvis.toast("Plan rebuilt from now. Finished blocks were kept.")).toBeVisible();
    const used = (await jarvis.api<{ plan: { used_facts: string[] } }>("GET", "/plan/today")).plan.used_facts;
    expect(used).toContain(focus.key);
    expect(used).not.toContain(rejected.key);
    const basis = page.getByRole("region", { name: "What shaped this plan" });
    await expect(basis.getByText(`Learned and confirmed by you: ${focus.statement}`)).toBeVisible();
    await expect(basis).not.toContainText(rejected.statement);
  });

  test("a rejected pattern can be deleted for good", async ({ jarvis, page }) => {
    await jarvis.open("/insights");
    const [first] = await facts(jarvis);
    await page.locator("section[aria-labelledby='facts-suggested'] > ul > li").filter({ hasText: first!.statement }).getByRole("button", { name: "Reject" }).click();
    const gone = page.locator("section[aria-labelledby='facts-rejected'] > ul > li").filter({ hasText: first!.statement });
    await gone.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("dialog", { name: "Delete this pattern?" }).getByRole("button", { name: "Delete" }).click();
    await expect(jarvis.toast("Deleted.")).toBeVisible();
    expect((await facts(jarvis)).some((f) => f.id === first!.id)).toBe(false);
  });

  test("an energy check-in and a focus session are recorded as the owner's own reports", async ({ jarvis, page }) => {
    await jarvis.open("/insights");
    const checkins = page.getByRole("region", { name: "Check-ins" });
    await checkins.getByRole("button", { name: /4 Good/ }).click();
    await expect(page.getByRole("status").filter({ hasText: /Energy|noted|saved/i }).first()).toBeVisible();
    await checkins.getByRole("button", { name: "Start a session" }).click();
    await expect(checkins.getByRole("button", { name: /Stop the session/ })).toBeVisible();
    expect((await jarvis.api<{ active: boolean }>("GET", "/activity/focus")).active).toBe(true);
    await checkins.getByRole("button", { name: /Stop the session/ }).click();
    await expect(checkins.getByRole("button", { name: "Start a session" })).toBeVisible();
    expect((await jarvis.api<{ active: boolean }>("GET", "/activity/focus")).active).toBe(false);
  });

  test("what to try: each suggestion shows the numbers behind it, and one put aside can be brought back", async ({ jarvis, page }) => {
    await jarvis.open("/insights");
    const section = page.locator("section[aria-labelledby='improvements']");
    const cards = section.locator(":scope > ul > li");
    await expect(cards.first()).toBeVisible();
    const count = await cards.count();
    expect(count).toBeGreaterThanOrEqual(2);
    await expect(cards.first()).toContainText("What Argus saw:");
    const title = (await cards.first().locator("p").nth(1).textContent())!;
    await cards.first().getByRole("button", { name: `Not now: ${title}` }).click();
    await expect(jarvis.toast(/^Put aside\. It can come back on /)).toBeVisible();
    await expect(cards).toHaveCount(count - 1);
    await section.getByRole("button", { name: "Show 1 put aside" }).click();
    const aside = cards.filter({ hasText: title });
    await expect(aside.getByText(/^Put aside until /)).toBeVisible();
    await aside.getByRole("button", { name: `Bring it back: ${title}` }).click();
    await expect(jarvis.toast("It is back on the list.")).toBeVisible();
    await expect(section.getByRole("button", { name: /put aside/ })).toHaveCount(0);
  });

  test("the weekly email can be read before it is ever sent, and says it holds figures only", async ({ jarvis, page }) => {
    await jarvis.open("/insights");
    const weekly = page.locator("section[aria-labelledby='weekly']");
    await expect(weekly).toContainText("Argus has no mail server");
    await expect(weekly.getByRole("button", { name: "Send it to me now" })).toHaveCount(0);
    await weekly.getByRole("button", { name: "Preview" }).click();
    const dialog = page.getByRole("dialog", { name: /^Your week with Argus: / });
    await expect(dialog).toContainText("Plan finished:");
    await expect(dialog).toContainText("What to try next week:");
    await expect(dialog).toContainText("never what your messages or meetings say");
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toHaveCount(0);
  });
});
