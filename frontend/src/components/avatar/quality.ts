// Quality tiers for the avatar, chosen from what the device can do and corrected by what it
// actually achieves. The owner can pin a tier per device in Settings.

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

/** A first guess from the GPU's name and the machine's size. */
export function detectTier(gl: WebGLRenderingContext | WebGL2RenderingContext): Tier {
  let renderer = "";
  try {
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    renderer = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  } catch {
    // Some browsers hide the renderer name; fall through to the hardware hints.
  }
  if (/swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer)) return "low";
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = nav.hardwareConcurrency ?? 4;
  const memory = nav.deviceMemory ?? 4;
  if (cores <= 2 || memory <= 2) return "low";
  if (isMobile() || cores <= 4 || memory <= 4 || /mali-[4t]|adreno \(tm\) [2-5]|powervr|intel.*(hd|uhd) graphics [2-6]/i.test(renderer)) return "medium";
  return "high";
}

let webgl: boolean | null = null;

/** Whether this browser can create a WebGL 2 context at all. */
export function hasWebGL(): boolean {
  if (webgl !== null) return webgl;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false });
    webgl = Boolean(gl);
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    webgl = false;
  }
  return webgl;
}

declare global {
  interface Window {
    /** Live avatar statistics, read by Settings and the performance check. */
    __jarvisAvatar?: { fps: number; dpr: number; tier: Tier; target: number };
  }
}
