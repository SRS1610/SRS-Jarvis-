"use client";

// The portrait without WebGL: the same image, the same state machine, moved with CSS.
// It is the placeholder while the 3D canvas loads, the fallback when WebGL is missing, and a
// style the owner can pick.

import { useMemo, useRef, useState } from "react";
import { faceSources } from "@/lib/avatar/face";
import { AvatarDriver, type AvatarInput } from "@/lib/avatar/driver";
import { PORTRAIT_SIZE, portraitFrame, type FrameMode } from "@/lib/avatar/portrait-shader";
import { useMe } from "@/lib/queries";
import { useFrameLoop } from "./use-avatar-input";
import { useSize } from "./use-size";


interface Props {
  frame: FrameMode;
  read: () => AvatarInput;
  /** Animate; when false the image just sits there (as a loading placeholder). */
  live: boolean;
  /** Shown faint, waiting for the 3D portrait to materialise over it. */
  dim?: boolean;
}

export function Avatar2D({ frame, read, live, dim }: Props) {
  const [box, size] = useSize<HTMLDivElement>();
  const figure = useRef<HTMLImageElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const tint = useRef<HTMLDivElement>(null);
  const driver = useMemo(() => new AvatarDriver(7), []);
  const src = faceSources(useMe().data?.owner?.prefs).small;
  const [loaded, setLoaded] = useState(false);
  // Between pages the avatar is parked in a box of one pixel. The picture is drawn once it has a
  // real place, so it is never seen (or measured) travelling from there to the stage.
  const placed = size.width >= 8 && size.height >= 8;

  // Where the image sits so that the framing matches the 3D portrait exactly.
  const [cx, cy, visible] = portraitFrame(size.width, size.height, frame);
  const k = size.height / visible;
  const left = size.width / 2 - cx * k;
  const top = size.height / 2 - cy * k;

  useFrameLoop(
    (dt) => {
      const input = read();
      const p = driver.step(dt, input);
      const img = figure.current;
      if (img) {
        img.style.transform = `translate(${(p.head[0] * k).toFixed(2)}px, ${((p.head[1] + p.breath * 1.5) * k).toFixed(2)}px) rotate(${p.head[2].toFixed(4)}rad) scale(${(1 + p.head[3]).toFixed(4)})`;
        img.style.opacity = String(Math.min(1, 0.25 + p.reveal));
        img.style.filter = `brightness(${(0.92 + 0.12 * p.pulse + 0.1 * p.speak * input.level).toFixed(3)})`;
      }
      if (ring.current) {
        const voice = Math.max(p.speak, p.listen);
        ring.current.style.opacity = (voice * (0.25 + 0.6 * input.level) + 0.2 * p.think).toFixed(3);
        ring.current.style.transform = `translate(-50%, -50%) scale(${(1 + 0.16 * input.level * voice).toFixed(3)})`;
      }
      if (tint.current) tint.current.style.opacity = (p.alert * 0.4).toFixed(3);
    },
    live && placed,
    30,
  );

  const width = PORTRAIT_SIZE[0] * k;
  const height = PORTRAIT_SIZE[1] * k;
  // On a stage wider than the photo, its own background carries on to both sides, out of focus,
  // as the shader draws it: mirrored at each edge, blurred, dimmed, thinning out with distance.
  // The three copies are blurred as one picture, so there is no seam where they meet.
  const wide = size.width > width + 2 && loaded;
  const copy = (mirrored: boolean) => (
    // eslint-disable-next-line @next/next/no-img-element -- the same local asset again
    <img src={src} alt="" draggable={false} style={{ width, height, maxWidth: "none", flex: "none", transform: mirrored ? "scaleX(-1)" : undefined }} />
  );
  const surround = wide ? (
    <div
      style={{
        position: "absolute",
        left: left - width,
        top,
        width: width * 3,
        height,
        display: "flex",
        filter: `blur(${Math.max(2, 14 * k).toFixed(1)}px) brightness(0.6)`,
        opacity: dim ? 0.3 : 1,
        maskImage: "linear-gradient(to right, transparent 8.5%, #000 32%, #000 68%, transparent 91.5%)",
      }}
    >
      {copy(true)}
      {copy(false)}
      {copy(true)}
    </div>
  ) : null;

  return (
    <div ref={box} className="absolute inset-0 overflow-hidden bg-[linear-gradient(to_bottom,#010711,#021630)]" aria-hidden>
      {placed ? (
        <>
          {surround}
          {/* eslint-disable-next-line @next/next/no-img-element -- a fixed local asset, positioned by hand to match the canvas */}
          <img
            ref={figure}
            src={src}
            alt=""
            decoding="async"
            fetchPriority="high"
            onLoad={() => setLoaded(true)}
            draggable={false}
            style={{
              position: "absolute",
              left,
              top,
              width,
              height,
              maxWidth: "none",
              transformOrigin: `${(415 / PORTRAIT_SIZE[0]) * 100}% ${(760 / PORTRAIT_SIZE[1]) * 100}%`,
              opacity: loaded ? (dim ? 0.3 : 1) : 0,
              transition: live ? undefined : "opacity 0.4s ease-out",
              // The photo's edges fade into the stage, as they do in the shader.
              maskImage: "linear-gradient(to right, transparent, #000 10%, #000 90%, transparent), linear-gradient(to bottom, transparent, #000 6%, #000 94%, transparent)",
              maskComposite: "intersect",
              WebkitMaskComposite: "source-in",
            }}
          />
          <div
            ref={ring}
            style={{ position: "absolute", left: left + 420 * k, top: top + 392 * k, width: 640 * k, height: 640 * k, opacity: 0, transform: "translate(-50%, -50%)" }}
            className="rounded-full border-2 border-[#5fd0ff] shadow-[0_0_40px_rgb(95_208_255/0.55),inset_0_0_40px_rgb(95_208_255/0.35)]"
          />
          <div ref={tint} className="absolute inset-0 bg-[#ff7a2e] mix-blend-color" style={{ opacity: 0 }} />
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_55%,rgb(0_0_0/0.4)_100%)]" />
        </>
      ) : null}
    </div>
  );
}
