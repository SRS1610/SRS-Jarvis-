"use client";

// How Jarvis sounds and how it looks.

import { Volume2 } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { retryPortrait, setQualityChoice, useQualityChoice, useStandIn, type QualityChoice, type StandInReport } from "@/components/avatar/quality";
import { useSession } from "@/components/shell/context";
import { Button } from "@/components/ui/button";
import { Field, Select, Switch } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";
import { useJarvis } from "@/lib/jarvis";
import { useVoiceConfig } from "@/lib/queries";
import type { AvatarStyle, Theme, VoicePrefs } from "@/lib/types";
import { Choice, Slider, TextSetting, useSave } from "./controls";

// ---- the voices this device has -----------------------------------------------------------------

const NONE: SpeechSynthesisVoice[] = [];
let voices: SpeechSynthesisVoice[] = NONE;

/** Same array until the list really changes, as useSyncExternalStore needs. */
function readVoices(): SpeechSynthesisVoice[] {
  if (typeof speechSynthesis === "undefined") return NONE;
  const now = speechSynthesis.getVoices();
  if (now.length !== voices.length || now.some((v, i) => v.name !== voices[i]?.name)) voices = now;
  return voices;
}

function watchVoices(changed: () => void): () => void {
  if (typeof speechSynthesis === "undefined") return () => {};
  speechSynthesis.addEventListener("voiceschanged", changed);
  return () => speechSynthesis.removeEventListener("voiceschanged", changed);
}

const ENGINE: Record<string, string> = { browser: "This device's voice", elevenlabs: "ElevenLabs", openai: "OpenAI" };
const LISTENING: Record<string, string> = {
  browser: "this browser's speech recognition",
  deepgram: "Deepgram, streamed through your Jarvis server",
  openai: "OpenAI transcription, through your Jarvis server",
};

const SAMPLE = "This is how I sound. I will read your morning brief in this voice.";

function useVoiceSetup() {
  const { owner } = useSession();
  const config = useVoiceConfig().data;
  return { voice: owner.prefs.voice, config, engine: config?.tts ?? "browser" };
}

export function SpokenReplies() {
  const { voice } = useVoiceSetup();
  const { save } = useSave();
  return (
    <Switch
      label="Spoken replies"
      hint="When off, Jarvis answers in text only: captions and the conversation, with no sound."
      checked={!voice.muted}
      onChange={(on) => {
        useJarvis.getState().setMuted(!on);
        save({ prefs: { voice: { muted: !on } } });
      }}
    />
  );
}

function HandsFree() {
  const { voice } = useVoiceSetup();
  const { save } = useSave();
  const canListen = useJarvis((s) => s.canListen);
  return (
    <Switch
      label="Hands-free conversation"
      hint={canListen ? "The microphone opens again after each reply, so you can keep talking without touching anything." : "Voice input is not available in this browser. Typing always works."}
      checked={voice.hands_free}
      disabled={!canListen}
      onChange={(on) => {
        useJarvis.getState().setHandsFree(on);
        save({ prefs: { voice: { hands_free: on } } });
      }}
    />
  );
}

function EngineField() {
  const { voice, config, engine } = useVoiceSetup();
  const { save } = useSave();
  const choices = config?.available_tts ?? ["browser"];
  if (config?.tts_pinned) {
    return (
      <div>
        <p className="text-sm font-medium text-fg">Speech engine</p>
        <p className="mt-1.5 text-sm text-fg-2">{ENGINE[engine]}</p>
        <p className="mt-1 text-[0.8125rem] text-fg-3">Fixed by this server&apos;s configuration (TTS_PROVIDER).</p>
      </div>
    );
  }
  if (choices.length <= 1) {
    return (
      <div>
        <p className="text-sm font-medium text-fg">Speech engine</p>
        <p className="mt-1.5 text-sm text-fg-2">This device&apos;s voice</p>
        <p className="mt-1 text-[0.8125rem] text-fg-3">A studio voice becomes available when the server is given an ElevenLabs or OpenAI key.</p>
      </div>
    );
  }
  return (
    <Field label="Speech engine" hint="Studio engines sound more natural. With one of them, each sentence Jarvis says is sent to that service to be spoken.">
      {(ids) => (
        <Select
          {...ids}
          value={voice.provider}
          // A voice belongs to one engine, so changing the engine starts from its default voice.
          onChange={(e) => save({ prefs: { voice: { provider: e.target.value as VoicePrefs["provider"], voice_id: "" } } })}
        >
          <option value="auto">Best available{voice.provider === "auto" ? ` (now ${ENGINE[engine]})` : ""}</option>
          {choices.map((c) => (
            <option key={c} value={c}>
              {ENGINE[c] ?? c}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

/** Which voice, within the engine in use. */
export function VoiceField() {
  const { voice, config, engine } = useVoiceSetup();
  const { save } = useSave();
  const device = useSyncExternalStore(watchVoices, readVoices, () => NONE);
  if (engine === "browser") {
    // English voices first: Jarvis speaks English.
    const sorted = [...device].sort((a, b) => Number(b.lang.startsWith("en")) - Number(a.lang.startsWith("en")) || a.name.localeCompare(b.name));
    if (!sorted.length) {
      return (
        <div>
          <p className="text-sm font-medium text-fg">Voice</p>
          <p className="mt-1.5 text-[0.8125rem] text-fg-2">This device has no voices installed, so replies are shown as captions and the avatar still lip-syncs to them.</p>
        </div>
      );
    }
    return (
      <Field label="Voice" hint="The voices installed on this device. Another device may offer different ones.">
        {(ids) => (
          <Select {...ids} value={sorted.some((v) => v.name === voice.voice_id) ? voice.voice_id : ""} onChange={(e) => save({ prefs: { voice: { voice_id: e.target.value } } })}>
            <option value="">Device default</option>
            {sorted.map((v) => (
              <option key={v.name} value={v.name}>
                {v.name} ({v.lang})
              </option>
            ))}
          </Select>
        )}
      </Field>
    );
  }
  // A voice is chosen within one engine; "best available" uses that engine's default voice.
  if (voice.provider === engine) {
    return (
      <TextSetting
        label={engine === "elevenlabs" ? "ElevenLabs voice ID" : "OpenAI voice name"}
        value={voice.voice_id}
        maxLength={100}
        autoComplete="off"
        spellCheck={false}
        onCommit={(voice_id) => save({ prefs: { voice: { voice_id } } })}
        hint={engine === "elevenlabs" ? "From your ElevenLabs voice library. Leave empty for the server's default voice." : "For example alloy or nova. Leave empty for the server's default voice."}
      />
    );
  }
  return (
    <div>
      <p className="text-sm font-medium text-fg">Voice</p>
      <p className="mt-1.5 text-[0.8125rem] text-fg-2">
        {config?.tts_pinned ? `The server's default ${ENGINE[engine]} voice.` : `The default ${ENGINE[engine]} voice. Choose ${ENGINE[engine]} as the engine in Settings to name a specific voice.`}
      </p>
    </div>
  );
}

/** How fast Jarvis talks, and a button to hear it. */
export function SpeedAndSample() {
  const { voice } = useVoiceSetup();
  const { save } = useSave();
  const busy = useJarvis((s) => s.busy || s.speaking || s.listening);
  return (
    <div className="grid items-end gap-4 @2xl:grid-cols-2">
      <Slider
        label="Speaking speed"
        value={voice.rate ?? 1}
        min={0.5}
        max={2}
        step={0.1}
        format={(v) => `${v.toFixed(1)}×`}
        onCommit={(v) => save({ prefs: { voice: { rate: Math.round(v * 10) / 10 } } })}
        hint="1.0× is the voice's natural pace."
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={voice.muted || busy} onClick={() => useJarvis.getState().announce(SAMPLE)}>
          <Volume2 size={16} aria-hidden />
          Play a sample
        </Button>
        {voice.muted ? <p className="text-[0.8125rem] text-fg-3">Turn spoken replies on to hear it.</p> : null}
      </div>
    </div>
  );
}

export function Voice() {
  const { config } = useVoiceSetup();
  return (
    <Panel id="voice" title="Voice" bodyClassName="flex flex-col gap-5 p-4">
      <SpokenReplies />
      <HandsFree />
      <div className="grid gap-4 border-t border-line pt-5 @2xl:grid-cols-2">
        <EngineField />
        <VoiceField />
      </div>
      <SpeedAndSample />
      <p className="border-t border-line pt-3 text-[0.8125rem] text-fg-3">
        Listening uses {LISTENING[config?.stt ?? "browser"]}. Everything Jarvis says is also written out, whatever the voice setting.
      </p>
    </Panel>
  );
}

// ---- appearance -----------------------------------------------------------------------------------

type Stats = NonNullable<Window["__jarvisAvatar"]>;

/** What the portrait is achieving right now on this device. */
function useAvatarStats(): Stats | null {
  const [stats, setStats] = useState<Stats | null>(null);
  useEffect(() => {
    const read = () => setStats(window.__jarvisAvatar ?? null);
    const id = setInterval(read, 1500);
    return () => clearInterval(id);
  }, []);
  return stats;
}

const QUALITY: { id: QualityChoice; label: string }[] = [
  { id: "auto", label: "Automatic" },
  { id: "high", label: "High" },
  { id: "medium", label: "Medium" },
  { id: "low", label: "Low" },
];

const ANYWAY = "To see the living portrait anyway, choose a fixed quality.";

/** Why the owner is looking at the simple portrait although the living one is chosen. */
function standInText({ reason, fps }: StandInReport): string {
  switch (reason) {
    case "no-webgl":
      return "This browser cannot draw the living portrait (it has no WebGL 2), so the simple portrait is shown.";
    case "software":
      return `This browser is drawing without a graphics chip (hardware acceleration is off or not available). The living portrait would stutter and slow everything else down, so the simple portrait is shown. ${ANYWAY}`;
    case "slow":
      return fps === null
        ? `The living portrait was too slow on this device earlier in this visit, so the simple portrait is shown. ${ANYWAY}`
        : `The living portrait reached only ${fps} ${fps === 1 ? "frame" : "frames"} per second on this device, so the simple portrait took over. ${ANYWAY}`;
    case "lost":
      return "The living portrait stopped working in this browser, so the simple portrait is shown. Reloading the page tries it again.";
  }
}

export function ThemeChoice() {
  const { owner } = useSession();
  const { save } = useSave();
  return (
    <Choice<Theme>
      legend="Theme"
      value={owner.prefs.theme}
      onChange={(theme) => save({ prefs: { theme } })}
      options={[
        { id: "dark", label: "Dark" },
        { id: "light", label: "Light" },
        { id: "system", label: "Match this device" },
      ]}
    />
  );
}

export function AvatarChoice() {
  const { owner } = useSession();
  const { save } = useSave();
  return (
    <Choice<AvatarStyle>
      cards
      legend="Avatar"
      value={owner.prefs.avatar_style}
      onChange={(avatar_style) => {
        retryPortrait(); // choosing the living portrait again tries it again
        save({ prefs: { avatar_style } });
      }}
      options={[
        { id: "hologram", label: "Living portrait", detail: "Blinks, looks at you and lip-syncs. Drawn by the graphics card." },
        { id: "2d", label: "Simple portrait", detail: "The same face with gentler motion and no graphics card. It also takes over where the living portrait cannot run or is too slow." },
        { id: "minimal", label: "Voice ring", detail: "No face: a ring that moves with the voice." },
      ]}
    />
  );
}

export function Look() {
  const { owner } = useSession();
  const { save } = useSave();
  const quality = useQualityChoice();
  const stats = useAvatarStats();
  const standIn = useStandIn();
  return (
    <Panel id="look" title="Look" bodyClassName="flex flex-col gap-5 p-4">
      <ThemeChoice />
      <AvatarChoice />
      {owner.prefs.avatar_style === "hologram" ? (
        <div className="grid gap-4 @2xl:grid-cols-2">
          <Field
            label="Portrait quality on this device"
            hint="Automatic picks the sharpest picture this device draws smoothly, lowers it if the frame rate drops, and hands over to the simple portrait where even the lowest is too slow. A fixed level stays as chosen."
          >
            {(ids) => (
              <Select {...ids} value={quality} onChange={(e) => setQualityChoice(e.target.value as QualityChoice)}>
                {QUALITY.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div>
            <p className="text-sm font-medium text-fg">{standIn ? "Simple portrait in use" : "Measured on this device"}</p>
            <p role="status" className="mt-1.5 text-sm text-fg-2">
              {standIn
                ? standInText(standIn)
                : stats
                  ? `${stats.fps} frames per second (target ${stats.target}), ${stats.tier} quality`
                  : "Waiting for the portrait to be on screen…"}
            </p>
          </div>
        </div>
      ) : null}
      <Switch
        label="Reduce motion"
        hint="Stills the avatar and removes transitions. If this device already asks for less motion, Jarvis follows that without this switch."
        checked={Boolean(owner.prefs.reduced_motion)}
        onChange={(reduced_motion) => save({ prefs: { reduced_motion } })}
      />
    </Panel>
  );
}
