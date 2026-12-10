import type { Metadata } from "next";
import { API_ORIGIN } from "@/lib/server/api-origin";
import { Login } from "./login";

export const metadata: Metadata = { title: "Sign in" };

/**
 * Whether this server runs in demo mode. Asked here, on the server, so that the demo buttons are
 * part of the first paint and the sign-in form does not jump when they arrive.
 */
async function demoMode(): Promise<boolean | null> {
  try {
    const res = await fetch(`${API_ORIGIN}/health`, { cache: "no-store", signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const body = (await res.json()) as { demo_mode?: unknown };
    return typeof body.demo_mode === "boolean" ? body.demo_mode : null;
  } catch {
    return null; // the page still works: the browser asks again
  }
}

export default async function Page() {
  return <Login demo={await demoMode()} />;
}
