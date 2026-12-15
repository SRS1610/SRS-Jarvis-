"use client";

import { LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Mark } from "@/components/shell/rail";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { api, ApiError } from "@/lib/api";

const UNREACHABLE = "The server could not be reached. Try again in a moment.";
const MIN_PASSWORD = 12;

/** The page an email link opens: confirms a new address, or lets the owner choose a new password. */
export function Confirm() {
  const params = useSearchParams();
  const verify = params.get("verify");
  const reset = params.get("reset");
  if (verify) return <VerifyAddress token={verify} />;
  if (reset) return <ChoosePassword token={reset} />;
  return <Message title="This link is incomplete" body="Open the link from the email again, or start from the sign-in page." />;
}

function Message({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-5 px-6 text-center">
      <Mark size={56} />
      <div role="status" className="max-w-sm">
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="mt-1 text-sm text-fg-2">{body}</p>
      </div>
      {children}
    </main>
  );
}

function VerifyAddress({ token }: { token: string }) {
  const started = useRef(false);
  const [state, setState] = useState<{ done: boolean; error: string | null }>({ done: false, error: null });

  useEffect(() => {
    if (started.current) return;
    started.current = true; // the link works once; never send it twice
    api("/auth/confirm-email", { body: { token } })
      .then(() => setState({ done: true, error: null }))
      .catch((e: unknown) => setState({ done: false, error: e instanceof ApiError && e.status === 400 ? e.message : UNREACHABLE }));
  }, [token]);

  if (state.error) {
    return (
      <Message title="That link did not work" body={state.error}>
        <Button asChild variant="primary">
          <Link href="/login">Back to sign in</Link>
        </Button>
      </Message>
    );
  }
  if (state.done) {
    return (
      <Message title="Your email address is confirmed" body="You can sign in now with your email and password.">
        <Button asChild variant="primary">
          <Link href="/login">Sign in</Link>
        </Button>
      </Message>
    );
  }
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-5 px-6 text-center">
      <Mark size={56} />
      <p role="status" className="flex items-center gap-2 text-sm text-fg-2">
        <LoaderCircle size={16} className="animate-spin" aria-hidden />
        Confirming your address…
      </p>
    </main>
  );
}

function ChoosePassword({ token }: { token: string }) {
  const [form, setForm] = useState({ password: "", again: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [name]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (form.password.length < MIN_PASSWORD) return setError(`Use at least ${MIN_PASSWORD} characters.`);
    if (form.password !== form.again) return setError("The two passwords do not match.");
    setBusy(true);
    try {
      await api("/auth/password/reset", { body: { token, password: form.password } });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? err.message : UNREACHABLE);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Message title="Your password is changed" body="Every older sign-in has ended. Sign in with the new password.">
        <Button asChild variant="primary">
          <Link href="/login">Sign in</Link>
        </Button>
      </Message>
    );
  }
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-5 px-6">
      <Mark size={56} />
      <form onSubmit={submit} className="flex w-full max-w-sm flex-col gap-4" autoComplete="off">
        <div>
          <h1 className="text-xl font-semibold">Choose a new password</h1>
          <p className="mt-1 text-sm text-fg-2">At least {MIN_PASSWORD} characters. This link works once.</p>
        </div>
        <Field label="New password" error={error}>
          {(ids) => <Input {...ids} type="password" name="new-password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={form.password} onChange={set("password")} />}
        </Field>
        <Field label="Type it again">
          {(ids) => <Input {...ids} type="password" name="new-password-again" autoComplete="new-password" required minLength={MIN_PASSWORD} value={form.again} onChange={set("again")} />}
        </Field>
        <Button type="submit" variant="primary" size="lg" disabled={busy}>
          {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : null}
          Change password
        </Button>
      </form>
    </main>
  );
}
