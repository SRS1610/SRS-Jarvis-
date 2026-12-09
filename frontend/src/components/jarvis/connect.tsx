"use client";

// Connecting an account: the forms and the one way they talk to the server. Used by the
// Connections page and by first-run setup.

import { CircleAlert, Copy, Plug } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { api, ApiError } from "@/lib/api";
import { useJarvis } from "@/lib/jarvis";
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
  whatsapp: "The server has no WhatsApp app secret and verify token yet (WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN).",
  twilio_sms: "The server is not set up for SMS yet.",
};

/** Permissions that let Jarvis act, not only read. They are only ever used for a confirmed action. */
export const acts = (scope: string) => /send|events|messaging/.test(scope);

interface ConnectResult {
  connected?: boolean;
  url?: string;
}

export function CopyLine({ label, value }: { label: string; value: string }) {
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

/** `done` is announced as a toast; pass null where the page itself shows the result. */
export function useConnect(done: string | null) {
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

const READ_ONLY = "Starts read-only: Jarvis can read your Gmail and your calendar, nothing more. Sending email and changing events are separate permissions you can add afterwards.";

interface ConnectGoogleProps {
  ready: boolean;
  returnTo: string;
  /** Replaces the line above the button; null leaves it out (where the page already says it). */
  note?: string | null;
  /** No toast on success: the page shows the new connection itself. */
  quiet?: boolean;
}

export function ConnectGoogle({ ready, returnTo, note = READ_ONLY, quiet }: ConnectGoogleProps) {
  const { connect, problem, pending } = useConnect(quiet ? null : "Google is connected. The first sync has started.");
  return (
    <div className="flex flex-col gap-3">
      {note ? <p className="text-[0.8125rem] text-fg-2">{note}</p> : null}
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

export function ConnectWhatsApp({ ready, demo, webhook, quiet }: { ready: boolean; demo: boolean; webhook: string; quiet?: boolean }) {
  const { connect, problem, pending } = useConnect(quiet ? null : "WhatsApp Business is connected.");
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
