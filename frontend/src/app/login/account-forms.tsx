"use client";

import { useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, MailCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { api, ApiError } from "@/lib/api";

const UNREACHABLE = "The server could not be reached. Try again in a moment.";
const MIN_PASSWORD = 12;

function reason(e: unknown): string {
  return e instanceof ApiError ? e.message : UNREACHABLE;
}

/** Email and password. Confirmed accounts only; the server says the same thing for a wrong password and an unknown address. */
export function PasswordSignIn({ onSignUp, onForgot }: { onSignUp: () => void; onForgot: () => void }) {
  const router = useRouter();
  const client = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/login", { body: { email: email.trim(), password } });
      client.clear();
      router.replace("/");
    } catch (err) {
      setError(reason(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" autoComplete="on">
      <div>
        <h2 className="text-lg font-semibold">Sign in</h2>
        <p className="mt-1 text-sm text-fg-2">Use the email address and password you chose when you created your account.</p>
      </div>
      <Field label="Email address" error={error}>
        {(ids) => <Input {...ids} type="email" name="email" autoComplete="username" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}
      </Field>
      <Field label="Password">
        {(ids) => <Input {...ids} type="password" name="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
      </Field>
      <Button type="submit" variant="primary" size="lg" disabled={busy}>
        {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : null}
        Sign in
      </Button>
      <div className="flex flex-wrap justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onSignUp}>
          Create an account
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onForgot}>
          Forgot your password?
        </Button>
      </div>
    </form>
  );
}

/** Make an account. The reply never says whether the address was taken; a confirmation link goes to the address. */
export function SignUpForm({ onBack }: { onBack: () => void }) {
  const [form, setForm] = useState({ name: "", email: "", password: "", again: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [name]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (form.password.length < MIN_PASSWORD) return setError(`Use at least ${MIN_PASSWORD} characters for your password.`);
    if (form.password !== form.again) return setError("The two passwords do not match.");
    setBusy(true);
    try {
      await api("/auth/signup", {
        body: {
          email: form.email.trim(),
          name: form.name.trim(),
          password: form.password,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        },
      });
      setSent(true);
    } catch (err) {
      setError(reason(err));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <div className="hud px-5 py-5" role="status">
        <MailCheck size={22} className="text-ok" aria-hidden />
        <h2 className="mt-3 text-lg font-semibold">Check your inbox</h2>
        <p className="mt-1 text-sm text-fg-2">
          A link is on its way to this address: to confirm it or, if it already has an account, to choose a password and sign in. The link works once and expires in an hour.
        </p>
        <Button variant="ghost" size="sm" className="mt-3" onClick={onBack}>
          Back to sign in
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" autoComplete="off">
      <div>
        <h2 className="text-lg font-semibold">Create an account</h2>
        <p className="mt-1 text-sm text-fg-2">
          Choose an email address and a password of at least {MIN_PASSWORD} characters. We will email a link to confirm the address.
        </p>
      </div>
      <Field label="Your name" hint="Optional.">
        {(ids) => <Input {...ids} name="name" autoComplete="name" maxLength={200} value={form.name} onChange={set("name")} />}
      </Field>
      <Field label="Email address" error={error}>
        {(ids) => <Input {...ids} type="email" name="email" autoComplete="email" inputMode="email" required value={form.email} onChange={set("email")} />}
      </Field>
      <Field label="Password" hint={`At least ${MIN_PASSWORD} characters.`}>
        {(ids) => <Input {...ids} type="password" name="new-password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={form.password} onChange={set("password")} />}
      </Field>
      <Field label="Type it again">
        {(ids) => <Input {...ids} type="password" name="new-password-again" autoComplete="new-password" required minLength={MIN_PASSWORD} value={form.again} onChange={set("again")} />}
      </Field>
      <Button type="submit" variant="primary" size="lg" disabled={busy}>
        {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : null}
        Create account
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={onBack}>
        Back to sign in
      </Button>
    </form>
  );
}

/** Ask for a link to choose a new password. The reply is the same whether or not the address has an account. */
export function ForgotForm({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/password/forgot", { body: { email: email.trim() } });
      setSent(true);
    } catch (err) {
      setError(reason(err));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <div className="hud px-5 py-5" role="status">
        <MailCheck size={22} className="text-ok" aria-hidden />
        <h2 className="mt-3 text-lg font-semibold">Check your inbox</h2>
        <p className="mt-1 text-sm text-fg-2">If an account exists for this address, a link to choose a new password is on its way.</p>
        <Button variant="ghost" size="sm" className="mt-3" onClick={onBack}>
          Back to sign in
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold">Reset your password</h2>
        <p className="mt-1 text-sm text-fg-2">Enter the email address of your account and we will send a link to choose a new password.</p>
      </div>
      <Field label="Email address" error={error}>
        {(ids) => <Input {...ids} type="email" name="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}
      </Field>
      <Button type="submit" variant="primary" size="lg" disabled={busy}>
        {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : null}
        Send the link
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={onBack}>
        Back to sign in
      </Button>
    </form>
  );
}
