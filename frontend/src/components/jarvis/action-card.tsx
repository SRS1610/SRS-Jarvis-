"use client";

// A pending action: something Argus prepared and will only do when the owner confirms.
// This card is the single place where anything is ever sent or changed.

import { Check, LoaderCircle, Pencil, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { useTz } from "@/components/shell/context";
import { ApiError } from "@/lib/api";
import { CHANNEL_LABEL, fromLocalInput, toLocalInput } from "@/lib/format";
import { useArgus } from "@/lib/jarvis";
import { useActions, useCancelAction, useConfirmAction, useConnections, useEditAction } from "@/lib/queries";
import type { PendingAction } from "@/lib/types";
import { cn } from "@/lib/utils";
import { SourceIcon } from "./source";

export const VERB: Record<string, string> = {
  send_email: "Send email",
  send_whatsapp: "Send WhatsApp message",
  send_sms: "Send SMS",
  create_event: "Create event",
  move_event: "Move event",
  decline_event: "Decline invitation",
};

const DONE: Record<string, string> = {
  send_email: "Email sent",
  send_whatsapp: "WhatsApp message sent",
  send_sms: "SMS sent",
  create_event: "Event created",
  move_event: "Event moved",
  decline_event: "Invitation declined",
};

/** How the first confirmation on each channel is worded. */
const FIRST: Record<string, { title: string; text: string }> = {
  email: { title: "Your first email through Argus", text: "This is the first time Argus will send an email for you. After this, emails only need the Confirm button." },
  whatsapp: { title: "Your first WhatsApp message through Argus", text: "This is the first time Argus will send a WhatsApp message for you. After this, WhatsApp messages only need the Confirm button." },
  sms: { title: "Your first SMS through Argus", text: "This is the first time Argus will send an SMS for you. After this, SMS messages only need the Confirm button." },
  calendar: { title: "Your first calendar change through Argus", text: "This is the first time Argus will change your calendar for you. After this, calendar changes only need the Confirm button." },
};

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? [v] : []);

function Recipients({ to }: { to: string[] }) {
  if (!to.length) return null;
  return (
    <p className="text-[0.8125rem] text-fg-2">
      <span className="text-fg-3">To </span>
      <span className="break-words text-fg">{to.join(", ")}</span>
    </p>
  );
}

/** The kinds of account a message of this type can leave from. */
const SENDS_FROM: Record<string, string[]> = { send_email: ["google", "imap"], send_whatsapp: ["whatsapp"] };

/** The owner's accounts that could send this, when there is a choice to make. */
function useSenders(type: string) {
  const kinds = SENDS_FROM[type];
  const connections = useConnections();
  if (!kinds) return [];
  const all = (connections.data?.providers ?? []).filter((p) => kinds.includes(p.provider)).flatMap((p) => p.connections);
  return all.length > 1 ? all : [];
}

// ---- edit ---------------------------------------------------------------------------------------

function EditForm({ action, onDone }: { action: PendingAction; onDone: () => void }) {
  const tz = useTz();
  const edit = useEditAction();
  const toast = useArgus((s) => s.toast);
  const p = action.payload;
  const [to, setTo] = useState(list(p.to).join(", "));
  const [subject, setSubject] = useState(String(p.subject ?? p.title ?? ""));
  const [body, setBody] = useState(String(p.body ?? p.message ?? p.description ?? ""));
  const [location, setLocation] = useState(String(p.location ?? ""));
  const [start, setStart] = useState(() => toLocalInput(String(p.new_start ?? p.start ?? action.preview.start ?? action.created_at), tz));
  const [end, setEnd] = useState(() => toLocalInput(String(p.new_end ?? p.end ?? action.preview.end ?? action.created_at), tz));
  const senders = useSenders(action.type);
  const [from, setFrom] = useState(String(p.from_account ?? action.preview.from_account ?? ""));
  const [error, setError] = useState<string | null>(null);

  const type = action.type;
  const message = type === "send_email" || type === "send_whatsapp" || type === "send_sms";
  const timed = type === "create_event" || type === "move_event";

  const save = () => {
    const startIso = fromLocalInput(start, tz);
    const endIso = fromLocalInput(end, tz);
    if (timed && (!startIso || !endIso)) return setError("Enter a start and an end time.");
    const payload: Record<string, unknown> = { ...p };
    if (senders.length && from) payload.from_account = from;
    if (type === "send_email") Object.assign(payload, { to: to.split(/[,;\s]+/).filter(Boolean), subject, body });
    else if (message) Object.assign(payload, { to: to.trim(), body });
    else if (type === "create_event") Object.assign(payload, { title: subject, start: startIso, end: endIso, location: location || undefined, description: body || undefined });
    else if (type === "move_event") Object.assign(payload, { new_start: startIso, new_end: endIso });
    else if (type === "decline_event") Object.assign(payload, { message: body || undefined });
    setError(null);
    edit.mutate(
      { id: action.id, payload },
      {
        onSuccess: () => {
          toast("Changes saved. Still waiting for your confirmation.", "ok");
          onDone();
        },
        onError: (e) => setError(e instanceof ApiError ? e.message : "Could not save the changes."),
      },
    );
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {senders.length ? (
        <Field label="Send from">
          {(ids) => (
            <Select {...ids} value={from} onChange={(e) => setFrom(e.target.value)}>
              {senders.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.account_label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
      {message ? (
        <Field label="To" hint={type === "send_email" ? "Separate several addresses with commas." : "A phone number with country code, such as +15550100123."}>
          {(ids) => <Input {...ids} value={to} onChange={(e) => setTo(e.target.value)} required autoComplete="off" />}
        </Field>
      ) : null}
      {type === "send_email" || type === "create_event" ? (
        <Field label={type === "send_email" ? "Subject" : "Title"}>{(ids) => <Input {...ids} value={subject} onChange={(e) => setSubject(e.target.value)} required />}</Field>
      ) : null}
      {timed ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts">{(ids) => <Input {...ids} type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />}</Field>
          <Field label="Ends">{(ids) => <Input {...ids} type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required />}</Field>
        </div>
      ) : null}
      {type === "create_event" ? <Field label="Location">{(ids) => <Input {...ids} value={location} onChange={(e) => setLocation(e.target.value)} />}</Field> : null}
      {type !== "move_event" ? (
        <Field label={message ? "Message" : type === "decline_event" ? "Note to the organiser" : "Description"}>
          {(ids) => <Textarea {...ids} rows={message ? 9 : 4} value={body} onChange={(e) => setBody(e.target.value)} required={message} />}
        </Field>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="ghost" onClick={onDone}>
          Back
        </Button>
        <Button variant="primary" type="submit" disabled={edit.isPending}>
          Save changes
        </Button>
      </DialogFooter>
    </form>
  );
}

// ---- card ---------------------------------------------------------------------------------------

interface Props {
  action: PendingAction;
  className?: string;
}

export function ActionCard({ action: given, className }: Props) {
  // A card inside the conversation is a snapshot; show the action as it is now.
  const all = useActions("all");
  const action = all.data?.actions.find((a) => a.id === given.id) ?? given;
  const confirmedChannels = all.data?.confirmed_channels ?? [];
  const confirm = useConfirmAction();
  const cancel = useCancelAction();
  const toast = useArgus((s) => s.toast);
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  /** The extra confirmation that is open: first use of a channel, or a recipient taken from a message. */
  const [ask, setAsk] = useState<{ first: boolean; external: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const pv = action.preview;
  const to = list(pv.to);
  const channel = CHANNEL_LABEL[action.channel] ?? action.channel;
  const pending = action.status === "pending";
  const body = typeof pv.body === "string" ? pv.body : "";
  const long = body.length > 220 || body.split("\n").length > 5;

  const run = (acks: { first: boolean; external: boolean }) => {
    setProblem(null);
    confirm.mutate(
      { id: action.id, first_use_ack: acks.first, external_ack: acks.external },
      {
        onSuccess: ({ action: done }) => {
          setAsk(null);
          const demo = (done.result as { mode?: string } | null)?.mode === "demo";
          toast(`${DONE[done.type] ?? "Done"}${demo ? " (demo mode: nothing left this device)" : ""}.`, "ok");
        },
        onError: (e) => {
          // The server decides which extra confirmations are needed; follow its lead.
          if (e instanceof ApiError && e.status === 428) {
            setAsk({ first: acks.first || e.code === "first_use_required", external: acks.external || e.code === "external_ack_required" });
            return;
          }
          setAsk(null);
          setProblem(e instanceof ApiError ? e.message : "That did not go through. Nothing was sent.");
        },
      },
    );
  };

  const onConfirm = () => {
    const first = !confirmedChannels.includes(action.channel);
    const external = action.needs_extra_ack;
    if (first || external) setAsk({ first, external });
    else run({ first: false, external: false });
  };

  return (
    <article className={cn("rounded-lg border bg-bg-2", pending ? "border-line-strong" : "border-line", className)} aria-label={`${VERB[action.type] ?? pv.title}: ${pv.subject ?? to.join(", ")}`}>
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        <SourceIcon source={action.channel} className="text-accent" />
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{VERB[action.type] ?? pv.title}</h3>
        {pending ? (
          <Badge tone="accent">Needs your OK</Badge>
        ) : action.status === "executed" ? (
          <Badge tone="ok">
            <Check size={11} aria-hidden /> Done
          </Badge>
        ) : action.status === "failed" ? (
          <Badge tone="danger">Failed</Badge>
        ) : (
          <Badge>{action.status === "cancelled" ? "Dismissed" : action.status}</Badge>
        )}
      </header>

      <div className="flex flex-col gap-1.5 px-3 py-3">
        {pv.subject ? <p className="text-sm font-medium text-fg">{pv.subject}</p> : null}
        {typeof pv.from === "string" && pv.from ? (
          <p className="text-[0.8125rem] text-fg-2">
            <span className="text-fg-3">From </span>
            <span className="break-words text-fg">{pv.from}</span>
          </p>
        ) : null}
        <Recipients to={to} />
        {body ? (
          <div>
            <div className="rounded-md border border-line bg-bg px-3 py-2">
              <p className={cn("whitespace-pre-wrap break-words text-[0.8125rem] leading-relaxed text-fg-2", !expanded && long && "line-clamp-4")}>{body}</p>
            </div>
            {long ? (
              <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded} className="mt-1 text-[0.8125rem] font-medium text-accent hover:underline">
                {expanded ? "Show less" : "Show the whole message"}
              </button>
            ) : null}
          </div>
        ) : null}
        {action.reason ? (
          <p className="text-[0.8125rem] text-fg-3">
            <span className="font-medium text-fg-2">Why: </span>
            {action.reason}
          </p>
        ) : null}
        {action.derived_from_external && pending ? (
          <p className="flex items-start gap-1.5 text-[0.8125rem] text-fg-3">
            <ShieldAlert size={14} className="mt-0.5 shrink-0 text-warn" aria-hidden />
            Based on a message you received. Check it before confirming.
          </p>
        ) : null}
        {action.error || problem ? (
          <p role="alert" className="rounded-md border border-danger/60 bg-danger/5 px-3 py-2 text-[0.8125rem] text-fg">
            {problem ?? action.error}
          </p>
        ) : null}
      </div>

      {pending ? (
        <footer className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2.5">
          <Button variant="primary" size="sm" onClick={onConfirm} disabled={confirm.isPending || cancel.isPending}>
            {confirm.isPending ? <LoaderCircle size={14} className="animate-spin" aria-hidden /> : <Check size={14} aria-hidden />}
            Confirm
          </Button>
          <Button size="sm" onClick={() => setEditing(true)} disabled={confirm.isPending}>
            <Pencil size={14} aria-hidden />
            Edit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            disabled={confirm.isPending || cancel.isPending}
            onClick={() => cancel.mutate(action.id, { onSuccess: () => toast("Dismissed. Nothing was sent or changed.") })}
          >
            <X size={14} aria-hidden />
            Dismiss
          </Button>
        </footer>
      ) : null}

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent title={`Edit: ${(VERB[action.type] ?? "action").toLowerCase()}`} description="Nothing is sent until you press Confirm on the card.">
          {editing ? <EditForm action={action} onDone={() => setEditing(false)} /> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={ask !== null} onOpenChange={(open) => !open && setAsk(null)}>
        <DialogContent
          title={ask?.first ? (FIRST[action.channel]?.title ?? `Your first ${channel} action through Argus`) : "Check the recipient"}
          description={
            ask?.first
              ? (FIRST[action.channel]?.text ?? "After this, actions on this channel only need the Confirm button.")
              : "This action was prepared from the content of a message, and the recipient is not someone you usually write to."
          }
        >
          <div className="rounded-md border border-line bg-bg px-3 py-2 text-sm">
            <p className="font-medium text-fg">{VERB[action.type] ?? pv.title}</p>
            {pv.subject ? <p className="text-fg-2">{pv.subject}</p> : null}
            <Recipients to={to} />
          </div>
          {ask?.first && ask.external ? <p className="mt-3 text-sm text-fg-2">It was also prepared from the content of a message. Please check the recipient.</p> : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAsk(null)}>
              Not yet
            </Button>
            <Button variant="primary" onClick={() => ask && run(ask)} disabled={confirm.isPending}>
              {confirm.isPending ? <LoaderCircle size={14} className="animate-spin" aria-hidden /> : null}
              Yes, {(VERB[action.type] ?? "do it").toLowerCase()}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}
