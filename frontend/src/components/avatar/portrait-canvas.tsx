"use client";

// The living portrait: one full-screen quad, one shader, driven by the avatar state machine.

import { useTexture } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { NoColorSpace, type ShaderMaterial, type Texture, Vector2, Vector3, Vector4 } from "three";
import { AvatarDriver, applyPose, type AvatarInput, type PoseUniforms } from "@/lib/avatar/driver";
import { faceSources } from "@/lib/avatar/face";
import { PORTRAIT_FRAGMENT, PORTRAIT_VERTEX, portraitFrame, type FrameMode } from "@/lib/avatar/portrait-shader";
import { useMe } from "@/lib/queries";
import { detectTier, FRESH, pace, targetFps, TIER_DPR, type Tier, useQualityChoice } from "./quality";

/** The picture is never drawn coarser than this many pixels per CSS pixel. */
const MIN_DPR = 0.75;

function makeUniforms() {
  return {
    uMap: { value: null as Texture | null },
    uAspect: { value: 1 },
    uFrame: { value: new Vector3(415, 610, 1190) },
    uTime: { value: 0 },
    uHead: { value: new Vector4() },
    uTurn: { value: new Vector2() },
    uBreath: { value: 0 },
    uMouth: { value: new Vector4() },
    uBlink: { value: new Vector2() },
    uGaze: { value: new Vector2() },
    uBrow: { value: new Vector4() },
    uPulse: { value: 0 },
    uListen: { value: 0 },
    uThink: { value: 0 },
    uSpeak: { value: 0 },
    uAlert: { value: 0 },
    uReveal: { value: 1 },
    uMotion: { value: 1 },
    uEnergy: { value: 1 },
  };
}

type Uniforms = PoseUniforms & ReturnType<typeof makeUniforms>;

/** The shader works on the image's own values: no colour conversion on the way in. */
function keepRaw(map: Texture): void {
  map.colorSpace = NoColorSpace;
}

interface PortraitProps {
  url: string;
  frame: FrameMode;
  read: () => AvatarInput;
  onFrame: (dt: number) => void;
}

function Portrait({ url, frame, read, onFrame }: PortraitProps) {
  const map = useTexture(url, keepRaw);
  const [uniforms] = useState(makeUniforms);
  const material = useRef<ShaderMaterial>(null);
  const driver = useRef<AvatarDriver | null>(null);
  const last = useRef(0);

  useFrame((state) => {
    const u = material.current?.uniforms as Uniforms | undefined;
    if (!u) return;
    driver.current ??= new AvatarDriver(7);
    const now = performance.now();
    const dt = last.current ? (now - last.current) / 1000 : 1 / 60;
    last.current = now;
    const { width, height } = state.size;
    u.uAspect.value = width / Math.max(height, 1);
    const [cx, cy, visible] = portraitFrame(width, height, frame);
    u.uFrame.value.set(cx, cy, visible);
    applyPose(u, driver.current.step(dt, read()));
    onFrame(dt);
  });

  return (
    <mesh frustumCulled={false}>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial
        ref={material}
        vertexShader={PORTRAIT_VERTEX}
        fragmentShader={PORTRAIT_FRAGMENT}
        uniforms={uniforms}
        uniforms-uMap-value={map}
        depthTest={false}
        depthWrite={false}
      />
    </mesh>
  );
}

/** Renders on demand at the target frame rate; nothing is drawn while the avatar is off screen. */
function Ticker({ fps, active }: { fps: number; active: boolean }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let last = 0;
    const gap = 1000 / fps - 3;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < gap) return;
      last = now;
      invalidate();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fps, active, invalidate]);
  return null;
}

interface Props {
  frame: FrameMode;
  read: () => AvatarInput;
  /** False while the avatar is hidden or the tab is in the background. */
  active: boolean;
  onReady: () => void;
  onLost: () => void;
  /** On "auto" only: this device cannot draw the portrait at a usable rate, even at its smallest. */
  onSlow: (fps: number) => void;
}

/** One measurement of the frame rate takes this many seconds of drawing. */
const WINDOW = 1.5;
/** A gap this long between two frames is a stall, not a frame: it is counted apart. */
const STALL = 0.9;

export default function PortraitCanvas({ frame, read, active, onReady, onLost, onSlow }: Props) {
  const [detected, setDetected] = useState<Tier>("medium");
  const [scale, setScale] = useState(FRESH.scale); // lowered when the device cannot hold the frame rate
  const [fps] = useState(targetFps);
  const stats = useRef({ frames: 0, seconds: 0, slow: 0, hopeless: 0, stalls: 0, windows: 0, ready: false, resumed: false, done: false });
  // A tier the owner pinned in Settings is used as is; on "auto" Jarvis picks one and corrects it.
  const choice = useQualityChoice();
  const auto = choice === "auto";
  const tier = auto ? detected : choice;
  const face = faceSources(useMe().data?.owner?.prefs);

  // React Three Fiber hands the graphics context back when the canvas goes away, and the browser
  // reports that as a lost context too. Only a loss while the portrait is on screen is a failure.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      delete window.__jarvisAvatar;
    };
  }, []);

  // The first frame after a pause (hidden tab, avatar off screen) says nothing about the device.
  useEffect(() => {
    if (!active) stats.current.resumed = true;
  }, [active]);

  const device = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const cap = Math.min(device, TIER_DPR[tier]);
  const dpr = Math.max(MIN_DPR, cap * (auto ? scale : 1));
  // True when drawing at a lower scale would not make the picture any smaller.
  const floor = dpr <= Math.max(MIN_DPR, cap * 0.5) + 0.001;

  const onFrame = useCallback(
    (dt: number) => {
      const s = stats.current;
      if (!s.ready) {
        s.ready = true;
        onReady();
      }
      if (s.done) return;
      if (s.resumed) {
        s.resumed = false;
        return;
      }
      if (dt > STALL) {
        // Three frames in a row, each most of a second apart: not a portrait any more.
        s.stalls += 1;
        if (auto && s.stalls >= 3) {
          s.done = true;
          onSlow(1);
        }
        return;
      }
      s.stalls = 0;
      s.frames += 1;
      s.seconds += dt;
      if (s.seconds < WINDOW) return;
      const measured = s.frames / s.seconds;
      s.frames = 0;
      s.seconds = 0;
      s.windows += 1;
      window.__jarvisAvatar = { fps: Math.round(measured), dpr, tier, target: fps };
      // The first window holds the start-up (shader, texture, a page still loading): not judged.
      if (!auto || s.windows === 1) return;
      const next = pace({ scale, slow: s.slow, hopeless: s.hopeless }, measured, fps, floor);
      if (next === "give-up") {
        s.done = true;
        onSlow(Math.round(measured));
        return;
      }
      s.slow = next.slow;
      s.hopeless = next.hopeless;
      if (next.scale !== scale) setScale(next.scale);
    },
    [auto, dpr, floor, fps, onReady, onSlow, scale, tier],
  );

  return (
    <Canvas
      frameloop="demand"
      dpr={dpr}
      flat
      linear
      gl={{ antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "high-performance" }}
      onCreated={({ gl }) => {
        setDetected(detectTier(gl.getContext()));
        gl.domElement.addEventListener(
          "webglcontextlost",
          () => {
            if (shown.current) onLost();
          },
          { once: true },
        );
      }}
      aria-hidden
      // The canvas asks for pointer events by default; the avatar is a picture (see avatar-host).
      style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
    >
      <Ticker fps={fps} active={active} />
      <Suspense fallback={null}>
        <Portrait url={tier === "low" ? face.small : face.full} frame={frame} read={read} onFrame={onFrame} />
      </Suspense>
    </Canvas>
  );
}
