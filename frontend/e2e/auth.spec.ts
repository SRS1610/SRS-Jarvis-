import { expect, test } from "./fixtures";

test.describe("signing in", () => {
  test("a visitor without a session is sent to sign in, behind a strict content policy", async ({ page }) => {
    const response = await page.goto("/plan");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { level: 1, name: "Argus" })).toBeVisible();

    const headers = response?.headers() ?? {};
    const csp = headers["content-security-policy"] ?? "";
    const scripts = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src")) ?? "";
    expect(scripts).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
    expect(scripts).not.toContain("unsafe-inline");
    expect(scripts).not.toContain("unsafe-eval");
    for (const directive of ["default-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "connect-src 'self'"]) {
      expect(csp, directive).toContain(directive);
    }
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["x-powered-by"]).toBeUndefined();
  });

  test("the API answers nobody without a session", async ({ request }) => {
    for (const path of ["/api/items", "/api/plan/today", "/api/actions?status=pending", "/api/audit", "/api/settings/export"]) {
      expect((await request.get(path)).status(), path).toBe(401);
    }
    const confirm = await request.post("/api/actions/anything/confirm", { data: {} });
    expect([401, 403]).toContain(confirm.status());
  });

  test("asking for a sign-in link does not reveal whether the address is the owner's", async ({ page }) => {
    await page.goto("/login");
    // The page also has a password sign-in with its own email field: use the sign-in link's.
    const linkForm = page.locator("form", { has: page.getByRole("button", { name: "Email me a sign-in link" }) });
    await linkForm.getByLabel("Email address").fill("someone.else@example.com");
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
    await expect(page.getByText("If someone.else@example.com is the owner of this workspace")).toBeVisible();
    // For the app on a phone's home screen, the same email carries a code; a wrong one is refused.
    await page.getByLabel("Code from the email").fill("123456");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByText("That code is wrong or has expired.", { exact: false })).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
  });

  test("a sign-in link that is wrong or used up is refused", async ({ page }) => {
    await page.goto("/login/verify?token=not-a-real-token");
    await expect(page.getByText(/invalid or has expired/)).toBeVisible();
    expect(((await (await page.request.get("/api/auth/me")).json()) as { authenticated: boolean }).authenticated).toBe(false);
  });

  test("the demo workspace opens signed in, and signing out ends the session", async ({ jarvis, page }) => {
    await jarvis.open("/settings");
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    await page.locator("#devices").getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect(((await (await page.request.get("/api/auth/me")).json()) as { authenticated: boolean }).authenticated).toBe(false);
    await page.goto("/inbox");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("an address that leads nowhere says so and offers the way back", async ({ jarvis, page }) => {
    const response = await page.goto("/no-such-screen");
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1, name: "There is nothing at this address" })).toBeVisible();
    await page.getByRole("link", { name: "Go to Today" }).click();
    await expect(jarvis.status("Ready")).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/$/);
  });
});
