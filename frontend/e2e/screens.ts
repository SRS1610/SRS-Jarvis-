import type { Locator, Page } from "@playwright/test";

export interface Screen {
  name: string;
  path: string;
  /** Something that is only there once the screen's data has arrived. */
  ready: (page: Page) => Locator;
}

/** The signed-in screens of the app, in the order of the rail. */
export const SCREENS: Screen[] = [
  { name: "Today", path: "/", ready: (p) => p.locator("section[aria-labelledby='now-plan'] li").first() },
  { name: "Inbox", path: "/inbox", ready: (p) => p.getByRole("list", { name: /^Needs reply, / }) },
  { name: "Calendar", path: "/calendar", ready: (p) => p.getByRole("button", { name: /Design critique/ }).first() },
  { name: "Plan", path: "/plan", ready: (p) => p.getByRole("region", { name: "Top priorities" }).getByRole("listitem").first() },
  { name: "Insights", path: "/insights", ready: (p) => p.locator("section[aria-labelledby='facts-suggested'] > ul > li").first() },
  { name: "Connections", path: "/connections", ready: (p) => p.locator("section[aria-labelledby='conn-google']").getByText("What Jarvis may do") },
  { name: "Settings", path: "/settings", ready: (p) => p.locator("#audit tbody tr").first() },
];
