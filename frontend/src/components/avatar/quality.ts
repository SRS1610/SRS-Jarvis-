// Quality tiers for the avatar, chosen from what the device can do and corrected by what it
// actually achieves. Where even the lowest tier is too slow, the simple portrait stands in.
// The owner can pin a tier per device in Settings; a pinned tier is used as it is.

import { useSyncExternalStore } from "react";

export type Tier = "high" | "medium" | "low";
export type QualityChoice = Tier | "auto";

export const QUALITY_KEY = "jarvis-avatar-quality";

/** Upper bound on device-pixel-ratio for each tier. */
export const TIER_DPR: Record<Tier, number> = { high: 2, medium: 1.5, low: 1 };

export function qualityChoice(): QualityChoice {
  try {
    const v = localStorage.getItem(QUALITY_KEY);
    return v === "high" || v === "medium" || v === "low" ? v : "auto";
  } catch {
    return "auto";
  }
}

const watchers = new Set<() => void>();

/** Pin a tier on this device, or hand the choice back to Jarvis with "auto". Takes effect at once. */
export function setQualityChoice(choice: QualityChoice): void {
  try {
    if (choice === "auto") localStorage.removeItem(QUALITY_KEY);
    else localStorage.setItem(QUALITY_KEY, choice);
  } catch {
    // Private browsing: the choice lasts for this page only, which is still what was asked for.
  }
  retryPortrait();
  for (const changed of watchers) changed();
}

function watchQuality(changed: () => void): () => void {
  watchers.add(changed);
  window.addEventListener("storage", changed);
  return () => {
    watchers.delete(changed);
    window.removeEventListener("storage", changed);
  };
}

/** The owner's choice for this device, live. */
export function useQualityChoice(): QualityChoice {
  return useSyncExternalStore(watchQuality, qualityChoice, () => "auto");
}

export function isMobile(): boolean {
  return window.matchMedia("(pointer: coarse)").matches && Math.min(window.screen.width, window.screen.height) < 900;
}

/** Target frame rate: 60 on desktop, 30 on phones. */
export function targetFps(): number {
  return isMobile() ? 30 : 60;
}

function rendererName(gl: WebGLRenderingContext | WebGL2RenderingContext): string {
  try {
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    return String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  } catch {
    return ""; // some browsers hide the name; the hardware hints and the measured frame rate remain
  }
}

/** True when the name is that of a renderer that draws on the processor: there is no graphics chip behind it. */
export function isSoftwareRenderer(renderer: string): boolean {
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer);
}

/** A first guess from the GPU's name and the machine's size. */
export function detectTier(gl: WebGLRenderingContext | WebGL2RenderingContext): Tier {
  const renderer = rendererName(gl);
  if (isSoftwareRenderer(renderer)) return "low";
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = nav.hardwareConcurrency ?? 4;
  const memory = nav.deviceMemory ?? 4;
  if (cores <= 2 || memory <= 2) return "low";
  if (isMobile() || cores <= 4 || memory <= 4 || /mali-[4t]|adreno \(tm\) [2-5]|powervr|intel.*(hd|uhd) graphics [2-6]/i.test(renderer)) return "medium";
  return "high";
}

// ---- when the simple portrait stands in ------------------------------------------------------------

/**
 * Why the simple portrait is shown although the owner chose the living one:
 * the browser has no WebGL 2, the machine draws without a graphics chip, the living portrait was
 * measured as too slow here, or the browser took its graphics context away.
 */
export type StandIn = "no-webgl" | "software" | "slow" | "lost";

interface Graphics {
  webgl: boolean;
  software: boolean;
}

let probed: Graphics | null = null;

/** What this browser draws with: whether WebGL 2 exists at all, and whether a graphics chip is behind it. */
export function graphics(): Graphics {
  if (probed) return probed;
  const found: Graphics = { webgl: false, software: false };
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false });
    if (gl) {
      found.webgl = true;
      found.software = isSoftwareRenderer(rendererName(gl));
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    found.webgl = false;
  }
  probed = found;
  return found;
}

// A portrait that proved too slow is not tried again on every page of the same visit.
const SLOW_KEY = "jarvis-avatar-slow";

export function rememberSlow(): void {
  try {
    sessionStorage.setItem(SLOW_KEY, "1");
  } catch {
    // Without storage it is simply measured again on the next page.
  }
}

/** Forget that the living portrait was slow: the owner asked for it again. */
export function retryPortrait(): void {
  try {
    sessionStorage.removeItem(SLOW_KEY);
  } catch {
    // Nothing was remembered.
  }
}

function wasSlow(): boolean {
  try {
    return sessionStorage.getItem(SLOW_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Whether the simple portrait should stand in for the living one on this device, and why.
 * A machine without a graphics chip shades every pixel on the processor: the picture stutters and
 * the rest of the app waits for it, so on "auto" it is not even started there. A tier the owner
 * pinned is their decision and is always tried.
 */
export function standInReason(choice: QualityChoice): StandIn | null {
  const g = graphics();
  if (!g.webgl) return "no-webgl";
  if (choice !== "auto") return null;
  if (g.software) return "software";
  return wasSlow() ? "slow" : null;
}

/** Below this many frames a second at the lowest resolution, the simple portrait serves better. */
export const TOO_SLOW_FPS = 20;
const MIN_SCALE = 0.5;

export interface Pace {
  /** Share of the tier's resolution being drawn: 1, 0.75 or 0.5. */
  scale: number;
  /** Measuring windows in a row under 80 % of the target frame rate. */
  slow: number;
  /** Measuring windows in a row under TOO_SLOW_FPS. */
  hopeless: number;
}

export const FRESH: Pace = { scale: 1, slow: 0, hopeless: 0 };

/**
 * What one measuring window means on "auto". Two slow windows in a row lower the resolution, straight
 * to the lowest when the rate is hopeless; two hopeless windows at the lowest resolution give the
 * living portrait up. `floor` says that a lower scale would not make the picture any smaller.
 * Quality never climbs back mid-session, so it cannot oscillate.
 */
export function pace(p: Pace, measured: number, target: number, floor: boolean): Pace | "give-up" {
  const slow = measured < target * 0.8 ? p.slow + 1 : 0;
  const hopeless = measured < TOO_SLOW_FPS ? p.hopeless + 1 : 0;
  if (floor || p.scale <= MIN_SCALE) return hopeless >= 2 ? "give-up" : { scale: p.scale, slow: 0, hopeless };
  if (slow < 2) return { scale: p.scale, slow, hopeless };
  return { scale: hopeless >= 2 ? MIN_SCALE : Math.max(MIN_SCALE, p.scale - 0.25), slow: 0, hopeless: 0 };
}

// What the avatar on screen is doing about it, for Settings to explain.
export interface StandInReport {
  reason: StandIn;
  /** The frame rate that was measured, when the reason is "slow" and it was measured on this page. */
  fps: number | null;
}

let report: StandInReport | null = null;
const reportWatchers = new Set<() => void>();

export function publishStandIn(next: StandInReport | null): void {
  if (report?.reason === next?.reason && report?.fps === next?.fps) return;
  report = next;
  for (const changed of reportWatchers) changed();
}

function watchReport(changed: () => void): () => void {
  reportWatchers.add(changed);
  return () => {
    reportWatchers.delete(changed);
  };
}

/** Why the simple portrait is standing in right now, or null while the chosen avatar is shown. */
export function useStandIn(): StandInReport | null {
  return useSyncExternalStore(watchReport, () => report, () => null);
}

declare global {
  interface Window {
    /** Live avatar statistics, read by Settings and the performance check. */
    __jarvisAvatar?: { fps: number; dpr: number; tier: Tier; target: number };
  }
}
