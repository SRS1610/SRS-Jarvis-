"use client";

// The mail server Jarvis uses to reach the owner: sign-in links, and a welcome when the account is new.
// It is set on the server (SMTP_URL), never here; this panel says whether it works and can test it.

import { Mail, Send } from "lucide-react";
import { useState } from "react";
import { useSession } from "@/components/shell/context";
import { Button } from "@/components/ui/button";
import { ErrorNote, Panel, Skeleton } from "@/components/ui/panel";
import { api, ApiError } from "@/lib/api";
import { useJarvis } from "@/lib/jarvis";
import { useMailStatus } from "@/lib/queries";

export function Email() {
  const status = useMailStatus();
  const { owner } = useSession();
  const toast = useJarvis((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const test = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api<{ sent: boolean; to: string }>("/settings/test-email", { method: "POST" });
      toast(`Test email sent to ${r.to}. If it is not in your inbox, look in spam.`);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : "The test email could not be sent.");
    } finally {
      setBusy(false);
    }
  };

  const mail = status.data;
  return (
    <Panel id="email" title="Email">
      {status.isError ? (
        <ErrorNote error={status.error} retry={() => void status.refetch()} />
      ) : !mail ? (
        <Skeleton className="h-14" />
      ) : mail.configured ? (
        <div className="flex flex-col gap-3">
          <p className="flex items-start gap-2 text-sm text-fg-2">
            <Mail size={16} className="mt-0.5 shrink-0 text-fg-3" aria-hidden />
            <span>
              Jarvis emails you at <span className="text-fg">{owner.email}</span> through <span className="text-fg tabular">{mail.server}</span>, from{" "}
              <span className="text-fg">{mail.from}</span>: your sign-in links, and a welcome when your account is new. It never emails anyone else.
            </span>
          </p>
          <div>
            <Button size="sm" onClick={() => void test()} disabled={busy}>
              <Send size={14} aria-hidden />
              {busy ? "Sending…" : "Send a test email"}
            </Button>
          </div>
          {problem ? (
            <p role="alert" className="text-[0.8125rem] text-danger">
              {problem}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-fg-2">
          No mail server is set, so Jarvis cannot email you, and your sign-in links can only be read in the API&apos;s log on a development setup.
          To set one, add{" "}
          <code className="font-mono text-[0.8125rem]">SMTP_URL</code> and <code className="font-mono text-[0.8125rem]">MAIL_FROM</code> to the server&apos;s
          settings (the README explains them) and restart Jarvis.
        </p>
      )}
    </Panel>
  );
}
