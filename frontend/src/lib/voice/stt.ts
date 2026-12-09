// The owner's voice. Three engines behind one interface:
//   browser  - the Web Speech API (development default, no key needed),
//   deepgram - streaming transcription over the API's WebSocket relay,
//   openai   - record, then transcribe in one request.
// The microphone level is measured separately so the avatar can react while listening.

import { api } from "../api";

export type SttEngine = "browser" | "deepgram" | "openai";

export interface ListenerEvents {
  /** Words so far (not final). */
  onInterim: (text: string) => void;
  /** The utterance is complete. */
  onFinal: (text: string) => void;
  onState: (listening: boolean) => void;
  onError: (message: string) => void;
}

// The Web Speech API is not in TypeScript's DOM library.
interface RecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}
interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<RecognitionResult>;
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Whether this browser can take voice input with the given engine. */
export function canListen(engine: SttEngine): boolean {
  if (typeof navigator === "undefined") return false;
  if (engine === "browser") return recognitionCtor() !== null;
  return Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined";
}

const MIC_ERRORS: Record<string, string> = {
  "not-allowed": "The microphone is blocked for this site. Allow it in the browser's site settings, or type instead.",
  "service-not-allowed": "Speech recognition is not allowed in this browser. Type instead.",
  "audio-capture": "No microphone was found.",
  network: "Speech recognition needs a network connection.",
};

export class Listener {
  engine: SttEngine = "browser";
  /** Hands-free: keep listening and end each utterance after a pause. */
  continuous = false;

  private active = false;
  private recognition: Recognition | null = null;
  private recorder: MediaRecorder | null = null;
  private socket: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private samples: Uint8Array<ArrayBuffer> | null = null;
  private finals = "";
  private interim = "";
  private silence: ReturnType<typeof setTimeout> | null = null;
  private chunks: Blob[] = [];

  constructor(private readonly events: ListenerEvents) {}

  get listening(): boolean {
    return this.active;
  }

  /** Microphone loudness right now, 0..1. */
  level(): number {
    if (!this.analyser || !this.samples) return 0;
    this.analyser.getByteTimeDomainData(this.samples);
    let sum = 0;
    for (const s of this.samples) sum += ((s - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / this.samples.length) * 4);
  }

  async start(): Promise<void> {
    if (this.active) return;
    this.finals = "";
    this.interim = "";
    this.active = true;
    this.events.onState(true);
    try {
      if (this.engine === "browser") {
        this.startBrowser();
        void this.openMeter(); // only for the level; recognition has its own capture
      } else {
        await this.openMeter(true);
        if (this.engine === "deepgram") await this.startDeepgram();
        else this.startRecorder();
      }
    } catch (e) {
      this.fail(e instanceof DOMException && e.name === "NotAllowedError" ? MIC_ERRORS["not-allowed"]! : "Could not start listening.");
    }
  }

  /** Finish the utterance and deliver what was heard. */
  stop(): void {
    if (!this.active) return;
    if (this.engine === "browser") this.recognition?.stop();
    else if (this.engine === "deepgram") {
      this.recorder?.stop();
      if (this.socket?.readyState === WebSocket.OPEN) this.socket.send("stop");
      setTimeout(() => this.finish(), 900); // let the last final transcript arrive
    } else this.recorder?.stop();
  }

  /** Stop without delivering anything. */
  cancel(): void {
    this.finals = "";
    this.interim = "";
    this.recognition?.abort();
    if (this.recorder && this.recorder.state !== "inactive") {
      this.recorder.ondataavailable = null;
      this.recorder.onstop = null;
      this.recorder.stop();
    }
    this.close();
  }

  // ---- engines ---------------------------------------------------------------------------------

  private startBrowser(): void {
    const Ctor = recognitionCtor();
    if (!Ctor) throw new Error("unsupported");
    const r = new Ctor();
    r.lang = navigator.language || "en-US";
    r.continuous = this.continuous;
    r.interimResults = true;
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) this.finals += `${res[0].transcript} `;
        else interim += res[0].transcript;
      }
      this.interim = interim;
      this.events.onInterim((this.finals + interim).trim());
      if (this.continuous) this.armSilence();
    };
    r.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      this.fail(MIC_ERRORS[e.error] ?? "Speech recognition stopped unexpectedly.");
    };
    r.onend = () => this.finish();
    this.recognition = r;
    r.start();
  }

  /** In hands-free mode an utterance ends after a little over a second of silence. */
  private armSilence(): void {
    if (this.silence) clearTimeout(this.silence);
    this.silence = setTimeout(() => {
      if (this.active && (this.finals + this.interim).trim()) this.stop();
    }, 1300);
  }

  private async openMeter(required = false): Promise<void> {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      if (required) throw e;
      return;
    }
    if (!this.active) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
      return;
    }
    this.ctx = new AudioContext();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.samples = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
    this.ctx.createMediaStreamSource(this.stream).connect(this.analyser);
  }

  private startRecorder(): void {
    const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "";
    const rec = new MediaRecorder(this.stream!, mime ? { mimeType: mime } : undefined);
    this.chunks = [];
    rec.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    rec.onstop = async () => {
      const blob = new Blob(this.chunks, { type: rec.mimeType || "audio/webm" });
      this.events.onInterim("Transcribing…");
      try {
        const { text } = await api<{ text: string }>("/voice/transcribe", { raw: { data: blob, type: blob.type } });
        this.finals = text;
      } catch {
        this.events.onError("I could not transcribe that. Please try again or type.");
      }
      this.finish();
    };
    this.recorder = rec;
    rec.start();
  }

  private async startDeepgram(): Promise<void> {
    const base = process.env.NEXT_PUBLIC_API_WS_URL;
    if (!base) throw new Error("no socket url");
    const { ticket, path } = await api<{ ticket: string; path: string }>("/voice/stt-ticket", { method: "POST" });
    const socket = new WebSocket(`${base.replace(/\/$/, "")}${path}?ticket=${encodeURIComponent(ticket)}`);
    socket.onmessage = (m) => {
      const data = JSON.parse(String(m.data)) as { text: string; final: boolean; speech_final: boolean };
      if (data.final) this.finals += `${data.text} `;
      this.interim = data.final ? "" : data.text;
      this.events.onInterim((this.finals + this.interim).trim());
      if (this.continuous && data.speech_final && this.finals.trim()) this.stop();
    };
    socket.onerror = () => this.fail("The transcription service is not reachable.");
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onclose = () => reject(new Error("closed"));
    });
    socket.onclose = () => this.finish();
    this.socket = socket;
    const rec = new MediaRecorder(this.stream!, { mimeType: "audio/webm;codecs=opus" });
    rec.ondataavailable = (e) => {
      if (e.data.size && socket.readyState === WebSocket.OPEN) socket.send(e.data);
    };
    this.recorder = rec;
    rec.start(250);
  }

  private finish(): void {
    if (!this.active) return;
    const text = this.finals.trim() || this.interim.trim();
    this.close();
    if (text) this.events.onFinal(text);
  }

  private fail(message: string): void {
    this.finals = "";
    this.interim = "";
    this.close();
    this.events.onError(message);
  }

  private close(): void {
    if (this.silence) clearTimeout(this.silence);
    this.silence = null;
    this.recognition = null;
    this.recorder = null;
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) this.socket.close();
    this.socket = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close();
    this.ctx = null;
    this.analyser = null;
    this.samples = null;
    if (this.active) {
      this.active = false;
      this.events.onState(false);
    }
  }
}
