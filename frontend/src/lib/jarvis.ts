"use client";

// The live session with Jarvis: what the avatar is doing, the conversation timeline, and the
// voice in both directions. Components read this store; the speech engines live beside it.

import { create, type StoreApi, type UseBoundStore } from "zustand";
import { ApiError, streamChat } from "./api";
import type { AvatarState } from "./avatar/driver";
import type { MouthShape } from "./avatar/lipsync";
import type { ChatMessage, Emotion, ToolCall, VoiceConfig, VoicePrefs } from "./types";
import { canListen, Listener } from "./voice/stt";
import { SentenceChunker, Speaker } from "./voice/tts";

export interface Turn {
  id: string;
  role: "user" | "assistant";
  text: string;
  via?: "voice" | "text";
  tools: ToolCall[];
  emotion: Emotion;
  streaming: boolean;
  error?: string | null;
  at: number;
}

export interface Toast {
  id: number;
  tone: "info" | "ok" | "warn" | "danger";
  text: string;
}

interface JarvisState {
  avatar: AvatarState;
  emotion: Emotion;
  caption: string;
  turns: Turn[];
  conversationId: string | null;
  hydrated: boolean;
  busy: boolean;
  speaking: boolean;
  paused: boolean;
  offerPause: boolean;
  muted: boolean;
  handsFree: boolean;
  listening: boolean;
  interim: string;
  canListen: boolean;
  voiceNote: string | null;
  drawerTab: "now" | "conversation";
  commandOpen: boolean;
  sheetOpen: boolean;
  /** Server time minus device time, in milliseconds (demo mode runs on a fixed clock). */
  clockOffset: number;
  toasts: Toast[];

  send: (text: string, via?: "voice" | "text") => Promise<void>;
  stop: () => void;
  pause: () => void;
  resume: () => void;
  startListening: () => Promise<void>;
  stopListening: () => void;
  setMuted: (muted: boolean) => void;
  setHandsFree: (on: boolean) => void;
  configureVoice: (config: VoiceConfig, prefs: VoicePrefs) => void;
  hydrate: (conversationId: string | null, messages: ChatMessage[]) => void;
  greet: () => void;
  /** Jarvis says one line of its own: a notice, or a voice test. Never over the owner or an answer. */
  announce: (text: string) => void;
  setDrawerTab: (tab: "now" | "conversation") => void;
  setCommandOpen: (open: boolean) => void;
  setSheetOpen: (open: boolean) => void;
  setClock: (serverNow: string) => void;
  toast: (text: string, tone?: Toast["tone"]) => void;
  dismissToast: (id: number) => void;
}

let counter = 0;
let aborter: AbortController | null = null;
let settleTimer: ReturnType<typeof setTimeout> | null = null;
let captionTimer: ReturnType<typeof setTimeout> | null = null;
let workspaceChanged: () => void = () => {};

/** The app registers how to refresh server data after a turn changes something. */
export function onWorkspaceChange(fn: () => void): void {
  workspaceChanged = fn;
}

const set = (partial: Partial<JarvisState> | ((s: JarvisState) => Partial<JarvisState>)): void => useJarvis.setState(partial);
const get = (): JarvisState => useJarvis.getState();

function patchReply(id: string, patch: (t: Turn) => Partial<Turn>): void {
  set((s) => ({ turns: s.turns.map((t) => (t.id === id ? { ...t, ...patch(t) } : t)) }));
}

/** Back to rest: listening if the microphone is open, otherwise idle. */
function settle(after = 0): void {
  if (settleTimer) clearTimeout(settleTimer);
  const run = () => {
    const s = get();
    if (s.speaking || s.busy) return;
    set({ avatar: s.listening ? "listening" : "idle" });
  };
  if (after) settleTimer = setTimeout(run, after);
  else run();
}

const speaker = new Speaker({
  onSentence: (text) => {
    if (captionTimer) clearTimeout(captionTimer);
    set({ caption: text, offerPause: get().offerPause || speaker.spoken > 20 });
  },
  onSpeaking: (speaking) => {
    const s = get();
    if (speaking) {
      set({ speaking: true, paused: false, avatar: s.avatar === "error" ? "error" : "speaking" });
      return;
    }
    set({ speaking: false, paused: false, offerPause: false });
    // The note about a missing voice belongs to the answer it explains, and leaves with its caption.
    captionTimer = setTimeout(() => set({ caption: "", voiceNote: null }), 6000);
    settle(s.avatar === "error" ? 2500 : 0);
    // Hands-free: once Jarvis has finished, the microphone opens again.
    if (s.handsFree && !s.muted && !s.busy && s.avatar !== "error") void get().startListening();
  },
  onNote: (voiceNote) => set({ voiceNote }),
});

const listener = new Listener({
  onInterim: (interim) => set({ interim }),
  onFinal: (text) => {
    set({ interim: "" });
    void get().send(text, "voice");
  },
  onState: (listening) => {
    set({ listening });
    if (listening) set({ avatar: "listening", interim: "" });
    else settle();
  },
  onError: (message) => {
    set({ interim: "" });
    get().toast(message, "warn");
  },
});

/** Per-frame values for the avatar; read in the render loop, never through React. */
export const voiceBus = {
  mouth: (): MouthShape | null => speaker.mouth(),
  level: (): number => (listener.listening ? listener.level() : speaker.level()),
};

export const useJarvis: UseBoundStore<StoreApi<JarvisState>> = create<JarvisState>(() => ({
  avatar: "idle",
  emotion: "neutral",
  caption: "",
  turns: [],
  conversationId: null,
  hydrated: false,
  busy: false,
  speaking: false,
  paused: false,
  offerPause: false,
  muted: false,
  handsFree: false,
  listening: false,
  interim: "",
  canListen: false,
  voiceNote: null,
  drawerTab: "now",
  commandOpen: false,
  sheetOpen: false,
  clockOffset: 0,
  toasts: [],

  send: async (raw, via = "text") => {
    const text = raw.trim();
    if (!text) return;
    get().stop();
    if (listener.listening) listener.cancel();
    speaker.unlock();
    const id = `local-${++counter}`;
    const user: Turn = { id: `${id}-q`, role: "user", text, via, tools: [], emotion: "neutral", streaming: false, at: Date.now() };
    const reply: Turn = { id, role: "assistant", text: "", tools: [], emotion: "neutral", streaming: true, at: Date.now() };
    if (captionTimer) clearTimeout(captionTimer);
    set((s) => ({
      turns: [...s.turns, user, reply], busy: true, avatar: "thinking", emotion: "neutral", caption: "", drawerTab: "conversation",
      offerPause: false, voiceNote: null,
    }));

    aborter = new AbortController();
    const signal = aborter.signal;
    const chunker = new SentenceChunker();
    let failure: string | null = null;
    const speak = (sentence: string) => {
      if (get().muted) set({ caption: sentence });
      else speaker.say(sentence);
    };
    try {
      for await (const ev of streamChat(text, get().conversationId, signal)) {
        if (ev.type === "start") set({ conversationId: ev.conversation_id });
        else if (ev.type === "emotion") {
          set({ emotion: ev.value });
          patchReply(id, () => ({ emotion: ev.value }));
        } else if (ev.type === "tool_start") {
          patchReply(id, (t) => ({ tools: [...t.tools, { id: ev.id, name: ev.name, args: ev.args, running: true }] }));
        } else if (ev.type === "tool_result") {
          patchReply(id, (t) => ({
            tools: t.tools.map((c) => (c.id === ev.id ? { ...c, ok: ev.ok, summary: ev.summary, cards: ev.cards, running: false } : c)),
          }));
          if (ev.cards?.type === "action") workspaceChanged();
        } else if (ev.type === "text") {
          patchReply(id, (t) => ({ text: t.text + ev.delta }));
          for (const sentence of chunker.push(ev.delta)) speak(sentence);
        } else if (ev.type === "done") {
          if (ev.error) failure = ev.error;
          patchReply(id, (t) => ({ text: ev.text || t.text, emotion: ev.emotion ?? t.emotion, error: ev.error ?? null }));
        }
      }
    } catch (e) {
      if (!signal.aborted) {
        failure = e instanceof ApiError ? e.message : "I lost the connection to my server.";
        const partial = get().turns.find((t) => t.id === id)?.text ?? "";
        chunker.flush();
        if (partial) patchReply(id, () => ({ error: failure }));
        else {
          const said = `${failure} Nothing was sent or changed.`;
          patchReply(id, () => ({ text: said, error: failure, emotion: "concerned" }));
          speak(said);
        }
      }
    }
    patchReply(id, () => ({ streaming: false }));
    if (signal.aborted) return;
    const rest = chunker.flush();
    if (rest) speak(rest);
    set({ busy: false });
    workspaceChanged();
    if (failure) {
      set({ avatar: "error", emotion: "concerned" });
      if (!speaker.speaking) settle(4500);
    } else if (!speaker.speaking) {
      settle();
      if (get().muted) captionTimer = setTimeout(() => set({ caption: "" }), 8000);
    }
  },

  stop: () => {
    aborter?.abort();
    aborter = null;
    speaker.stop();
    // Stop means stop: the caption goes too. The words stay in the conversation.
    if (captionTimer) clearTimeout(captionTimer);
    set((s) => ({
      busy: false, speaking: false, paused: false, offerPause: false, caption: "",
      turns: s.turns.map((t) => (t.streaming ? { ...t, streaming: false } : t)),
    }));
    settle();
  },

  pause: () => {
    speaker.pause();
    set({ paused: speaker.isPaused, offerPause: false });
  },

  resume: () => {
    speaker.resume();
    set({ paused: false });
  },

  startListening: async () => {
    const s = get();
    if (!s.canListen) {
      s.toast("Voice input is not available in this browser. You can type instead.", "warn");
      return;
    }
    if (s.listening) return;
    // Barge-in: the moment the owner starts talking, Jarvis stops.
    if (s.speaking || s.busy) s.stop();
    speaker.unlock();
    listener.continuous = s.handsFree;
    await listener.start();
  },

  stopListening: () => listener.stop(),

  setMuted: (muted) => {
    if (muted) speaker.stop();
    set({ muted });
  },

  setHandsFree: (handsFree) => {
    set({ handsFree });
    if (!handsFree && listener.listening) listener.cancel();
  },

  configureVoice: (config, prefs) => {
    speaker.engine = config.tts === "browser" ? "browser" : "server";
    speaker.rate = prefs.rate ?? 1;
    speaker.voice = config.tts === "browser" ? prefs.voice_id : "";
    listener.engine = config.stt;
    set({ muted: prefs.muted, handsFree: prefs.hands_free, canListen: canListen(config.stt) });
  },

  hydrate: (conversationId, messages) => {
    if (get().hydrated) return;
    const turns: Turn[] = messages.map((m) => ({
      id: m.id, role: m.role, text: m.text, tools: m.timeline ?? [], emotion: m.emotion, streaming: false, at: new Date(m.created_at).getTime(),
    }));
    set((s) => ({ hydrated: true, conversationId: s.conversationId ?? conversationId, turns: s.turns.length ? s.turns : turns }));
  },

  greet: () => {
    if (get().busy || get().speaking) return;
    set({ avatar: "greeting" });
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      if (get().avatar === "greeting") set({ avatar: get().listening ? "listening" : "idle" });
    }, 3000);
  },

  announce: (text) => {
    const s = get();
    if (s.busy || s.speaking || s.listening) return;
    if (captionTimer) clearTimeout(captionTimer);
    if (s.muted) {
      set({ caption: text });
      captionTimer = setTimeout(() => set({ caption: "" }), 8000);
      return;
    }
    speaker.unlock();
    speaker.say(text);
  },

  setDrawerTab: (drawerTab) => set({ drawerTab }),
  setCommandOpen: (commandOpen) => set({ commandOpen }),
  setSheetOpen: (sheetOpen) => set({ sheetOpen }),
  setClock: (serverNow) => set({ clockOffset: new Date(serverNow).getTime() - Date.now() }),

  toast: (text, tone = "info") => {
    const id = ++counter;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, tone, text }] }));
    setTimeout(() => get().dismissToast(id), 7000);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

/** "Now" on the server's clock. */
export function serverNow(): number {
  return Date.now() + get().clockOffset;
}

export const STATUS_LABEL: Record<AvatarState, string> = {
  idle: "Ready",
  greeting: "Starting up",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
  error: "Something went wrong",
};
