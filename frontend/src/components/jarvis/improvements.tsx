"use client";

// What to try: suggestions Argus works out from the last two weeks of daily figures, each with the
// numbers behind it. Nothing here changes the plan by itself; the owner can put one aside for 30 days.
// Also the weekly summary email: a preview of what Monday's message will say, and a way to send it now.

import { ArrowRight, Clock, Lightbulb, Mail, MessageSquareReply, RotateCcw, Scale, Send, Users } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useSession } from "@/components/shell/context";
import { Section } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { ErrorNote, Skeleton } from "@/components/ui/panel";
import { api, ApiError } from "@/lib/api";
import { useArgus } from "@/lib/jarvis";
import { useImprovements, useSetAside, useWeeklyEmail } from "@/lib/queries";
import type { Improvement } from "@/lib/types";
import { cn } from "@/lib/utils";

const AREA = {
  meetings: { icon: Users, label: "Meetings" },
  focus: { icon: Lightbulb, label: "Focus" },
  replies: { icon: MessageSquareReply, label: "Replies" },
  planning: { icon: Clock, label: "Planning" },
  balance: { icon: Scale, label: "Balance" },
} as const;

function backOn(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "long" });
}

export function ImprovementCard({ item, compact = false }: { item: Improvement; compact?: boolean }) {
  const aside = useSetAside();
  const toast = useArgus((s) => s.toast);
  const area = AREA[item.area] ?? AREA.planning;
  const Icon = area.icon;
  const set = (restore: boolean) =>
    aside.mutate(
      { key: item.key, restore },
      {
        onSuccess: (r) => toast(restore ? "It is back on the list." : `Put aside. It can come back on ${backOn(r.dismissed_until ?? "")}.`, "ok"),
        onError: (e) => toast(e instanceof ApiError ? e.message : "That did not work.", "danger"),
      },
    );
  return (
    <li className={cn("rounded-lg border border-line bg-bg-2/60 p-4", item.dismissed_until && "opacity-75")}>
      <p className="flex items-center gap-2 text-xs text-fg-3">
        <Icon size={14} aria-hidden className="text-accent" />
        {area.label}
        {item.dismissed_until ? <Badge>Put aside until {backOn(item.dismissed_until)}</Badge> : null}
      </p>
      <p className="mt-1.5 text-[0.9375rem] font-medium leading-snug text-fg">{item.title}</p>
      <p className="mt-1 text-[0.8125rem] text-fg-2">{item.advice}</p>
      {compact ? null : (
        <p className="mt-2 text-xs text-fg-3">
          <span className="text-fg-2">What Argus saw: </span>
          {item.evidence}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {item.link ? (
          <Button asChild size="sm">
            <Link href={item.link.href}>
              {item.link.label}
              <ArrowRight size={14} aria-hidden />
            </Link>
          </Button>
        ) : null}
        {item.dismissed_until ? (
          <Button size="sm" variant="ghost" aria-label={`Bring it back: ${item.title}`} disabled={aside.isPending} onClick={() => set(true)}>
            <RotateCcw size={13} aria-hidden />
            Bring it back
          </Button>
        ) : (
          <Button size="sm" variant="ghost" aria-label={`Not now: ${item.title}`} disabled={aside.isPending} onClick={() => set(false)}>
            Not now
          </Button>
        )}
      </div>
    </li>
  );
}

/** The Insights section. */
export function Improvements() {
  const [all, setAll] = useState(false);
  const list = useImprovements(all);
  const data = list.data;
  return (
    <Section
      id="improvements"
      title="What to try"
      aside={data && data.dismissed ? (
        <Button size="sm" variant="ghost" aria-pressed={all} onClick={() => setAll((v) => !v)}>
          {all ? "Hide the ones put aside" : `Show ${data.dismissed} put aside`}
        </Button>
      ) : null}
    >
      {list.isError ? (
        <ErrorNote error={list.error} retry={() => void list.refetch()} />
      ) : !data ? (
        <Skeleton className="h-40" />
      ) : data.days_observed < data.needed_days ? (
        <div className="hud px-6 py-8 text-center">
          <p className="font-medium text-fg">Not enough days yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-fg-2">
            Argus has figures for {data.days_observed} of the {data.needed_days} working days it needs. Suggestions appear here once it has seen enough of your weeks to be fair to them.
          </p>
        </div>
      ) : data.improvements.length === 0 ? (
        <div className="hud px-6 py-8 text-center">
          <p className="font-medium text-fg">Nothing stands out</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-fg-2">Your last {data.window_days} days look balanced. Argus will say so here when that changes.</p>
        </div>
      ) : (
        <>
          <p className="-mt-1 mb-2 text-[0.8125rem] text-fg-3">
            From your last {data.window_days} days: meetings, plans, focus sessions, replies and the reasons you gave in your evening reviews. Never from what your messages say.
          </p>
          <ul className="grid gap-3 @3xl:grid-cols-2">
            {data.improvements.map((i) => (
              <ImprovementCard key={i.key} item={i} />
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}

/** The weekly summary email: when it goes, what it says, and a way to send it now. */
export function WeeklyEmail() {
  const { owner, demo } = useSession();
  const email = useWeeklyEmail();
  const toast = useArgus((s) => s.toast);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const data = email.data;

  const send = async () => {
    setSending(true);
    try {
      const r = await api<{ to: string }>("/insights/weekly-email/send", { method: "POST" });
      toast(`Sent to ${r.to}.`, "ok");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "The email could not be sent.", "danger");
    } finally {
      setSending(false);
    }
  };

  let status: string;
  if (!data) status = "";
  else if (!data.mail_configured) status = "Argus has no mail server, so it cannot send this. Set SMTP_URL on the server to have it every Monday.";
  else if (demo || data.demo) status = "In the demo nothing is sent on its own. You can still send this week's to yourself.";
  else if (!data.enabled) status = "Turned off in Settings. You can still send this week's to yourself.";
  else status = `Every Monday at ${owner.prefs.brief_time}, to ${data.to}.`;

  return (
    <Section id="weekly" title="Your weekly email">
      {email.isError ? (
        <ErrorNote error={email.error} retry={() => void email.refetch()} />
      ) : !data ? (
        <Skeleton className="h-20" />
      ) : (
        <div className="hud flex flex-wrap items-center gap-3 px-4 py-3">
          <Mail size={18} className="shrink-0 text-accent" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[0.875rem] text-fg">Last week&apos;s figures and what to try next, by email. Figures only, never what your messages say.</p>
            <p className="mt-0.5 text-[0.8125rem] text-fg-3">{status}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setOpen(true)}>
              Preview
            </Button>
            {data.mail_configured ? (
              <Button size="sm" variant="primary" disabled={sending} onClick={() => void send()}>
                <Send size={14} aria-hidden />
                {sending ? "Sending…" : "Send it to me now"}
              </Button>
            ) : null}
          </div>
        </div>
      )}
      {open && data ? (
        <Dialog open onOpenChange={(v) => !v && setOpen(false)}>
          <DialogContent title={data.subject} description={`As it would go to ${data.to} now.`}>
            <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-md border border-line bg-bg-2 px-3 py-2 font-sans text-[0.8125rem] leading-relaxed text-fg-2">
              {data.body}
            </pre>
            <DialogFooter>
              <Button onClick={() => setOpen(false)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </Section>
  );
}
