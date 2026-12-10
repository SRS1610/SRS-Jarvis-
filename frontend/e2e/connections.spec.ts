import { expect, test, type Argus } from "./fixtures";

interface Provider {
  provider: string;
  name: string;
  connection: { id: string; account_label: string; scopes: { scope: string; label: string }[]; last_sync_at: string | null } | null;
  last_revoked: { revoked_at: string | null; purged_at: string | null; purge_deadline: string | null } | null;
}

const providers = async (jarvis: Argus) => (await jarvis.api<{ providers: Provider[] }>("GET", "/connections")).providers;
const count = async (jarvis: Argus, source: string) =>
  (await jarvis.api<{ items: unknown[] }>("GET", `/items?filter=inbox&source=${source}`)).items.length;

test.describe("connections", () => {
  test("each connection shows its account, exactly what it allows, and when it last synced", async ({ jarvis, page }) => {
    await jarvis.open("/connections");
    const every = await providers(jarvis);
    expect(every.map((p) => p.provider).sort()).toEqual(["google", "imap", "twilio_sms", "whatsapp"]);
    const all = every.filter((p) => p.connection);
    expect(all.map((p) => p.provider).sort()).toEqual(["google", "twilio_sms", "whatsapp"]); // another mailbox is the owner's to add
    for (const p of all) {
      const card = page.locator(`section[aria-labelledby='conn-${p.provider}']`);
      await expect(card.getByRole("heading", { level: 2, name: p.name })).toBeVisible();
      await expect(card.getByText("Connected", { exact: true })).toBeVisible();
      await expect(card.getByText(p.connection!.account_label)).toBeVisible();
      await expect(card.getByRole("heading", { name: "What Argus may do" })).toBeVisible();
      for (const scope of p.connection!.scopes) await expect(card.getByText(scope.label).first()).toBeVisible();
      expect(p.connection!.last_sync_at, `${p.name} has synced`).not.toBeNull();
      await expect(card.getByText("Not synced yet")).toHaveCount(0);
      await expect(card.getByRole("button", { name: `Revoke ${p.name}` })).toBeVisible();
    }
    // Sending and calendar changes are separate permissions, and say so.
    const google = page.locator("section[aria-labelledby='conn-google']");
    await expect(google.getByRole("heading", { name: "Not allowed yet" })).toBeVisible();
    const rules = page.locator("section[aria-labelledby='conn-rules']");
    await expect(rules.getByRole("heading", { name: "How your data is handled" })).toBeVisible();
    await expect(rules.getByText("Argus never sends a message or changes your calendar on its own.", { exact: false })).toBeVisible();
  });

  test("a permission is added only when the owner asks for it", async ({ jarvis, page }) => {
    await jarvis.open("/connections");
    const before = (await providers(jarvis)).find((p) => p.provider === "google")!.connection!.scopes.length;
    await page.getByRole("button", { name: /^Allow\s*: Send email/ }).click();
    await expect(jarvis.toast("Permission added.")).toBeVisible();
    await expect.poll(async () => (await providers(jarvis)).find((p) => p.provider === "google")!.connection!.scopes.length).toBe(before + 1);
    await expect(page.locator("section[aria-labelledby='conn-google']").getByText("only when you press Confirm on that action").first()).toBeVisible();
  });

  test("Sync now reports what came in", async ({ jarvis, page }) => {
    await jarvis.open("/connections");
    const before = (await providers(jarvis)).find((p) => p.provider === "google")!.connection!.last_sync_at!;
    await page.locator("section[aria-labelledby='conn-google']").getByRole("button", { name: "Sync now" }).click();
    await expect(jarvis.toast(/^(Synced: .+\.|Up to date\. Nothing new\.)$/)).toBeVisible();
    await expect.poll(async () => new Date((await providers(jarvis)).find((p) => p.provider === "google")!.connection!.last_sync_at!).getTime()).toBeGreaterThanOrEqual(new Date(before).getTime());
  });

  test("revoking a connection destroys its tokens and deletes what was synced from it", async ({ jarvis, page }) => {
    await jarvis.open("/connections");
    expect(await count(jarvis, "sms")).toBeGreaterThan(0);
    const emails = await count(jarvis, "gmail");

    const card = page.locator("section[aria-labelledby='conn-twilio_sms']");
    await card.getByRole("button", { name: "Revoke SMS (Twilio)" }).click();
    const dialog = page.getByRole("dialog", { name: "Revoke SMS (Twilio)?" });
    await expect(dialog.getByText(/is deleted within 24 hours, usually at once\./)).toBeVisible();
    // Nothing happens until the second, explicit step.
    expect((await providers(jarvis)).find((p) => p.provider === "twilio_sms")!.connection).not.toBeNull();
    await dialog.getByRole("button", { name: "Revoke and delete" }).click();
    await expect(jarvis.toast("SMS (Twilio) is revoked. Its tokens are gone.")).toBeVisible();

    await expect(card.getByText(/^Revoked .+\. Tokens were destroyed then\./)).toBeVisible();
    await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
    const sms = (await providers(jarvis)).find((p) => p.provider === "twilio_sms")!;
    expect(sms.connection).toBeNull();
    expect(sms.last_revoked?.revoked_at).toBeTruthy();
    // Deletion is promised within 24 hours; in practice it has already happened.
    const deadline = new Date(sms.last_revoked!.purge_deadline ?? sms.last_revoked!.purged_at!).getTime() - new Date(sms.last_revoked!.revoked_at!).getTime();
    expect(deadline).toBeLessThanOrEqual(24 * 3600 * 1000);
    await expect.poll(() => count(jarvis, "sms")).toBe(0);
    // The other channels are untouched.
    expect(await count(jarvis, "gmail")).toBe(emails);
    expect((await jarvis.audit()).some((r) => r.kind === "connection" && r.name === "revoked")).toBe(true);

    // The inbox no longer offers anything from that channel.
    await jarvis.go("Inbox");
    await page.getByRole("button", { name: "All", exact: true }).click();
    await page.getByLabel("Channel").selectOption({ label: "SMS" });
    await expect(page.getByRole("list", { name: /^All, / })).toHaveCount(0);
  });

  test("a second Google account and another mailbox sit next to the first, and a reply says where it leaves from", async ({ jarvis, page }) => {
    await jarvis.open("/connections");
    const google = page.locator("section[aria-labelledby='conn-google']");
    await google.getByRole("button", { name: "Add another Google account" }).click();
    await google.getByRole("button", { name: "Connect another Google account" }).click();
    await expect(jarvis.toast("Another Google account is connected.")).toBeVisible();
    await expect(google.getByRole("button", { name: "Connect another Google account" })).toHaveCount(0); // the form closes by itself
    await expect(google.getByRole("button", { name: "Add another Google account" })).toBeVisible();
    const accounts = google.getByRole("list", { name: "Google accounts" }).locator(":scope > li");
    await expect(accounts).toHaveCount(2);
    await expect(accounts.first().getByText("Default", { exact: true })).toBeVisible();
    await expect(google.getByText("2 connected", { exact: true })).toBeVisible();
    // Each account has its own permissions and its own Revoke.
    await expect(google.getByRole("button", { name: /^Allow\s*: Send email.*, for work\.2@acme\.example/ })).toBeVisible();
    await expect(google.getByRole("button", { name: /^Revoke Google work\.2@acme\.example/ })).toBeVisible();

    const mailbox = page.locator("section[aria-labelledby='conn-imap']");
    await expect(mailbox.getByText("Not connected", { exact: true })).toBeVisible();
    await mailbox.getByLabel("Email address").fill("me@fastmail.example");
    await mailbox.getByRole("button", { name: "Connect the demo mailbox" }).click();
    await expect(jarvis.toast("The mailbox is connected. The first sync has started.")).toBeVisible();
    await expect(mailbox.getByText("me@fastmail.example (demo)")).toBeVisible();
    await expect(mailbox.getByRole("heading", { name: "What Argus may do" })).toBeVisible();
    await expect(mailbox.getByText("Read your inbox, without marking anything as read")).toBeVisible();

    // With two email accounts, a drafted reply names the account it would leave from.
    await jarvis.open("/");
    await jarvis.ask("Draft a reply to Maria");
    const card = jarvis.card(/^Send email/, jarvis.log);
    await expect(card.getByText(/^From alex@acme\.example \(demo\)$/)).toBeVisible(); // the account Maria wrote to
    await card.getByRole("button", { name: "Edit" }).click();
    const from = page.getByRole("dialog").getByLabel("Send from");
    await expect(from.locator("option")).toHaveCount(3);
  });

  test("coming back from Google with a refusal is explained, not hidden", async ({ jarvis, page }) => {
    await jarvis.open("/connections?error=denied");
    await expect(page.getByText(/the permission request was declined/)).toBeVisible();
    await page.goto("/connections?connected=google");
    await expect(jarvis.toast("Google is connected. The first sync has started.")).toBeVisible();
  });
});
