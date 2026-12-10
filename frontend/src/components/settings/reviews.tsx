"use client";

// The two things Argus does on its own to help the owner look back: a reminder to review the day when
// it ends, and a summary by email on Monday. Both can be turned off; the email needs a mail server.

import Link from "next/link";
import { useSession } from "@/components/shell/context";
import { Switch } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";
import { useMailStatus } from "@/lib/queries";
import { useSave } from "./controls";

export function Reviews() {
  const { owner, demo } = useSession();
  const { save } = useSave();
  const mail = useMailStatus().data;
  const prefs = owner.prefs;
  const end = prefs.working_hours.end;
  let emailHint = `Every Monday at ${prefs.brief_time}, to ${owner.email}: last week's figures and up to three things to try. Figures only, never what your messages say.`;
  if (mail && !mail.configured) emailHint = "Needs a mail server, which Argus does not have. Set SMTP_URL on the server, then restart Argus.";
  else if (demo) emailHint = "The demo never sends it on its own. On Insights you can preview it, and send it to yourself when a mail server is set.";
  return (
    <Panel id="reviews" title="Reviews and summaries" bodyClassName="flex flex-col gap-4 p-4">
      <Switch
        label="Evening review reminder"
        hint={`At ${end} on working days, a quiet notice to review the day: what got done, and why the rest slipped. Never spoken, and only when something was planned.`}
        checked={prefs.evening_review !== false}
        onChange={(on) => save({ prefs: { evening_review: on } })}
      />
      <Switch
        label="Weekly summary email"
        hint={emailHint}
        checked={prefs.weekly_email !== false && mail?.configured !== false}
        disabled={mail ? !mail.configured : false}
        onChange={(on) => save({ prefs: { weekly_email: on } })}
      />
      <p className="text-[0.8125rem] text-fg-3">
        The suggestions in both are on the{" "}
        <Link href="/insights#improvements" className="text-accent underline-offset-2 hover:underline">
          Insights page
        </Link>
        , with the numbers behind them.
      </p>
    </Panel>
  );
}
