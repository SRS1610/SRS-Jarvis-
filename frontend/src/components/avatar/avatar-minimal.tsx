"use client";

// The "minimal" style: no face, just a voice ring. Same states, same driver.

import { useMemo, useRef } from "react";
import { AvatarDriver, type AvatarInput } from "@/lib/avatar/driver";
import { useFrameLoop } from "./use-avatar-input";
import { useSize } from "./use-size";

const TAU = Math.PI * 2;
// Cheap repeatable noise for the voice bars.
const jitter = (i: number, t: number) => 0.55 + 0.45 * Math.sin(i * 12.9898 + t * 9.0) * Math.sin(i * 4.1 + t * 5.3);

export function AvatarMinimal({ read, live }: { read: () => AvatarInput; live: boolean }) {
  const [box, size] = useSize<HTMLDivElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const driver = useMemo(() => new AvatarDriver(7), []);

  useFrameLoop(
    (dt) => {
      const c = canvas.current;
      const g = c?.getContext("2d");
      if (!c || !g) return;
      const input = read();
      const p = driver.step(dt, input);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = size.width;
      const h = size.height;
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const cx = w / 2;
      const cy = h / 2;
      const R = Math.min(w, h) * 0.24;
      const t = p.time;
      const level = input.level;
      const voice = Math.max(p.speak, p.listen);
      // Blue at rest, amber when something went wrong.
      const rgb = `${Math.round(95 + 160 * p.alert)}, ${Math.round(208 - 60 * p.alert)}, ${Math.round(255 - 150 * p.alert)}`;
      const ink = (a: number) => `rgba(${rgb}, ${Math.max(0, Math.min(1, a * p.reveal)).toFixed(3)})`;

      const bg = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.7);
      bg.addColorStop(0, "#06182c");
      bg.addColorStop(1, "#030a15");
      g.fillStyle = bg;
      g.fillRect(0, 0, w, h);

      const core = R * (0.5 + 0.03 * p.breath + 0.16 * level * p.speak);
      const glow = g.createRadialGradient(cx, cy, 0, cx, cy, core * 2.4);
      glow.addColorStop(0, ink(0.85));
      glow.addColorStop(0.35, ink(0.28 + 0.2 * p.pulse));
      glow.addColorStop(1, ink(0));
      g.fillStyle = glow;
      g.beginPath();
      g.arc(cx, cy, core * 2.4, 0, TAU);
      g.fill();

      g.lineCap = "round";
      g.strokeStyle = ink(0.55);
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(cx, cy, R, 0, TAU);
      g.stroke();

      // Rotating arcs; they spin up while thinking.
      const spin = t * (0.25 + 1.5 * p.think) * p.motion;
      g.lineWidth = 3;
      g.strokeStyle = ink(0.85);
      for (let i = 0; i < 3; i++) {
        const a = spin + (i * TAU) / 3;
        g.beginPath();
        g.arc(cx, cy, R * 1.2, a, a + 1.1);
        g.stroke();
      }
      g.lineWidth = 1.5;
      g.strokeStyle = ink(0.4);
      for (let i = 0; i < 2; i++) {
        const a = -spin * 0.6 + i * Math.PI;
        g.beginPath();
        g.arc(cx, cy, R * 1.36, a, a + 2.1);
        g.stroke();
      }

      // The voice: bars around the ring, Jarvis's while speaking, the owner's while listening.
      if (voice > 0.01) {
        g.lineWidth = 2;
        g.strokeStyle = ink(0.9 * voice);
        const n = 72;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU;
          const len = (3 + R * 0.34 * level * jitter(i, t)) * voice;
          const r0 = R * 1.52;
          g.beginPath();
          g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
          g.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
          g.stroke();
        }
      }
      // Listening: ripples travel inward, toward Jarvis.
      if (p.listen > 0.01) {
        g.lineWidth = 1.5;
        for (let i = 0; i < 2; i++) {
          const phase = (t * 0.6 + i * 0.5) % 1;
          g.strokeStyle = ink(p.listen * 0.5 * (1 - phase));
          g.beginPath();
          g.arc(cx, cy, R * (2.5 - 0.9 * phase), 0, TAU);
          g.stroke();
        }
      }
    },
    live && size.width > 0,
    30,
  );

  return (
    <div ref={box} className="absolute inset-0 bg-[#030a15]" aria-hidden>
      <canvas ref={canvas} className="h-full w-full" />
    </div>
  );
}
