"use client";

// What Argus raised on its own: the morning brief is ready, it found patterns worth a look, an
// energy check-in is due, the working day is over and can be reviewed. A notice stays until the owner deals with it or dismisses it.

import { Bell, Lightbulb, Moon, Sunrise, X, Zap, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { useAsk, useTz } from "@/components/shell/context";
import { time } from "@/lib/format";
import { useArgus } from "@/lib/jarvis";
import { useDismissNotice, useLogEnergy, useNotifications } from "@/lib/queries";
import type { Notification } from "@/lib/types";
import { ENERGY, EnergyScale } from "./energy";

const ICON: Record<string, LucideIcon> = { brief: Sunrise, insights: Lightbulb, energy: Zap, review: Moon };

function Notice({ notice }: { notice: Notification }) {
  const tz = useTz();
  const { ask, busy } = useAsk();
  const toast = useArgus((s) => s.toast);
  const dismiss = useDismissNotice();
  const energy = useLogEnergy();
  const Icon = ICON[notice.kind] ?? Bell;
  const titleId = `notice-${notice.id}`;
  const done = () => dismiss.mutate(notice.id);
  return (
    <li className="rounded-lg border border-line bg-bg-2 px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <Icon size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden />
        <div className="min-w-0 flex-1">
          <p id={titleId} className="text-sm font-medium text-fg">
            {notice.title}
          </p>
          {notice.body ? <p className="mt-0.5 text-[0.8125rem] leading-snug text-fg-2">{notice.body}</p> : null}
        </div>
        <time dateTime={notice.ts} className="shrink-0 pt-0.5 font-mono text-[0.6875rem] text-fg-3 tabular">
          {time(notice.ts, tz)}
        </time>
        <button
          type="button"
          onClick={done}
          disabled={dismiss.isPending}
          aria-label={`Dismiss: ${notice.title}`}
          className="-mr-1 -mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-fg-3 hover:bg-accent-soft hover:text-fg"
        >
          <X size={14} aria-hidden />
        </button>
      </div>
      {notice.kind === "brief" ? (
        <div className="mt-2.5 flex flex-wrap gap-2 pl-[1.625rem]">
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => {
              ask("Brief me");
              done();
            }}
          >
            Hear the brief
          </Button>
          <Button asChild size="sm">
            <Link href="/plan" onClick={done}>
              Open the plan
            </Link>
          </Button>
        </div>
      ) : notice.kind === "insights" ? (
        <div className="mt-2.5 pl-[1.625rem]">
          <Button asChild size="sm" variant="outline">
            <Link href="/insights" onClick={done}>
              Review them
            </Link>
          </Button>
        </div>
      ) : notice.kind === "review" ? (
        <div className="mt-2.5 pl-[1.625rem]">
          <Button asChild size="sm" variant="outline">
            <Link href="/plan#review" onClick={done}>
              Review the day
            </Link>
          </Button>
        </div>
      ) : notice.kind === "energy" ? (
        <EnergyScale
          compact
          className="mt-2.5 pl-[1.625rem]"
          labelledBy={titleId}
          value={null}
          disabled={energy.isPending}
          // Giving a level answers the question: the server closes this notice.
          onPick={(level) => energy.mutate(level, { onSuccess: () => toast(`Energy noted: ${ENERGY[level - 1]?.toLowerCase()}.`, "ok") })}
        />
      ) : null}
    </li>
  );
}

/** Shown in the Now panel only while there is something to show. */
export function Notices() {
  const notices = useNotifications().data?.notifications ?? [];
  if (!notices.length) return null;
  return (
    <section aria-labelledby="now-notices">
      <header className="mb-2 flex min-h-6 items-center">
        <h2 id="now-notices" className="label">
          From Argus
        </h2>
      </header>
      <ul className="flex flex-col gap-2">
        {notices.map((n) => (
          <Notice key={n.id} notice={n} />
        ))}
      </ul>
    </section>
  );
}

/**
 * Tells the owner when a notice arrives while the app is open: a short toast, and one spoken line
 * if the server allows it (never during quiet hours) and the voice is on. What was already
 * waiting when the app opened is simply shown.
 */
export function useNoticeAlerts(enabled: boolean): void {
  const notices = useNotifications(enabled).data?.notifications;
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!notices) return;
    if (seen.current === null) {
      seen.current = new Set(notices.map((n) => n.id));
      return;
    }
    const known = seen.current;
    const fresh = notices.filter((n) => !known.has(n.id));
    for (const n of fresh) known.add(n.id);
    const newest = fresh[0];
    if (!newest) return;
    const jarvis = useArgus.getState();
    jarvis.toast(newest.title);
    if (newest.speak) jarvis.announce(`${newest.title}.`);
  }, [notices]);
}
