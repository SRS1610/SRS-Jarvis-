"use client";

import { useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Lock, MailCheck, ScrollText } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Avatar } from "@/components/avatar/avatar";
import { Mark } from "@/components/shell/rail";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/queries";
import { ForgotForm, PasswordSignIn, SignUpForm } from "./account-forms";

const IDLE = { state: "idle" } as const;

/** What the server's Google sign-in sends back in `/login?error=…` when it did not end in a session. */
const GOOGLE_ERRORS: Record<string, string> = {
  not_owner: "That Google address does not have a confirmed Argus account. Sign in with your email and password instead.",
  denied: "Google sign-in was cancelled.",
  oauth_state: "The Google sign-in took too long or was started in another browser. Try again.",
  oauth_exchange: "Google did not confirm the sign-in. Try again, or use the email link below.",
  google_unavailable: "Signing in with Google is not set up on this server. Use the email link below.",
};

/** Google's mark, as its sign-in button guidelines ask for. */
function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59A14.5 14.5 0 0 1 9.5 24c0-1.59.28-3.14.76-4.59l-7.98-6.19A23.94 23.94 0 0 0 0 24c0 3.87.92 7.53 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/**
 * `demo`, `google` and `canEmail`: what the server already knows about demo mode, Google sign-in and
 * whether it can send email (null when the API did not answer in time). `reason`: why the last Google sign-in did not finish, if it did not.
 */
export function Login({ demo, google, canEmail, reason }: { demo: boolean | null; google: boolean | null; canEmail?: boolean | null; reason?: string }) {
  const me = useMe();
  const router = useRouter();
  const client = useQueryClient();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [view, setView] = useState<"signin" | "signup" | "forgot">("signin");
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"link" | "code" | "demo" | "tour" | "google" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const googleError = reason && Object.hasOwn(GOOGLE_ERRORS, reason) ? GOOGLE_ERRORS[reason] : null;
  const signedIn = me.data?.authenticated;
  const offersGoogle = me.data?.google_sign_in ?? google;
  const isDemo = me.data?.demo_mode ?? demo;
  // No mail server yet: the links Argus would email are in the server's log, which only whoever runs it can read.
  const mailInLog = (me.data?.email ?? canEmail) === false && isDemo === false;

  useEffect(() => {
    if (signedIn) router.replace("/");
  }, [signedIn, router]);

  // Back from Google without a session: the reason is shown once, so it leaves the address (a reload
  // or a bookmark would otherwise repeat it).
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!Object.hasOwn(GOOGLE_ERRORS, url.searchParams.get("error") ?? "")) return;
    url.searchParams.delete("error");
    window.history.replaceState(null, "", url.pathname + url.search);
  }, []);

  // The server sends the browser on to Google, and Google sends it back to the server.
  const signInWithGoogle = () => {
    setBusy("google");
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- an API address, not a page: the browser must really leave for Google
    window.location.assign("/api/auth/google/start");
  };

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
        ) : view === "signup" ? (
          <SignUpForm onBack={() => setView("signin")} />
        ) : view === "forgot" ? (
          <ForgotForm onBack={() => setView("signin")} />
        ) : (
          <>
          <div className="flex flex-col gap-4">
            {offersGoogle ? (
              <Button type="button" variant="outline" size="lg" onClick={signInWithGoogle} disabled={busy !== null}>
                {busy === "google" ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : <GoogleMark />}
                Sign in with Google
              </Button>
            ) : null}
            {googleError ? (
              <p role="alert" className="-mt-1 text-[0.8125rem] text-danger">
                {googleError}
              </p>
            ) : null}
            {offersGoogle ? (
              <div className="flex items-center gap-3 text-[0.8125rem] text-fg-3" aria-hidden>
                <span className="h-px flex-1 bg-line" />
                or
                <span className="h-px flex-1 bg-line" />
              </div>
            ) : null}
          </div>
          <PasswordSignIn onSignUp={() => setView("signup")} onForgot={() => setView("forgot")} />
          <form onSubmit={sendLink} className="flex flex-col gap-4">
            <div>
              <h2 className="text-lg font-semibold">Or get a sign-in link by email</h2>
              <p className="mt-1 text-sm text-fg-2">Enter your email address and Argus will send a one-time sign-in link. There is no password.</p>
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

        {mailInLog ? (
          <aside aria-labelledby="no-mail-h" className="rounded-xl border border-dashed border-line-strong px-5 py-4 text-[0.8125rem] text-fg-2">
            <h2 id="no-mail-h" className="flex items-center gap-2 text-sm font-semibold text-fg">
              <ScrollText size={16} aria-hidden />
              This server cannot send email yet
            </h2>
            <p className="mt-1">
              Until it can, each sign-in link, code and confirmation link that Argus would email is written to the server&apos;s log instead, on a line with &ldquo;Argus email&rdquo;. On DigitalOcean that is your app&apos;s Runtime Logs; with Docker, <code>docker compose logs backend</code>.
            </p>
          </aside>
        ) : null}

        {isDemo ? (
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
