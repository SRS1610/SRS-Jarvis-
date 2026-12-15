import type { Metadata } from "next";
import { API_ORIGIN } from "@/lib/server/api-origin";
import { Login } from "./login";

export const metadata: Metadata = { title: "Sign in" };

type Offered = { demo: boolean | null; google: boolean | null };

/**
 * Whether this server runs in demo mode and offers Google sign-in. Asked here, on the server, so
 * that those buttons are part of the first paint and the sign-in form does not jump when they arrive.
 */
async function offered(): Promise<Offered> {
  try {
    const res = await fetch(`${API_ORIGIN}/health`, { cache: "no-store", signal: AbortSignal.timeout(1500) });
    if (!res.ok) return { demo: null, google: null };
    const body = (await res.json()) as { demo_mode?: unknown; google_sign_in?: unknown };
    const flag = (v: unknown) => (typeof v === "boolean" ? v : null);
    return { demo: flag(body.demo_mode), google: flag(body.google_sign_in) };
  } catch {
    return { demo: null, google: null }; // the page still works: the browser asks again
  }
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ demo, google }, query] = await Promise.all([offered(), searchParams]);
  const reason = typeof query.error === "string" ? query.error : undefined; // why Google sign-in did not finish
  return <Login demo={demo} google={google} reason={reason} />;
}
