"use client";

import { useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Lock, MailCheck } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Avatar } from "@/components/avatar/avatar";
import { Mark } from "@/components/shell/rail";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/queries";

const IDLE = { state: "idle" } as const;

/** What the server's Google sign-in sends back in `?error=` when it refuses. */
const GOOGLE_ERRORS: Record<string, string> = {
  google_unavailable: "Google sign-in is not set up on this server yet. Use the email link below.",
  oauth_state: "That Google sign-in expired or did not match. Try again.",
  denied: "Google sign-in was cancelled.",
  oauth_exchange: "Google could not confirm the sign-in. Try again in a moment.",
  not_owner: "That Google account is not the owner of this workspace.",
};

/** `demo`: what the server already knows about demo mode (null when the API did not answer in time). */
export function Login({ demo }: { demo: boolean | null }) {
  const me = useMe();
  const router = useRouter();
  const client = useQueryClient();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"link" | "code" | "demo" | "tour" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const signedIn = me.data?.authenticated;
  // The Google callback sends the reason back as ?error=… ; say it in words.
  const googleError = GOOGLE_ERRORS[useSearchParams().get("error") ?? ""] ?? null;

  useEffect(() => {
    if (signedIn) router.replace("/");
  }, [signedIn, router]);

  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : "The server could not be reached. Try again in a moment.");

  const sendLink = async (e: FormEvent) => {
    e.preventDefault();
    setBusy("link");
    setError(null);
    try {
      await api("/auth/magic-link", { body: { email: email.trim() } });
      setSent(true);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  // An app on a phone's home screen keeps its own cookies, so a link opened from the email signs in
  // the browser, not the app. The same email carries a code to type here instead.
  const sendCode = async (e: FormEvent) => {
    e.preventDefault();
    setBusy("code");
    setCodeError(null);
    try {
      await api("/auth/verify-code", { body: { code: code.trim() } });
      client.clear();
      router.replace("/");
    } catch (err) {
      setCodeError(err instanceof ApiError ? (err.status === 422 ? "The code is six digits." : err.message) : "The server could not be reached. Try again in a moment.");
      setBusy(null);
    }
  };

  /**
   * Demo mode: sign in as the made-up owner. `full` also connects the made-up accounts; the
   * tour instead starts from a clean workspace, so first-run setup is always the real thing.
   */
  const enterDemo = async (full: boolean) => {
    setBusy(full ? "demo" : "tour");
    setError(null);
    try {
      await api("/auth/demo", { method: "POST" });
      await api(full ? "/demo/seed" : "/demo/reset", { method: "POST" });
      client.clear();
      router.replace(full ? "/" : "/onboarding");
    } catch (err) {
      fail(err);
      setBusy(null);
    }
  };

  return (
    <main id="main" className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(26rem,32rem)]">
      <div className="relative hidden lg:block">
        <Avatar frame="stage" style="hologram" override={IDLE} className="absolute inset-0" />
        <p className="absolute bottom-8 left-8 max-w-sm text-lg leading-snug text-[#e3f4ff]" data-theme="dark">
          Your private chief of staff. It reads, plans and drafts. It never sends anything until you say so.
        </p>
      </div>
      <div className="flex flex-col justify-center gap-8 border-line bg-bg-2 px-6 py-10 sm:px-12 lg:border-l">
        <div className="flex items-center gap-3">
          <Mark size={40} />
          <div>
            <h1 className="text-2xl font-semibold leading-none">Argus</h1>
            <p className="label mt-1.5">Single-owner workspace</p>
          </div>
        </div>

        {sent ? (
          <div className="hud px-5 py-5">
            <div role="status">
              <MailCheck size={22} className="text-ok" aria-hidden />
              <h2 className="mt-3 text-lg font-semibold">Check your inbox</h2>
              <p className="mt-1 text-sm text-fg-2">
                If <span className="text-fg">{email}</span> is the owner of this workspace, a sign-in link is on its way. It works once and expires in 15 minutes.
              </p>
            </div>
            <form onSubmit={sendCode} className="mt-4 flex flex-col gap-3 border-t border-line pt-4">
              <p className="text-[0.8125rem] text-fg-2">Using Argus from your phone&apos;s home screen? Type the six-digit code from the same email.</p>
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Code from the email" error={codeError} className="w-44">
                  {(ids) => (
                    <Input
                      {...ids}
                      name="code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      required
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                      className="tabular tracking-[0.3em]"
                    />
                  )}
                </Field>
                <Button type="submit" variant="primary" disabled={busy !== null || code.length !== 6}>
                  {busy === "code" ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : null}
                  Sign in
                </Button>
              </div>
            </form>
            <Button variant="ghost" size="sm" className="mt-3" onClick={() => setSent(false)}>
              Use a different address
            </Button>
          </div>
        ) : (
          <>
          <div className="flex flex-col gap-4">
            <div>
              <h2 className="text-lg font-semibold">Sign in</h2>
              <p className="mt-1 text-sm text-fg-2">Sign in with the Google account for the owner, or enter the owner&apos;s email address and Argus will send a one-time sign-in link.</p>
            </div>
            {googleError ? (
              <p role="alert" className="text-sm text-danger">
                {googleError}
              </p>
            ) : null}
            <Button variant="secondary" size="lg" onClick={() => { window.location.href = "/api/auth/google/start"; }}>
              Sign in with Google
            </Button>
            <div className="flex items-center gap-3 text-xs text-fg-2" aria-hidden>
              <span className="h-px flex-1 bg-line" />
              or
              <span className="h-px flex-1 bg-line" />
            </div>
          </div>
          <form onSubmit={sendLink} className="flex flex-col gap-4">
            <div>
              <h2 className="text-lg font-semibold">Sign in</h2>
              <p className="mt-1 text-sm text-fg-2">Enter the owner&apos;s email address and Argus will send a one-time sign-in link. There is no password.</p>
            </div>
            <Field label="Email address" error={error}>
              {(ids) => <Input {...ids} type="email" name="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />}
            </Field>
            <Button type="submit" variant="primary" size="lg" disabled={busy !== null}>
              {busy === "link" ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : null}
              Email me a sign-in link
            </Button>
          </form>
          </>
        )}

        {(me.data?.demo_mode ?? demo) ? (
          <section aria-labelledby="demo-h" className="rounded-xl border border-dashed border-line-strong px-5 py-5">
            <div className="flex items-center gap-2">
              <h2 id="demo-h" className="text-base font-semibold">
                Try the demo
              </h2>
              <Badge tone="warn">Demo mode</Badge>
            </div>
            <p className="mt-1 text-sm text-fg-2">A made-up owner with made-up email, calendar and WhatsApp. Nothing leaves this server and no real account is touched.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => void enterDemo(true)} disabled={busy !== null}>
                {busy === "demo" ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : null}
                Open the demo workspace
              </Button>
              <Button variant="ghost" onClick={() => void enterDemo(false)} disabled={busy !== null}>
                {busy === "tour" ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : null}
                Start from onboarding
              </Button>
            </div>
          </section>
        ) : null}

        <p className="flex items-start gap-2 text-[0.8125rem] text-fg-3">
          <Lock size={14} className="mt-0.5 shrink-0" aria-hidden />
          One owner, one workspace. Every connection is opt-in and can be revoked, which deletes its data within 24 hours.
        </p>
      </div>
    </main>
  );
}
