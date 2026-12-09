"use client";

import { X } from "lucide-react";
import { useJarvis } from "@/lib/jarvis";
import { cn } from "@/lib/utils";

const TONE = { info: "border-line-strong", ok: "border-ok/60", warn: "border-warn/60", danger: "border-danger/70" } as const;

/** Short confirmations and warnings; announced politely, never stealing focus. */
export function Toasts() {
  const toasts = useJarvis((s) => s.toasts);
  const dismiss = useJarvis((s) => s.dismissToast);
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-3 bottom-28 z-[60] flex flex-col items-center gap-2 sm:inset-x-auto sm:right-5 sm:items-end lg:bottom-5">
      {toasts.map((t) => (
        <div key={t.id} className={cn("pointer-events-auto flex max-w-sm items-start gap-3 rounded-lg border bg-panel px-4 py-3 text-sm text-fg shadow-xl animate-in", TONE[t.tone])}>
          <p className="min-w-0 flex-1">{t.text}</p>
          <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss" className="-mr-1 inline-flex h-6 w-6 items-center justify-center rounded text-fg-3 hover:text-fg">
            <X size={14} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}
