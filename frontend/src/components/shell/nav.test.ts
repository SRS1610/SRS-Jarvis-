import { describe, expect, it } from "vitest";
import { isActive, NAV, pageTitle } from "./nav";

describe("navigation", () => {
  it("has the seven places in the order of the rail", () => {
    expect(NAV.map((n) => n.label)).toEqual(["Today", "Inbox", "Calendar", "Plan", "Insights", "Connections", "Settings"]);
  });

  it("marks exactly one place as current", () => {
    for (const path of ["/", "/inbox", "/inbox/42", "/plan", "/settings"]) {
      expect(NAV.filter((n) => isActive(path, n.href)), path).toHaveLength(1);
    }
    expect(isActive("/inboxes", "/inbox")).toBe(false);
    expect(isActive("/inbox", "/")).toBe(false);
  });

  it("names the page for the small-screen title bar", () => {
    expect(pageTitle("/")).toBe("Today");
    expect(pageTitle("/plan")).toBe("Plan");
    expect(pageTitle("/somewhere-else")).toBe("Jarvis");
  });
});
