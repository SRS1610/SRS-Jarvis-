import { describe, expect, it } from "vitest";
import { ANCHORS, affineFrom3, apply, faceSources, figureMask, guessMarks, marksProblem, ramp, type Marks } from "./face";
import { PORTRAIT_FRAGMENT } from "./portrait-shader";

const photo: Marks = { eyeL: [700, 330], eyeR: [830, 335], mouth: [760, 470] };

describe("lining the photo up with the portrait", () => {
  it("puts the owner's eyes and mouth exactly where the portrait has them", () => {
    const m = affineFrom3([photo.eyeL, photo.eyeR, photo.mouth], [ANCHORS.eyeL, ANCHORS.eyeR, ANCHORS.mouth]);
    for (const key of ["eyeL", "eyeR", "mouth"] as const) {
      const [x, y] = apply(m, photo[key]);
      expect(x).toBeCloseTo(ANCHORS[key][0], 6);
      expect(y).toBeCloseTo(ANCHORS[key][1], 6);
    }
  });

  it("uses the same landmarks as the living portrait's shader", () => {
    expect(PORTRAIT_FRAGMENT).toContain(`EYE_L = vec2(${ANCHORS.eyeL[0]}.0, ${ANCHORS.eyeL[1]}.0)`);
    expect(PORTRAIT_FRAGMENT).toContain(`EYE_R = vec2(${ANCHORS.eyeR[0]}.0, ${ANCHORS.eyeR[1]}.0)`);
    expect(PORTRAIT_FRAGMENT).toContain(`MOUTH = vec2(${ANCHORS.mouth[0]}.0, ${ANCHORS.mouth[1]}.0)`);
  });

  it("refuses three marks on one line", () => {
    expect(() => affineFrom3([[0, 0], [1, 1], [2, 2]], [ANCHORS.eyeL, ANCHORS.eyeR, ANCHORS.mouth])).toThrow();
  });
});

describe("checking the marks", () => {
  it("accepts an upright face and the first guesses", () => {
    expect(marksProblem(photo)).toBeNull();
    expect(marksProblem(guessMarks(2000, 1333))).toBeNull();
    expect(marksProblem(guessMarks(800, 1200))).toBeNull();
  });
  it("says what is wrong", () => {
    expect(marksProblem({ ...photo, eyeL: photo.eyeR, eyeR: photo.eyeL })).toMatch(/wrong way round/);
    expect(marksProblem({ ...photo, mouth: [760, 300] })).toMatch(/mouth/);
    expect(marksProblem({ ...photo, eyeR: [702, 331] })).toMatch(/two eyes/);
    expect(marksProblem({ eyeL: [700, 300], eyeR: [720, 420], mouth: [650, 400] })).toMatch(/tilted/);
  });
});

describe("the hologram look", () => {
  it("runs from deep blue in the shadows to near white in the light", () => {
    const dark = ramp(0);
    const light = ramp(1);
    expect(dark[2]).toBeLessThan(0.2);
    expect(light[0]).toBeGreaterThan(0.8);
    for (let t = 0; t < 1; t += 0.05) expect(ramp(t + 0.05)[1]).toBeGreaterThanOrEqual(ramp(t)[1]);
  });
  it("shows the owner's head and shoulders and keeps the scene around them", () => {
    expect(figureMask(...ANCHORS.eyeL)).toBe(1);
    expect(figureMask(...ANCHORS.mouth)).toBe(1);
    expect(figureMask(414, 1000)).toBeGreaterThan(0.5); // chest
    expect(figureMask(40, 200)).toBe(0); // panels top left
    expect(figureMask(675, 190)).toBe(0); // the JARVIS badge
    expect(figureMask(414 + 200, 430, 1.3)).toBeGreaterThan(figureMask(414 + 200, 430, 1)); // a larger outline for hair
  });
});

it("draws the face the owner chose", () => {
  expect(faceSources(undefined).full).toBe("/avatar/jarvis-portrait.webp");
  expect(faceSources({ face: "photo" }).full).toBe("/avatar/jarvis-portrait.webp"); // nothing saved yet
  expect(faceSources({ face: "photo", face_version: "abc" })).toEqual({ full: "/api/settings/face?v=abc", small: "/api/settings/face?v=abc" });
  expect(faceSources({ face: "builtin", face_version: "abc" }).small).toBe("/avatar/jarvis-portrait-sm.webp");
});
