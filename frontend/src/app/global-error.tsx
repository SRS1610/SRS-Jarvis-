"use client";

import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { useEffect } from "react";
import "./globals.css";

/**
 * The frame around every page failed, so this replaces the whole document and brings its own
 * styles and fonts. It depends on nothing else in the app: whatever broke is not needed here.
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
    try {
      const saved = localStorage.getItem("jarvis-theme") ?? "dark";
      const light = saved === "light" || (saved === "system" && matchMedia("(prefers-color-scheme: light)").matches);
      document.documentElement.dataset.theme = light ? "light" : "dark";
    } catch {
      // Storage can be blocked. The dark default stays.
    }
  }, [error]);
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;
  return (
    <html lang="en" data-theme="dark" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <title>Something went wrong · Jarvis</title>
        <main id="main" role="alert" className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
          <p className="label">Something went wrong</p>
          <h1 className="text-xl font-semibold">Jarvis could not start</h1>
          <p className="max-w-md text-sm text-fg-2">Try again in a moment. Nothing is sent or changed without your confirmation, whether this page works or not.</p>
          <button type="button" onClick={retry} className="inline-flex h-10 items-center justify-center rounded-md bg-accent px-4 text-sm font-medium text-accent-ink hover:brightness-110">
            Try again
          </button>
          {digest ? <p className="font-mono text-xs text-fg-3">Reference {digest}</p> : null}
        </main>
      </body>
    </html>
  );
}
