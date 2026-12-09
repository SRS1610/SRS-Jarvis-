"use client";

// Where the owner decides what Jarvis may reach. Every connection is opt-in, lists exactly what
// it allows, and can be revoked: tokens are destroyed at once and synced data within 24 hours.

import { Check, CircleAlert, Copy, Mail, MessageCircle, MessageSquareText, Plug, RefreshCw, ShieldCheck, Unplug } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useNow, useTz } from "@/components/shell/context";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { ErrorNote, Skeleton } from "@/components/ui/panel";
import { api, ApiError } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import { useJarvis } from "@/lib/jarvis";
import { useConnections, useSimple } from "@/lib/queries";
import { leave } from "@/lib/session";
import type { Connection, Provider } from "@/lib/types";

const ICONS = { google: Mail, whatsapp: MessageCircle, twilio_sms: MessageSquareText } as const;

const OAUTH_ERRORS: Record<string, string> = {
  denied: "Google was not connected: the permission request was declined.",
  oauth_state: "Google was not connected: the sign-in attempt expired or did not match. Please try again.",
  oauth_exchange: "Google was not connected: Google did not accept the sign-in. Please try again.",
};

const MISSING: Record<Provider["provider"], string> = {
  google: "The server has no Google OAuth client yet (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).",
  whatsapp: "The server has no WhatsApp app secret and verify token yet (WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN).",
  twilio_sms: "The server is not set up for SMS yet.",
};

/** Permissions that let Jarvis act, not only read. They are only ever used for a confirmed action. */
const acts = (scope: string) => /send|events|messaging/.test(scope);

interface ConnectResult {
  connected?: boolean;
  url?: string;
}

function CopyLine({ label, value }: { label: string; value: string }) {
  const toast = useJarvis((s) => s.toast);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast("Copied.", "ok");
    } catch {
      toast("Copying is blocked in this browser. Select the address and copy it by hand.", "warn");
    }
  };
  return (
    <div>
      <p className="text-[0.8125rem] text-fg-2">{label}</p>
      <div className="mt-1 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-line bg-bg-2 px-2.5 py-1.5 font-mono text-xs text-fg-2">{value}</code>
        <Button size="icon-sm" variant="ghost" aria-label={`Copy the ${label.toLowerCase()}`} onClick={() => void copy()}>
          <Copy size={14} aria-hidden />
        </Button>
      </div>
    </div>
  );
}

// ---- connect forms ------------------------------------------------------------------------------

function useConnect(done: string) {
  const toast = useJarvis((s) => s.toast);
  const [problem, setProblem] = useState<string | null>(null);
  const run = useSimple((v: { path: string; body: Record<string, unknown> }) => api<ConnectResult>(v.path, { body: v.body }));
  const connect = (path: string, body: Record<string, unknown>, after?: () => void) => {
    setProblem(null);
    run.mutate(
      { path, body },
      {
        onSuccess: (res) => {
          const out = res as ConnectResult;
          // Google hands back its own consent page to visit; everything else is connected right away.
          if (out.url) leave(out.url);
          else {
            toast(done, "ok");
            after?.();
          }
        },
        onError: (e) => setProblem(e instanceof ApiError ? e.message : "That did not work. Nothing was stored."),
      },
    );
  };
  return { connect, problem, pending: run.isPending };
}

function Problem({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="flex items-start gap-2 text-[0.8125rem] text-danger">
      <CircleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
      {text}
    </p>
  ) : null;
}

function ConnectGoogle({ ready, returnTo }: { ready: boolean; returnTo: string }) {
  const { connect, problem, pending } = useConnect("Google is connected. The first sync has started.");
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[0.8125rem] text-fg-2">
        Starts read-only: Jarvis can read your Gmail and your calendar, nothing more. Sending email and changing events are separate permissions you can add afterwards.
      </p>
      <Problem text={problem} />
      <div>
        <Button variant="primary" disabled={!ready || pending} onClick={() => connect("/connections/google/start", { upgrade: [], return_to: returnTo })}>
          <Plug size={16} aria-hidden />
          {pending ? "Opening Google…" : "Connect Google"}
        </Button>
      </div>
    </div>
  );
}

function ConnectWhatsApp({ ready, demo, webhook }: { ready: boolean; demo: boolean; webhook: string }) {
  const { connect, problem, pending } = useConnect("WhatsApp Business is connected.");
  const [form, setForm] = useState({ access_token: "", phone_number_id: "", display_number: "", templates: "" });
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [name]: e.target.value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    connect(
      "/connections/whatsapp",
      {
        access_token: form.access_token.trim(),
        phone_number_id: form.phone_number_id.trim(),
        display_number: form.display_number.trim(),
        approved_templates: form.templates.split(",").map((t) => t.trim()).filter(Boolean),
      },
      () => setForm({ access_token: "", phone_number_id: "", display_number: "", templates: "" }),
    );
  };
  if (demo) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[0.8125rem] text-fg-2">Demo mode connects a simulated business number with sample conversations. No credentials are needed and nothing is sent.</p>
        <Problem text={problem} />
        <div>
          <Button variant="primary" disabled={pending} onClick={() => connect("/connections/whatsapp", {})}>
            <Plug size={16} aria-hidden />
            Connect the demo number
          </Button>
        </div>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" autoComplete="off">
      <p className="text-[0.8125rem] text-fg-2">Use the credentials of your WhatsApp Business Cloud API app. They are checked with WhatsApp, stored encrypted and never shown again.</p>
      <div className="grid gap-3 @xl:grid-cols-2">
        <Field label="Phone number ID" hint="The numeric ID from the WhatsApp section of your Meta app.">
          {(ids) => <Input {...ids} required inputMode="numeric" pattern="[0-9]+" value={form.phone_number_id} onChange={set("phone_number_id")} />}
        </Field>
        <Field label="Display number (optional)" hint="Shown on this page so you can recognise the account.">
          {(ids) => <Input {...ids} type="tel" value={form.display_number} onChange={set("display_number")} />}
        </Field>
      </div>
      <Field label="Access token" hint="A permanent system-user token with the whatsapp_business_messaging permission.">
        {(ids) => <Input {...ids} required type="password" autoComplete="off" value={form.access_token} onChange={set("access_token")} />}
      </Field>
      <Field label="Approved template names (optional)" hint="Comma-separated. Needed to message someone who has not written to you in the last 24 hours.">
        {(ids) => <Input {...ids} value={form.templates} onChange={set("templates")} />}
      </Field>
      <CopyLine label="Webhook address to register with Meta" value={webhook} />
      <Problem text={problem} />
      <div>
        <Button type="submit" variant="primary" disabled={!ready || pending}>
          <Plug size={16} aria-hidden />
          {pending ? "Checking with WhatsApp…" : "Connect WhatsApp Business"}
        </Button>
      </div>
    </form>
  );
}

function ConnectTwilio({ demo, webhook }: { demo: boolean; webhook: string }) {
  const { connect, problem, pending } = useConnect("SMS is connected.");
  const [form, setForm] = useState({ account_sid: "", auth_token: "", from_number: "" });
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [name]: e.target.value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    connect("/connections/twilio", { account_sid: form.account_sid.trim(), auth_token: form.auth_token.trim(), from_number: form.from_number.trim() }, () =>
      setForm({ account_sid: "", auth_token: "", from_number: "" }),
    );
  };
  if (demo) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[0.8125rem] text-fg-2">Demo mode connects a simulated number with sample texts. No credentials are needed and nothing is sent.</p>
        <Problem text={problem} />
        <div>
          <Button variant="primary" disabled={pending} onClick={() => connect("/connections/twilio", {})}>
            <Plug size={16} aria-hidden />
            Connect the demo number
          </Button>
        </div>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" autoComplete="off">
      <p className="text-[0.8125rem] text-fg-2">Use your Twilio account. The credentials are checked with Twilio, stored encrypted and never shown again.</p>
      <div className="grid gap-3 @xl:grid-cols-2">
        <Field label="Account SID" hint="Starts with AC.">
          {(ids) => <Input {...ids} required pattern="AC[0-9a-fA-F]+" value={form.account_sid} onChange={set("account_sid")} />}
        </Field>
        <Field label="Sending number" hint="In international form, for example +15551234567.">
          {(ids) => <Input {...ids} required type="tel" pattern="\+[1-9][0-9]{6,14}" value={form.from_number} onChange={set("from_number")} />}
        </Field>
      </div>
      <Field label="Auth token">{(ids) => <Input {...ids} required type="password" autoComplete="off" value={form.auth_token} onChange={set("auth_token")} />}</Field>
      <CopyLine label="Webhook address for incoming texts" value={webhook} />
      <Problem text={problem} />
      <div>
        <Button type="submit" variant="primary" disabled={pending}>
          <Plug size={16} aria-hidden />
          {pending ? "Checking with Twilio…" : "Connect SMS"}
        </Button>
      </div>
    </form>
  );
}

// ---- a connected account ------------------------------------------------------------------------

function Connected({ provider, connection, webhook }: { provider: Provider; connection: Connection; webhook: string | null }) {
  const tz = useTz();
  const now = useNow(60_000);
  const toast = useJarvis((s) => s.toast);
  const [asking, setAsking] = useState(false);
  const sync = useSimple(() => api<{ result: { items?: number; events?: number; error?: string; skipped?: string } }>(`/connections/${connection.id}/sync`, { body: {} }));
  const revoke = useSimple(() => api(`/connections/${connection.id}/revoke`, { body: {} }));
  const upgrade = useConnect("Permission added.");
  const reads = connection.scopes.filter((s) => !acts(s.scope));
  const writes = connection.scopes.filter((s) => acts(s.scope));

  const runSync = () =>
    sync.mutate(undefined, {
      onSuccess: (res) => {
        const r = (res as { result: { items?: number; events?: number; error?: string } }).result;
        if (r.error) toast(`The sync did not finish: ${r.error}`, "warn");
        else {
          const parts = [r.items ? `${r.items} new message${r.items === 1 ? "" : "s"}` : "", r.events ? `${r.events} event${r.events === 1 ? "" : "s"} updated` : ""].filter(Boolean);
          toast(parts.length ? `Synced: ${parts.join(", ")}.` : "Up to date. Nothing new.", "ok");
        }
      },
      onError: (e) => toast(e instanceof ApiError ? e.message : "The sync could not start.", "danger"),
    });

  return (
    <div className="flex flex-col gap-4">
      <dl className="grid gap-x-6 gap-y-3 text-sm @xl:grid-cols-2">
        <div>
          <dt className="text-[0.8125rem] text-fg-3">Account</dt>
          <dd className="break-words text-fg">{connection.account_label || "Connected account"}</dd>
        </div>
        <div>
          <dt className="text-[0.8125rem] text-fg-3">Last sync</dt>
          <dd className="text-fg">{connection.last_sync_at ? `${ago(connection.last_sync_at, now)} (${dateTime(connection.last_sync_at, tz)})` : "Not synced yet"}</dd>
        </div>
      </dl>

      {connection.last_error ? (
        <p role="alert" className="flex items-start gap-2 rounded-md border border-warn/50 bg-warn/5 px-3 py-2 text-[0.8125rem] text-fg">
          <CircleAlert size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden />
          <span>The last sync had a problem: {connection.last_error}</span>
        </p>
      ) : null}

      <div>
        <h3 className="text-[0.8125rem] font-medium text-fg">What Jarvis may do</h3>
        <ul className="mt-1.5 flex flex-col gap-1 text-[0.8125rem] text-fg-2">
          {reads.map((s) => (
            <li key={s.scope} className="flex gap-2">
              <Check size={14} className="mt-0.5 shrink-0 text-ok" aria-hidden />
              {s.label}
            </li>
          ))}
          {writes.map((s) => (
            <li key={s.scope} className="flex gap-2">
              <Check size={14} className="mt-0.5 shrink-0 text-ok" aria-hidden />
              <span>
                {s.label} <span className="text-fg-3">· only when you press Confirm on that action</span>
              </span>
            </li>
          ))}
        </ul>
      </div>

      {provider.upgrades.length ? (
        <div>
          <h3 className="text-[0.8125rem] font-medium text-fg">Not allowed yet</h3>
          <ul className="mt-1.5 flex flex-col gap-2">
            {provider.upgrades.map((u) => (
              <li key={u.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-md border border-dashed border-line px-3 py-2">
                <span className="min-w-0 text-[0.8125rem] text-fg-2">{u.label}</span>
                <Button size="sm" disabled={upgrade.pending} onClick={() => upgrade.connect("/connections/google/start", { upgrade: [u.key], return_to: "/connections" })}>
                  Allow
                  <span className="sr-only">: {u.label}</span>
                </Button>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-xs text-fg-3">Without these, Jarvis can still draft. It will ask for the permission when you confirm the first action that needs it.</p>
          <Problem text={upgrade.problem} />
        </div>
      ) : null}

      {webhook ? <CopyLine label="Webhook address for incoming messages" value={webhook} /> : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3.5">
        <Button size="sm" disabled={sync.isPending} onClick={runSync}>
          <RefreshCw size={14} aria-hidden className={sync.isPending ? "animate-spin" : undefined} />
          {sync.isPending ? "Syncing…" : "Sync now"}
        </Button>
        <Button size="sm" variant="danger" className="ml-auto" onClick={() => setAsking(true)}>
          <Unplug size={14} aria-hidden />
          Revoke
          <span className="sr-only"> {provider.name}</span>
        </Button>
      </div>

      {asking ? (
        <Dialog open onOpenChange={(open) => !open && setAsking(false)}>
          <DialogContent title={`Revoke ${provider.name}?`} description={`Jarvis stops reading ${connection.account_label || "this account"} straight away.`}>
            <ul className="flex flex-col gap-2 text-sm text-fg-2">
              <li className="flex gap-2">
                <Check size={15} className="mt-0.5 shrink-0 text-ok" aria-hidden />
                Access tokens are destroyed immediately.
              </li>
              <li className="flex gap-2">
                <Check size={15} className="mt-0.5 shrink-0 text-ok" aria-hidden />
                Everything synced from this account (messages, events, drafts waiting for your OK) is deleted within 24 hours, usually at once.
              </li>
              <li className="flex gap-2">
                <Check size={15} className="mt-0.5 shrink-0 text-ok" aria-hidden />
                The record that you connected and revoked it stays in your audit log.
              </li>
            </ul>
            <DialogFooter>
              <Button onClick={() => setAsking(false)}>Keep it connected</Button>
              <Button
                variant="danger"
                disabled={revoke.isPending}
                onClick={() =>
                  revoke.mutate(undefined, {
                    onSuccess: () => {
                      setAsking(false);
                      toast(`${provider.name} is revoked. Its tokens are gone.`, "ok");
                    },
                    onError: (e) => toast(e instanceof ApiError ? e.message : "The connection could not be revoked.", "danger"),
                  })
                }
              >
                {revoke.isPending ? "Revoking…" : "Revoke and delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

// ---- one provider -------------------------------------------------------------------------------

function ProviderCard({ provider, demo, webhook }: { provider: Provider; demo: boolean; webhook: string | null }) {
  const tz = useTz();
  const Icon = ICONS[provider.provider];
  const connection = provider.connection;
  const gone = provider.last_revoked;
  let status: ReactNode;
  if (connection?.last_error) status = <Badge tone="warn">Needs attention</Badge>;
  else if (connection) status = <Badge tone="ok">Connected</Badge>;
  else if (!provider.configured) status = <Badge tone="warn">Server not set up</Badge>;
  else status = <Badge>Not connected</Badge>;

  return (
    <section aria-labelledby={`conn-${provider.provider}`} className="hud flex flex-col">
      <header className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-line px-4 py-3.5">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-bg-2 text-accent">
          <Icon size={18} aria-hidden />
        </span>
        <div className="min-w-0 flex-1 basis-56">
          <h2 id={`conn-${provider.provider}`} className="font-semibold text-fg">
            {provider.name}
          </h2>
          <p className="text-[0.8125rem] text-fg-2">{provider.description}</p>
        </div>
        <div className="flex items-center gap-1.5">
          {connection?.demo ? <Badge>Demo</Badge> : null}
          {status}
        </div>
      </header>
      <div className="flex flex-col gap-3 p-4">
        {connection ? (
          <Connected provider={provider} connection={connection} webhook={provider.provider === "google" || demo ? null : webhook} />
        ) : (
          <>
            {gone?.revoked_at ? (
              <p className="flex items-start gap-2 rounded-md border border-line bg-bg-2 px-3 py-2 text-[0.8125rem] text-fg-2">
                <ShieldCheck size={15} className="mt-0.5 shrink-0 text-ok" aria-hidden />
                <span>
                  Revoked {dateTime(gone.revoked_at, tz)}. Tokens were destroyed then.{" "}
                  {gone.purged_at
                    ? `Synced data was deleted ${dateTime(gone.purged_at, tz)}.`
                    : gone.purge_deadline
                      ? `Synced data is being deleted and will be gone by ${dateTime(gone.purge_deadline, tz)} at the latest.`
                      : ""}
                </span>
              </p>
            ) : null}
            {!provider.configured ? (
              <p className="flex items-start gap-2 rounded-md border border-warn/50 bg-warn/5 px-3 py-2 text-[0.8125rem] text-fg">
                <CircleAlert size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden />
                <span>{MISSING[provider.provider]} The README explains where to get them.</span>
              </p>
            ) : null}
            {provider.provider === "google" ? (
              <ConnectGoogle ready={provider.configured} returnTo="/connections" />
            ) : provider.provider === "whatsapp" ? (
              <ConnectWhatsApp ready={provider.configured} demo={demo} webhook={webhook ?? ""} />
            ) : (
              <ConnectTwilio demo={demo} webhook={webhook ?? ""} />
            )}
          </>
        )}
      </div>
    </section>
  );
}

// ---- page ---------------------------------------------------------------------------------------

export function Connections() {
  const router = useRouter();
  const params = useSearchParams();
  const connections = useConnections();
  const toast = useJarvis((s) => s.toast);
  const connected = params.get("connected");
  const error = params.get("error");
  // Coming back from Google's consent page is a fresh page load with the outcome in the address:
  // keep the outcome, then tidy the address.
  const [failure] = useState(() => (error ? (OAUTH_ERRORS[error] ?? "The connection did not complete. Please try again.") : null));
  useEffect(() => {
    if (!connected && !error) return;
    if (connected === "google") toast("Google is connected. The first sync has started.", "ok");
    router.replace("/connections", { scroll: false });
  }, [connected, error, router, toast]);

  const data = connections.data;
  return (
    <Page title="Connections" description="Each connection is your choice. You see exactly what it allows, and you can take it back at any time.">
      {failure ? (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-danger/60 bg-danger/5 px-4 py-3 text-sm text-fg">
          <CircleAlert size={16} className="mt-0.5 shrink-0 text-danger" aria-hidden />
          {failure}
        </p>
      ) : null}
      {data?.demo_mode ? (
        <p className="hud flex items-start gap-3 px-4 py-3 text-[0.8125rem] text-fg-2">
          <ShieldCheck size={18} className="mt-0.5 shrink-0 text-accent" aria-hidden />
          <span>
            <span className="font-medium text-fg">Demo mode.</span> These accounts are simulated with made-up people and messages. Connecting, syncing and confirming actions all work, and nothing leaves this
            device.
          </span>
        </p>
      ) : null}

      {connections.isError ? (
        <ErrorNote error={connections.error} retry={() => void connections.refetch()} />
      ) : connections.isPending ? (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-64" />
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {data?.providers.map((p) => (
            <ProviderCard key={p.provider} provider={p} demo={Boolean(data.demo_mode)} webhook={p.provider === "whatsapp" ? data.webhooks.whatsapp : p.provider === "twilio_sms" ? data.webhooks.twilio_sms : null} />
          ))}
        </div>
      )}

      <section aria-labelledby="conn-rules" className="rounded-lg border border-line px-4 py-3.5">
        <h2 id="conn-rules" className="label">
          How your data is handled
        </h2>
        <ul className="mt-2 flex flex-col gap-1.5 text-[0.8125rem] text-fg-2">
          <li>Jarvis never sends a message or changes your calendar on its own. Every action waits for your Confirm and is written to the audit log.</li>
          <li>Google data is used only to provide these features to you. It is not used to train models and is not shared.</li>
          <li>WhatsApp works through the official Business Cloud API only. Outside the 24-hour reply window, only your approved templates can be sent.</li>
          <li>Tokens are stored encrypted. Card numbers, IDs, passwords and one-time codes are masked before any text reaches the language model.</li>
          <li>
            You can export or delete everything in{" "}
            <Link href="/settings#data" className="font-medium text-accent underline-offset-2 hover:underline">
              Settings
            </Link>
            .
          </li>
        </ul>
      </section>
    </Page>
  );
}
