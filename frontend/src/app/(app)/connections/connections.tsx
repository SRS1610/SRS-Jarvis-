"use client";

// Where the owner decides what Jarvis may reach. Every connection is opt-in, lists exactly what
// it allows, and can be revoked: tokens are destroyed at once and synced data within 24 hours.

import { Check, CircleAlert, Mail, MessageCircle, MessageSquareText, RefreshCw, ShieldCheck, Unplug } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { acts, ConnectGoogle, ConnectTwilio, ConnectWhatsApp, CopyLine, MISSING, OAUTH_ERRORS, Problem, useConnect } from "@/components/jarvis/connect";
import { useNow, useSession, useTz } from "@/components/shell/context";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { ErrorNote, Skeleton } from "@/components/ui/panel";
import { api, ApiError } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import { useJarvis } from "@/lib/jarvis";
import { useConnections, useSimple } from "@/lib/queries";
import type { Connection, Provider } from "@/lib/types";

const ICONS = { google: Mail, whatsapp: MessageCircle, twilio_sms: MessageSquareText } as const;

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
  // Known from the session, so the note is there from the first paint and the list does not jump.
  const { demo } = useSession();
  return (
    <Page title="Connections" description="Each connection is your choice. You see exactly what it allows, and you can take it back at any time.">
      {failure ? (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-danger/60 bg-danger/5 px-4 py-3 text-sm text-fg">
          <CircleAlert size={16} className="mt-0.5 shrink-0 text-danger" aria-hidden />
          {failure}
        </p>
      ) : null}
      {demo ? (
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

      {/* Shown with the list, not before it: the cards above are taller than any placeholder could know. */}
      {connections.isPending ? null : (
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
      )}
    </Page>
  );
}
