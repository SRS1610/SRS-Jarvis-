"use client";

import dynamic from "next/dynamic";
import { Component, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import type { FrameMode } from "@/lib/avatar/portrait-shader";
import type { AvatarStyle } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Avatar2D } from "./avatar-2d";
import { AvatarMinimal } from "./avatar-minimal";
import { hasWebGL } from "./quality";
import { useAvatarInput, type AvatarOverride } from "./use-avatar-input";

// three.js is only fetched when the avatar is actually shown, after the page is interactive.
const PortraitCanvas = dynamic(() => import("./portrait-canvas"), { ssr: false });

class Boundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const subscribe = () => () => {};

/** True once the avatar is on screen in a visible tab; animation stops otherwise. */
function useVisible(ref: RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let onScreen = true;
    const update = () => setVisible(onScreen && document.visibilityState === "visible");
    const io = new IntersectionObserver((entries) => {
      onScreen = entries[entries.length - 1]?.isIntersecting ?? true;
      update();
    });
    io.observe(el);
    document.addEventListener("visibilitychange", update);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [ref]);
  return visible;
}

interface Props {
  frame: FrameMode;
  style: AvatarStyle;
  override?: AvatarOverride;
  className?: string;
}

/**
 * Jarvis, in the style the owner chose. Purely visual: the status line and captions next to it
 * carry the same information as text.
 */
export function Avatar({ frame, style, override, className }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const read = useAvatarInput(box, override);
  const visible = useVisible(box);
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);
  // One attempt at the living portrait per choice of style: choosing it again tries again.
  const [attempt, setAttempt] = useState({ style, ready: false, failed: false });
  if (attempt.style !== style) setAttempt({ style, ready: false, failed: false });
  const { ready, failed } = attempt;
  const setReady = () => setAttempt((a) => (a.ready ? a : { ...a, ready: true }));
  const setFailed = () => setAttempt((a) => (a.failed ? a : { ...a, failed: true }));
  const three = mounted && style === "hologram" && !failed && hasWebGL();

  return (
    // The stage keeps its own dark palette in both themes: it is a display, not a page.
    <div ref={box} data-theme="dark" data-avatar={three ? (ready ? "3d" : "loading") : style === "minimal" ? "minimal" : "2d"} className={cn("relative isolate overflow-hidden bg-[#030a15]", className)}>
      {style === "minimal" ? (
        <AvatarMinimal read={read} live={visible} />
      ) : (
        <>
          <Avatar2D frame={frame} read={read} live={mounted && visible && !three} dim={three && !ready} />
          {three ? (
            <Boundary onError={setFailed}>
              <div className={cn("absolute inset-0 transition-opacity duration-500", ready ? "opacity-100" : "opacity-0")}>
                <PortraitCanvas frame={frame} read={read} active={visible} onReady={setReady} onLost={setFailed} />
              </div>
            </Boundary>
          ) : null}
        </>
      )}
    </div>
  );
}
