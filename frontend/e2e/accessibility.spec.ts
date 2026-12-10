import type { Page } from "@playwright/test";
import { accessibility, expect, test, type Jarvis } from "./fixtures";

interface Screen {
  name: string;
  path: string;
  /** Something that is only there once the screen's data has arrived. */
  ready: (page: Page) => ReturnType<Page["locator"]>;
  /** Bring the screen into the state worth checking (a message open, a table shown). */
  prepare?: (page: Page, jarvis: Jarvis) => Promise<void>;
}

const SCREENS: Screen[] = [
  { name: "Today", path: "/", ready: (p) => p.locator("section[aria-labelledby='now-plan'] li").first() },
  {
    name: "Inbox",
    path: "/inbox",
    ready: (p) => p.getByRole("list", { name: /^Needs reply, / }),
    prepare: async (p) => {
      await p.getByRole("link", { name: /Maria Santos/ }).first().click();
      await expect(p.getByRole("article", { name: /Contract renewal/ })).toBeVisible();
    },
  },
  { name: "Calendar", path: "/calendar", ready: (p) => p.getByRole("button", { name: /Design critique/ }).first() },
  { name: "Plan", path: "/plan", ready: (p) => p.getByRole("region", { name: "Top priorities" }).getByRole("listitem").first() },
  {
    name: "Insights",
    path: "/insights",
    ready: (p) => p.locator("section[aria-labelledby='facts-suggested'] > ul > li").first(),
    prepare: async (p) => {
      await p.getByRole("figure", { name: "Time to reply" }).getByRole("button", { name: /^Table view/ }).click();
    },
  },
  { name: "Connections", path: "/connections", ready: (p) => p.locator("section[aria-labelledby='conn-google']").getByText("What Jarvis may do") },
  { name: "Settings", path: "/settings", ready: (p) => p.locator("#audit tbody tr").first() },
];

async function check(page: Page): Promise<void> {
  expect(await accessibility(page)).toEqual([]);
}

for (const theme of ["dark", "light"] as const) {
  test.describe(`WCAG 2.2 AA, ${theme} theme`, () => {
    test.beforeEach(async ({ jarvis }) => {
      await jarvis.api("PATCH", "/settings", { prefs: { theme } });
    });

    for (const screen of SCREENS) {
      test(`${screen.name}: no violations, one main heading, a title`, async ({ jarvis, page }) => {
        await jarvis.open(screen.path);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(screen.ready(page)).toBeVisible();
        await screen.prepare?.(page, jarvis);
        await check(page);
        await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
        await expect(page).toHaveTitle(`${screen.name} · Jarvis`);
        // Landmarks: one main, a named navigation, the conversation beside it.
        await expect(page.getByRole("main")).toHaveCount(1);
        await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(1);
      });
    }

    test("a conversation with a tool call, cards and a waiting action", async ({ jarvis, page }) => {
      await jarvis.open("/");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await jarvis.ask("What needs a reply?");
      await jarvis.log.getByText("Searched your inbox").click();
      await jarvis.ask("Draft a reply to Maria");
      await expect(jarvis.card(/^Send email/, jarvis.log)).toBeVisible();
      await check(page);
    });

    test("dialogs: first-use confirmation, editing a draft, the command bar, an event, revoking, deleting", async ({ jarvis, page }) => {
      await jarvis.open("/");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await jarvis.ask("Draft a reply to Maria");
      const card = jarvis.card(/^Send email/, jarvis.log);

      await card.getByRole("button", { name: "Confirm" }).click();
      const first = page.getByRole("dialog", { name: "Your first email through Jarvis" });
      await expect(first).toBeVisible();
      await check(page);
      // Focus is inside the dialog, Esc closes it, and focus goes back to where it came from.
      expect(await first.evaluate((d) => d.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Escape");
      await expect(first).toHaveCount(0);
      await expect(card.getByRole("button", { name: "Confirm" })).toBeFocused();

      await card.getByRole("button", { name: "Edit" }).click();
      const edit = page.getByRole("dialog", { name: "Edit: send email" });
      await expect(edit).toBeVisible();
      // What the dialog is for is read out with its name.
      await expect(edit).toHaveAccessibleDescription("Nothing is sent until you press Confirm on the card.");
      await check(page);
      await page.keyboard.press("Escape");
      await expect(card.getByRole("button", { name: "Edit" })).toBeFocused();

      await page.locator("#main").focus();
      await page.keyboard.press("/");
      await expect(page.getByRole("combobox", { name: "Type a command or a question" })).toBeFocused();
      await check(page);
      await page.keyboard.press("Escape");

      await jarvis.go("Calendar");
      // The entry's name starts with the title that is shown, then gives the day and time in words.
      const entry = page.getByRole("button", { name: /^Design critique: onboarding on \w+ \d+ \w+, \d\d:\d\d to \d\d:\d\d/ }).first();
      await entry.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await check(page);
      await page.keyboard.press("Escape");
      await expect(entry).toBeFocused();

      await jarvis.go("Connections");
      await page.getByRole("button", { name: "Revoke SMS (Twilio)" }).click();
      await expect(page.getByRole("dialog", { name: "Revoke SMS (Twilio)?" })).toBeVisible();
      await check(page);
      await page.keyboard.press("Escape");

      await jarvis.go("Settings");
      await page.locator("#data").getByRole("button", { name: "Delete everything" }).click();
      await expect(page.getByRole("dialog", { name: "Delete everything?" })).toBeVisible();
      await check(page);
    });
  });
}

test.describe("WCAG 2.2 AA, outside the app", () => {
  test("sign-in, the sign-in link sent, and a wrong link", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByRole("heading", { level: 1, name: "Jarvis" })).toBeVisible();
    await check(page);
    await page.getByLabel("Email address").fill("someone@example.com");
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
    await check(page);
    await page.goto("/login/verify?token=nope");
    await expect(page.getByText(/invalid or has expired/)).toBeVisible();
    await check(page);
  });

  test("the page that is not there", async ({ jarvis, page }) => {
    await jarvis.api("GET", "/auth/me");
    await page.goto("/nowhere");
    await expect(page.getByRole("heading", { level: 1, name: "There is nothing at this address" })).toBeVisible();
    await check(page);
  });
});

test.describe("WCAG 2.2 AA, first-run setup", () => {
  test.use({ workspace: "empty" });

  test("every step of setup", async ({ jarvis, page }) => {
    await jarvis.page.goto("/onboarding");
    for (const title of ["Connect Google", "Connect WhatsApp Business", "Your working day", "Voice and look", "Your first brief"]) {
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await check(page);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      if (title !== "Your first brief") await page.getByRole("button", { name: /^(Continue|Skip for now)$/ }).last().click();
    }
  });
});

test.describe("keyboard", () => {
  test("the first Tab stop skips to the content, and every stop shows where it is", async ({ jarvis, page }) => {
    await jarvis.open("/plan");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main")).toBeFocused();

    // Walk the first stops of the page: each one has a visible focus indicator.
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      const ring = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const s = getComputedStyle(el);
        const outline = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2;
        return { tag: `${el.tagName.toLowerCase()} “${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}”`, visible: outline || s.boxShadow !== "none" };
      });
      expect(ring.visible, `focus indicator on ${ring.tag}`).toBe(true);
    }
  });

  test("the whole core loop works without a mouse: ask, read the draft, confirm it", async ({ jarvis, page }) => {
    await jarvis.open("/");
    await page.keyboard.press("/");
    await page.keyboard.type("Draft a reply to Maria");
    await page.keyboard.press("Enter");
    await jarvis.replied();
    const card = jarvis.card(/^Send email/, jarvis.log);
    await card.getByRole("button", { name: "Confirm" }).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Your first email through Jarvis" });
    await expect(dialog).toBeVisible();
    // The safe choice has the focus: pressing Enter by reflex does not send.
    await expect(dialog.getByRole("button", { name: "Not yet" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Yes, send email" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(jarvis.toast(/Email sent/)).toBeVisible();
    expect((await jarvis.actions()).find((a) => a.type === "send_email")?.status).toBe("executed");
    // The buttons are gone with the confirmation. The focus stays on the card, which now says Done.
    await expect(card).toContainText("Done");
    await expect(card).toBeFocused();
  });
});
