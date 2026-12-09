"use client";

import { useEffect } from "react";
import { useJarvis } from "@/lib/jarvis";

const TYPING = /^(INPUT|TEXTAREA|SELECT)$/;
const ACTIVATES_ON_SPACE = "button, a, summary, [role='button'], [role='tab'], [role='switch'], [role='checkbox'], [role='option']";

/**
 * Space = push-to-talk, / = command bar, Esc = stop. They never fire while you are typing.
 * With `stopOnly`, Esc is the only shortcut (first-run setup has no dock to talk through).
 */
export function Shortcuts({ stopOnly = false }: { stopOnly?: boolean }) {
  useEffect(() => {
    let talking = false;
    const typing = (el: EventTarget | null) => el instanceof HTMLElement && (TYPING.test(el.tagName) || el.isContentEditable);
    const inDialog = () => document.querySelector("[role='dialog']") !== null;

    const down = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const s = useJarvis.getState();
      if (e.key === "Escape") {
        // Dialogs close themselves on Escape; otherwise it silences Jarvis.
        if (inDialog()) return;
        if (s.listening) s.stopListening();
        if (s.speaking || s.busy) s.stop();
        return;
      }
      if (stopOnly || typing(e.target) || inDialog()) return;
      if (e.key === "/") {
        e.preventDefault();
        s.setCommandOpen(true);
      } else if (e.code === "Space") {
        if (e.target instanceof Element && e.target.closest(ACTIVATES_ON_SPACE)) return;
        e.preventDefault();
        if (e.repeat || talking) return;
        talking = true;
        void s.startListening();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !talking) return;
      talking = false;
      useJarvis.getState().stopListening();
    };
    const blur = () => {
      if (talking) {
        talking = false;
        useJarvis.getState().stopListening();
      }
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [stopOnly]);
  return null;
}
