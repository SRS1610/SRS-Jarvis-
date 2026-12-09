import { describe, expect, it } from "vitest";
import {
  alignmentToCues, CLOSED, estimateSpeechSeconds, fitCues, levelToMouth, sampleMouth, textToCues, VISEME_SHAPES, wordsToCues, wordToVisemes,
  type Cue,
} from "./lipsync";

const end = (c: Cue) => c.t + c.d;

describe("wordToVisemes", () => {
  it("maps letters to mouth shapes and holds doubled letters once", () => {
    expect(wordToVisemes("hello")).toEqual(["E", "nn", "O"]);
  });

  it("drops a silent final e, but not in short words", () => {
    expect(wordToVisemes("make")).toEqual(["PP", "aa", "kk"]);
    expect(wordToVisemes("the")).toEqual(["TH", "E"]);
  });

  it("softens c before e, i and y", () => {
    expect(wordToVisemes("city")).toEqual(["SS", "I", "DD", "I"]);
    expect(wordToVisemes("cat")[0]).toBe("kk");
  });

  it("reads digits as words and ignores accents and punctuation", () => {
    expect(wordToVisemes("7")).toEqual(["SS", "E", "FF", "E", "nn"]);
    expect(wordToVisemes("café!")).toEqual(wordToVisemes("cafe"));
    expect(wordToVisemes("…")).toEqual([]);
  });

  it("opens the mouth for every vowel, whatever the language", () => {
    for (const word of ["mañana", "über", "salamat", "bonjour"]) {
      const open = wordToVisemes(word).filter((v) => VISEME_SHAPES[v].open >= 0.3);
      expect(open.length, word).toBeGreaterThan(0);
    }
  });
});

describe("textToCues", () => {
  it("gives cues in order that never overlap", () => {
    const cues = textToCues("I checked your inbox: nine messages need a reply, from Maria and others.");
    expect(cues.length).toBeGreaterThan(20);
    expect(cues[0]!.t).toBeCloseTo(0.06);
    for (let i = 1; i < cues.length; i++) expect(cues[i]!.t).toBeGreaterThanOrEqual(end(cues[i - 1]!) - 1e-9);
  });

  it("pauses longer after a sentence than after a comma, and longer after a comma than a space", () => {
    const startOfTwo = (text: string) => {
      const cues = textToCues(text);
      const one = wordToVisemes("one").length;
      return cues[one]!.t - end(cues[one - 1]!);
    };
    expect(startOfTwo("one. two")).toBeCloseTo(0.32);
    expect(startOfTwo("one, two")).toBeCloseTo(0.17);
    expect(startOfTwo("one two")).toBeCloseTo(0.035);
  });

  it("estimates a natural speaking rate", () => {
    expect(estimateSpeechSeconds("")).toBe(0);
    // About 150 words a minute: 30 words take between 8 and 16 seconds.
    const thirty = Array.from({ length: 30 }, (_, i) => ["meeting", "plan", "reply", "today", "focus"][i % 5]).join(" ");
    const seconds = estimateSpeechSeconds(thirty);
    expect(seconds).toBeGreaterThan(8);
    expect(seconds).toBeLessThan(16);
  });
});

describe("fitCues", () => {
  it("stretches a timeline to end at the given time and keeps the shapes", () => {
    const cues = textToCues("Good morning, Alex.");
    const fitted = fitCues(cues, 3);
    expect(end(fitted[fitted.length - 1]!)).toBeCloseTo(3);
    expect(fitted.map((c) => c.v)).toEqual(cues.map((c) => c.v));
  });

  it("leaves the timeline alone when there is nothing to fit", () => {
    const cues = textToCues("Hello");
    expect(fitCues([], 2)).toEqual([]);
    expect(fitCues(cues, 0)).toBe(cues);
  });
});

describe("timed words", () => {
  it("fills each word's time span with that word's shapes", () => {
    const cues = wordsToCues([
      { text: "Good", start: 0.1, end: 0.4 },
      { text: "—", start: 0.4, end: 0.5 },
      { text: "morning", start: 0.5, end: 1.0 },
      { text: "broken", start: 2, end: 2 },
    ]);
    const good = wordToVisemes("Good").length;
    expect(cues).toHaveLength(good + wordToVisemes("morning").length);
    expect(cues[0]!.t).toBeCloseTo(0.1);
    expect(end(cues[good - 1]!)).toBeCloseTo(0.4);
    expect(cues[good]!.t).toBeCloseTo(0.5);
    expect(end(cues[cues.length - 1]!)).toBeCloseTo(1.0);
  });

  it("groups the provider's character timestamps into words", () => {
    const chars = [..."Hi you"];
    const starts = [0, 0.1, 0.2, 0.3, 0.4, 0.5];
    const ends = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6];
    const cues = alignmentToCues(chars, starts, ends);
    const hi = wordToVisemes("Hi").length;
    expect(cues[0]!.t).toBeCloseTo(0);
    expect(end(cues[hi - 1]!)).toBeCloseTo(0.2);
    expect(cues[hi]!.t).toBeCloseTo(0.3);
    expect(end(cues[cues.length - 1]!)).toBeCloseTo(0.6);
  });
});

describe("sampleMouth", () => {
  const cues = textToCues("Maria needs your sign-off on the contract renewal today. I suggest starting there.");

  it("returns the shape of the cue that covers the time", () => {
    for (const c of cues) expect(sampleMouth(cues, c.t + c.d / 2)).toBe(VISEME_SHAPES[c.v]);
  });

  it("closes the mouth before, between and after cues", () => {
    expect(sampleMouth(cues, 0)).toBe(CLOSED);
    expect(sampleMouth(cues, end(cues[cues.length - 1]!) + 0.01)).toBe(CLOSED);
    const gap = cues.findIndex((c, i) => i > 0 && c.t - end(cues[i - 1]!) > 0.2);
    expect(gap).toBeGreaterThan(0);
    expect(sampleMouth(cues, cues[gap]!.t - 0.1)).toBe(CLOSED);
    expect(sampleMouth([], 1)).toBe(CLOSED);
  });
});

describe("levelToMouth", () => {
  it("opens with loudness and stays within range", () => {
    expect(levelToMouth(0, 1).open).toBe(0);
    expect(levelToMouth(-1, 1).open).toBe(0);
    expect(levelToMouth(5, 1).open).toBe(1);
    expect(levelToMouth(0.6, 1).open).toBeGreaterThan(levelToMouth(0.2, 1).open);
    for (let t = 0; t < 3; t += 0.13) {
      const m = levelToMouth(0.7, t);
      expect(m.wide).toBeGreaterThanOrEqual(0);
      expect(m.pucker).toBeGreaterThanOrEqual(0);
      expect(m.wide).toBeLessThanOrEqual(m.open);
      expect(m.pucker).toBeLessThanOrEqual(m.open);
    }
  });
});
