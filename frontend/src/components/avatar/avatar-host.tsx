"use client";

// One avatar for the whole app. It is rendered once and physically moved between "slots" (the
// stage on Today, the small tile beside other pages, the mobile sheet), so the WebGL canvas and
// the avatar's motion survive navigation instead of restarting on every page.

import { useLayoutEffect, useRef } from "react";
import { create } from "zustand";
import type { FrameMode } from "@/lib/avatar/portrait-shader";
import type { AvatarStyle } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Avatar } from "./avatar";

interface Slot {
  el: HTMLElement;
  frame: FrameMode;
  priority: number;
}

const slots: Slot[] = [];
let host: HTMLElement | null = null;
let park: HTMLElement | null = null;

const usePlacement = create<{ frame: FrameMode }>(() => ({ frame: "bust" }));

/** Put the avatar into the most important slot on the page, or park it out of sight. */
function place(): void {
  if (!host || !park) return;
  let top: Slot | null = null;
  for (const s of slots) if (!top || s.priority >= top.priority) top = s;
  const parent = top?.el ?? park;
  if (host.parentElement !== parent) parent.appendChild(host);
  if (top && usePlacement.getState().frame !== top.frame) usePlacement.setState({ frame: top.frame });
}

export function AvatarHost({ style }: { style: AvatarStyle }) {
  const parkRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const frame = usePlacement((s) => s.frame);

  useLayoutEffect(() => {
    host = hostRef.current;
    park = parkRef.current;
    place();
    return () => {
      // Hand the node back before React removes it.
      if (host && park && host.parentElement !== park) park.appendChild(host);
      host = null;
      park = null;
    };
  }, []);

  return (
    <div ref={parkRef} aria-hidden className="pointer-events-none fixed left-0 top-0 h-px w-px overflow-hidden opacity-0">
      {/* The node is moved in the page but stays here in React's tree, so an event on it would
          never reach a handler on the slot around it (the round Jarvis button on a phone). It is a
          picture: pointer events pass through to whatever holds the slot. */}
      <div ref={hostRef} className="pointer-events-none h-full w-full">
        <Avatar frame={frame} style={style} className="h-full w-full" />
      </div>
    </div>
  );
}

interface SlotProps {
  frame: FrameMode;
  /** When several slots are on screen, the highest wins (the open mobile sheet beats the page). */
  priority?: number;
  className?: string;
}

/** A place where the avatar appears. */
export function AvatarSlot({ frame, priority = 1, className }: SlotProps) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const slot: Slot = { el, frame, priority };
    slots.push(slot);
    place();
    return () => {
      slots.splice(slots.indexOf(slot), 1);
      place();
    };
  }, [frame, priority]);
  return <div ref={ref} role="img" aria-label="Jarvis" className={cn("overflow-hidden bg-[#030a15]", className)} />;
}
