// Stand-ins for the two browser speech engines, installed before the app loads. The app's own
// code runs unchanged; only the device is replaced, so a test decides what is "heard" and can
// see what was "said".

declare global {
  interface Window {
    /** What the fake voice was asked to say, in order. */
    __spoken: string[];
    __cancelled: number;
    /** How many times the microphone was opened. */
    __micOpened: number;
    /** Let the fake recogniser hear something. False when the microphone is not open. */
    __hear: (text: string, final?: boolean) => boolean;
  }
}

/**
 * A recogniser that hears exactly what the test tells it. With `refusal`, opening the microphone
 * fails the way a browser reports it ("not-allowed" when the site may not use the microphone).
 */
export function fakeMicrophone(refusal?: string): void {
  interface Result {
    isFinal: boolean;
    0: { transcript: string };
  }
  class FakeRecognition {
    lang = "";
    continuous = false;
    interimResults = false;
    onresult: ((e: { resultIndex: number; results: Result[] }) => void) | null = null;
    onerror: ((e: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    start(): void {
      if (refusal) {
        setTimeout(() => {
          this.onerror?.({ error: refusal });
          this.onend?.();
        }, 0);
        return;
      }
      opened(this);
    }
    stop(): void {
      if (current === this) current = null;
      setTimeout(() => this.onend?.(), 0);
    }
    abort(): void {
      if (current === this) current = null;
      setTimeout(() => this.onend?.(), 0);
    }
  }
  let current: FakeRecognition | null = null;
  const opened = (r: FakeRecognition) => {
    current = r;
    window.__micOpened += 1;
  };
  window.__micOpened = 0;
  window.__hear = (text, final = true) => {
    if (!current) return false;
    current.onresult?.({ resultIndex: 0, results: [{ isFinal: final, 0: { transcript: text } }] });
    return true;
  };
  // Browsers expose the recogniser under one of two names; the app takes whichever is there.
  const w = window as unknown as { SpeechRecognition: unknown; webkitSpeechRecognition: unknown };
  w.SpeechRecognition = FakeRecognition;
  w.webkitSpeechRecognition = FakeRecognition;
}

/** A voice that "speaks" at a brisk, fixed pace and reports what it said. */
export function fakeVoice(msPerChar = 28): void {
  interface Utterance {
    text: string;
    rate: number;
    onstart: (() => void) | null;
    onend: (() => void) | null;
    onerror: ((e: { error: string }) => void) | null;
    onboundary: unknown;
  }
  let current: Utterance | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let endsAt = 0;
  let left = 0;
  window.__spoken = [];
  window.__cancelled = 0;
  const finish = () => {
    const u = current;
    current = null;
    synth.speaking = false;
    u?.onend?.();
  };
  const synth = {
    speaking: false,
    paused: false,
    pending: false,
    getVoices: () => [{ name: "Test voice", lang: "en-GB", default: true, localService: true, voiceURI: "test" }],
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    speak(u: Utterance) {
      current = u;
      synth.speaking = true;
      synth.paused = false;
      window.__spoken.push(u.text);
      setTimeout(() => u.onstart?.(), 15);
      const ms = Math.max(250, (u.text.length * msPerChar) / (u.rate || 1));
      endsAt = Date.now() + ms;
      timer = setTimeout(finish, ms);
    },
    cancel() {
      clearTimeout(timer);
      window.__cancelled += 1;
      const u = current;
      current = null;
      synth.speaking = false;
      synth.paused = false;
      u?.onerror?.({ error: "canceled" });
    },
    pause() {
      if (!current || synth.paused) return;
      synth.paused = true;
      clearTimeout(timer);
      left = Math.max(0, endsAt - Date.now());
    },
    resume() {
      if (!current || !synth.paused) return;
      synth.paused = false;
      endsAt = Date.now() + left;
      timer = setTimeout(finish, left);
    },
  };
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  (window as unknown as { SpeechSynthesisUtterance: unknown }).SpeechSynthesisUtterance = class {
    rate = 1;
    voice: unknown = null;
    lang = "";
    onstart = null;
    onend = null;
    onerror = null;
    onboundary = null;
    constructor(readonly text: string) {}
  };
}
