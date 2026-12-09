"use client";

// The dock: talk or type to Jarvis from anywhere in the app.

import { ArrowUp, Ear, Mic, Square, Volume2, VolumeX } from "lucide-react";
import { useId, useRef, useState, type PointerEvent } from "react";
import { Kbd } from "@/components/ui/panel";
import { useJarvis } from "@/lib/jarvis";
import { useSaveSettings } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useIsDesktop } from "./context";

export const CHIPS = ["Brief me", "What needs a reply?", "Plan my afternoon"];

/** Hold to talk, or tap to start and tap again to stop. */
function MicButton() {
  const listening = useJarvis((s) => s.listening);
  const can = useJarvis((s) => s.canListen);
  const { startListening, stopListening } = useJarvis.getState();
  const pressedAt = useRef(0);
  const wasListening = useRef(false);

  const down = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    wasListening.current = listening;
    pressedAt.current = performance.now();
    if (!listening) void startListening();
  };
  const up = () => {
    if (!pressedAt.current) return;
    const held = performance.now() - pressedAt.current;
    pressedAt.current = 0;
    // A long press is push-to-talk; a tap on a live microphone turns it off.
    if (wasListening.current || held > 450) stopListening();
  };

  return (
    <button
      type="button"
      aria-label={listening ? "Stop listening" : "Talk to Jarvis: hold to talk, or tap to start"}
      aria-pressed={listening}
      disabled={!can}
      title={can ? undefined : "Voice input is not available in this browser. You can type instead."}
      onPointerDown={down}
      onPointerUp={up}
      onPointerCancel={up}
      onClick={(e) => {
        // Keyboard activation (pointer presses are handled above).
        if (e.detail === 0) void (listening ? stopListening() : startListening());
      }}
      className={cn(
        "relative inline-flex h-12 w-12 shrink-0 touch-none select-none items-center justify-center rounded-full border transition-colors disabled:opacity-45",
        listening ? "border-ok bg-ok text-accent-ink" : "border-line-strong bg-panel-2 text-accent hover:bg-accent-soft",
      )}
    >
      {listening ? <span aria-hidden className="absolute inset-0 rounded-full border-2 border-ok [animation:pulse-ring_1.4s_ease-out_infinite]" /> : null}
      <Mic size={20} aria-hidden />
    </button>
  );
}

function Toggle({ on, onChange, label, children, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn(
        "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border transition-colors disabled:opacity-45",
        on ? "border-accent bg-accent-soft text-accent" : "border-transparent text-fg-2 hover:bg-accent-soft hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}

/** Voice off (text only) and hands-free: used at once and kept as the owner's preference. */
export function useVoiceToggles() {
  const muted = useJarvis((s) => s.muted);
  const handsFree = useJarvis((s) => s.handsFree);
  const can = useJarvis((s) => s.canListen);
  const save = useSaveSettings();
  return {
    muted,
    handsFree,
    can,
    setMuted: (on: boolean) => {
      useJarvis.getState().setMuted(on);
      save.mutate({ prefs: { voice: { muted: on } } });
    },
    setHandsFree: (on: boolean) => {
      const jarvis = useJarvis.getState();
      jarvis.setHandsFree(on);
      save.mutate({ prefs: { voice: { hands_free: on } } });
      if (on) void jarvis.startListening();
    },
  };
}

interface DockProps {
  className?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  /** Show the quick requests above the input. */
  chips?: boolean;
}

export function Dock({ className, inputRef, chips = true }: DockProps) {
  const id = useId();
  const [text, setText] = useState("");
  const busy = useJarvis((s) => s.busy);
  const speaking = useJarvis((s) => s.speaking);
  const listening = useJarvis((s) => s.listening);
  const desktop = useIsDesktop();
  const { muted, handsFree, can, setMuted, setHandsFree } = useVoiceToggles();
  const { send, stop } = useJarvis.getState();
  const active = busy || speaking;

  const submit = () => {
    const value = text.trim();
    if (!value) return;
    setText("");
    void send(value, "text");
  };

  return (
    <div className={cn("border-t border-line bg-bg-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5 sm:px-4", className)}>
      {chips ? (
        <ul aria-label="Quick requests" className="mb-2.5 flex gap-2 overflow-x-auto [scrollbar-width:none]">
          {CHIPS.map((chip) => (
            <li key={chip} className="shrink-0">
              <button
                type="button"
                onClick={() => void send(chip, "text")}
                className="h-8 rounded-full border border-line bg-panel px-3.5 text-[0.8125rem] font-medium text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
              >
                {chip}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <MicButton />
        <div className="relative min-w-0 flex-1">
          <label htmlFor={id} className="sr-only">
            Message Jarvis
          </label>
          <input
            id={id}
            ref={inputRef}
            data-dock-input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={listening ? "Listening… speak now" : desktop ? "Ask Jarvis, or tell it what to prepare" : "Ask Jarvis"}
            autoComplete="off"
            enterKeyHint="send"
            className="h-12 w-full rounded-full border border-line bg-bg px-5 text-[0.9375rem] text-fg placeholder:text-fg-3 hover:border-line-strong focus-visible:border-accent lg:pr-12"
          />
          <span aria-hidden className="pointer-events-none absolute right-4 top-1/2 hidden -translate-y-1/2 lg:block">
            {text ? null : <Kbd>/</Kbd>}
          </span>
        </div>
        {active ? (
          <button
            type="button"
            onClick={stop}
            aria-label="Stop Jarvis"
            className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-danger/70 text-danger hover:bg-danger/10"
          >
            <Square size={16} fill="currentColor" aria-hidden />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!text.trim()}
            aria-label="Send"
            className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink transition-[filter,opacity] hover:brightness-110 disabled:opacity-40"
          >
            <ArrowUp size={20} aria-hidden />
          </button>
        )}
        <div className="hidden items-center gap-1 sm:flex">
          <Toggle on={muted} label={muted ? "Voice is off: replies are text only. Turn the voice on" : "Turn the voice off (text only)"} onChange={setMuted}>
            {muted ? <VolumeX size={18} aria-hidden /> : <Volume2 size={18} aria-hidden />}
          </Toggle>
          <Toggle
            on={handsFree}
            disabled={!can}
            label={handsFree ? "Hands-free is on: the microphone reopens after each reply. Turn it off" : "Turn on hands-free conversation"}
            onChange={setHandsFree}
          >
            <Ear size={18} aria-hidden />
          </Toggle>
        </div>
      </form>
    </div>
  );
}
