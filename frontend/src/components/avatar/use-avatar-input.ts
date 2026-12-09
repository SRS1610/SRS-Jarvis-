"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { AvatarInput, AvatarState } from "@/lib/avatar/driver";
import { useJarvis, voiceBus } from "@/lib/jarvis";
import type { Emotion } from "@/lib/types";
import { clamp } from "@/lib/utils";

/** Force a state instead of following the live session (used by previews and onboarding). */
export interface AvatarOverride {
  state: AvatarState;
  emotion?: Emotion;
}

/** How long the eyes keep following a pointer that has stopped moving. */
const FOLLOW_MS = 3500;

/**
 * Returns a function the render loop calls every frame to learn what Jarvis is doing: the session
 * state, the voice, where the pointer is, and whether motion should be reduced.
 */
export function useAvatarInput(target: RefObject<HTMLElement | null>, override?: AvatarOverride): () => AvatarInput {
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const moved = useRef(0);
  const reduced = useRef(false);
  const forced = useRef(override);
  const input = useRef<AvatarInput>({ state: "idle", emotion: "neutral", mouth: null, level: 0, pointer: null, reducedMotion: false });

  useEffect(() => {
    forced.current = override;
  }, [override]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const root = document.documentElement;
    const sync = () => {
      reduced.current = media.matches || root.dataset.motion === "reduced";
    };
    sync();
    media.addEventListener("change", sync);
    const watch = new MutationObserver(sync);
    watch.observe(root, { attributes: true, attributeFilter: ["data-motion"] });

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const rect = target.current?.getBoundingClientRect();
      if (!rect?.width) return;
      // Relative to the face, which sits a little above the middle of the stage.
      pointer.current = {
        x: clamp((e.clientX - (rect.left + rect.width / 2)) / (window.innerWidth / 2), -1, 1),
        y: clamp((e.clientY - (rect.top + rect.height * 0.38)) / (window.innerHeight / 2), -1, 1),
      };
      moved.current = performance.now();
    };
    const onLeave = () => {
      pointer.current = null;
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      media.removeEventListener("change", sync);
      watch.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, [target]);

  return useCallback(() => {
    const session = useJarvis.getState();
    const f = forced.current;
    const i = input.current;
    i.state = f?.state ?? session.avatar;
    i.emotion = f?.emotion ?? session.emotion;
    i.mouth = f ? null : voiceBus.mouth();
    i.level = f ? 0 : voiceBus.level();
    i.pointer = pointer.current && performance.now() - moved.current < FOLLOW_MS ? pointer.current : null;
    i.reducedMotion = reduced.current;
    return i;
  }, []);
}

/** Runs `frame` on every animation frame while `active`, at most `fps` times a second. */
export function useFrameLoop(frame: (dt: number) => void, active: boolean, fps = 30): void {
  const callback = useRef(frame);
  useEffect(() => {
    callback.current = frame;
  }, [frame]);
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let last = 0;
    const gap = 1000 / fps - 3;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (last && now - last < gap) return;
      const dt = last ? (now - last) / 1000 : 1 / fps;
      last = now;
      callback.current(dt);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, fps]);
}
