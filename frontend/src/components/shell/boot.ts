"use client";

import { useEffect } from "react";
import { useNoticeAlerts } from "@/components/jarvis/notices";
import { useJarvis } from "@/lib/jarvis";
import { useMessages, useVoiceConfig } from "@/lib/queries";
import type { Me } from "@/lib/types";

/** Applies the owner's saved preferences to the page and gets the session with Jarvis ready. */
export function useBoot(me: Me | undefined): void {
  const signedIn = Boolean(me?.authenticated);
  const voice = useVoiceConfig(signedIn).data;
  const messages = useMessages(signedIn).data;
  useNoticeAlerts(signedIn);
  const prefs = me?.owner?.prefs;
  const theme = prefs?.theme;
  const reduced = prefs?.reduced_motion;
  const voicePrefs = prefs?.voice;

  useEffect(() => {
    if (voice && voicePrefs) useJarvis.getState().configureVoice(voice, voicePrefs);
  }, [voice, voicePrefs]);

  useEffect(() => {
    if (messages) useJarvis.getState().hydrate(messages.conversation_id, messages.messages);
  }, [messages]);

  useEffect(() => {
    if (!theme) return;
    localStorage.setItem("jarvis-theme", theme);
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      document.documentElement.dataset.theme = theme === "system" ? (media.matches ? "light" : "dark") : theme;
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  useEffect(() => {
    if (reduced === undefined) return;
    if (reduced) {
      localStorage.setItem("jarvis-motion", "reduced");
      document.documentElement.dataset.motion = "reduced";
    } else {
      localStorage.removeItem("jarvis-motion");
      delete document.documentElement.dataset.motion;
    }
  }, [reduced]);

  // Jarvis materialises once per visit.
  useEffect(() => {
    if (signedIn) useJarvis.getState().greet();
  }, [signedIn]);
}
