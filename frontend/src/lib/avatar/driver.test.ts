import { describe, expect, it } from "vitest";
import { applyPose, AvatarDriver, type AvatarInput, type AvatarPose, type AvatarState, type PoseUniforms } from "./driver";
import { VISEME_SHAPES } from "./lipsync";

const input = (over: Partial<AvatarInput> = {}): AvatarInput => ({ state: "idle", emotion: "neutral", mouth: null, level: 0, pointer: null, reducedMotion: false, ...over });

/** Run a driver for some seconds and hand every frame to `each`. */
function run(driver: AvatarDriver, seconds: number, inp: AvatarInput, fps = 60, each?: (p: AvatarPose) => void): AvatarPose {
  const frames = Math.round(seconds * fps);
  let pose = driver.pose;
  for (let i = 0; i < frames; i++) {
    pose = driver.step(1 / fps, inp);
    each?.(pose);
  }
  return pose;
}

describe("AvatarDriver", () => {
  it("replays exactly for the same seed and inputs", () => {
    const a = run(new AvatarDriver(3), 12, input());
    const b = run(new AvatarDriver(3), 12, input());
    expect(structuredClone(a)).toEqual(structuredClone(b));
  });

  it("cross-fades into each state and out of the others", () => {
    const flags: [AvatarState, keyof AvatarPose][] = [["listening", "listen"], ["thinking", "think"], ["speaking", "speak"], ["error", "alert"]];
    for (const [state, flag] of flags) {
      const d = new AvatarDriver();
      run(d, 1, input({ state: "idle" }));
      const p = run(d, 1.5, input({ state }));
      for (const [, other] of flags) {
        if (other === flag) expect(p[other], `${state}: ${String(other)}`).toBeGreaterThan(0.97);
        else expect(p[other], `${state}: ${String(other)}`).toBeLessThan(0.03);
      }
    }
  });

  it("does not depend on the frame rate", () => {
    const fast = run(new AvatarDriver(), 1, input({ state: "listening" }), 60);
    const slow = run(new AvatarDriver(), 1, input({ state: "listening" }), 30);
    expect(fast.listen).toBeCloseTo(slow.listen, 9);
    expect(fast.time).toBeCloseTo(slow.time, 9);
  });

  it("never jumps ahead after a stalled frame", () => {
    const d = new AvatarDriver();
    expect(d.step(5, input()).time).toBeCloseTo(0.1);
    expect(d.step(-1, input()).time).toBeCloseTo(0.1);
  });

  it("materialises once when greeting, then stays visible", () => {
    const d = new AvatarDriver();
    expect(d.step(1 / 60, input({ state: "greeting" })).reveal).toBeLessThan(0.05);
    expect(run(d, 0.75, input({ state: "greeting" })).reveal).toBeCloseTo(0.5, 1);
    expect(run(d, 1, input({ state: "greeting" })).reveal).toBe(1);
    expect(run(d, 1, input({ state: "idle" })).reveal).toBeCloseTo(1);
  });

  it("moves the mouth with the voice only while Jarvis talks", () => {
    const d = new AvatarDriver();
    const aa = VISEME_SHAPES.aa;
    let p = run(d, 0.4, input({ state: "speaking", mouth: aa, level: 0.5 }));
    expect(p.mouth[0]).toBeCloseTo(aa.open, 2);
    p = run(d, 0.5, input({ state: "idle", mouth: aa }));
    expect(p.mouth[0]).toBeLessThan(0.01);
    // No timeline: the audio level opens the mouth instead.
    p = run(d, 0.4, input({ state: "speaking", mouth: null, level: 0.8 }));
    expect(p.mouth[0]).toBeGreaterThan(0.5);
    // An apology is still spoken in the error pose.
    p = run(new AvatarDriver(), 0.4, input({ state: "error", mouth: aa }));
    expect(p.mouth[0]).toBeGreaterThan(0.8);
  });

  it("shows emotion only in speech", () => {
    const smile = (over: Partial<AvatarInput>) => run(new AvatarDriver(), 2, input(over)).mouth[3];
    expect(smile({ state: "speaking", emotion: "celebratory" })).toBeGreaterThan(0.8);
    expect(smile({ state: "speaking", emotion: "warm" })).toBeGreaterThan(0.4);
    expect(smile({ state: "speaking", emotion: "concerned" })).toBeLessThan(-0.2);
    expect(smile({ state: "idle", emotion: "celebratory" })).toBeLessThan(0.15);
    expect(smile({ state: "error" })).toBeLessThan(-0.3);
  });

  it("blinks every few seconds and keeps the eyes open in between", () => {
    const d = new AvatarDriver(11);
    const closedAt: number[] = [];
    let wasClosed = false;
    let openFrames = 0;
    let frames = 0;
    run(d, 60, input(), 60, (p) => {
      frames += 1;
      const closed = p.blink[0] > 0.9;
      if (closed && !wasClosed) closedAt.push(p.time);
      if (p.blink[0] < 0.1) openFrames += 1;
      wasClosed = closed;
    });
    expect(closedAt.length).toBeGreaterThanOrEqual(9);
    expect(closedAt.length).toBeLessThanOrEqual(26);
    expect(openFrames / frames).toBeGreaterThan(0.9);
    const gaps = closedAt.slice(1).map((t, i) => t - closedAt[i]!);
    // Longest pause between blinks stays near the 3 to 6 second rhythm.
    expect(Math.max(...gaps)).toBeLessThan(6.5);
  });

  it("looks at the pointer when idle", () => {
    const p = run(new AvatarDriver(), 1.5, input({ pointer: { x: 1, y: -0.5 } }));
    expect(p.gaze[0]).toBeCloseTo(4, 1);
    expect(p.gaze[1]).toBeCloseTo(-1.2, 1);
    expect(p.turn[0]).toBeGreaterThan(5);
  });

  it("looks up and away while thinking, and down when something failed", () => {
    const thinking = run(new AvatarDriver(), 2, input({ state: "thinking" }));
    expect(thinking.gaze[0]).toBeGreaterThan(2.5);
    expect(thinking.gaze[1]).toBeLessThan(-2);
    expect(thinking.turn[1]).toBeLessThan(-4);
    const failed = run(new AvatarDriver(), 2, input({ state: "error" }));
    expect(failed.turn[1]).toBeGreaterThan(6);
    expect(failed.brow[0]).toBeGreaterThan(0.7);
  });

  it("tilts and nods while listening", () => {
    const d = new AvatarDriver();
    let maxPitch = 0;
    const p = run(d, 8, input({ state: "listening", level: 0.3 }), 60, (pose) => {
      maxPitch = Math.max(maxPitch, pose.turn[1]);
    });
    expect(p.head[2]).toBeGreaterThan(0.02);
    expect(maxPitch).toBeGreaterThan(2.5);
    expect(p.pulse).toBeCloseTo(0.3, 1);
  });

  it("calms down for reduced motion", () => {
    const range = (reducedMotion: boolean) => {
      const d = new AvatarDriver(5);
      let max = 0;
      const p = run(d, 30, input({ reducedMotion, pointer: { x: 1, y: 1 } }), 60, (pose) => {
        max = Math.max(max, Math.abs(pose.turn[0]), Math.abs(pose.head[0]));
      });
      return { max, motion: p.motion, gaze: Math.abs(p.gaze[0]) };
    };
    const full = range(false);
    const calm = range(true);
    expect(calm.motion).toBeLessThan(0.01);
    expect(full.motion).toBeCloseTo(1);
    expect(calm.max).toBeLessThan(full.max * 0.25);
    // The pointer is not followed.
    expect(calm.gaze).toBeLessThan(0.1);
  });
});

describe("applyPose", () => {
  it("copies every value of the pose into the shader's uniforms", () => {
    const vec = () => {
      const value = { got: [] as number[], set: (...v: number[]) => void (value.got = v) };
      return { value };
    };
    const u = {
      uTime: { value: 0 }, uHead: vec(), uTurn: vec(), uBreath: { value: 0 }, uMouth: vec(), uBlink: vec(), uGaze: vec(), uBrow: vec(),
      uPulse: { value: 0 }, uListen: { value: 0 }, uThink: { value: 0 }, uSpeak: { value: 0 }, uAlert: { value: 0 }, uReveal: { value: 0 },
      uMotion: { value: 0 }, uEnergy: { value: 0 },
    };
    const pose = run(new AvatarDriver(), 3, input({ state: "speaking", level: 0.6, emotion: "warm" }));
    applyPose(u as unknown as PoseUniforms, pose);
    expect(u.uTime.value).toBe(pose.time);
    expect(u.uHead.value.got).toEqual(pose.head);
    expect(u.uTurn.value.got).toEqual(pose.turn);
    expect(u.uMouth.value.got).toEqual(pose.mouth);
    expect(u.uBlink.value.got).toEqual(pose.blink);
    expect(u.uGaze.value.got).toEqual(pose.gaze);
    expect(u.uBrow.value.got).toEqual(pose.brow);
    expect(u.uSpeak.value).toBe(pose.speak);
    expect(u.uEnergy.value).toBe(pose.energy);
    expect(u.uReveal.value).toBe(pose.reveal);
    expect(u.uMotion.value).toBe(pose.motion);
  });
});
