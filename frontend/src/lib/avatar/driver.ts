// The avatar's behaviour: one state machine that turns "what Jarvis is doing" into a pose.
// It knows nothing about rendering; the 3D portrait and the 2D fallback both read its output.

import { CLOSED, levelToMouth, type MouthShape } from "./lipsync";

export type AvatarState = "idle" | "listening" | "thinking" | "speaking" | "error" | "greeting";
export type Emotion = "neutral" | "warm" | "concerned" | "celebratory";

export interface AvatarInput {
  state: AvatarState;
  /** Tone of the current reply; only shows while speaking. */
  emotion: Emotion;
  /** Mouth shape from the lip-sync timeline, or null to derive it from the audio level. */
  mouth: MouthShape | null;
  /** Loudness 0..1: Jarvis's own voice while speaking, the microphone while listening. */
  level: number;
  /** Pointer position relative to the stage centre, -1..1 on each axis; null to face the camera. */
  pointer: { x: number; y: number } | null;
  reducedMotion: boolean;
}

export interface AvatarPose {
  time: number;
  /** Sway x, sway y (image pixels), roll (radians), zoom. */
  head: [number, number, number, number];
  /** Yaw and pitch as parallax pixels. */
  turn: [number, number];
  breath: number;
  /** Open, wide, pucker, smile (-1..1). */
  mouth: [number, number, number, number];
  blink: [number, number];
  gaze: [number, number];
  /** Inner up, down, outer up left, outer up right. */
  brow: [number, number, number, number];
  pulse: number;
  listen: number;
  think: number;
  speak: number;
  alert: number;
  reveal: number;
  motion: number;
  energy: number;
}

/** Small deterministic generator, so behaviour can be replayed in tests. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Move toward a target with time constant tau (seconds), independent of frame rate. */
function approach(current: number, target: number, dt: number, tau: number): number {
  return current + (target - current) * (1 - Math.exp(-dt / Math.max(tau, 1e-4)));
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Slow organic drift built from sines that never line up. */
const drift = (t: number, a: number, b: number) => 0.6 * Math.sin(t * a + b) + 0.4 * Math.sin(t * a * 2.37 + b * 1.7);

const SMILE: Record<Emotion, number> = { neutral: 0.08, warm: 0.5, concerned: -0.3, celebratory: 0.85 };

export class AvatarDriver {
  readonly pose: AvatarPose = {
    time: 0, head: [0, 0, 0, 0], turn: [0, 0], breath: 0, mouth: [0, 0, 0, 0], blink: [0, 0], gaze: [0, 0],
    brow: [0, 0, 0, 0], pulse: 0, listen: 0, think: 0, speak: 0, alert: 0, reveal: 1, motion: 1, energy: 1,
  };

  private readonly rand: () => number;
  private t = 0;
  private state: AvatarState | null = null;
  private stateTime = 0;
  private nextBlink = 2;
  private blinkAt = -10;
  private blinksLeft = 0;
  private nextGlance = 4;
  private glanceUntil = 0;
  private glance: [number, number] = [0, 0];
  private nodAt = -10;
  private nextNod = 1.2;

  constructor(seed = 7) {
    this.rand = mulberry32(seed);
    this.nextBlink = 1.5 + this.rand() * 2;
  }

  /** Advance by dt seconds and return the pose (the same object every call). */
  step(dt: number, input: AvatarInput): AvatarPose {
    const p = this.pose;
    dt = Math.min(Math.max(dt, 0), 0.1);
    this.t += dt;
    const t = this.t;
    if (input.state !== this.state) {
      if (input.state === "greeting") p.reveal = 0;
      if (input.state === "listening") this.nextNod = t + 1.1;
      this.state = input.state;
      this.stateTime = 0;
    }
    this.stateTime += dt;
    const st = this.stateTime;
    const state = input.state;
    const calm = input.reducedMotion ? 0.2 : 1;
    const level = Math.min(1, Math.max(0, input.level));
    const speaking = state === "speaking";

    // ---- cross-fades between states ----------------------------------------------------
    p.listen = approach(p.listen, state === "listening" ? 1 : 0, dt, 0.2);
    p.think = approach(p.think, state === "thinking" ? 1 : 0, dt, 0.22);
    p.speak = approach(p.speak, speaking ? 1 : 0, dt, 0.18);
    p.alert = approach(p.alert, state === "error" ? 1 : 0, dt, 0.3);
    p.motion = approach(p.motion, input.reducedMotion ? 0 : 1, dt, 0.3);
    p.reveal = state === "greeting" ? Math.min(1, p.reveal + dt / 1.5) : approach(p.reveal, 1, dt, 0.25);
    const heard = speaking || state === "listening" ? level : 0;
    p.pulse = approach(p.pulse, heard, dt, heard > p.pulse ? 0.025 : 0.14);
    p.breath = Math.sin((t * Math.PI * 2) / 4.4) * (input.reducedMotion ? 0.5 : 1);

    // ---- blinking: every 3 to 6 seconds, sometimes twice ---------------------------------
    if (t >= this.nextBlink) {
      this.blinkAt = t;
      this.blinksLeft = this.rand() < 0.16 ? 1 : 0;
      this.nextBlink = t + (3 + this.rand() * 3) * (state === "thinking" ? 1.3 : 1);
    }
    let b = t - this.blinkAt;
    if (b > 0.24 && this.blinksLeft > 0) {
      this.blinksLeft -= 1;
      this.blinkAt = t;
      b = 0;
    }
    const lid = b < 0.07 ? smooth(0, 0.07, b) : b < 0.1 ? 1 : 1 - smooth(0.1, 0.22, b);

    // ---- targets for this state -------------------------------------------------------------
    const emotion = speaking ? input.emotion : "neutral";
    let smile = SMILE[emotion];
    let browInner = 0, browL = 0, browR = 0;
    const browDown = 0; // no state lowers the brows yet; the shader supports it
    let yaw = 0, pitch = 0, roll = 0, zoom = 0, swayX = 0, swayY = 0;
    let gazeX = 0, gazeY = 0;
    let energy = 1;
    const follow = input.pointer && !input.reducedMotion ? input.pointer : null;

    swayX = 1.5 * drift(t, 0.31, 1.3) * calm;
    swayY = 0.8 * drift(t, 0.27, 4.2) * calm - p.breath * 0.7;
    roll = 0.008 * drift(t, 0.23, 2.2) * calm;

    if (state === "idle" || state === "greeting") {
      yaw = 1.6 * drift(t, 0.19, 0.4) * calm + (follow ? follow.x * 7.5 : 0);
      pitch = 0.9 * drift(t, 0.17, 3.1) * calm + (follow ? follow.y * 4.5 : 0);
      if (follow) {
        gazeX = follow.x * 4;
        gazeY = follow.y * 2.4;
      } else {
        // an occasional glance to the side
        if (t >= this.nextGlance) {
          this.glance = [(this.rand() < 0.5 ? -1 : 1) * (2 + this.rand() * 1.6), (this.rand() - 0.5) * 1.6];
          this.glanceUntil = t + 0.6 + this.rand() * 0.5;
          this.nextGlance = t + 5 + this.rand() * 4;
        }
        if (t < this.glanceUntil && !input.reducedMotion) [gazeX, gazeY] = this.glance;
      }
      if (state === "greeting") {
        // a nod and a smile as the figure finishes materialising
        const k = smooth(1.3, 1.6, st) * (1 - smooth(2.3, 2.8, st));
        pitch += 6 * Math.sin(Math.min(1, Math.max(0, (st - 1.4) / 0.7)) * Math.PI) * calm;
        smile = 0.2 + 0.5 * k;
        browL = browR = 0.3 * k;
      }
    } else if (state === "listening") {
      // head tilted, eye contact, small nods
      roll += 0.034 * calm;
      zoom = 0.012 * calm;
      yaw = follow ? follow.x * 3 : 0;
      if (t >= this.nextNod) {
        this.nodAt = t;
        this.nextNod = t + 2.2 + this.rand() * 1.4;
      }
      const n = t - this.nodAt;
      pitch = n < 0.55 ? 5 * Math.sin((n / 0.55) * Math.PI) * calm : 0;
      browInner = 0.18;
      smile = 0.14;
    } else if (state === "thinking") {
      // eyes up and to the side, one brow raised
      yaw = 6.5 * calm + 1.2 * drift(t, 0.4, 1.0) * calm;
      pitch = -5.5 * calm;
      roll -= 0.014 * calm;
      gazeX = 3.3 + 0.5 * drift(t, 0.9, 0.3);
      gazeY = -2.8;
      browInner = 0.25;
      browL = 0.5;
      smile = 0;
    } else if (state === "speaking") {
      yaw = 3 * Math.sin(t * 0.9) * calm + (follow ? follow.x * 3 : 0);
      pitch = (level * 2.4 * Math.sin(t * 6.3) + 1.2 * Math.sin(t * 1.7)) * calm;
      const emphasis = smooth(0.55, 0.9, level);
      browL = browR = 0.3 * emphasis;
      if (emotion === "concerned") {
        browInner = 0.65;
        energy = 0.94;
      } else if (emotion === "celebratory") {
        browL = browR = 0.5;
        energy = 1.1;
      } else {
        energy = 1.04;
      }
    } else {
      // error: head down, a slow shake, apologetic brows
      pitch = 8 * calm;
      yaw = 5 * Math.sin(st * 3) * Math.exp(-st * 0.5) * calm;
      swayY += 4 * calm;
      gazeY = 2;
      browInner = 0.85;
      smile = -0.45;
    }

    // ---- mouth -----------------------------------------------------------------------------
    // An apology is still spoken: the mouth follows the voice in the error pose too.
    const target: MouthShape = speaking ? (input.mouth ?? levelToMouth(level, t)) : state === "error" && input.mouth ? input.mouth : CLOSED;
    p.mouth[0] = approach(p.mouth[0], target.open, dt, target.open > p.mouth[0] ? 0.038 : 0.06);
    p.mouth[1] = approach(p.mouth[1], target.wide, dt, 0.055);
    p.mouth[2] = approach(p.mouth[2], target.pucker, dt, 0.055);
    p.mouth[3] = approach(p.mouth[3], smile, dt, 0.25);

    // ---- ease everything else toward its target ---------------------------------------------
    const squint = Math.max(0, p.mouth[3]) * 0.16;
    p.blink[0] = p.blink[1] = Math.max(lid, squint);
    p.gaze[0] = approach(p.gaze[0], gazeX, dt, 0.06);
    p.gaze[1] = approach(p.gaze[1], gazeY, dt, 0.06);
    p.turn[0] = approach(p.turn[0], yaw, dt, 0.18);
    p.turn[1] = approach(p.turn[1], pitch, dt, 0.14);
    p.head[0] = approach(p.head[0], swayX, dt, 0.25);
    p.head[1] = approach(p.head[1], swayY, dt, 0.25);
    p.head[2] = approach(p.head[2], roll, dt, 0.3);
    p.head[3] = approach(p.head[3], zoom, dt, 0.35);
    p.brow[0] = approach(p.brow[0], browInner, dt, 0.16);
    p.brow[1] = approach(p.brow[1], browDown, dt, 0.16);
    p.brow[2] = approach(p.brow[2], browL, dt, 0.14);
    p.brow[3] = approach(p.brow[3], browR, dt, 0.14);
    p.energy = approach(p.energy, energy, dt, 0.3);
    p.time = t;
    return p;
  }
}

/** A uniform as three.js stores it: a number, or a vector with a set() method. */
interface Uniform<T> {
  value: T;
}
interface Settable {
  set: (...values: number[]) => unknown;
}

export interface PoseUniforms {
  uTime: Uniform<number>;
  uHead: Uniform<Settable>;
  uTurn: Uniform<Settable>;
  uBreath: Uniform<number>;
  uMouth: Uniform<Settable>;
  uBlink: Uniform<Settable>;
  uGaze: Uniform<Settable>;
  uBrow: Uniform<Settable>;
  uPulse: Uniform<number>;
  uListen: Uniform<number>;
  uThink: Uniform<number>;
  uSpeak: Uniform<number>;
  uAlert: Uniform<number>;
  uReveal: Uniform<number>;
  uMotion: Uniform<number>;
  uEnergy: Uniform<number>;
}

/** Copy a pose into the portrait shader's uniforms. */
export function applyPose(u: PoseUniforms, p: AvatarPose): void {
  u.uTime.value = p.time;
  u.uHead.value.set(...p.head);
  u.uTurn.value.set(...p.turn);
  u.uBreath.value = p.breath;
  u.uMouth.value.set(...p.mouth);
  u.uBlink.value.set(...p.blink);
  u.uGaze.value.set(...p.gaze);
  u.uBrow.value.set(...p.brow);
  u.uPulse.value = p.pulse;
  u.uListen.value = p.listen;
  u.uThink.value = p.think;
  u.uSpeak.value = p.speak;
  u.uAlert.value = p.alert;
  u.uReveal.value = p.reveal;
  u.uMotion.value = p.motion;
  u.uEnergy.value = p.energy;
}
