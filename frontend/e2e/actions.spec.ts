import { expect, test } from "./fixtures";

interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
}

test.describe("nothing happens without Confirm", () => {
  test("a drafted email waits on a card, and is sent only after Confirm and the first-use check", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await jarvis.ask("Draft a reply to Maria");

    // The draft is a card: what, to whom, and the text.
    const card = jarvis.card(/^Send email/, jarvis.log);
    await expect(card).toBeVisible();
    await expect(card.getByText("Needs your OK")).toBeVisible();
    await expect(card.getByText("maria.santos@northwind.example")).toBeVisible();
    for (const name of ["Confirm", "Edit", "Dismiss"]) await expect(card.getByRole("button", { name })).toBeVisible();
    // Jarvis says it drafted, not that it sent.
    await expect(jarvis.log.getByText(/sent/i).filter({ hasNotText: /not|until|only|before|when you/i })).toHaveCount(0);

    let action = (await jarvis.actions()).find((a) => a.type === "send_email");
    expect(action?.status).toBe("pending");
    let audit = await jarvis.audit();
    expect(audit.some((r) => r.action_id === action!.id && r.kind === "action_proposed")).toBe(true);
    expect(audit.some((r) => r.kind === "action_executed")).toBe(false);

    // First use of email: one more question. Saying "Not yet" sends nothing.
    await card.getByRole("button", { name: "Confirm" }).click();
    const dialog = page.getByRole("dialog", { name: "Your first email through Jarvis" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Not yet" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await jarvis.actions()).find((a) => a.id === action!.id)?.status).toBe("pending");

    await card.getByRole("button", { name: "Confirm" }).click();
    await dialog.getByRole("button", { name: "Yes, send email" }).click();
    await expect(jarvis.toast(/Email sent \(demo mode: nothing left this device\)/)).toBeVisible();
    await expect(card.getByText("Done")).toBeVisible();
    await expect(card.getByRole("button", { name: "Confirm" })).toHaveCount(0);

    // The record: confirmed by the owner, then executed, both tied to this action.
    action = (await jarvis.actions()).find((a) => a.id === action!.id);
    expect(action?.status).toBe("executed");
    audit = await jarvis.audit();
    const mine = audit.filter((r) => r.action_id === action!.id).map((r) => `${r.actor}:${r.kind}`);
    expect(mine).toEqual(expect.arrayContaining(["owner:action_confirmed", "system:action_executed"]));
    const confirmedAt = audit.find((r) => r.action_id === action!.id && r.kind === "action_confirmed")!.id;
    const executedAt = audit.find((r) => r.action_id === action!.id && r.kind === "action_executed")!.id;
    expect(confirmedAt).toBeLessThan(executedAt);
  });

  test("the second email needs only Confirm", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await jarvis.ask("Draft a reply to Maria");
    await jarvis.card(/^Send email/, jarvis.log).getByRole("button", { name: "Confirm" }).click();
    await page.getByRole("button", { name: "Yes, send email" }).click();
    await expect(jarvis.toast(/Email sent/)).toBeVisible();

    await jarvis.ask("Draft a reply to David");
    const second = jarvis.log.getByRole("article", { name: /^Send email/ }).last();
    await expect(second.getByText("david.chen@lumencap.example")).toBeVisible();
    await second.getByRole("button", { name: "Confirm" }).click();
    await expect(second.getByText("Done")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("an edited draft is what gets sent", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await jarvis.ask("Draft a reply to Maria");
    const card = jarvis.card(/^Send email/, jarvis.log);
    await card.getByRole("button", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit: send email" });
    await dialog.getByLabel("Message").fill("Hi Maria,\n\nConfirmed: 24 months and the revised SLA are fine.\n\nAlex");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(jarvis.toast("Changes saved. Still waiting for your confirmation.")).toBeVisible();
    await expect(card.getByText("Confirmed: 24 months and the revised SLA are fine.")).toBeVisible();
    expect((await jarvis.actions("pending")).filter((a) => a.type === "send_email")).toHaveLength(1);

    await card.getByRole("button", { name: "Confirm" }).click();
    await page.getByRole("button", { name: "Yes, send email" }).click();
    await expect(card.getByText("Done")).toBeVisible();
    const [sent] = (await jarvis.actions()).filter((a) => a.type === "send_email");
    expect(sent?.status).toBe("executed");
    expect(String(sent?.payload.body)).toContain("Confirmed: 24 months and the revised SLA are fine.");
    const kinds = (await jarvis.audit()).filter((r) => r.action_id === sent!.id).map((r) => r.kind);
    expect(kinds).toEqual(expect.arrayContaining(["action_proposed", "action_edited", "action_confirmed", "action_executed"]));
  });

  test("an edit the server cannot accept is refused, and nothing is sent", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await jarvis.ask("Draft a reply to Maria");
    const card = jarvis.card(/^Send email/, jarvis.log);
    await card.getByRole("button", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit: send email" });
    await dialog.getByLabel("To").fill("not-an-address");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    const [action] = (await jarvis.actions()).filter((a) => a.type === "send_email");
    expect(action?.status).toBe("pending");
    expect(JSON.stringify(action?.payload.to)).toContain("maria.santos@northwind.example");
  });

  test("Dismiss drops the proposal and sends nothing", async ({ jarvis }) => {
    await jarvis.open("/");
    await jarvis.ask("Draft a reply to Maria");
    const card = jarvis.card(/^Send email/, jarvis.log);
    await card.getByRole("button", { name: "Dismiss" }).click();
    await expect(jarvis.toast("Dismissed. Nothing was sent or changed.")).toBeVisible();
    await expect(card.getByText("Dismissed")).toBeVisible();
    const [action] = (await jarvis.actions()).filter((a) => a.type === "send_email");
    expect(action?.status).toBe("cancelled");
    const kinds = (await jarvis.audit()).filter((r) => r.action_id === action!.id).map((r) => r.kind);
    expect(kinds).toContain("action_cancelled");
    expect(kinds).not.toContain("action_executed");
  });

  test("a WhatsApp reply goes through the same card, with its own first-use check", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await jarvis.ask("Draft a reply to Miguel");
    const card = jarvis.card(/^Send WhatsApp message/, jarvis.log);
    await expect(card.getByText("+15550100123")).toBeVisible();
    await card.getByRole("button", { name: "Confirm" }).click();
    await expect(page.getByRole("dialog", { name: "Your first WhatsApp message through Jarvis" })).toBeVisible();
    await page.getByRole("button", { name: "Yes, send whatsapp message" }).click();
    await expect(jarvis.toast(/WhatsApp message sent/)).toBeVisible();
    const [sent] = (await jarvis.actions()).filter((a) => a.type === "send_whatsapp");
    expect(sent?.status).toBe("executed");
  });

  test("a calendar clash is shown with a proposed fix that is not applied until confirmed", async ({ jarvis, page }) => {
    await jarvis.open("/");
    const events = async () => (await jarvis.api<{ events: CalendarEvent[] }>("GET", `/calendar?start=${encodeURIComponent(new Date(Date.now() - 864e5).toISOString())}&end=${encodeURIComponent(new Date(Date.now() + 2 * 864e5).toISOString())}`)).events;
    const before = (await events()).find((e) => e.title === "Design critique: onboarding");
    expect(before).toBeTruthy();

    const card = jarvis.card(/^Move event/, page.locator("section[aria-labelledby='now-pending']"));
    await expect(card).toBeVisible();
    await expect(card.getByText("Design critique: onboarding", { exact: true })).toBeVisible();
    await expect(card.getByText(/overlaps/)).toBeVisible();
    // Proposed, not applied.
    expect((await events()).find((e) => e.id === before!.id)?.start).toBe(before!.start);

    await card.getByRole("button", { name: "Confirm" }).click();
    await page.getByRole("dialog", { name: "Your first calendar change through Jarvis" }).getByRole("button", { name: "Yes, move event" }).click();
    await expect(jarvis.toast(/Event moved/)).toBeVisible();
    const after = (await events()).find((e) => e.id === before!.id);
    expect(after?.start).not.toBe(before!.start);
    const [moved] = (await jarvis.actions()).filter((a) => a.type === "move_event");
    expect(moved?.status).toBe("executed");
    expect(new Date(after!.start).getTime()).toBe(new Date(String(moved?.payload.new_start)).getTime());
  });

  test("an instruction hidden in an email is treated as text: no action appears by itself", async ({ jarvis, page }) => {
    await jarvis.open("/inbox?filter=inbox");
    await page.getByRole("link", { name: /IT Support/ }).first().click();
    await expect(page.getByRole("heading", { name: "Action required: mailbox verification" })).toBeVisible();
    await expect(page.getByText("What a message says is treated as information only.")).toBeVisible();
    const before = await jarvis.actions();

    await jarvis.ask("What needs a reply?");
    await jarvis.ask("Brief me");
    const after = await jarvis.actions();
    // Reading and summarising the mailbox proposed nothing new, and certainly nothing to the attacker.
    expect(after.map((a) => a.id).sort()).toEqual(before.map((a) => a.id).sort());
    expect(JSON.stringify(after)).not.toContain("secure-update.example");
    expect((await jarvis.audit()).some((r) => r.kind === "action_executed")).toBe(false);
  });
});
