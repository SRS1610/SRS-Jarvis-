import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FRESH, isSoftwareRenderer, pace, TOO_SLOW_FPS, type Pace } from "./quality";

describe("renderer names", () => {
  it("recognises renderers that draw on the processor", () => {
    for (const name of [
      "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
      "llvmpipe (LLVM 15.0.7, 256 bits)",
      "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "Apple Software Renderer",
      "softpipe",
    ]) {
      expect(isSoftwareRenderer(name), name).toBe(true);
    }
  });

  it("leaves graphics chips, and names it cannot read, alone", () => {
    for (const name of [
      "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
      "Mali-G78",
      "Adreno (TM) 730",
      "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "Mozilla",
      "",
    ]) {
      expect(isSoftwareRenderer(name), name).toBe(false);
    }
  });
});

/** Feed measuring windows to the ladder; returns every state on the way. */
function run(rates: number[], target = 60, floorAt = 0.5): (Pace | "give-up")[] {
  const seen: (Pace | "give-up")[] = [];
  let p: Pace = FRESH;
  for (const fps of rates) {
    const next = pace(p, fps, target, p.scale <= floorAt);
    seen.push(next);
    if (next === "give-up") break;
    p = next;
  }
  return seen;
}

describe("the quality ladder on automatic", () => {
  it("leaves a device that holds its frame rate alone", () => {
    expect(run([60, 59, 61, 55, 49])).toEqual(Array(5).fill(FRESH));
  });

  it("ignores one slow window between good ones", () => {
    const seen = run([60, 30, 60, 30, 60]);
    expect(seen.at(-1)).toEqual(FRESH);
    expect(seen.every((p) => p !== "give-up" && p.scale === 1)).toBe(true);
  });

  it("draws fewer pixels after two slow windows in a row, one step at a time", () => {
    const seen = run([40, 40, 40, 40]);
    expect(seen.map((p) => (p === "give-up" ? p : p.scale))).toEqual([1, 0.75, 0.75, 0.5]);
  });

  it("stays at the lowest resolution when that is merely slow, however long it lasts", () => {
    const seen = run([40, 40, 40, 40, 30, 25, TOO_SLOW_FPS, 22, 21, 24]);
    expect(seen).not.toContain("give-up");
    expect(seen.at(-1)).toMatchObject({ scale: 0.5 });
  });

  it("goes straight to the lowest resolution when the rate is hopeless, then gives the living portrait up", () => {
    const seen = run([9, 10, 10, 9]);
    expect(seen.map((p) => (p === "give-up" ? p : p.scale))).toEqual([1, 0.5, 0.5, "give-up"]);
  });

  it("gives up after two hopeless windows where a lower scale would change nothing", () => {
    // A low tier on an ordinary screen is at its smallest picture from the second step on.
    expect(run([10, 10, 10, 10], 60, 0.75).map((p) => (p === "give-up" ? p : p.scale))).toEqual([1, 0.5, 0.5, "give-up"]);
    expect(run([10, 10], 60, 1)).toEqual([{ scale: 1, slow: 0, hopeless: 1 }, "give-up"]);
  });

  it("needs the two hopeless windows to follow each other", () => {
    const seen = run([10, 10, 10, 30, 10, 30, 10, 10]);
    expect(seen.slice(0, -1)).not.toContain("give-up");
    expect(seen.at(-1)).toBe("give-up");
  });

  it("judges a phone against its own target of 30", () => {
    expect(run([29, 27, 25, 26], 30)).toEqual(Array(4).fill(FRESH));
    expect(run([22, 22], 30).at(-1)).toMatchObject({ scale: 0.75 });
    expect(run([12, 12, 12, 12], 30).at(-1)).toBe("give-up");
  });
});

describe("when the simple portrait stands in", () => {
  const session = new Map<string, string>();

  /** A browser whose WebGL 2 context, if it has one, reports this renderer name. */
  function browser(renderer: string | null): void {
    const gl = {
      getExtension: (name: string) => (name === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: 0x9246 } : null),
      getParameter: () => renderer,
    };
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => (renderer === null ? null : gl) }) });
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => session.get(k) ?? null,
      setItem: (k: string, v: string) => void session.set(k, v),
      removeItem: (k: string) => void session.delete(k),
    });
  }

  beforeEach(() => {
    vi.resetModules(); // the look at the graphics hardware is taken once per page
    session.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("always does without WebGL 2, whatever quality is chosen", async () => {
    browser(null);
    const { standInReason } = await import("./quality");
    expect(standInReason("auto")).toBe("no-webgl");
    expect(standInReason("high")).toBe("no-webgl");
  });

  it("does on automatic where there is no graphics chip, and not when the owner fixed a quality", async () => {
    browser("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)");
    const { standInReason } = await import("./quality");
    expect(standInReason("auto")).toBe("software");
    expect(standInReason("low")).toBeNull();
    expect(standInReason("high")).toBeNull();
  });

  it("does not on a graphics chip, until the portrait was measured as too slow in this visit", async () => {
    browser("ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)");
    const { rememberSlow, retryPortrait, setQualityChoice, standInReason } = await import("./quality");
    expect(standInReason("auto")).toBeNull();
    rememberSlow();
    expect(standInReason("auto")).toBe("slow");
    expect(standInReason("medium")).toBeNull();
    retryPortrait();
    expect(standInReason("auto")).toBeNull();
    // Choosing a quality is also a request to try again.
    rememberSlow();
    setQualityChoice("auto");
    expect(standInReason("auto")).toBeNull();
  });
});
