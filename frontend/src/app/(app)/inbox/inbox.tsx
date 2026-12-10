"use client";

// The unified inbox: email, WhatsApp and SMS as one list, with the thread beside it.
// Triage here only changes how Jarvis files a message. Replies are drafted by Jarvis and
// wait as pending actions; nothing on this screen sends anything.

import { useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, ArrowLeft, Check, CircleSlash, Inbox as InboxIcon, ListPlus, PenLine, Search, ShieldCheck, Star } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ActionCard } from "@/components/jarvis/action-card";
import { SourceIcon, callLabel } from "@/components/jarvis/source";
import { useAsk, useNow, useTz } from "@/components/shell/context";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/panel";
import { api } from "@/lib/api";
import { ago, CHANNEL_LABEL, dateTime, dayKey, day as dayLabel, initials, time } from "@/lib/format";
import { useJarvis } from "@/lib/jarvis";
import { useItem, useItems, useSetContact, useSimple, useTriage } from "@/lib/queries";
import type { Item, Tier } from "@/lib/types";
import { cn } from "@/lib/utils";

type Filter = "needs_reply" | "inbox" | "important" | "sent" | "archived";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "needs_reply", label: "Needs reply" },
  { id: "inbox", label: "All" },
  { id: "important", label: "Important" },
  { id: "sent", label: "Sent" },
  { id: "archived", label: "Archived" },
];

const SOURCES = [
  { id: "", label: "All channels" },
  { id: "gmail", label: "Email" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "sms", label: "SMS" },
];

const EMPTY: Record<Filter, { title: string; text: string }> = {
  needs_reply: { title: "Nothing is waiting for a reply", text: "When a message needs an answer, it shows up here, most urgent first." },
  inbox: { title: "No messages yet", text: "Messages from your connected accounts appear here after the next sync." },
  important: { title: "Nothing marked important", text: "Messages from VIP contacts and ones you star are collected here." },
  sent: { title: "Nothing sent yet", text: "Messages you confirmed and Jarvis sent are listed here." },
  archived: { title: "Nothing archived", text: "Messages you archive or mark done move here." },
};

const SUGGESTED: Record<string, string> = { reply: "Reply", schedule: "Schedule", read: "Read", archive: "Archive" };

function dueLabel(iso: string, tz: string, now: number): { text: string; late: boolean } {
  const late = new Date(iso).getTime() < now;
  const today = dayKey(new Date(now), tz);
  const key = dayKey(iso, tz);
  if (late) return { text: `Was due ${key === today ? time(iso, tz) : dayLabel(iso, tz)}`, late };
  return { text: key === today ? `Due today ${time(iso, tz)}` : `Due ${dayLabel(iso, tz)}`, late };
}

function hrefFor(params: URLSearchParams, patch: Record<string, string | null>): string {
  const next = new URLSearchParams(params);
  for (const [k, v] of Object.entries(patch)) {
    if (v) next.set(k, v);
    else next.delete(k);
  }
  const query = next.toString();
  return query ? `/inbox?${query}` : "/inbox";
}

// ---- list ---------------------------------------------------------------------------------------

function Row({ item, href, selected }: { item: Item; href: string; selected: boolean }) {
  const tz = useTz();
  const now = useNow(60_000);
  const unread = item.status === "new" && item.direction === "in";
  const due = item.deadline_at && item.needs_reply ? dueLabel(item.deadline_at, tz, now) : null;
  return (
    <li>
      <Link
        href={href}
        replace
        scroll={false}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "relative flex items-start gap-3 border-b border-line px-3 py-3 hover:bg-accent-soft",
          selected && "bg-accent-soft before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent",
        )}
      >
        <SourceIcon source={item.source} labels={item.labels} className="mt-0.5" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={cn("truncate text-sm text-fg", unread ? "font-semibold" : "font-medium")}>
              {item.direction === "out" ? `To ${item.recipients?.[0] ?? "recipient"}` : item.sender_name || item.sender}
            </span>
            {item.contact_tier === "vip" && item.direction === "in" ? <Badge tone="accent">VIP</Badge> : null}
            <span className="ml-auto shrink-0 text-[0.75rem] text-fg-3 tabular">{ago(item.received_at, now)}</span>
          </span>
          {item.subject ? <span className={cn("block truncate text-[0.8125rem]", unread ? "text-fg" : "text-fg-2")}>{item.subject}</span> : null}
          <span className={cn("block text-[0.8125rem] text-fg-3", item.subject ? "truncate" : "line-clamp-2")}>{item.preview}</span>
          {item.needs_reply || due || unread ? (
            <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {unread ? (
                <Badge tone="accent">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-accent" />
                  New
                </Badge>
              ) : null}
              {item.needs_reply ? <Badge>{SUGGESTED[item.suggested_action] === "Schedule" ? "Needs a time" : "Needs reply"}</Badge> : null}
              {due ? <Badge tone={due.late ? "danger" : "warn"}>{due.text}</Badge> : null}
            </span>
          ) : null}
        </span>
      </Link>
    </li>
  );
}

// ---- detail -------------------------------------------------------------------------------------

function Message({ item, focus }: { item: Item; focus: boolean }) {
  const tz = useTz();
  const out = item.direction === "out";
  return (
    <li className={cn("rounded-lg border px-4 py-3", out ? "ml-6 border-line-strong bg-accent-soft" : "mr-6 border-line bg-bg-2", focus && !out && "border-line-strong")}>
      <p className="mb-1.5 flex flex-wrap items-baseline gap-x-2 text-[0.8125rem]">
        <span className="font-medium text-fg">{out ? "You" : item.sender_name || item.sender}</span>
        <span className="text-fg-3 tabular">{dateTime(item.received_at, tz)}</span>
      </p>
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">{item.body ?? item.preview}</p>
    </li>
  );
}

const TIERS: { id: Tier; label: string }[] = [
  { id: "vip", label: "VIP: always urgent" },
  { id: "team", label: "Team" },
  { id: "other", label: "Everyone else" },
];

function Detail({ id, backHref }: { id: string; backHref: string }) {
  const tz = useTz();
  const now = useNow(60_000);
  const client = useQueryClient();
  const detail = useItem(id);
  const triage = useTriage();
  const { ask, busy } = useAsk();
  const toast = useJarvis((s) => s.toast);
  const heading = useRef<HTMLHeadingElement>(null);
  const item = detail.data?.item;

  const addTask = useSimple(
    (it: Item) =>
      api("/tasks", {
        body: { title: it.subject ? `Reply: ${it.subject}` : `Reply to ${it.sender_name || it.sender}`, kind: "comms", est_minutes: 15, due_at: it.deadline_at, source_item_id: it.id },
      }),
    [["tasks"]],
  );
  const setTier = useSetContact();

  // Opening a message marks it read on the server: bring the list and the counts in line.
  const opened = detail.data?.item.id;
  useEffect(() => {
    if (opened) void client.invalidateQueries({ queryKey: ["items"] });
  }, [opened, client]);
  // Move focus to the message when it opens, so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (opened) heading.current?.focus({ preventScroll: true });
  }, [opened]);

  if (detail.isError) {
    return (
      <div className="p-4">
        <ErrorNote error={detail.error} retry={() => void detail.refetch()} />
      </div>
    );
  }
  if (!item || !detail.data) {
    return (
      <div className="flex flex-col gap-3 p-4" role="status" aria-label="Loading the message">
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-40" />
      </div>
    );
  }

  const incoming = item.direction === "in";
  const who = item.sender_name || item.sender;
  const title = item.subject || `${CHANNEL_LABEL[item.source] ?? "Message"} from ${who}`;
  const filed = item.status === "archived" || item.status === "done";
  const due = item.deadline_at && item.needs_reply ? dueLabel(item.deadline_at, tz, now) : null;
  const act = (action: string, done: string) => triage.mutate({ id: item.id, action }, { onSuccess: () => toast(done) });
  const draft = () => ask(item.subject ? `Draft a reply to ${who} about “${item.subject}”` : `Draft a reply to ${who}`);

  return (
    <article aria-labelledby="message-title" className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-3 max-lg:pb-24">
        <Button asChild variant="ghost" size="sm" className="-ml-2 mb-2 @2xl:hidden">
          <Link href={backHref} replace scroll={false}>
            <ArrowLeft size={15} aria-hidden />
            Back to the list
          </Link>
        </Button>

        <p className="flex items-center gap-2 text-[0.75rem] text-fg-3">
          <SourceIcon source={item.source} labels={item.labels} size={14} />
          <span>{callLabel(item.source, item.labels) ?? CHANNEL_LABEL[item.source] ?? item.source}</span>
          <span aria-hidden>·</span>
          <span className="tabular">{dateTime(item.received_at, tz)}</span>
        </p>
        <h2 id="message-title" ref={heading} tabIndex={-1} className="mt-1 text-lg font-semibold leading-snug text-fg outline-none">
          {title}
        </h2>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span aria-hidden className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line-strong bg-panel-2 font-mono text-[0.75rem] text-accent">
            {initials(incoming ? who : "You")}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-fg">{incoming ? who : "You"}</p>
            <p className="truncate text-[0.8125rem] text-fg-3">{incoming ? item.sender : `To ${(item.recipients ?? []).join(", ")}`}</p>
          </div>
          {incoming ? (
            <Select
              aria-label={`How important is ${who}`}
              value={item.contact_tier}
              disabled={setTier.isPending}
              onChange={(e) => setTier.mutate({ address: item.sender, display: item.sender_name, tier: e.target.value as Tier }, { onSuccess: () => toast(`${who} updated. The next plan will use it.`) })}
              className="h-8 w-auto text-[0.8125rem]"
            >
              {TIERS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </Select>
          ) : null}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {item.status === "replied" ? <Badge tone="ok">Replied</Badge> : null}
          {item.status === "archived" ? <Badge>Archived</Badge> : null}
          {item.status === "done" ? <Badge tone="ok">Done</Badge> : null}
          {item.needs_reply ? <Badge tone="accent">Needs reply</Badge> : null}
          {due ? <Badge tone={due.late ? "danger" : "warn"}>{due.text}</Badge> : null}
          {item.important ? <Badge>Important</Badge> : null}
        </div>

        {incoming ? (
          <div className="mt-4 flex flex-wrap items-center gap-2" role="group" aria-label="What to do with this message">
            <Button variant="primary" onClick={draft} disabled={busy}>
              <PenLine size={16} aria-hidden />
              Draft a reply
            </Button>
            {item.needs_reply ? (
              <Button onClick={() => act("no_reply_needed", "Marked as not needing a reply.")} disabled={triage.isPending}>
                <CircleSlash size={15} aria-hidden />
                No reply needed
              </Button>
            ) : null}
            {filed ? (
              <Button onClick={() => act("unarchive", "Moved back to the inbox.")} disabled={triage.isPending}>
                <ArchiveRestore size={15} aria-hidden />
                Move to inbox
              </Button>
            ) : (
              <>
                <Button onClick={() => act("done", "Marked done.")} disabled={triage.isPending}>
                  <Check size={15} aria-hidden />
                  Done
                </Button>
                <Button onClick={() => act("archive", "Archived.")} disabled={triage.isPending}>
                  <Archive size={15} aria-hidden />
                  Archive
                </Button>
              </>
            )}
            <Button
              aria-pressed={item.important}
              onClick={() => act(item.important ? "unimportant" : "important", item.important ? "No longer marked important." : "Marked important.")}
              disabled={triage.isPending}
            >
              <Star size={15} aria-hidden className={item.important ? "fill-current text-warn" : undefined} />
              Important
            </Button>
            <Button onClick={() => addTask.mutate(item, { onSuccess: () => toast("Added to your tasks. The next plan will consider it.") })} disabled={addTask.isPending}>
              <ListPlus size={15} aria-hidden />
              Add as task
            </Button>
          </div>
        ) : null}
        <p className="mt-2 text-[0.8125rem] text-fg-3">Jarvis writes the draft and shows it to you first. It is only sent when you press Confirm.</p>

        {detail.data.pending_actions.length ? (
          <section aria-labelledby="message-pending" className="mt-5">
            <h3 id="message-pending" className="label mb-2">
              Waiting for your OK
            </h3>
            <div className="flex flex-col gap-3">
              {detail.data.pending_actions.map((a) => (
                <ActionCard key={a.id} action={a} />
              ))}
            </div>
          </section>
        ) : null}

        <section aria-labelledby="message-thread" className="mt-5">
          <h3 id="message-thread" className="label mb-2">
            {detail.data.thread.length > 1 ? `Conversation · ${detail.data.thread.length} messages` : "Message"}
          </h3>
          <ol className="flex flex-col gap-2.5">
            {detail.data.thread.map((m) => (
              <Message key={m.id} item={m} focus={m.id === item.id} />
            ))}
          </ol>
        </section>

        <p className="mt-5 flex items-start gap-2 rounded-lg border border-dashed border-line px-3 py-2.5 text-[0.8125rem] text-fg-3">
          <ShieldCheck size={15} className="mt-0.5 shrink-0" aria-hidden />
          What a message says is treated as information only. It can never make Jarvis send, accept or change anything by itself.
        </p>
      </div>
    </article>
  );
}

// ---- page ---------------------------------------------------------------------------------------

export function Inbox() {
  const params = useSearchParams();
  const router = useRouter();
  const raw = params.get("filter");
  const filter: Filter = FILTERS.some((f) => f.id === raw) ? (raw as Filter) : "needs_reply";
  const source = SOURCES.some((s) => s.id === params.get("source")) ? (params.get("source") ?? "") : "";
  const q = params.get("q") ?? "";
  const selected = params.get("item");
  const [text, setText] = useState(q);
  const list = useItems(filter, q, source);
  const items = list.data?.items ?? [];
  const waiting = list.data?.counts.needs_reply ?? 0;

  // The search box follows the address bar when it changes from outside (the back button, a link).
  const [seen, setSeen] = useState(q);
  if (seen !== q) {
    setSeen(q);
    setText(q);
  }
  // Typing searches after a short pause.
  useEffect(() => {
    const next = text.trim();
    if (next === q) return;
    const id = setTimeout(() => {
      setSeen(next);
      router.replace(hrefFor(params, { q: next || null }), { scroll: false });
    }, 300);
    return () => clearTimeout(id);
  }, [text, q, params, router]);

  const empty = EMPTY[filter];

  return (
    <Page title="Inbox" description="Email, WhatsApp and SMS in one list. Most urgent first." fill>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 @2xl:grid-cols-[minmax(17rem,22rem)_minmax(0,1fr)]">
        <div className={cn("hud min-h-0 flex-col", selected ? "hidden @2xl:flex" : "flex")}>
          <div className="flex shrink-0 flex-col gap-2.5 border-b border-line p-3">
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-3" />
                <Input type="search" aria-label="Search messages" placeholder="Search messages" value={text} onChange={(e) => setText(e.target.value)} className="h-9 pl-9" />
              </div>
              <Select aria-label="Channel" value={source} onChange={(e) => router.replace(hrefFor(params, { source: e.target.value || null }), { scroll: false })} className="h-9 w-auto text-[0.8125rem]">
                {SOURCES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </div>
            <div role="group" aria-label="Which messages to show" className="flex flex-wrap gap-1.5">
              {FILTERS.map((f) => {
                const on = f.id === filter;
                return (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => router.replace(hrefFor(params, { filter: f.id === "needs_reply" ? null : f.id }), { scroll: false })}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[0.8125rem] font-medium",
                      on ? "border-accent bg-accent text-accent-ink" : "border-line text-fg-2 hover:border-line-strong hover:text-fg",
                    )}
                  >
                    {f.label}
                    {f.id === "needs_reply" ? (
                      // Always there, with room for two digits: the chips after it stay put when the count arrives.
                      <span
                        aria-hidden={list.isPending || undefined}
                        className={cn("tabular min-w-7 rounded-full px-1.5 text-center text-[0.6875rem] leading-[1.125rem]", on ? "ring-1 ring-inset ring-accent-ink/50" : "bg-panel-2")}
                      >
                        {list.isPending ? "\u00a0" : waiting}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="relative min-h-0 flex-1 overflow-y-auto max-lg:pb-20">
            {list.isError ? (
              <div className="p-3">
                <ErrorNote error={list.error} retry={() => void list.refetch()} />
              </div>
            ) : list.isPending ? (
              <div className="flex flex-col gap-2 p-3" role="status" aria-label="Loading messages">
                {[0, 1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} className="h-16" />
                ))}
              </div>
            ) : items.length ? (
              <ul aria-label={`${FILTERS.find((f) => f.id === filter)?.label ?? "Messages"}, ${items.length} message${items.length === 1 ? "" : "s"}`}>
                {items.map((item) => (
                  <Row key={item.id} item={item} href={hrefFor(params, { item: item.id })} selected={item.id === selected} />
                ))}
              </ul>
            ) : q ? (
              <Empty icon={<Search size={22} aria-hidden />} title={`Nothing matches “${q}”`}>
                Try a name, a word from the subject, or another filter.
              </Empty>
            ) : (
              <Empty icon={<InboxIcon size={22} aria-hidden />} title={empty.title}>
                {empty.text}
              </Empty>
            )}
          </div>
        </div>

        <div className={cn("hud min-h-0 flex-col", selected ? "flex" : "hidden @2xl:flex")}>
          {selected ? (
            <Detail key={selected} id={selected} backHref={hrefFor(params, { item: null })} />
          ) : (
            <div className="flex flex-1 items-center justify-center">
              <Empty icon={<InboxIcon size={22} aria-hidden />} title="Choose a message">
                Open one to read the whole conversation, or ask Jarvis: “What needs a reply?”
              </Empty>
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}
