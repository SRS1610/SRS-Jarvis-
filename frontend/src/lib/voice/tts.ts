// Jarvis's voice. Text arrives a sentence at a time and is spoken in order by the best engine
// available: the server's speech provider (audio plus timestamps), the browser's own voices,
// or, when neither can make a sound, a silent timeline so captions and lip sync still run.

import { api } from "../api";
import { alignmentToCues, estimateSpeechSeconds, fitCues, sampleMouth, textToCues, type Cue, type MouthShape } from "../avatar/lipsync";
import type { TtsResponse } from "../types";

export type Engine = "server" | "browser" | "silent";

export interface SpeakerEvents {
  /** A sentence starts being spoken. */
  onSentence: (text: string) => void;
  /** Speech began (first sentence) or ended (queue drained or stopped). */
  onSpeaking: (speaking: boolean) => void;
  /** The engine fell back; the note says why, in words for the owner. */
  onNote: (note: string | null) => void;
}

interface Clip {
  text: string;
  /** Resolves with decoded audio and cues when the server engine is used. */
  audio?: Promise<{ buffer: AudioBuffer; cues: Cue[] | null } | null>;
}

const now = () => performance.now() / 1000;

export class Speaker {
  /** Preferred engine; "silent" is only ever a fallback. */
  engine: Engine = "browser";
  rate = 1;
  /** Name of the device voice to use with the browser engine; empty for the device's default. */
  voice = "";
  /** Total seconds of speech since the queue was last empty (drives the "pause?" offer). */
  spoken = 0;

  private queue: Clip[] = [];
  private active = false;
  private paused = false;
  private generation = 0;
  private cues: Cue[] | null = null;
  private clipStart = 0; // seconds on the clock used by the current clip
  private clock: () => number = now;
  private pausedAt = 0;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private samples: Uint8Array<ArrayBuffer> | null = null;
  private source: AudioBufferSourceNode | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private browserBroken = false;

  constructor(private readonly events: SpeakerEvents) {}

  get speaking(): boolean {
    return this.active;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Call from a user gesture so audio is allowed to play later. */
  unlock(): void {
    if (this.engine !== "server") return;
    this.ctx ??= new AudioContext();
    if (this.ctx.state === "suspended" && !this.paused) void this.ctx.resume();
  }

  say(text: string): void {
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean) return;
    const clip: Clip = { text: clean };
    if (this.engine === "server") clip.audio = this.fetchAudio(clean);
    this.queue.push(clip);
    if (!this.active) {
      this.active = true;
      this.spoken = 0;
      this.events.onSpeaking(true);
      void this.next(this.generation);
    }
  }

  /** Stop at once and forget what was queued (barge-in, Esc, Stop). */
  stop(): void {
    this.generation += 1;
    this.queue = [];
    this.cues = null;
    this.paused = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    try {
      this.source?.stop();
    } catch {
      // already stopped
    }
    this.source = null;
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
    if (this.ctx?.state === "suspended") void this.ctx.resume();
    if (this.active) {
      this.active = false;
      this.events.onSpeaking(false);
    }
  }

  pause(): void {
    if (!this.active || this.paused) return;
    this.paused = true;
    this.pausedAt = this.clock();
    if (this.source) void this.ctx?.suspend();
    else if (typeof speechSynthesis !== "undefined" && speechSynthesis.speaking) speechSynthesis.pause();
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (this.source) void this.ctx?.resume();
    else if (typeof speechSynthesis !== "undefined" && speechSynthesis.paused) speechSynthesis.resume();
    else if (this.cues) {
      // silent timeline: shift the start by the time spent paused and re-arm the end timer
      this.clipStart += this.clock() - this.pausedAt;
      this.armSilentEnd(this.generation);
    }
  }

  /** Mouth shape right now, or null when only the loudness is known. */
  mouth(): MouthShape | null {
    if (!this.active || !this.cues) return null;
    const t = (this.paused ? this.pausedAt : this.clock()) - this.clipStart;
    return sampleMouth(this.cues, t * (this.source ? 1 : this.rate));
  }

  /** Loudness of the voice right now, 0..1. */
  level(): number {
    if (!this.active || this.paused) return 0;
    if (this.source && this.analyser && this.samples) {
      this.analyser.getByteTimeDomainData(this.samples);
      let sum = 0;
      for (const s of this.samples) sum += ((s - 128) / 128) ** 2;
      return Math.min(1, Math.sqrt(sum / this.samples.length) * 3.2);
    }
    const m = this.mouth();
    return m ? Math.min(1, m.open * 0.9 + (m.open > 0 ? 0.12 : 0)) : 0;
  }

  // ---- engines ---------------------------------------------------------------------------------

  private async fetchAudio(text: string): Promise<{ buffer: AudioBuffer; cues: Cue[] | null } | null> {
    try {
      const res = await api<TtsResponse>("/voice/tts", { body: { text } });
      if (!res.audio_b64) return null;
      const bytes = Uint8Array.from(atob(res.audio_b64), (c) => c.charCodeAt(0));
      this.ctx ??= new AudioContext();
      const buffer = await this.ctx.decodeAudioData(bytes.buffer);
      const a = res.alignment;
      return { buffer, cues: a ? alignmentToCues(a.chars, a.starts, a.ends) : null };
    } catch {
      return null;
    }
  }

  private async next(generation: number): Promise<void> {
    if (generation !== this.generation) return;
    const clip = this.queue.shift();
    if (!clip) {
      this.cues = null;
      this.active = false;
      this.events.onSpeaking(false);
      return;
    }
    this.events.onSentence(clip.text);
    const done = (seconds: number) => {
      if (generation !== this.generation) return;
      this.spoken += seconds;
      void this.next(generation);
    };

    if (clip.audio) {
      const audio = await clip.audio;
      if (generation !== this.generation) return;
      if (audio && this.ctx) {
        this.playBuffer(audio.buffer, audio.cues, () => done(audio.buffer.duration / this.rate));
        return;
      }
      this.events.onNote("The speech service did not answer, so I am using this device's voice.");
    }
    if (!this.browserBroken && (await this.browserReady())) {
      if (generation !== this.generation) return;
      this.speakWithBrowser(clip.text, generation, done);
      return;
    }
    if (generation !== this.generation) return;
    this.events.onNote("This device has no voice available. Captions only.");
    this.speakSilently(clip.text, generation, done);
  }

  private playBuffer(buffer: AudioBuffer, cues: Cue[] | null, onEnd: () => void): void {
    const ctx = this.ctx!;
    if (!this.analyser) {
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.samples = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
      this.analyser.connect(ctx.destination);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this.rate;
    source.connect(this.analyser);
    this.clock = () => ctx.currentTime;
    this.clipStart = ctx.currentTime;
    this.cues = cues ? cues.map((c) => ({ t: c.t / this.rate, d: c.d / this.rate, v: c.v })) : null;
    source.onended = () => {
      if (this.source !== source) return;
      this.source = null;
      onEnd();
    };
    this.source = source;
    if (ctx.state === "suspended") void ctx.resume();
    source.start();
  }

  /** True when the browser has at least one voice (they load asynchronously in some browsers). */
  private async browserReady(): Promise<boolean> {
    if (typeof speechSynthesis === "undefined") return false;
    if (speechSynthesis.getVoices().length) return true;
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 400);
      speechSynthesis.addEventListener("voiceschanged", () => { clearTimeout(t); resolve(); }, { once: true });
    });
    return speechSynthesis.getVoices().length > 0;
  }

  private speakWithBrowser(text: string, generation: number, done: (seconds: number) => void): void {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = this.rate;
    const chosen = this.voice ? speechSynthesis.getVoices().find((v) => v.name === this.voice) : undefined;
    if (chosen) {
      utterance.voice = chosen;
      utterance.lang = chosen.lang;
    }
    const estimate = estimateSpeechSeconds(text);
    const cues = textToCues(text);
    this.clock = now;
    let started = false;
    let t0 = now();
    // If the engine never starts (no audio device), carry on without sound.
    const watchdog = setTimeout(() => {
      if (started || generation !== this.generation) return;
      this.browserBroken = true;
      speechSynthesis.cancel();
      this.events.onNote("This device has no voice available. Captions only.");
      this.speakSilently(text, generation, done);
    }, 1500);
    utterance.onstart = () => {
      started = true;
      t0 = now();
      this.clipStart = t0;
      this.cues = cues;
    };
    utterance.onboundary = (e) => {
      // Word boundaries keep the estimated timeline honest: slide it so the word that is
      // being spoken lines up with where the estimate says that word starts.
      if (generation !== this.generation || e.name === "sentence") return;
      const words = text.slice(0, e.charIndex).split(/\s+/).filter(Boolean).join(" ");
      const expected = estimateSpeechSeconds(words) - 0.1;
      const actual = (now() - t0) * this.rate;
      if (expected > 0) this.clipStart = now() - (expected + (actual - expected) * 0.3) / this.rate;
    };
    const finish = () => {
      clearTimeout(watchdog);
      if (!started && this.browserBroken) return; // the watchdog already moved on
      this.cues = null;
      done(started ? now() - t0 : estimate);
    };
    utterance.onend = finish;
    utterance.onerror = (e) => {
      if (e.error === "interrupted" || e.error === "canceled") return;
      clearTimeout(watchdog);
      if (generation !== this.generation) return;
      this.browserBroken = true;
      this.speakSilently(text, generation, done);
    };
    speechSynthesis.speak(utterance);
  }

  private silentLength = 0;

  private speakSilently(text: string, generation: number, done: (seconds: number) => void): void {
    const seconds = estimateSpeechSeconds(text) / this.rate;
    this.cues = fitCues(textToCues(text), seconds * this.rate);
    this.clock = now;
    this.clipStart = now();
    this.silentLength = seconds;
    this.silentDone = () => done(seconds);
    this.armSilentEnd(generation);
  }

  private silentDone: (() => void) | null = null;

  private armSilentEnd(generation: number): void {
    const left = this.silentLength - (now() - this.clipStart);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (generation !== this.generation) return;
      this.cues = null;
      this.silentDone?.();
    }, Math.max(0, left * 1000));
  }
}

/** Splits streaming text into sentences worth speaking on their own. */
export class SentenceChunker {
  private buffer = "";

  /** Add text; returns any complete sentences. */
  push(delta: string): string[] {
    this.buffer += delta;
    const out: string[] = [];
    for (;;) {
      // A sentence ends at . ! ? or a line break, followed by whitespace; keep short ones together.
      const m = /^([\s\S]{24,}?[.!?…]["')\]]?)(\s+)(?=\S)/.exec(this.buffer) ?? /^([\s\S]{2,}?)(\n+)/.exec(this.buffer);
      if (!m) break;
      out.push(m[1]!.trim());
      this.buffer = this.buffer.slice(m[0].length);
    }
    return out.filter(Boolean);
  }

  /** The remainder, when the reply is complete. */
  flush(): string {
    const rest = this.buffer.trim();
    this.buffer = "";
    return rest;
  }
}
