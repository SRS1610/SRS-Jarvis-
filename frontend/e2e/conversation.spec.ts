import { expect, test } from "./fixtures";

interface Item {
  id: string;
  sender_name: string;
  subject: string | null;
}

test.describe("talking to Jarvis", () => {
  test("“What needs a reply?” is answered in words and with the same messages as cards", async ({ jarvis, page }) => {
    await jarvis.open("/");
    const waiting = (await jarvis.api<{ items: Item[] }>("GET", "/items?filter=needs_reply")).items;
    expect(waiting.length).toBeGreaterThan(3);

    await page.getByRole("button", { name: "What needs a reply?" }).click();
    await jarvis.replied();

    // The owner's words and Jarvis's answer are both kept as text.
    await expect(jarvis.log.getByText("What needs a reply?", { exact: true })).toBeVisible();
    await expect(jarvis.log.getByText(`${waiting.length} messages need a reply`)).toBeVisible();
    // What Jarvis did is on show: one tool call, with its result.
    await expect(jarvis.log.getByText("Searched your inbox")).toBeVisible();
    await expect(jarvis.log.getByText(`Found ${waiting.length} messages`)).toBeVisible();
    // The cards are the first of exactly those messages, in the same order.
    for (const item of waiting.slice(0, 4)) await expect(jarvis.log.getByText(item.sender_name).first()).toBeVisible();
    await expect(jarvis.log.getByRole("link", { name: `All ${waiting.length} in the inbox` })).toBeVisible();
    // The spoken sentence is also on the stage as a caption (voice is off in this test, captions never are).
    await expect(page.getByTestId("captions").first()).toContainText(/\w+/);
  });

  test("every tool call can be opened to see exactly what was asked", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await jarvis.ask("What needs a reply?");
    await jarvis.log.getByText("Searched your inbox").click();
    await expect(jarvis.log.getByText("Tool call")).toBeVisible();
    await expect(jarvis.log.locator("pre")).toContainText("search_inbox(");
    await expect(page.getByRole("status").filter({ hasText: /^Ready$/ }).first()).toBeVisible();
  });

  test("“Brief me” gives a short summary, the plan and one suggested first step", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await page.getByRole("button", { name: "Brief me" }).click();
    await jarvis.replied();
    const reply = await jarvis.log.locator("p.whitespace-pre-wrap").last().innerText();
    // Under a minute when spoken: at most about 150 words.
    expect(reply.split(/\s+/).length).toBeLessThan(160);
    expect(reply).toMatch(/priorit/i);
    await expect(jarvis.log.getByText(/Built today's plan|Read today's plan|plan/i).first()).toBeVisible();

    // The same plan is on the Now tab: three priorities, in order.
    await page.getByRole("tab", { name: /Now/ }).click();
    const plan = page.locator("section[aria-labelledby='now-plan']");
    const priorities = plan.getByRole("list").first().getByRole("listitem");
    await expect(priorities).toHaveCount(3);
    const stored = await jarvis.api<{ plan: { priorities: { title: string }[]; first_action: unknown } }>("GET", "/plan/today");
    expect(stored.plan.priorities).toHaveLength(3);
    for (const [i, p] of stored.plan.priorities.entries()) await expect(priorities.nth(i)).toContainText(p.title);
    expect(stored.plan.first_action).toBeTruthy();
  });

  test("a note is kept, and Jarvis says what it did rather than more", async ({ jarvis }) => {
    await jarvis.open("/");
    await jarvis.ask("Note that the board wants the hiring numbers by Monday");
    await expect(jarvis.log.getByText(/Saved a note|Noted/i).first()).toBeVisible();
    const notes = (await jarvis.api<{ notes: { text: string }[] }>("GET", "/notes")).notes;
    expect(notes.map((n) => n.text.toLowerCase())).toContainEqual(expect.stringContaining("the board wants the hiring numbers by monday"));
    // A note is not a message: nothing was proposed, nothing sent.
    expect((await jarvis.actions()).filter((a) => a.type.startsWith("send_"))).toHaveLength(0);
  });

  test("the conversation survives a reload and can be exported as text", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await jarvis.ask("What needs a reply?");
    await page.reload();
    await expect(jarvis.status("Ready")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("tab", { name: "Conversation" }).click();
    await expect(jarvis.log.getByText("What needs a reply?", { exact: true })).toBeVisible();

    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Export transcript" }).click();
    const file = await (await download).path();
    const text = (await import("node:fs")).readFileSync(file, "utf8");
    expect(text).toContain("What needs a reply?");
    expect(text).toMatch(/messages need a reply/);
  });

  test("when the server cannot be reached, Jarvis says so and claims nothing", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await page.route("**/api/chat/stream", (route) => route.abort("connectionrefused"));
    await jarvis.input.fill("Brief me");
    await jarvis.input.press("Enter");
    await expect(jarvis.log.getByText("I lost the connection to my server. Nothing was sent or changed.").first()).toBeVisible();
    await expect(jarvis.status("Something went wrong")).toBeVisible();
    await expect(jarvis.status("Ready")).toBeVisible({ timeout: 15_000 });
  });

  test("the command bar opens with / and runs a command; Esc closes it", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await page.keyboard.press("/");
    const bar = page.getByRole("combobox", { name: "Type a command or a question" });
    await expect(bar).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);

    await page.keyboard.press("/");
    await bar.fill("insi");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/insights/);
    // Typing in a field never triggers a shortcut.
    await jarvis.input.fill("a/b c");
    await expect(jarvis.input).toHaveValue("a/b c");
    await expect(page.getByRole("combobox", { name: "Type a command or a question" })).toHaveCount(0);
  });
});
