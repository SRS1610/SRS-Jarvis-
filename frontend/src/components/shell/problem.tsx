"use client";

import { RotateCw } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The server only gives the browser a reference for its own errors; it matches the server log. */
function reference(error: unknown): string | null {
  if (error instanceof Error && "digest" in error && typeof error.digest === "string") return error.digest;
  return null;
}

/**
 * What a screen shows when it fails to draw. It says what happened and what to do next, and
 * makes no claim about the owner's data: anything Jarvis proposed is still waiting for a
 * confirmation, and that is shown by the app itself once the screen is back.
 */
export function Problem({ error, retry, fullPage }: { error: unknown; retry: () => void; fullPage?: boolean }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const ref = reference(error);
  return (
    <div role="alert" className={cn("flex flex-col items-center justify-center gap-4 px-6 text-center", fullPage ? "min-h-dvh" : "h-full min-h-[20rem]")}>
      <p className="label">Something went wrong</p>
      <h1 className="text-xl font-semibold">This screen could not be shown</h1>
      <p className="max-w-md text-sm text-fg-2">Try again. If it keeps happening, the other screens still work, and nothing is sent or changed without your confirmation.</p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button variant="primary" onClick={retry}>
          <RotateCw size={16} aria-hidden />
          Try again
        </Button>
        <Button asChild>
          <Link href="/">Go to Today</Link>
        </Button>
      </div>
      {ref ? <p className="font-mono text-xs text-fg-3">Reference {ref}</p> : null}
    </div>
  );
}
