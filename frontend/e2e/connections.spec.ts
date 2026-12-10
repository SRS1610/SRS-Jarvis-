import { expect, test, type Jarvis } from "./fixtures";

interface Provider {
  provider: string;
  name: string;
  connection: { id: string; account_label: string; scopes: { scope: string; label: string }[]; last_sync_at: string | null } | null;
  last_revoked: { revoked_at: string | null; purged_at: string | null; purge_deadline: string | null } | null;
}

const providers = async (jarvis: Jarvis) => (await jarvis.api<{ providers: Provider[] }>("GET", "/connections")).providers;
const count = async (jarvis: Jarvis, source: string) =>
  (await jarvis.api<{ items: unknown[] }>("GET", `/items?filter=inbox&source=${source}`)).items.length;

test.describe("connections", () => {
  test("each connection shows its account, exactly what it allows, and when it last synced", async ({ jarvis, page }) => {
    await jarvis.open("/connections");
    const all = await providers(jarvis);
    expect(all.map((p) => p.provider).sort()).toEqual(["google", "twilio_sms", "whatsapp"]);
    for (const p of all) {
      const card = page.locator(`section[aria-labelledby='conn-${p.provider}']`);
      await expect(card.getByRole("heading", { level: 2, name: p.name })).toBeVisible();
      await expect(card.getByText("Connected", { exact: true })).toBeVisible();
      await expect(card.getByText(p.connection!.account_label)).toBeVisible();
      await expect(card.getByRole("heading", { name: "What Jarvis may do" })).toBeVisible();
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
    await expect(rules.getByText("Jarvis never sends a message or changes your calendar on its own.", { exact: false })).toBeVisible();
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

  test("coming back from Google with a refusal is explained, not hidden", async ({ jarvis, page }) => {
    await jarvis.open("/connections?error=denied");
    await expect(page.getByText(/the permission request was declined/)).toBeVisible();
    await page.goto("/connections?connected=google");
    await expect(jarvis.toast("Google is connected. The first sync has started.")).toBeVisible();
  });
});
