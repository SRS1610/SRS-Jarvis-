"use client";

// Where Jarvis appears: the avatar, a status line that says what it is doing, live captions,
// and the controls to pause or stop it.

import { Pause, Play, Square } from "lucide-react";
import Link from "next/link";
import { AvatarSlot } from "@/components/avatar/avatar-host";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/panel";
import { useNow, useSession } from "@/components/shell/context";
import type { FrameMode } from "@/lib/avatar/portrait-shader";
import { duration, longDay, time } from "@/lib/format";
import { STATUS_LABEL, useJarvis } from "@/lib/jarvis";
import { useActions, usePlan } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { WeatherChip } from "./weather";

const DOT = {
  idle: "bg-accent/70",
  greeting: "bg-accent [animation:blink-dot_1.2s_ease-in-out_infinite]",
  listening: "bg-ok [animation:blink-dot_1.2s_ease-in-out_infinite]",
  thinking: "bg-warn [animation:blink-dot_0.8s_ease-in-out_infinite]",
  speaking: "bg-accent [animation:blink-dot_1.6s_ease-in-out_infinite]",
  error: "bg-danger",
} as const;

/** "Listening", "Thinking", "Speaking": the avatar's state in words, announced to screen readers. */
export function StatusPill({ className }: { className?: string }) {
  const avatar = useJarvis((s) => s.avatar);
  const muted = useJarvis((s) => s.muted);
  const handsFree = useJarvis((s) => s.handsFree);
  return (
    <div className={cn("inline-flex h-8 items-center gap-2 rounded-full border border-line bg-bg/80 pl-3 pr-3.5 backdrop-blur-sm", className)}>
      <span aria-hidden className={cn("h-2 w-2 rounded-full", DOT[avatar])} />
      <span role="status" aria-live="polite" className="font-mono text-[0.6875rem] uppercase tracking-[0.14em] text-fg">
        {STATUS_LABEL[avatar]}
      </span>
      {muted || handsFree ? <span className="border-l border-line pl-2 font-mono text-[0.6875rem] uppercase tracking-wider text-fg-3">{muted ? "Voice off" : "Hands-free"}</span> : null}
    </div>
  );
}

/** What is being said right now: Jarvis's sentence, or the owner's words as they are heard. */
export function Captions({ className, size = "lg", hint }: { className?: string; size?: "sm" | "lg"; hint?: React.ReactNode }) {
  const caption = useJarvis((s) => s.caption);
  const interim = useJarvis((s) => s.interim);
  const listening = useJarvis((s) => s.listening);
  const note = useJarvis((s) => s.voiceNote);
  const box = cn("rounded-lg border border-line bg-bg/85 backdrop-blur-sm", size === "lg" ? "px-4 py-2.5 text-base leading-snug sm:text-lg" : "px-3 py-1.5 text-[0.8125rem] leading-snug");
  return (
    // Not a live region: the same words are spoken aloud, and the conversation log announces
    // them when the voice is off.
    <div className={cn("flex flex-col items-center gap-1.5 text-center", className)} data-testid="captions">
      {listening ? (
        <p className={cn(box, "text-fg")}>
          <span className="mr-2 font-mono text-[0.6875rem] uppercase tracking-wider text-ok">You</span>
          {interim || <span className="text-fg-2">I am listening…</span>}
        </p>
      ) : caption ? (
        <p className={cn(box, "text-fg", size === "sm" && "line-clamp-3")}>{caption}</p>
      ) : (
        hint
      )}
      {note ? <p className="rounded bg-bg/80 px-2 py-0.5 text-[0.75rem] text-fg-2">{note}</p> : null}
    </div>
  );
}

/** Stop is always there while Jarvis is working or talking; long answers offer a pause. */
export function SpeechControls({ compact, className }: { compact?: boolean; className?: string }) {
  const speaking = useJarvis((s) => s.speaking);
  const busy = useJarvis((s) => s.busy);
  const paused = useJarvis((s) => s.paused);
  const offer = useJarvis((s) => s.offerPause);
  const { stop, pause, resume } = useJarvis.getState();
  if (!speaking && !busy) return null;
  return (
    <div className={cn("flex items-center gap-2", className)}>
      {speaking && offer && !paused && !compact ? <span className="rounded bg-bg/80 px-2 py-1 text-[0.8125rem] text-fg-2">This is a long answer.</span> : null}
      {speaking ? (
        <Button size="sm" variant={offer && !paused ? "outline" : "secondary"} onClick={paused ? resume : pause} className="bg-bg/85">
          {paused ? <Play size={14} aria-hidden /> : <Pause size={14} aria-hidden />}
          {paused ? "Resume" : "Pause"}
        </Button>
      ) : null}
      <Button size="sm" variant="danger" onClick={stop} className="bg-bg/85">
        <Square size={12} fill="currentColor" aria-hidden />
        Stop
        {compact ? null : <Kbd>Esc</Kbd>}
      </Button>
    </div>
  );
}

function Readout({ label, value, href, onClick }: { label: string; value: string | number; href?: string; onClick?: () => void }) {
  const inner = (
    <>
      <span className="block font-mono text-2xl leading-none text-fg tabular">{value}</span>
      <span className="label mt-1.5 block !text-fg-2">{label}</span>
    </>
  );
  const cls = "block w-36 rounded-lg border border-line bg-bg/70 px-3.5 py-3 text-left backdrop-blur-sm transition-colors hover:border-line-strong";
  return href ? (
    <Link href={href} className={cls}>
      {inner}
    </Link>
  ) : (
    <button type="button" onClick={onClick} className={cls}>
      {inner}
    </button>
  );
}

/** The day in four numbers, down the side of the stage. */
function Readouts({ now }: { now: number }) {
  const plan = usePlan().data?.plan;
  const pending = useActions("pending").data?.actions.length ?? 0;
  const setTab = useJarvis((s) => s.setDrawerTab);
  if (!plan) return null;
  const ahead = plan.schedule.filter((b) => new Date(b.end).getTime() > now);
  const focus = ahead.filter((b) => b.kind === "deep").reduce((sum, b) => sum + (new Date(b.end).getTime() - Math.max(now, new Date(b.start).getTime())) / 60000, 0);
  return (
    <nav aria-label="Today at a glance" className="absolute left-4 top-16 hidden flex-col gap-2 xl:flex">
      <Readout label="Need a reply" value={plan.reply_waiting ?? plan.reply_queue.length} href="/inbox" />
      <Readout label="Meetings left" value={ahead.filter((b) => b.kind === "meeting").length} href="/calendar" />
      <Readout label="Focus time left" value={duration(focus)} href="/plan" />
      <Readout label="Waiting for OK" value={pending} onClick={() => setTab("now")} />
    </nav>
  );
}

const HINT = (
  <p className="rounded-full bg-bg/70 px-3 py-1 text-[0.8125rem] text-fg-2 backdrop-blur-sm">
    <span className="hidden lg:inline">
      Hold <Kbd>Space</Kbd> to talk · <Kbd>/</Kbd> for commands
    </span>
    <span className="lg:hidden">Tap the microphone to talk, or type below</span>
  </p>
);

/**
 * The main stage on Today. `bleed` is the phone layout: the stage runs edge to edge under the
 * top bar, so it has no frame of its own (the corner marks would stick out past the screen).
 */
export function Stage({ frame = "stage", bleed, className }: { frame?: FrameMode; bleed?: boolean; className?: string }) {
  const { owner, demo } = useSession();
  const now = useNow();
  const iso = new Date(now).toISOString();
  return (
    <section aria-label="Jarvis" data-theme="dark" className={cn("relative min-h-0 text-fg", bleed ? "border-b border-line" : "hud", className)}>
      <div className={cn("absolute inset-0 overflow-hidden", !bleed && "rounded-[9px]")}>
        <AvatarSlot frame={frame} className="absolute inset-0" />
      </div>
      <div className="absolute inset-x-4 top-4 flex items-start justify-between gap-3">
        <StatusPill />
        {/* A column from the top: the weather arriving below the date moves nothing. */}
        <div className="flex flex-col items-end gap-2">
          <div className="flex items-center gap-2 rounded-full border border-line bg-bg/80 px-3.5 py-1 backdrop-blur-sm">
            {demo ? <Badge tone="warn">Demo data</Badge> : null}
            <time dateTime={iso} className="font-mono text-[0.75rem] text-fg-2 tabular">
              <span className="hidden sm:inline">{longDay(iso, owner.timezone)} · </span>
              <span className="text-fg">{time(iso, owner.timezone)}</span>
            </time>
          </div>
          <WeatherChip />
        </div>
      </div>
      <Readouts now={now} />
      <div className="absolute inset-x-4 bottom-4 flex flex-col items-center gap-3">
        <SpeechControls />
        <Captions className="max-w-2xl" hint={HINT} />
      </div>
    </section>
  );
}

/**
 * The small stage shown beside every other page, so Jarvis is always in view.
 * `aside` sits in the top corner after Pause and Stop (the phone sheet puts its close button there).
 */
export function MiniStage({ className, priority, aside }: { className?: string; priority?: number; aside?: React.ReactNode }) {
  return (
    <section aria-label="Jarvis" data-theme="dark" className={cn("relative shrink-0 overflow-hidden text-fg", className)}>
      <AvatarSlot frame="bust" priority={priority} className="absolute inset-0" />
      <StatusPill className="absolute left-3 top-3" />
      <div className="absolute right-3 top-3 flex items-center gap-2">
        <SpeechControls compact />
        {aside}
      </div>
      <Captions size="sm" className="absolute inset-x-3 bottom-3" />
    </section>
  );
}
