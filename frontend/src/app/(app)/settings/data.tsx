"use client";

// What Argus keeps, where the owner is signed in, and the record of everything that was done.

import { Download, LogOut, Monitor, RotateCcw, ShieldAlert, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { useState } from "react";
import { VERB } from "@/components/jarvis/action-card";
import { useNow, useSession, useTz } from "@/components/shell/context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/field";
import { ErrorNote, Kbd, Panel, Skeleton } from "@/components/ui/panel";
import { api, ApiError } from "@/lib/api";
import { ago, dateTime, day } from "@/lib/format";
import { useArgus } from "@/lib/jarvis";
import { keys, useAudit, useSessions, useSimple } from "@/lib/queries";
import { leave, signOut } from "@/lib/session";
import type { AuditRow } from "@/lib/types";
import { TextSetting, useSave } from "@/components/settings/controls";

// ---- privacy and data -----------------------------------------------------------------------------

function DeleteWorkspace() {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await api("/settings/account", { method: "DELETE", body: { confirm: "DELETE" } });
      leave("/login");
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : "The server could not be reached. Nothing was deleted.");
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/50 px-3 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-fg">Delete this workspace</p>
        <p className="text-[0.8125rem] text-fg-2">Revokes every connection and deletes all data and this account. There is no way back.</p>
      </div>
      <Button
        variant="danger"
        onClick={() => {
          setTyped("");
          setProblem(null);
          setOpen(true);
        }}
      >
        <Trash2 size={16} aria-hidden />
        Delete everything
      </Button>
      <Dialog open={open} onOpenChange={(o) => (busy ? undefined : setOpen(o))}>
        <DialogContent
          title="Delete everything?"
          description="Argus revokes each connection, then deletes every message, event, plan, learned pattern, the conversation and the audit log, and signs you out. This cannot be undone."
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (typed === "DELETE") void run();
            }}
          >
            <Field label="Type DELETE to confirm" error={problem}>
              {(ids) => <Input {...ids} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} />}
            </Field>
            <DialogFooter>
              <Button onClick={() => setOpen(false)} disabled={busy}>
                Keep my workspace
              </Button>
              <Button type="submit" variant="danger" disabled={typed !== "DELETE" || busy}>
                Delete everything
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function Data() {
  const { owner } = useSession();
  const { save } = useSave();
  const days = owner.prefs.retention_days ?? 30;
  return (
    <Panel id="data" title="Privacy and data" bodyClassName="flex flex-col gap-5 p-4">
      <div className="grid gap-4 @2xl:grid-cols-2">
        <TextSetting
          type="number"
          inputMode="numeric"
          min={1}
          max={365}
          label="Keep message text for (days)"
          value={String(days)}
          check={(v) => (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 365 ? null : "Enter a number of days from 1 to 365.")}
          onCommit={(v) => save({ prefs: { retention_days: Number(v) } })}
          hint="After that the text of a message is deleted. Who wrote, when, and the subject stay, so your history and trends keep working. A shorter period deletes older text right away."
        />
        <ul className="flex flex-col gap-1.5 text-[0.8125rem] text-fg-2">
          <li>Message text and access tokens are stored encrypted.</li>
          <li>Card numbers, ID numbers, passwords and one-time codes are masked before any text reaches the language model.</li>
          <li>Argus learns from when and how you work, never from sensitive topics such as health, money, religion or politics.</li>
        </ul>
      </div>
      <div className="border-t border-line pt-4">
        <p className="text-sm font-medium text-fg">Take your data with you</p>
        <p className="mt-0.5 text-[0.8125rem] text-fg-3">One file with everything Argus holds about you: messages, events, plans, learned patterns, the conversation and the audit log. Access tokens are never included.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button asChild>
            <a href="/api/settings/export" download="argus-export.json">
              <Download size={16} aria-hidden />
              Export everything
            </a>
          </Button>
          <Button asChild variant="ghost">
            <a href="/api/chat/transcript?format=txt" download="argus-transcript.txt">
              <Download size={16} aria-hidden />
              Export the conversation as text
            </a>
          </Button>
        </div>
      </div>
      <DeleteWorkspace />
    </Panel>
  );
}

// ---- devices --------------------------------------------------------------------------------------

function describeAgent(ua: string): { name: string; phone: boolean } {
  const phone = /iPhone|iPad|iPod|Android/.test(ua);
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  const system = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  if (!browser) return { name: ua ? `Another app (${ua.slice(0, 40)})` : "Unknown device", phone };
  return { name: system ? `${browser} on ${system}` : browser, phone };
}

export function Devices() {
  const tz = useTz();
  const now = useNow(60_000);
  const toast = useArgus((s) => s.toast);
  const sessions = useSessions();
  const revoke = useSimple((id: string) => api(`/auth/sessions/${id}`, { method: "DELETE" }), [keys.sessions, ["audit"]]);
  const [leaving, setLeaving] = useState(false);
  const list = sessions.data?.sessions ?? [];
  return (
    <Panel id="devices" title="Signed-in devices" bodyClassName="p-0">
      {sessions.isError ? (
        <div className="p-4">
          <ErrorNote error={sessions.error} retry={() => void sessions.refetch()} />
        </div>
      ) : sessions.isPending ? (
        <div className="p-4">
          <Skeleton className="h-16" />
        </div>
      ) : (
        <ul className="divide-y divide-line">
          {list.map((s) => {
            const agent = describeAgent(s.user_agent);
            const Icon = agent.phone ? Smartphone : Monitor;
            return (
              <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                <Icon size={18} className="shrink-0 text-fg-3" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm text-fg">
                    {agent.name}
                    {s.current ? <Badge tone="ok">This device</Badge> : null}
                  </p>
                  <p className="text-[0.8125rem] text-fg-3">
                    Active {ago(s.last_seen_at, now)} · signed in {day(s.created_at, tz)} · stays signed in until {day(s.expires_at, tz)}
                  </p>
                </div>
                {s.current ? (
                  <Button
                    size="sm"
                    disabled={leaving}
                    onClick={() => {
                      setLeaving(true);
                      void signOut();
                    }}
                  >
                    <LogOut size={14} aria-hidden />
                    Sign out
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={revoke.isPending}
                    aria-label={`Sign out ${agent.name}, signed in ${day(s.created_at, tz)}`}
                    onClick={() => revoke.mutate(s.id, { onSuccess: () => toast(`${agent.name} is signed out.`, "ok") })}
                  >
                    Sign out
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

// ---- audit log ------------------------------------------------------------------------------------

type Filter = "all" | "actions" | "tools" | "connections" | "data" | "auth";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "Everything" },
  { id: "actions", label: "Messages and calendar changes" },
  { id: "tools", label: "What Argus looked up" },
  { id: "connections", label: "Connections" },
  { id: "data", label: "Data and settings" },
  { id: "auth", label: "Sign-ins" },
];

const ACTOR: Record<string, string> = { owner: "You", jarvis: "Argus", system: "System" };

const STEP: Record<string, string> = {
  action_proposed: "Prepared, waiting for your OK",
  action_edited: "Edited",
  action_confirmed: "Confirmed",
  action_cancelled: "Cancelled",
  action_executed: "Carried out",
  action_failed: "Failed",
};

const EVENT: Record<string, string> = {
  "auth:login": "Signed in",
  "auth:logout": "Signed out",
  "auth:session_revoked": "Signed out another device",
  "auth:owner_created": "Workspace created",
  "connection:connected": "Connected an account",
  "connection:revoked": "Revoked a connection",
  "data:settings_changed": "Changed settings",
  "data:export": "Exported all data",
  "data:retention_purge": "Deleted message text past its date",
  "data:connection_purged": "Deleted a revoked connection's data",
  "data:fact_confirmed": "Accepted a learned pattern",
  "data:fact_rejected": "Rejected a learned pattern",
  "data:fact_suggested": "Put a learned pattern back for review",
  "data:fact_deleted": "Deleted a learned pattern",
  "data:demo_reset": "Reset the demo",
};

const PROVIDER: Record<string, string> = { google: "Google", whatsapp: "WhatsApp Business", twilio_sms: "SMS (Twilio)", telnyx_sms: "SMS (Telnyx)" };

const group = (row: AuditRow): Filter =>
  row.kind.startsWith("action_") ? "actions" : row.kind === "tool_call" ? "tools" : row.kind === "connection" ? "connections" : row.kind === "auth" ? "auth" : "data";

const text = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : Array.isArray(v) ? v.map(text).filter(Boolean).join(", ") : "");
const clip = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** One line per record: what happened, and the detail that identifies it. */
function describe(row: AuditRow): { what: string; detail: string } {
  const d = (row.detail && typeof row.detail === "object" ? row.detail : {}) as Record<string, unknown>;
  if (row.kind.startsWith("action_")) {
    const payload = (d.payload && typeof d.payload === "object" ? d.payload : {}) as Record<string, unknown>;
    const parts = [text(payload.to) && `to ${text(payload.to)}`, text(payload.subject) && `“${text(payload.subject)}”`, text(payload.title) && `“${text(payload.title)}”`, text(d.error)];
    return { what: `${STEP[row.kind] ?? row.kind}: ${(VERB[row.name] ?? row.name).toLowerCase()}`, detail: clip(parts.filter(Boolean).join(" · ")) };
  }
  if (row.kind === "tool_call") return { what: `Used ${row.name.replaceAll("_", " ")}`, detail: clip(text(d.summary)) };
  const what = EVENT[`${row.kind}:${row.name}`] ?? `${row.kind}: ${row.name}`.replaceAll("_", " ");
  if (row.kind === "connection") return { what, detail: PROVIDER[text(d.provider)] ?? text(d.provider) };
  if (row.name === "connection_purged") return { what, detail: `${PROVIDER[text(d.provider)] ?? text(d.provider)}: ${text(d.items)} messages, ${text(d.events)} events` };
  if (row.name === "settings_changed") return { what, detail: clip(text(d.keys).replaceAll("_", " ")) };
  if (row.name === "retention_purge") return { what, detail: `${text(d.bodies)} messages` };
  if (row.name.startsWith("fact_")) return { what, detail: text(d.key).replaceAll("_", " ").replaceAll(".", ": ") };
  return { what, detail: "" };
}

export function AuditLog() {
  const tz = useTz();
  const [limit, setLimit] = useState(100);
  const [filter, setFilter] = useState<Filter>("all");
  const audit = useAudit(limit);
  const rows = audit.data?.rows ?? [];
  const shown = filter === "all" ? rows : rows.filter((r) => group(r) === filter);
  const intact = audit.data?.chain_ok;
  return (
    <Panel
      id="audit"
      title="Audit log"
      bodyClassName="p-0"
      aside={
        intact === undefined ? null : intact ? (
          <Badge tone="ok">
            <ShieldCheck size={12} aria-hidden /> Record intact
          </Badge>
        ) : (
          <Badge tone="danger">
            <ShieldAlert size={12} aria-hidden /> Record was altered
          </Badge>
        )
      }
    >
      <div className="flex flex-wrap items-end justify-between gap-3 px-4 pt-4">
        <p className="max-w-xl text-[0.8125rem] text-fg-2">
          Everything Argus looked up, prepared and carried out, and everything you decided. Each record is chained to the one before it, so a change or a gap shows. Nothing is sent or changed without a “Confirmed” record from you.
        </p>
        <Field label="Show" className="w-64">
          {(ids) => (
            <Select {...ids} value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
              {FILTERS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {audit.isError ? (
        <div className="p-4">
          <ErrorNote error={audit.error} retry={() => void audit.refetch()} />
        </div>
      ) : audit.isPending ? (
        <div className="p-4">
          <Skeleton className="h-40" />
        </div>
      ) : shown.length ? (
        // On a narrow screen the table scrolls sideways; it holds nothing focusable, so the scroller itself takes focus.
        <div className="relative mt-3 overflow-x-auto" tabIndex={0} role="region" aria-label="Audit log records">
          <table className="w-full min-w-[34rem] border-collapse text-left text-[0.8125rem]">
            <caption className="sr-only">Audit log, most recent first</caption>
            <thead>
              <tr className="border-y border-line text-fg-3">
                <th scope="col" className="px-4 py-2 font-medium">
                  When
                </th>
                <th scope="col" className="px-2 py-2 font-medium">
                  Who
                </th>
                <th scope="col" className="px-2 py-2 font-medium">
                  What
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Detail
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((row) => {
                const { what, detail } = describe(row);
                return (
                  <tr key={row.id} className="align-top">
                    <td className="whitespace-nowrap px-4 py-2 text-fg-3 tabular">{dateTime(row.ts, tz)}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-fg-2">{ACTOR[row.actor] ?? row.actor}</td>
                    <td className="px-2 py-2 text-fg">{what}</td>
                    <td className="px-4 py-2 text-fg-2">
                      {detail}
                      {row.action_id ? <span className="ml-2 whitespace-nowrap font-mono text-[0.6875rem] text-fg-3">ref {row.action_id.slice(0, 6)}</span> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        // Only the latest records are loaded, so "none" is only claimed when all of them are on screen.
        <p className="px-4 py-6 text-sm text-fg-3">{rows.length >= limit ? `None of this kind among the latest ${rows.length} records.` : "No records of this kind yet."}</p>
      )}
      {rows.length >= limit && limit < 500 ? (
        <div className="border-t border-line px-4 py-3">
          <Button size="sm" variant="ghost" disabled={audit.isFetching} onClick={() => setLimit(Math.min(500, limit + 200))}>
            Show older records
          </Button>
        </div>
      ) : rows.length >= 500 ? (
        <p className="border-t border-line px-4 py-3 text-[0.8125rem] text-fg-3">These are the latest 500 records. The export under Privacy and data holds the whole log.</p>
      ) : (
        <div className="h-2" />
      )}
    </Panel>
  );
}

// ---- keyboard and demo ----------------------------------------------------------------------------

export function Keyboard() {
  const keysList: { keys: string; does: string }[] = [
    { keys: "Space", does: "Hold to talk to Argus, release to send" },
    { keys: "/", does: "Open the command bar" },
    { keys: "Esc", does: "Stop Argus speaking or listening" },
  ];
  return (
    <Panel id="keyboard" title="Keyboard">
      <dl className="grid gap-x-6 gap-y-2 text-sm @2xl:grid-cols-3">
        {keysList.map((k) => (
          <div key={k.keys} className="flex items-baseline gap-2.5">
            <dt>
              <Kbd>{k.keys}</Kbd>
            </dt>
            <dd className="text-fg-2">{k.does}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[0.8125rem] text-fg-3">Shortcuts pause while you are typing in a field.</p>
    </Panel>
  );
}

export function DemoTools() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useArgus((s) => s.toast);
  const reset = async () => {
    setBusy(true);
    try {
      await api("/demo/reset", { method: "POST" });
      leave("/onboarding");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "The demo could not be reset.", "danger");
      setBusy(false);
    }
  };
  return (
    <Panel id="demo" title="Demo">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 max-w-xl text-[0.8125rem] text-fg-2">This workspace runs on made-up people, messages and meetings. Resetting it wipes them and starts again from the first-run setup.</p>
        <Button onClick={() => setOpen(true)}>
          <RotateCcw size={16} aria-hidden />
          Reset the demo
        </Button>
      </div>
      <Dialog open={open} onOpenChange={(o) => (busy ? undefined : setOpen(o))}>
        <DialogContent title="Reset the demo?" description="The made-up messages, meetings, plans, learned patterns and the conversation are wiped, and you start again at the first-run setup.">
          <DialogFooter>
            <Button onClick={() => setOpen(false)} disabled={busy}>
              Keep it as it is
            </Button>
            <Button variant="primary" onClick={() => void reset()} disabled={busy}>
              Reset and start over
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}
