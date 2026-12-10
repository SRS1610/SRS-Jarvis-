"use client";

import { Moon, Sun } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSaveSettings } from "@/lib/queries";
import { usePlan } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useSession } from "./context";
import { isActive, NAV } from "./nav";

export function Mark({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className="shrink-0">
      <circle cx="32" cy="32" r="22" fill="none" stroke="var(--line)" strokeWidth="2" />
      <path d="M32 10a22 22 0 0 1 22 22" fill="none" stroke="var(--accent)" strokeWidth="3" strokeLinecap="round" />
      <path d="M32 54a22 22 0 0 1-22-22" fill="none" stroke="var(--accent)" strokeWidth="3" strokeLinecap="round" opacity=".55" />
      <circle cx="32" cy="32" r="9" fill="var(--accent)" />
      <circle cx="32" cy="32" r="4" fill="var(--bg)" />
    </svg>
  );
}

/** Dark and light, one click; the choice is saved with the owner's settings. */
export function ThemeToggle({ className }: { className?: string }) {
  const { owner } = useSession();
  const save = useSaveSettings();
  const dark = owner.prefs.theme !== "light";
  return (
    <button
      type="button"
      onClick={() => save.mutate({ prefs: { theme: dark ? "light" : "dark" } })}
      aria-label={dark ? "Switch to the light theme" : "Switch to the dark theme"}
      className={cn("inline-flex h-10 w-10 items-center justify-center rounded-md text-fg-2 hover:bg-accent-soft hover:text-fg", className)}
    >
      {dark ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}
    </button>
  );
}

/** The left rail: seven places, always in the same order. */
export function Rail() {
  const pathname = usePathname();
  const plan = usePlan().data?.plan;
  const waiting = plan ? (plan.reply_waiting ?? plan.reply_queue.length) : 0;
  return (
    <nav aria-label="Main" className="flex h-full w-[5.5rem] flex-col items-center gap-1 border-r border-line bg-bg-2 py-4">
      <Link href="/" aria-label="Jarvis, today" className="mb-3 rounded-full">
        <Mark />
      </Link>
      <ul className="flex w-full flex-1 flex-col gap-1 px-2">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = isActive(pathname, href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex h-[3.75rem] flex-col items-center justify-center gap-1 rounded-lg text-[0.6875rem] font-medium transition-colors",
                  active ? "bg-accent-soft text-accent" : "text-fg-2 hover:bg-accent-soft hover:text-fg",
                )}
              >
                {active ? <span aria-hidden className="absolute -left-2 top-3 h-9 w-[3px] rounded-r bg-accent" /> : null}
                <span className="relative">
                  <Icon size={20} aria-hidden />
                  {href === "/inbox" && waiting ? (
                    <span className="absolute -right-3 -top-2 min-w-[1.125rem] rounded-full bg-accent px-1 text-center font-mono text-[0.625rem] leading-[1.125rem] text-accent-ink tabular">
                      {waiting}
                      <span className="sr-only"> need a reply</span>
                    </span>
                  ) : null}
                </span>
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
      <ThemeToggle />
    </nav>
  );
}
