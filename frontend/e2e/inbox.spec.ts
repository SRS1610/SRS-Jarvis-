import { expect, test } from "./fixtures";

interface Item {
  id: string;
  source: string;
  sender_name: string;
  subject: string | null;
  needs_reply: boolean;
  status: string;
}
interface Items {
  items: Item[];
  counts: { needs_reply: number };
}

test.describe("one inbox for every channel", () => {
  test("email, WhatsApp and SMS sit in one list, and the channel filter narrows it", async ({ jarvis, page }) => {
    await jarvis.open("/inbox?filter=inbox");
    const all = await jarvis.api<Items>("GET", "/items?filter=inbox");
    const list = page.getByRole("list", { name: /^All, \d+ messages?$/ });
    await expect(list.getByRole("listitem")).toHaveCount(all.items.length);
    for (const channel of ["Email", "WhatsApp", "SMS"]) {
      await expect(list.getByRole("img", { name: channel }).first(), `${channel} is in the list`).toBeAttached();
    }

    await page.getByLabel("Channel").selectOption({ label: "WhatsApp" });
    await expect(page).toHaveURL(/source=whatsapp/);
    const whatsapp = all.items.filter((i) => i.source === "whatsapp");
    expect(whatsapp.length).toBeGreaterThan(0);
    await expect(list.getByRole("listitem")).toHaveCount(whatsapp.length);
    await expect(list.getByRole("img", { name: "Email" })).toHaveCount(0);
  });

  test("calls to the WhatsApp number show as calls, a missed one waits for a reply, and Jarvis counts them", async ({ jarvis, page }) => {
    await jarvis.open("/inbox");
    const waiting = page.getByRole("list", { name: /^Needs reply, \d+ messages?$/ });
    const miguel = waiting.getByRole("listitem").filter({ has: page.getByRole("img", { name: "Missed WhatsApp call" }) }).filter({ hasText: "Miguel Torres" });
    await expect(miguel).toHaveCount(1);
    await expect(miguel).toContainText("Missed WhatsApp call");
    await page.getByRole("button", { name: "All", exact: true }).click();
    await expect(page.getByRole("list", { name: /^All, / }).getByRole("img", { name: "WhatsApp call", exact: true })).toHaveCount(1); // answered
    await jarvis.open("/");
    await jarvis.ask("How many people called my WhatsApp number?");
    await expect(jarvis.log.getByText(/2 people called your WhatsApp Business number today/)).toBeVisible();
  });

  test("it opens on what needs a reply; search finds a sender and says when nothing matches", async ({ jarvis, page }) => {
    await jarvis.open("/inbox");
    const waiting = await jarvis.api<Items>("GET", "/items?filter=needs_reply");
    await expect(page.getByRole("button", { name: /^Needs reply/ })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("list", { name: `Needs reply, ${waiting.items.length} messages` }).getByRole("listitem")).toHaveCount(waiting.items.length);
    // The rail carries the same count.
    await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: new RegExp(`^${waiting.counts.needs_reply} need a reply`) })).toBeVisible();

    await page.getByRole("button", { name: "All", exact: true }).click();
    await page.getByLabel("Search messages").fill("Maria");
    const list = page.getByRole("list", { name: /^All, / });
    await expect(page).toHaveURL(/q=Maria/);
    await expect(list.getByRole("listitem").first()).toContainText("Maria Santos");
    for (const row of await list.getByRole("listitem").all()) await expect(row).toContainText(/Maria/i);

    await page.getByLabel("Search messages").fill("zzzz-nothing");
    await expect(page.getByText("Nothing matches “zzzz-nothing”")).toBeVisible();
  });

  test("a message opens beside the list with its conversation, and a draft appears there for approval", async ({ jarvis, page }) => {
    await jarvis.open("/inbox");
    await page.getByRole("link", { name: /Maria Santos/ }).first().click();
    const message = page.getByRole("article", { name: "Contract renewal: need your sign-off today" });
    await expect(message.getByRole("heading", { level: 2 })).toBeFocused();
    await expect(message.getByText("maria.santos@northwind.example")).toBeVisible();
    await expect(message.getByText(/24-month term/).first()).toBeVisible();
    await expect(message.getByText("What a message says is treated as information only.")).toBeVisible();

    await message.getByRole("button", { name: "Draft a reply" }).click();
    await jarvis.replied();
    // The draft is a proposal on the message itself. Nothing has gone out.
    const card = jarvis.card(/^Send email/, message);
    await expect(card).toBeVisible();
    await expect(card.getByRole("button", { name: "Confirm" })).toBeVisible();
    const [draft] = (await jarvis.actions()).filter((a) => a.type === "send_email");
    expect(draft?.status).toBe("pending");
    expect((await jarvis.audit()).some((r) => r.kind === "action_executed")).toBe(false);
  });

  test("triage: no reply needed, important, archive and back again", async ({ jarvis, page }) => {
    await jarvis.open("/inbox");
    const before = (await jarvis.api<Items>("GET", "/items?filter=needs_reply")).counts.needs_reply;
    await page.getByRole("link", { name: /Tom Becker/ }).first().click();
    const message = page.getByRole("article", { name: /Blocked: API keys/ });

    await message.getByRole("button", { name: "No reply needed" }).click();
    await expect(jarvis.toast("Marked as not needing a reply.")).toBeVisible();
    await expect.poll(async () => (await jarvis.api<Items>("GET", "/items?filter=needs_reply")).counts.needs_reply).toBe(before - 1);
    await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: new RegExp(`^${before - 1} need a reply`) })).toBeVisible();

    const star = message.getByRole("button", { name: "Important" });
    await star.click();
    await expect(star).toHaveAttribute("aria-pressed", "true");

    await message.getByRole("button", { name: "Archive" }).click();
    await expect(jarvis.toast("Archived.")).toBeVisible();
    await page.getByRole("button", { name: "Archived", exact: true }).click();
    await expect(page.getByRole("list", { name: /^Archived, 1 message$/ }).getByRole("listitem")).toContainText("Tom Becker");
    await page.getByRole("link", { name: /Tom Becker/ }).first().click();
    await page.getByRole("article", { name: /Blocked: API keys/ }).getByRole("button", { name: "Move to inbox" }).click();
    await expect(jarvis.toast("Moved back to the inbox.")).toBeVisible();
  });

  test("a message becomes a task, and how much a sender matters can be set from the message", async ({ jarvis, page }) => {
    await jarvis.open("/inbox");
    await page.getByRole("link", { name: /Priya Nair/ }).first().click();
    const message = page.getByRole("article", { name: /Launch checklist/ });
    await message.getByRole("button", { name: "Add as task" }).click();
    await expect(jarvis.toast("Added to your tasks. The next plan will consider it.")).toBeVisible();
    const tasks = (await jarvis.api<{ tasks: { title: string; source_item_id: string | null }[] }>("GET", "/tasks?status=open")).tasks;
    expect(tasks.some((t) => t.source_item_id !== null && /launch checklist/i.test(t.title))).toBe(true);

    await message.getByLabel("How important is Priya Nair").selectOption("vip");
    await expect(jarvis.toast("Priya Nair updated. The next plan will use it.")).toBeVisible();
    const contacts = (await jarvis.api<{ contacts: { display: string; tier: string }[] }>("GET", "/contacts")).contacts;
    expect(contacts.find((c) => c.display === "Priya Nair")?.tier).toBe("vip");
  });
});
