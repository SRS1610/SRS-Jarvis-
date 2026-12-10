import AxeBuilder from "@axe-core/playwright";
import { expect, test as base, type Locator, type Page } from "@playwright/test";

export interface Options {
  /** "connected": the made-up accounts are connected and set-up is done. "empty": as at first sign-in. */
  workspace: "connected" | "empty";
  /** Spoken replies on. Off by default, so answers are not paced at speaking speed. */
  spoken: boolean;
  /**
   * The test browser draws on the processor: it has no graphics chip. With quality on "automatic",
   * Jarvis shows the simple portrait on such a machine, and that is how most tests run. "living"
   * fixes the portrait's quality on this device first, as an owner can in Settings, for the tests
   * that are about the living portrait.
   */
  portrait: "automatic" | "living";
}

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface AuditRow {
  id: number;
  actor: string;
  kind: string;
  name: string;
  detail: Record<string, unknown>;
  action_id: string | null;
}

export interface Action {
  id: string;
  type: string;
  status: string;
  channel: string;
  payload: Record<string, unknown>;
  preview: Record<string, unknown>;
  result: Record<string, unknown> | null;
}

/** The signed-in owner's view of the app, with a few helpers that read like the things a person does. */
export class Jarvis {
  constructor(
    readonly page: Page,
    private readonly headers: Record<string, string>,
  ) {}

  /** Call the API as the signed-in owner (for arranging a test and for checking what really happened). */
  async api<T = unknown>(method: Method, path: string, data?: unknown): Promise<T> {
    const res = await this.page.request.fetch(`/api${path}`, { method, headers: method === "GET" ? {} : this.headers, data });
    expect(res.ok(), `${method} ${path} answered ${res.status()}`).toBeTruthy();
    return (await res.json()) as T;
  }

  /** Call the API as the signed-in owner and return whatever it answers, refusals included. */
  async request(method: Method, path: string, data?: unknown): Promise<{ status: number; body: string }> {
    const res = await this.page.request.fetch(`/api${path}`, { method, headers: method === "GET" ? {} : this.headers, data });
    return { status: res.status(), body: await res.text() };
  }

  async actions(status = "all"): Promise<Action[]> {
    return (await this.api<{ actions: Action[] }>("GET", `/actions?status=${status}`)).actions;
  }

  async audit(): Promise<AuditRow[]> {
    return (await this.api<{ rows: AuditRow[] }>("GET", "/audit?limit=500")).rows;
  }

  /** The status line next to the avatar: Ready, Listening, Thinking, Speaking. */
  status(text: string): Locator {
    return this.page.getByRole("status").filter({ hasText: new RegExp(`^${text}$`) }).first();
  }

  /** Open a screen and wait until Jarvis has finished starting up. */
  async open(path = "/"): Promise<void> {
    await this.page.goto(path);
    // On a phone, away from Today, the status is carried by the round Jarvis button.
    const button = this.page.getByRole("button", { name: /^Open Jarvis\. Ready/ });
    await expect(this.status("Ready").or(button).first()).toBeVisible({ timeout: 30_000 });
  }

  /** Go to another screen the way a person does, with the rail. */
  async go(name: string): Promise<void> {
    await this.page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: false }).first().click();
  }

  get log(): Locator {
    return this.page.getByRole("log", { name: "Conversation with Jarvis" });
  }

  get input(): Locator {
    return this.page.getByLabel("Message Jarvis");
  }

  /** Type a request and wait until the reply is complete. */
  async ask(text: string): Promise<void> {
    await this.input.fill(text);
    await this.input.press("Enter");
    await this.replied();
  }

  /** The reply has finished streaming (the Stop button in the dock is gone again). */
  async replied(): Promise<void> {
    await expect(this.page.getByRole("button", { name: "Stop Jarvis" })).toHaveCount(0, { timeout: 30_000 });
    await expect(this.log.getByText("Thinking…")).toHaveCount(0);
  }

  /** A pending-action card by the start of its accessible name, e.g. "Send email". */
  card(name: string | RegExp, within: Locator | Page = this.page): Locator {
    return within.getByRole("article", { name }).first();
  }

  toast(text: string | RegExp): Locator {
    return this.page.getByRole("status").getByText(text).first();
  }
}

export const test = base.extend<Options & { jarvis: Jarvis }>({
  workspace: ["connected", { option: true }],
  spoken: [false, { option: true }],
  portrait: ["automatic", { option: true }],

  // What the browser remembers before the first page loads.
  storageState: async ({ portrait, baseURL }, provide) => {
    const origin = new URL(baseURL ?? "http://127.0.0.1").origin;
    const localStorage = portrait === "living" ? [{ name: "jarvis-avatar-quality", value: "low" }] : [];
    await provide({ cookies: [], origins: localStorage.length ? [{ origin, localStorage }] : [] });
  },

  jarvis: async ({ page, baseURL, workspace, spoken }, provide) => {
    const origin = new URL(baseURL ?? "http://127.0.0.1").origin;
    const signIn = await page.request.post("/api/auth/demo", { headers: { origin } });
    expect(signIn.ok(), `demo sign-in answered ${signIn.status()}`).toBeTruthy();
    const { csrf_token } = (await signIn.json()) as { csrf_token: string };
    const headers = { origin, "x-csrf-token": csrf_token };
    const jarvis = new Jarvis(page, headers);
    // Every test starts from the same made-up world.
    await jarvis.api("POST", "/demo/reset");
    if (workspace === "connected") await jarvis.api("POST", "/demo/seed");
    if (!spoken) await jarvis.api("PATCH", "/settings", { prefs: { voice: { provider: "auto", voice_id: "", muted: true, hands_free: false, rate: 1 } } });
    await provide(jarvis);
  },
});

export { expect };

/**
 * WCAG 2.2 A and AA rules, as axe knows them. Returns the violations in a form that reads well in a failure.
 * Colours are judged once the screen has settled: halfway through a fade, text is blended with what is behind it.
 */
export async function accessibility(page: Page): Promise<string[]> {
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime)));
    await Promise.all(finite.map((a) => a.finished.catch(() => undefined)));
  });
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return results.violations.map((v) => {
    const nodes = v.nodes.slice(0, 8).map((n) => `   ${n.target.join(" ")}  ${n.failureSummary?.split("\n").slice(1, 2).join(" ").trim() ?? ""}`);
    const more = v.nodes.length > 8 ? `\n   … and ${v.nodes.length - 8} more` : "";
    return `${v.id} (${v.impact}): ${v.help}\n${nodes.join("\n")}${more}`;
  });
}
