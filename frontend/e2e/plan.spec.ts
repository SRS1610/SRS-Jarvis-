import { expect, test } from "./fixtures";

interface Block {
  title: string;
  kind: string;
  start: string;
  end: string;
  status: string;
  plan_item_id: string | null;
  task_id?: string | null;
}
interface Plan {
  day: string;
  deferred: { title: string; task_id: string | null; reason: string }[];
  reply_waiting: number;
  priorities: { rank: number; title: string; status: string }[];
  schedule: Block[];
  reply_queue: { item_id: string; sender_name: string }[];
  prep: { title: string }[];
  conflicts: { titles: string[]; proposed_action_id: string | null }[];
  first_action: { kind: string; label: string } | null;
  stats: { free_minutes: number; buffer_minutes: number; buffer_pct: number; focus_window: [string, string] | null };
  used_facts: string[];
  spoken_summary: string;
}

test.describe("the day's plan", () => {
  test("three priorities, a timed schedule, two reply batches, prep notes, clashes and one first step", async ({ jarvis, page }) => {
    await jarvis.open("/plan");
    const { plan } = await jarvis.api<{ plan: Plan }>("GET", "/plan/today");

    const priorities = page.getByRole("region", { name: "Top priorities" }).locator("ol > li");
    await expect(priorities).toHaveCount(3);
    for (const [i, p] of plan.priorities.entries()) await expect(priorities.nth(i).getByRole("heading", { level: 3 })).toHaveText(p.title);
    // Each one says how it was ranked: urgency, importance, effort, energy fit.
    await expect(page.getByRole("region", { name: "Top priorities" }).getByText(/Urgency|Importance/).first()).toBeVisible();

    // Every block of the day is on the schedule, in order, and nothing overlaps except declared clashes.
    const rows = page.locator("#plan-schedule ol > li").filter({ hasNot: page.locator("[aria-hidden='true'].h-px") });
    await expect(rows).toHaveCount(plan.schedule.length);
    expect(plan.schedule.filter((b) => b.kind === "deep").length).toBeGreaterThan(0);

    // Replies are batched into two slots.
    const batches = plan.schedule.filter((b) => b.kind === "replies" || /^reply batch/i.test(b.title));
    expect(batches).toHaveLength(2);
    const queue = page.getByRole("region", { name: "Reply queue" });
    await expect(queue.getByText(/^Batched into \d\d:\d\d and \d\d:\d\d, most urgent first\.$/)).toBeVisible();
    await expect(queue.getByRole("listitem")).toHaveCount(plan.reply_queue.length);
    // The plan lists the most urgent ten; the rest wait in the inbox, and the queue says how many.
    const waiting = (await jarvis.api<{ counts: { needs_reply: number } }>("GET", "/items?filter=needs_reply")).counts.needs_reply;
    expect(plan.reply_waiting).toBe(waiting);
    if (waiting > plan.reply_queue.length) await expect(queue.getByRole("link", { name: `${waiting - plan.reply_queue.length} more waiting in the inbox` })).toBeVisible();

    // About 15% of the free time is left unplanned.
    expect(plan.stats.buffer_pct).toBeGreaterThanOrEqual(0.12);
    expect(plan.stats.buffer_pct).toBeLessThanOrEqual(0.2);
    await expect(page.getByRole("region", { name: "What shaped this plan" }).getByText(/about \d+% of your free time stays unplanned/)).toBeVisible();

    expect(plan.prep.length).toBeGreaterThan(0);
    await expect(page.getByRole("region", { name: "Meeting prep" }).getByRole("heading", { level: 3, name: plan.prep[0]!.title })).toBeVisible();

    // A clash is shown with a fix that waits for confirmation.
    expect(plan.conflicts.length).toBeGreaterThan(0);
    const clashes = page.getByRole("region", { name: "Calendar clashes" });
    await expect(clashes.getByText(/overlap by/).first()).toBeVisible();
    await expect(clashes.getByText(/Nothing moves until you confirm\./).first()).toBeVisible();
    await expect(jarvis.card(/^Move event/, clashes).getByRole("button", { name: "Confirm" })).toBeVisible();

    // One suggested first step, and a summary short enough to be said in under a minute.
    expect(plan.first_action).not.toBeNull();
    await expect(page.locator("section[aria-labelledby='plan-first']")).toContainText(plan.first_action!.label);
    expect(plan.spoken_summary.split(/\s+/).length).toBeLessThan(160);
  });

  test("a block ticked off is done on the plan, and the review counts it", async ({ jarvis, page }) => {
    await jarvis.open("/plan");
    const { plan } = await jarvis.api<{ plan: Plan }>("GET", "/plan/today");
    const block = plan.schedule.find((b) => b.plan_item_id && b.kind !== "meeting" && b.status !== "done")!;
    expect(block).toBeTruthy();
    const box = page.locator("#plan-schedule").getByRole("checkbox", { name: `Mark “${block.title}” as done` }).first();
    await box.click();
    await expect(box).toHaveAttribute("aria-checked", "true");
    await expect
      .poll(async () => (await jarvis.api<{ plan: Plan }>("GET", "/plan/today")).plan.schedule.find((b) => b.plan_item_id === block.plan_item_id)?.status)
      .toBe("done");
    // A task split over two blocks is finished as a whole: its later block closes with it.
    const blocks = block.task_id ? plan.schedule.filter((b) => b.task_id === block.task_id).length : 1;
    await expect(page.getByRole("region", { name: "End-of-day review" })).toContainText(new RegExp(`${blocks} of \\d+ planned blocks done`));
  });

  test("a new task is flagged as not planned yet; re-planning fits it in, or says honestly that the day is full", async ({ jarvis, page }) => {
    await jarvis.open("/plan");
    const tasks = page.locator("#plan-tasks");
    const today = async () => (await jarvis.api<{ plan: Plan }>("GET", "/plan/today")).plan;
    const add = async (title: string, importance: string, due?: string) => {
      await page.getByRole("button", { name: "Add a task" }).first().click();
      const form = tasks.getByRole("form", { name: "Add a task" });
      await expect(form.getByLabel("What needs doing?")).toBeFocused();
      await expect(form.getByRole("button", { name: "Add the task" })).toBeDisabled();
      await form.getByLabel("What needs doing?").fill(title);
      await form.getByLabel("Kind of work").selectOption("admin");
      await form.getByLabel("Time it needs").selectOption("15");
      await form.getByLabel("Importance").selectOption(importance);
      if (due) await form.getByLabel("Due (optional)").fill(due);
      await form.getByRole("button", { name: "Add the task" }).click();
    };
    const replan = async () => {
      const banner = tasks.getByRole("status");
      await expect(banner).toContainText("1 task is not in today's plan yet");
      await banner.getByRole("button", { name: "Re-plan from now" }).click();
      await expect(jarvis.toast("Plan rebuilt from now. Finished blocks were kept.")).toBeVisible();
      await expect(tasks.getByRole("status")).toHaveCount(0);
    };

    // The made-up day is already full. A task that can wait is considered, and the plan says there is no room.
    await add("Send the venue deposit", "3");
    const later = tasks.getByRole("listitem").filter({ hasText: "Send the venue deposit" });
    await expect(later).toContainText("Not in today's plan yet");
    expect((await today()).schedule.some((b) => b.title === "Send the venue deposit")).toBe(false);
    await replan();
    await expect(later).toContainText("Did not fit today");
    await expect(page.getByRole("listitem").filter({ hasText: "Send the venue deposit" }).filter({ hasText: "No room today within the 85% load limit." })).toHaveCount(1);
    const full = await today();
    expect(full.deferred.map((d) => d.title)).toContain("Send the venue deposit");
    expect(full.stats.buffer_pct).toBeGreaterThanOrEqual(0.12);

    // One that is critical and due this afternoon is given a slot, ahead of what was there.
    await add("Call the venue before it closes", "5", `${full.day}T15:00`);
    const urgent = tasks.getByRole("listitem").filter({ hasText: "Call the venue before it closes" });
    await expect(urgent).toContainText("Not in today's plan yet");
    await replan();
    await expect(page.locator("#plan-schedule").getByText("Call the venue before it closes")).toBeVisible();
    await expect(urgent).not.toContainText("Not in today's plan yet");
    const fitted = await today();
    expect(fitted.schedule.some((b) => b.title === "Call the venue before it closes")).toBe(true);
    expect(fitted.priorities.map((p) => p.title)).toContain("Call the venue before it closes");
  });

  test("the end-of-day review records what slipped and why, and says what changes tomorrow", async ({ jarvis, page }) => {
    await jarvis.open("/plan");
    const { plan } = await jarvis.api<{ plan: Plan }>("GET", "/plan/today");
    const done = plan.schedule.find((b) => b.plan_item_id && b.kind !== "meeting")!;
    await page.locator("#plan-schedule").getByRole("checkbox", { name: `Mark “${done.title}” as done` }).first().click();

    const review = page.getByRole("region", { name: "End-of-day review" });
    await review.getByRole("button", { name: "Review early" }).click();
    await expect(review.getByRole("heading", { name: "Not done: what got in the way?" })).toBeVisible();
    const reasons = review.getByRole("combobox");
    const slipped = await reasons.count();
    expect(slipped).toBeGreaterThan(1);
    await reasons.nth(0).selectOption("meetings");
    await reasons.nth(1).selectOption("underestimated");
    await review.getByRole("button", { name: "Save the review" }).click();

    await expect(jarvis.toast("Review saved. Tomorrow's plan will take it into account.")).toBeVisible();
    await expect(review.getByRole("heading", { name: "Done", exact: true })).toBeVisible();
    await expect(review.getByRole("heading", { name: "For tomorrow" })).toBeVisible();
    await expect(review.getByText(/^Slipped: /)).toContainText("1 × ");
    const saved = (await jarvis.api<{ plan: { review: { slip_counts: Record<string, number>; adjustments: string[] } | null } }>("GET", "/plan/today")).plan.review;
    expect(saved?.slip_counts.meetings).toBe(1);
    expect(saved?.slip_counts.underestimated).toBe(1);
    expect(saved?.adjustments.length).toBeGreaterThan(0);
    // The reasons can still be corrected.
    await expect(review.getByRole("button", { name: "Change the reasons" })).toBeVisible();
    // Two suggestions from the last two weeks follow, without the numbers, which are on Insights.
    await expect(review.getByRole("heading", { name: "Worth trying, from your last two weeks" })).toBeVisible();
    await expect(review.getByRole("button", { name: /^Not now: / })).toHaveCount(2);
    await expect(review.getByRole("link", { name: "The numbers behind these are on Insights" })).toHaveAttribute("href", "/insights#improvements");
  });

  test("the plan can be asked for in conversation at any time", async ({ jarvis, page }) => {
    await jarvis.open("/plan");
    const before = (await jarvis.api<{ plan: { id: string; generated_at: string } }>("GET", "/plan/today")).plan;
    await jarvis.ask("Plan my afternoon");
    await expect(jarvis.log.locator("p.whitespace-pre-wrap").last()).toContainText(/\w+/);
    const after = (await jarvis.api<{ plan: { id: string; generated_at: string; priorities: unknown[] } }>("GET", "/plan/today")).plan;
    expect(after.priorities).toHaveLength(3);
    expect(new Date(after.generated_at).getTime()).toBeGreaterThanOrEqual(new Date(before.generated_at).getTime());
    await expect(page.getByRole("region", { name: "Top priorities" }).locator("ol > li")).toHaveCount(3);
  });
});
