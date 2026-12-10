"use client";

// Installing Argus as an app: the service worker, and the browser's install offer where it makes one
// (Chrome and Edge on Android and desktop). Safari has no offer; the owner uses Share → Add to Home Screen.

import { useSyncExternalStore } from "react";

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let offer: InstallPrompt | null = null;
let installed = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

function standalone(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** Called once from the app's providers. */
export function startInstallSupport(): () => void {
  const keep = (e: Event) => {
    e.preventDefault(); // the offer is made from Settings, when the owner asks
    offer = e as InstallPrompt;
    changed();
  };
  const done = () => {
    offer = null;
    installed = true;
    changed();
  };
  window.addEventListener("beforeinstallprompt", keep);
  window.addEventListener("appinstalled", done);
  // A service worker needs a secure page (HTTPS, or this computer itself); a dev server gets none,
  // so a stale copy of the code is never served while it changes.
  if ("serviceWorker" in navigator && window.isSecureContext && process.env.NODE_ENV === "production") {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  }
  return () => {
    window.removeEventListener("beforeinstallprompt", keep);
    window.removeEventListener("appinstalled", done);
  };
}

export type InstallState =
  | { kind: "installed" }
  | { kind: "offer" }
  | { kind: "ios" }
  | { kind: "insecure" }
  | { kind: "manual" };

function read(): InstallState["kind"] {
  if (typeof window === "undefined") return "manual";
  if (installed || standalone()) return "installed";
  if (offer) return "offer";
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1)) return "ios";
  if (!window.isSecureContext) return "insecure";
  return "manual";
}

export function useInstall(): { state: InstallState["kind"]; install: () => Promise<boolean> } {
  const state = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
    () => "manual" as const,
  );
  const install = async () => {
    if (!offer) return false;
    const asked = offer;
    await asked.prompt();
    const { outcome } = await asked.userChoice;
    offer = null;
    if (outcome === "accepted") installed = true;
    changed();
    return outcome === "accepted";
  };
  return { state, install };
}
