"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { serverNow, useJarvis } from "@/lib/jarvis";
import type { Owner } from "@/lib/types";

export interface Session {
  owner: Owner;
  demo: boolean;
  llm: string;
}

export const SessionContext = createContext<Session | null>(null);

/** The signed-in owner. Only available inside the app shell. */
export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession must be used inside the app shell");
  return session;
}

export function useTz(): string {
  return useSession().owner.timezone;
}

/** "Now" on the server's clock, refreshed on an interval. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const id = setInterval(() => setNow(serverNow()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

const DESKTOP = "(min-width: 1024px)";

function watchDesktop(changed: () => void): () => void {
  const media = window.matchMedia(DESKTOP);
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
}

/** Rail + drawer layout from 1024px; the single-column layout below. */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(watchDesktop, () => window.matchMedia(DESKTOP).matches, () => true);
}

/**
 * Hands a request to Jarvis from a button on a page. On small screens the conversation lives in
 * a sheet, so it is opened for the owner to see the answer arrive.
 */
export function useAsk(): { ask: (text: string) => void; busy: boolean } {
  const send = useJarvis((s) => s.send);
  const busy = useJarvis((s) => s.busy);
  const setSheet = useJarvis((s) => s.setSheetOpen);
  const desktop = useIsDesktop();
  const ask = (text: string) => {
    void send(text);
    if (!desktop) setSheet(true);
  };
  return { ask, busy };
}
