"use client";

// Connecting an account: the forms and the one way they talk to the server. Used by the
// Connections page and by first-run setup.

import { CircleAlert, Copy, Plug } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { api, ApiError } from "@/lib/api";
import { useArgus } from "@/lib/jarvis";
import { useSimple } from "@/lib/queries";
import { leave } from "@/lib/session";
import type { Provider } from "@/lib/types";

export const OAUTH_ERRORS: Record<string, string> = {
  denied: "Google was not connected: the permission request was declined.",
  oauth_state: "Google was not connected: the sign-in attempt expired or did not match. Please try again.",
  oauth_exchange: "Google was not connected: Google did not accept the sign-in. Please try again.",
};

export const MISSING: Record<Provider["provider"], string> = {
  google: "The server has no Google OAuth client yet (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).",
  imap: "",
  whatsapp: "The server has no WhatsApp app secret and verify token yet (WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN).",
  twilio_sms: "The server is not set up for SMS yet.",
  telnyx_sms: "",
};

/** Permissions that let Argus act, not only read. They are only ever used for a confirmed action. */
export const acts = (scope: string) => /send|events|messaging/.test(scope);

interface ConnectResult {
  connected?: boolean;
  url?: string;
}

export function CopyLine({ label, value }: { label: string; value: string }) {
  const toast = useArgus((s) => s.toast);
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

/** `done` is announced as a toast; pass null where the page itself shows the result. */
export function useConnect(done: string | null) {
  const toast = useArgus((s) => s.toast);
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
            if (done) toast(done, "ok");
            after?.();
          }
        },
        onError: (e) => setProblem(e instanceof ApiError ? e.message : "That did not work. Nothing was stored."),
      },
    );
  };
  return { connect, problem, pending: run.isPending };
}

export function Problem({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="flex items-start gap-2 text-[0.8125rem] text-danger">
      <CircleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
      {text}
    </p>
  ) : null;
}

const READ_ONLY = "Starts read-only: Argus can read your Gmail and your calendar, nothing more. Sending email and changing events are separate permissions you can add afterwards.";

interface ConnectGoogleProps {
  ready: boolean;
  returnTo: string;
  /** Replaces the line above the button; null leaves it out (where the page already says it). */
  note?: string | null;
  /** No toast on success: the page shows the new connection itself. */
  quiet?: boolean;
  /** Connect another Google account next to the ones there are. */
  add?: boolean;
}

export function ConnectGoogle({ ready, returnTo, note = READ_ONLY, quiet, add }: ConnectGoogleProps) {
  const { connect, problem, pending } = useConnect(quiet ? null : add ? "Another Google account is connected." : "Google is connected. The first sync has started.");
  return (
    <div className="flex flex-col gap-3">
      {note ? <p className="text-[0.8125rem] text-fg-2">{note}</p> : null}
      <Problem text={problem} />
      <div>
        <Button variant="primary" disabled={!ready || pending} onClick={() => connect("/connections/google/start", { upgrade: [], return_to: returnTo, add_account: Boolean(add) })}>
          <Plug size={16} aria-hidden />
          {pending ? "Opening Google…" : add ? "Connect another Google account" : "Connect Google"}
        </Button>
      </div>
    </div>
  );
}

export function ConnectWhatsApp({ ready, demo, webhook, quiet, add }: { ready: boolean; demo: boolean; webhook: string; quiet?: boolean; add?: boolean }) {
  const { connect, problem, pending } = useConnect(quiet ? null : add ? "Another WhatsApp number is connected." : "WhatsApp Business is connected.");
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
          <Button variant="primary" disabled={pending} onClick={() => connect("/connections/whatsapp", add ? { add_account: true } : {})}>
            <Plug size={16} aria-hidden />
            {add ? "Connect another demo number" : "Connect the demo number"}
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
          {pending ? "Checking with WhatsApp…" : add ? "Connect this number" : "Connect WhatsApp Business"}
        </Button>
      </div>
    </form>
  );
}

export function ConnectTwilio({ demo, webhook }: { demo: boolean; webhook: string }) {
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

export function ConnectTelnyx({ demo, webhook }: { demo: boolean; webhook: string }) {
  const { connect, problem, pending } = useConnect("SMS is connected.");
  const [form, setForm] = useState({ api_key: "", public_key: "", from_number: "" });
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [name]: e.target.value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    connect("/connections/telnyx", { api_key: form.api_key.trim(), public_key: form.public_key.trim(), from_number: form.from_number.trim() }, () =>
      setForm({ api_key: "", public_key: "", from_number: "" }),
    );
  };
  if (demo) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[0.8125rem] text-fg-2">Demo mode connects a simulated number with sample texts. No credentials are needed and nothing is sent.</p>
        <Problem text={problem} />
        <div>
          <Button variant="primary" disabled={pending} onClick={() => connect("/connections/telnyx", {})}>
            <Plug size={16} aria-hidden />
            Connect the demo number
          </Button>
        </div>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" autoComplete="off">
      <p className="text-[0.8125rem] text-fg-2">
        Use your Telnyx account. The credentials are checked with Telnyx, stored encrypted and never shown again. Then set the webhook address below as the webhook URL of your Telnyx messaging profile, so incoming texts reach Argus.
      </p>
      <div className="grid gap-3 @xl:grid-cols-2">
        <Field label="Sending number" hint="In international form, for example +15551234567.">
          {(ids) => <Input {...ids} required type="tel" pattern="\+[1-9][0-9]{6,14}" value={form.from_number} onChange={set("from_number")} />}
        </Field>
        <Field label="API key">{(ids) => <Input {...ids} required type="password" autoComplete="off" value={form.api_key} onChange={set("api_key")} />}</Field>
      </div>
      <Field label="Account public key" hint="From the Telnyx portal, under Keys & Credentials. Used to check that each text really comes from Telnyx.">
        {(ids) => <Input {...ids} required autoComplete="off" value={form.public_key} onChange={set("public_key")} />}
      </Field>
      <CopyLine label="Webhook address for incoming texts" value={webhook} />
      <Problem text={problem} />
      <div>
        <Button type="submit" variant="primary" disabled={pending}>
          <Plug size={16} aria-hidden />
          {pending ? "Checking with Telnyx…" : "Connect SMS"}
        </Button>
      </div>
    </form>
  );
}

interface Servers {
  imap_host: string;
  imap_port: number;
  smtp_host: string;
  smtp_port: number;
  known: boolean;
}

const EMPTY_MAILBOX = { address: "", password: "", username: "", imap_host: "", imap_port: "993", smtp_host: "", smtp_port: "587" };

/** Any other mailbox: the address and an app password, with the servers filled in from the address. */
export function ConnectImap({ demo, add }: { demo: boolean; add?: boolean }) {
  const { connect, problem, pending } = useConnect(add ? "Another mailbox is connected." : "The mailbox is connected. The first sync has started.");
  const [form, setForm] = useState(EMPTY_MAILBOX);
  const [servers, setServers] = useState<Servers | null>(null);
  const [own, setOwn] = useState(false);
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [name]: e.target.value }));

  const lookUp = async () => {
    const address = form.address.trim();
    if (!address.includes("@")) return;
    try {
      const found = await api<Servers>(`/connections/imap/servers?address=${encodeURIComponent(address)}`);
      setServers(found);
      // Fill in what the owner has not typed themselves.
      setForm((f) => ({
        ...f,
        imap_host: f.imap_host || found.imap_host,
        imap_port: f.imap_host ? f.imap_port : String(found.imap_port),
        smtp_host: f.smtp_host || found.smtp_host,
        smtp_port: f.smtp_host ? f.smtp_port : String(found.smtp_port),
      }));
      if (!found.known) setOwn(true);
    } catch {
      setOwn(true);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = demo
      ? { address: form.address.trim() }
      : {
          address: form.address.trim(),
          password: form.password,
          username: form.username.trim(),
          imap_host: form.imap_host.trim(),
          imap_port: Number(form.imap_port) || 993,
          smtp_host: form.smtp_host.trim(),
          smtp_port: Number(form.smtp_port) || 587,
        };
    connect("/connections/imap", body, () => {
      setForm(EMPTY_MAILBOX);
      setServers(null);
      setOwn(false);
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" autoComplete="off">
      <p className="text-[0.8125rem] text-fg-2">
        {demo
          ? "Demo mode connects a simulated mailbox with a few sample messages. Only the address is needed and nothing is sent."
          : "Use the mailbox address and an app password (most providers ask for one once two-step sign-in is on). Argus reads the inbox without marking anything as read, and sends only replies you confirm. The password is checked with the server, stored encrypted and never shown again."}
      </p>
      <div className="grid gap-3 @xl:grid-cols-2">
        <Field label="Email address">
          {(ids) => <Input {...ids} required type="email" autoComplete="off" value={form.address} onChange={set("address")} onBlur={() => void lookUp()} />}
        </Field>
        {demo ? null : (
          <Field label="App password" hint="Not your usual password, where the provider offers app passwords.">
            {(ids) => <Input {...ids} required type="password" autoComplete="off" value={form.password} onChange={set("password")} />}
          </Field>
        )}
      </div>
      {!demo && servers?.known && !own ? (
        <p className="text-[0.8125rem] text-fg-3">
          Servers: {servers.imap_host} and {servers.smtp_host}.{" "}
          <button type="button" className="font-medium text-accent hover:underline" onClick={() => setOwn(true)}>
            Change
          </button>
        </p>
      ) : null}
      {!demo && own ? (
        <fieldset className="grid gap-3 rounded-md border border-line p-3 @xl:grid-cols-[1fr_7rem]">
          <legend className="px-1 text-[0.8125rem] text-fg-2">Servers</legend>
          <Field label="Incoming (IMAP) server">{(ids) => <Input {...ids} required value={form.imap_host} onChange={set("imap_host")} />}</Field>
          <Field label="IMAP port">{(ids) => <Input {...ids} required inputMode="numeric" pattern="[0-9]+" value={form.imap_port} onChange={set("imap_port")} />}</Field>
          <Field label="Outgoing (SMTP) server">{(ids) => <Input {...ids} required value={form.smtp_host} onChange={set("smtp_host")} />}</Field>
          <Field label="SMTP port">{(ids) => <Input {...ids} required inputMode="numeric" pattern="[0-9]+" value={form.smtp_port} onChange={set("smtp_port")} />}</Field>
          <Field label="User name (optional)" hint="Only if the server signs in with something other than the address." className="@xl:col-span-2">
            {(ids) => <Input {...ids} autoComplete="off" value={form.username} onChange={set("username")} />}
          </Field>
        </fieldset>
      ) : null}
      <Problem text={problem} />
      <div>
        <Button type="submit" variant="primary" disabled={pending}>
          <Plug size={16} aria-hidden />
          {pending ? "Checking the mailbox…" : demo ? "Connect the demo mailbox" : "Connect this mailbox"}
        </Button>
      </div>
    </form>
  );
}
