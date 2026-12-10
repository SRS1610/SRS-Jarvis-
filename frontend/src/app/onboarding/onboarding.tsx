"use client";

// First-run setup, in five steps. Every step can be skipped and changed later, and nothing here
// sends anything. It ends with Jarvis introducing itself and giving the first brief.

import { ArrowLeft, ArrowRight, Check, CircleAlert, LoaderCircle, LogOut, Mail, MessageCircle, ShieldCheck, Sparkles } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Avatar } from "@/components/avatar/avatar";
import { acts, ConnectGoogle, ConnectWhatsApp, MISSING, OAUTH_ERRORS } from "@/components/jarvis/connect";
import { TurnView } from "@/components/jarvis/conversation";
import { Captions, SpeechControls, StatusPill } from "@/components/jarvis/stage";
import { SaveProvider, SaveStatus, useSave } from "@/components/settings/controls";
import { ProfileFields, ScheduleFields } from "@/components/settings/general";
import { AvatarChoice, SpeedAndSample, SpokenReplies, ThemeChoice, VoiceField } from "@/components/settings/voice-look";
import { Splash } from "@/components/shell/app-shell";
import { useBoot } from "@/components/shell/boot";
import { SessionContext, useIsDesktop, useSession, type Session } from "@/components/shell/context";
import { Mark } from "@/components/shell/rail";
import { Shortcuts } from "@/components/shell/shortcuts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorNote, Skeleton } from "@/components/ui/panel";
import { useJarvis } from "@/lib/jarvis";
import { useConnections, useMe } from "@/lib/queries";
import { signOut } from "@/lib/session";
import type { Connection, Provider } from "@/lib/types";
import { cn } from "@/lib/utils";

const STEPS = [
  { name: "Google", title: "Connect Google", line: "First, your email and calendar. I only read them: I cannot send or change anything." },
  { name: "WhatsApp", title: "Connect WhatsApp Business", line: "Next, your business WhatsApp, if you have one. I draft the replies. You send them." },
  { name: "Your day", title: "Your working day", line: "Tell me when you work and when to stay quiet. I plan inside those hours." },
  { name: "Voice and look", title: "Voice and look", line: "Choose how I sound and how I look. Everything I say is also written out." },
  { name: "First brief", title: "Your first brief", line: "That is all I need. Shall I introduce myself and walk you through today?" },
] as const;

const LAST = STEPS.length - 1;
const INTRODUCTION = "Introduce yourself, then give me my first brief.";

// ---- the stage ------------------------------------------------------------------------------------

function SetupStage({ line }: { line: string }) {
  const { owner } = useSession();
  const desktop = useIsDesktop();
  return (
    <section aria-label="Jarvis" data-theme="dark" className="relative h-[26dvh] min-h-44 shrink-0 overflow-hidden text-fg lg:h-auto lg:min-h-0">
      <Avatar frame={desktop ? "stage" : "bust"} style={owner.prefs.avatar_style} className="absolute inset-0" />
      <StatusPill className="absolute left-3 top-3 lg:left-6 lg:top-6" />
      <div className="absolute inset-x-3 bottom-3 flex flex-col items-center gap-2 lg:inset-x-8 lg:bottom-8 lg:gap-3">
        <SpeechControls compact={!desktop} />
        <Captions
          size={desktop ? "lg" : "sm"}
          className="max-w-xl"
          hint={<p className="rounded-lg border border-line bg-bg/85 px-3 py-1.5 text-[0.8125rem] leading-snug text-fg backdrop-blur-sm lg:px-4 lg:py-2.5 lg:text-lg">{line}</p>}
        />
      </div>
    </section>
  );
}

// ---- progress -------------------------------------------------------------------------------------

function Steps({ step, go }: { step: number; go: (n: number) => void }) {
  return (
    <nav aria-label="Setup steps">
      <ol className="grid grid-cols-5 gap-1.5">
        {STEPS.map((s, i) => {
          const done = i < step;
          const current = i === step;
          const label = (
            <>
              <span aria-hidden className={cn("block h-1 rounded-full", done || current ? "bg-accent" : "bg-line")} />
              <span className={cn("mt-1.5 flex items-center gap-1 text-[0.75rem]", current ? "font-medium text-fg" : done ? "text-fg-2" : "text-fg-3")}>
                {done ? <Check size={12} className="shrink-0 text-ok" aria-hidden /> : <span className="font-mono tabular">{i + 1}</span>}
                <span className="hidden truncate @md:inline">{s.name}</span>
                <span className="sr-only">
                  {/* The name is hidden on narrow screens; say it, and where this step stands. */}
                  <span className="@md:hidden">{s.name}</span>
                  {done ? ", done" : current ? ", current step" : ", not started"}
                </span>
              </span>
            </>
          );
          return (
            <li key={s.name} className="min-w-0">
              {done ? (
                <button type="button" onClick={() => go(i)} className="block w-full rounded text-left hover:[&>span:last-child]:text-fg">
                  {label}
                </button>
              ) : (
                <div aria-current={current ? "step" : undefined}>{label}</div>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

// ---- pieces the steps share -----------------------------------------------------------------------

function Allows({ can, cannot }: { can: string[]; cannot: string }) {
  return (
    <div className="rounded-lg border border-line px-4 py-3.5">
      <h2 className="text-sm font-medium text-fg">What this allows</h2>
      <ul className="mt-2 flex flex-col gap-1.5 text-sm text-fg-2">
        {can.map((c) => (
          <li key={c} className="flex gap-2">
            <Check size={15} className="mt-0.5 shrink-0 text-ok" aria-hidden />
            {c}
          </li>
        ))}
      </ul>
      <p className="mt-3 border-t border-line pt-3 text-[0.8125rem] text-fg-2">{cannot}</p>
    </div>
  );
}

function ConnectedNote({ provider, connection, icon }: { provider: Provider; connection: Connection; icon: ReactNode }) {
  const reads = connection.scopes.filter((s) => !acts(s.scope));
  const writes = connection.scopes.filter((s) => acts(s.scope));
  return (
    <div role="status" className="hud px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-bg-2 text-accent">{icon}</span>
        <div className="min-w-0 flex-1">
          <p className="font-medium text-fg">{provider.name} is connected</p>
          <p className="break-words text-[0.8125rem] text-fg-2">{connection.account_label || "Connected account"}</p>
        </div>
        {connection.demo ? <Badge>Demo</Badge> : null}
        <Badge tone="ok">Connected</Badge>
      </div>
      <ul className="mt-3 flex flex-col gap-1 border-t border-line pt-3 text-[0.8125rem] text-fg-2">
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
  );
}

function NotSetUp({ provider }: { provider: Provider }) {
  return (
    <p className="flex items-start gap-2 rounded-md border border-warn/50 bg-warn/5 px-3 py-2 text-[0.8125rem] text-fg">
      <CircleAlert size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden />
      <span>{MISSING[provider.provider]} The README explains where to get them. You can skip this step and connect later.</span>
    </p>
  );
}

const REVOKE_NOTE = (
  <p className="flex items-start gap-2 text-[0.8125rem] text-fg-3">
    <ShieldCheck size={15} className="mt-0.5 shrink-0" aria-hidden />
    You can revoke a connection at any time on the Connections page. Its tokens are destroyed at once and everything synced from it is deleted within 24 hours.
  </p>
);

// ---- the five steps -------------------------------------------------------------------------------

function GoogleStep({ provider, demo, failure }: { provider: Provider; demo: boolean; failure: string | null }) {
  const connection = provider.connection;
  return (
    <>
      <p className="text-fg-2">Jarvis reads your Gmail and Google Calendar so it can tell you what needs a reply and plan around your meetings.</p>
      {failure && !connection ? (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-danger/60 bg-danger/5 px-4 py-3 text-sm text-fg">
          <CircleAlert size={16} className="mt-0.5 shrink-0 text-danger" aria-hidden />
          {failure}
        </p>
      ) : null}
      {connection ? (
        <>
          <ConnectedNote provider={provider} connection={connection} icon={<Mail size={18} aria-hidden />} />
          <p className="text-[0.8125rem] text-fg-2">
            Sending email and changing events are separate permissions. Jarvis asks for one the first time you confirm an action that needs it, or you can add them on the Connections page.
          </p>
        </>
      ) : (
        <>
          <Allows
            can={["Read your email, to find what needs a reply and what has a deadline", "Read your calendar, to plan around your meetings and spot clashes"]}
            cannot="Not included: sending email or changing events. Those are separate permissions you can add later, and every use of them still waits for your Confirm."
          />
          {!provider.configured ? <NotSetUp provider={provider} /> : null}
          <ConnectGoogle
            ready={provider.configured}
            returnTo="/onboarding"
            quiet
            note={demo ? "Demo mode connects a simulated Google account with sample email and meetings. No real account is touched." : null}
          />
        </>
      )}
      {REVOKE_NOTE}
    </>
  );
}

function WhatsAppStep({ provider, demo, webhook }: { provider: Provider; demo: boolean; webhook: string }) {
  const connection = provider.connection;
  return (
    <>
      <p className="text-fg-2">
        If customers or colleagues write to a business number, Jarvis can bring those conversations into the same inbox. It works through the official WhatsApp Business Cloud API only: personal WhatsApp
        accounts are not supported.
      </p>
      {connection ? (
        <ConnectedNote provider={provider} connection={connection} icon={<MessageCircle size={18} aria-hidden />} />
      ) : (
        <>
          <Allows
            can={["Receive the messages sent to your business number", "Send a reply, only after you press Confirm on it"]}
            cannot="WhatsApp only allows free-form replies within 24 hours of the other person's last message. After that, only your approved templates can be sent."
          />
          {!provider.configured ? <NotSetUp provider={provider} /> : null}
          <ConnectWhatsApp ready={provider.configured} demo={demo} webhook={webhook} quiet />
        </>
      )}
      <p className="text-[0.8125rem] text-fg-3">Text messages through Twilio can be added later on the Connections page.</p>
      {REVOKE_NOTE}
    </>
  );
}

function DayStep() {
  return (
    <>
      <p className="text-fg-2">Jarvis plans your tasks inside your working hours, protects time for deep work, and stays quiet when you ask it to.</p>
      <ProfileFields />
      <div className="border-t border-line pt-5">
        <ScheduleFields />
      </div>
    </>
  );
}

function VoiceStep() {
  return (
    <>
      <p className="text-fg-2">Jarvis answers aloud and shows the same words as captions. You can switch the voice off and read instead, here or at any time from the dock.</p>
      <SpokenReplies />
      <VoiceField />
      <SpeedAndSample />
      <div className="flex flex-col gap-5 border-t border-line pt-5">
        <AvatarChoice />
        <ThemeChoice />
      </div>
      <p className="text-[0.8125rem] text-fg-3">Hands-free conversation, the speech engine and motion settings are in Settings.</p>
    </>
  );
}

function BriefStep({ connected, asked, starting, begin }: { connected: string[]; asked: boolean; starting: boolean; begin: () => void }) {
  const turn = useJarvis((s) => s.turns.findLast((t) => t.role === "assistant"));
  const muted = useJarvis((s) => s.muted);
  return (
    <>
      {asked || starting ? null : (
        <>
          <p className="text-fg-2">
            {connected.length
              ? `Jarvis can now read ${connected.join(" and ")}. It will introduce itself, then go through today: your top three priorities, your schedule, and what needs a reply.`
              : "Nothing is connected yet, so Jarvis has little to work with. It will still introduce itself and plan the day from what it has. You can connect accounts later on the Connections page."}
          </p>
          <div className="rounded-lg border border-line px-4 py-3.5">
            <h2 className="text-sm font-medium text-fg">How Jarvis works with you</h2>
            <ul className="mt-2 flex flex-col gap-1.5 text-sm text-fg-2">
              {[
                "It drafts. Nothing is sent and no event is changed until you press Confirm on that action.",
                "It shows its work: every look-up appears in the conversation, and everything is kept in an audit log.",
                "It learns when you work best, and only uses what you have accepted on the Insights page.",
              ].map((line) => (
                <li key={line} className="flex gap-2">
                  <Check size={15} className="mt-0.5 shrink-0 text-ok" aria-hidden />
                  {line}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <Button variant="primary" size="lg" onClick={begin}>
              <Sparkles size={18} aria-hidden />
              Meet Jarvis and hear the brief
            </Button>
            <p className="mt-2 text-[0.8125rem] text-fg-3">{muted ? "Spoken replies are off, so the brief arrives as text." : "Jarvis will speak. The same words appear as captions and below."}</p>
          </div>
        </>
      )}
      {starting && !turn ? (
        <p role="status" className="flex items-center gap-2 text-sm text-fg-2">
          <LoaderCircle size={16} className="animate-spin" aria-hidden />
          Jarvis is starting up…
        </p>
      ) : null}
      {asked && turn ? (
        // With the voice on, the reply is being spoken; announce the text only in text-only mode.
        <div role="log" aria-live={muted ? "polite" : "off"} aria-label="Jarvis's introduction and first brief" className="hud px-4 py-4">
          <TurnView turn={turn} />
        </div>
      ) : null}
    </>
  );
}

// ---- the flow -------------------------------------------------------------------------------------

function Flow({ onFinish }: { onFinish: () => void }) {
  const { owner, demo } = useSession();
  const { save } = useSave();
  const router = useRouter();
  const params = useSearchParams();
  const connections = useConnections();
  const hasReply = useJarvis((s) => s.turns.some((t) => t.role === "assistant"));
  const [starting, setStarting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const first = useRef(true);

  const step = Math.min(LAST, Math.max(0, owner.prefs.onboarding_step ?? 0));
  const go = (n: number) => save({ prefs: { onboarding_step: n } });

  // Coming back from Google's consent page is a fresh page load with the outcome in the address:
  // keep a failure to show, then tidy the address. Success needs no message: the step shows the
  // new connection.
  const returned = params.has("connected") || params.has("error");
  const errorParam = params.get("error");
  const [failure] = useState(() => (errorParam ? (OAUTH_ERRORS[errorParam] ?? "The connection did not complete. Please try again.") : null));
  useEffect(() => {
    if (returned) router.replace("/onboarding", { scroll: false });
  }, [returned, router]);

  // A new step starts at its top, with the keyboard and screen reader on its heading.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    scroller.current?.scrollTo(0, 0);
    heading.current?.focus();
  }, [step]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const providers = connections.data?.providers ?? [];
  const google = providers.find((p) => p.provider === "google");
  const whatsapp = providers.find((p) => p.provider === "whatsapp");
  const connected = providers.filter((p) => p.connection).map((p) => p.name);
  const asked = hasReply || owner.prefs.onboarded;

  /** Setup is complete from here: Jarvis materialises, greets, then introduces itself and briefs. */
  const begin = () => {
    onFinish();
    save({ prefs: { onboarded: true, onboarding_step: STEPS.length } });
    setStarting(true);
    useJarvis.getState().greet();
    timer.current = setTimeout(() => {
      setStarting(false);
      void useJarvis.getState().send(INTRODUCTION);
    }, 2400);
  };

  const open = () => {
    onFinish();
    if (!owner.prefs.onboarded) save({ prefs: { onboarded: true, onboarding_step: STEPS.length } });
    router.replace("/");
  };

  const current = STEPS[step];
  const stepConnected = step === 0 ? Boolean(google?.connection) : step === 1 ? Boolean(whatsapp?.connection) : true;
  const loadingStep = step <= 1 && connections.isPending;

  return (
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[5fr_6fr] lg:grid-rows-1">
      <SetupStage line={current.line} />
      <div className="flex min-h-0 flex-col border-line bg-bg-2 lg:border-l">
        <header className="@container shrink-0 border-b border-line px-4 pb-3 pt-3 sm:px-8 lg:px-10 lg:pt-5">
          <div className="mx-auto flex max-w-2xl items-center gap-3">
            <Mark size={28} />
            <p className="min-w-0 flex-1 text-sm font-semibold text-fg">
              Set up Jarvis
              {demo ? (
                <Badge tone="warn" className="ml-2 align-middle">
                  Demo
                </Badge>
              ) : null}
            </p>
            <div className="hidden sm:block">
              <SaveStatus />
            </div>
            <Button size="sm" variant="ghost" onClick={() => void signOut()}>
              <LogOut size={14} aria-hidden />
              Sign out
            </Button>
          </div>
          <div className="mx-auto mt-3 max-w-2xl">
            <Steps step={step} go={go} />
          </div>
        </header>

        <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto">
          <main id="main" tabIndex={-1} className="@container mx-auto flex max-w-2xl flex-col gap-5 px-4 py-6 sm:px-8 lg:px-10 lg:py-8">
            <div>
              <p className="label">
                Step {step + 1} of {STEPS.length}
              </p>
              <h1 ref={heading} tabIndex={-1} className="mt-1 text-2xl font-semibold text-fg outline-none">
                {current.title}
              </h1>
            </div>
            {loadingStep ? (
              <Skeleton className="h-56" />
            ) : step <= 1 && connections.isError ? (
              <ErrorNote error={connections.error} retry={() => void connections.refetch()} />
            ) : step === 0 && google ? (
              <GoogleStep provider={google} demo={demo} failure={failure} />
            ) : step === 1 && whatsapp ? (
              <WhatsAppStep provider={whatsapp} demo={demo} webhook={connections.data?.webhooks.whatsapp ?? ""} />
            ) : step === 2 ? (
              <DayStep />
            ) : step === 3 ? (
              <VoiceStep />
            ) : step === LAST ? (
              <BriefStep connected={connected} asked={asked} starting={starting} begin={begin} />
            ) : null}
          </main>
        </div>

        <footer className="shrink-0 border-t border-line px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-8 lg:px-10">
          <div className="mx-auto flex max-w-2xl items-center gap-2">
            {step > 0 && !asked && !starting ? (
              <Button variant="ghost" onClick={() => go(step - 1)}>
                <ArrowLeft size={16} aria-hidden />
                Back
              </Button>
            ) : null}
            <div className="ml-auto flex items-center gap-2">
              {step === LAST ? (
                asked || starting ? (
                  <Button variant="primary" onClick={open}>
                    Open Jarvis
                    <ArrowRight size={16} aria-hidden />
                  </Button>
                ) : (
                  <Button variant="ghost" onClick={open}>
                    Skip the introduction
                  </Button>
                )
              ) : (
                <Button variant={stepConnected ? "primary" : "secondary"} disabled={loadingStep} onClick={() => go(step + 1)}>
                  {stepConnected ? "Continue" : "Skip for now"}
                  <ArrowRight size={16} aria-hidden />
                </Button>
              )}
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}

export function Onboarding() {
  const me = useMe();
  useBoot(me.data);
  const router = useRouter();
  const owner = me.data?.owner;
  const signedOut = me.data ? !me.data.authenticated : false;
  const done = Boolean(owner?.prefs.onboarded);
  // Finishing setup on this page must not bounce the owner away while Jarvis is still talking.
  const [finishedHere, setFinishedHere] = useState(false);

  useEffect(() => {
    if (signedOut) router.replace("/login");
    else if (done && !finishedHere) router.replace("/");
  }, [signedOut, done, finishedHere, router]);

  const session = useMemo<Session | null>(() => (owner && me.data ? { owner, demo: me.data.demo_mode, llm: me.data.llm } : null), [owner, me.data]);
  if (!session || (done && !finishedHere)) return <Splash error={me.error} retry={() => void me.refetch()} />;

  return (
    <SessionContext.Provider value={session}>
      <SaveProvider>
        <Flow onFinish={() => setFinishedHere(true)} />
      </SaveProvider>
      <Shortcuts stopOnly />
    </SessionContext.Provider>
  );
}
