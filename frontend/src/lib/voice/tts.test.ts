import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { estimateSpeechSeconds } from "../avatar/lipsync";
import { SentenceChunker, Speaker } from "./tts";

describe("SentenceChunker", () => {
  it("releases a sentence once the next one has started", () => {
    const c = new SentenceChunker();
    expect(c.push("I checked your inbox and found nine messages.")).toEqual([]);
    expect(c.push(" The")).toEqual(["I checked your inbox and found nine messages."]);
    expect(c.push(" most urgent is from Maria.")).toEqual([]);
    expect(c.flush()).toBe("The most urgent is from Maria.");
    expect(c.flush()).toBe("");
  });

  it("keeps short sentences together so the voice does not stutter", () => {
    const c = new SentenceChunker();
    // "Done." alone is too short to be worth a separate breath, and so is "Here is your day."
    expect(c.push("Done. Good morning, Alex. Here is your day. Next")).toEqual(["Done. Good morning, Alex."]);
    expect(c.flush()).toBe("Here is your day. Next");
  });

  it("gives the same sentences however the text is cut up on the way in", () => {
    const text = "You have five meetings today, the first at half past nine. Maria needs your sign-off by 17:00, and it is still open. I suggest starting there: say draft a reply and I will prepare one.";
    const whole = new SentenceChunker();
    const a = [...whole.push(text), whole.flush()];
    for (const size of [1, 3, 7, 20]) {
      const c = new SentenceChunker();
      const b: string[] = [];
      for (let i = 0; i < text.length; i += size) b.push(...c.push(text.slice(i, i + size)));
      b.push(c.flush());
      expect(b, `pieces of ${size}`).toEqual(a);
    }
    expect(a).toHaveLength(3);
    expect(a.join(" ")).toBe(text);
  });

  it("does not split a number at its decimal point", () => {
    const c = new SentenceChunker();
    const out = [...c.push("Your deep work took about 1.5 hours a day. That is up. "), c.flush()].filter(Boolean);
    expect(out[0]).toBe("Your deep work took about 1.5 hours a day.");
  });

  it("treats a line break as the end of a sentence", () => {
    const c = new SentenceChunker();
    expect(c.push("Top priorities\nFinish the deck")).toEqual(["Top priorities"]);
    expect(c.flush()).toBe("Finish the deck");
  });
});

describe("Speaker without any voice on the device", () => {
  const events = () => {
    const log: string[] = [];
    return {
      log,
      handlers: {
        onSentence: (t: string) => void log.push(`sentence:${t}`),
        onSpeaking: (on: boolean) => void log.push(`speaking:${on}`),
        onNote: (n: string | null) => void log.push(`note:${n}`),
      },
    };
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("still paces captions and lip sync, sentence by sentence", async () => {
    const { log, handlers } = events();
    const s = new Speaker(handlers);
    const first = "Good morning, Alex.";
    const second = "You have five meetings today.";
    s.say(first);
    s.say(second);
    expect(s.speaking).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(log).toEqual(["speaking:true", `sentence:${first}`, "note:This device has no voice available. Captions only."]);

    // The mouth moves during the sentence.
    let opened = 0;
    const length = estimateSpeechSeconds(first);
    for (let t = 0; t < length - 0.15; t += 0.03) {
      await vi.advanceTimersByTimeAsync(30);
      if ((s.mouth()?.open ?? 0) > 0.2) opened += 1;
    }
    expect(opened).toBeGreaterThan(5);
    expect(s.level()).toBeGreaterThanOrEqual(0);

    await vi.advanceTimersByTimeAsync(400);
    expect(log).toContain(`sentence:${second}`);
    expect(s.speaking).toBe(true);
    await vi.advanceTimersByTimeAsync(estimateSpeechSeconds(second) * 1000 + 200);
    expect(s.speaking).toBe(false);
    expect(log[log.length - 1]).toBe("speaking:false");
    expect(s.spoken).toBeCloseTo(length + estimateSpeechSeconds(second), 1);
    expect(s.mouth()).toBeNull();
  });

  it("stops at once and forgets what was queued", async () => {
    const { log, handlers } = events();
    const s = new Speaker(handlers);
    s.say("This is the first of several long sentences in an answer.");
    s.say("This one must never be spoken.");
    await vi.advanceTimersByTimeAsync(500);
    s.stop();
    expect(s.speaking).toBe(false);
    const after = log.length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(log).toHaveLength(after);
    expect(log.some((l) => l.includes("never be spoken"))).toBe(false);
    expect(log[log.length - 1]).toBe("speaking:false");
  });

  it("holds its place while paused", async () => {
    const { log, handlers } = events();
    const s = new Speaker(handlers);
    const text = "Maria needs your sign-off on the contract renewal today.";
    const length = estimateSpeechSeconds(text) * 1000;
    s.say(text);
    await vi.advanceTimersByTimeAsync(length / 2);
    s.pause();
    expect(s.isPaused).toBe(true);
    const frozen = s.mouth();
    await vi.advanceTimersByTimeAsync(30000);
    expect(s.speaking).toBe(true);
    expect(s.mouth()).toEqual(frozen);
    expect(s.level()).toBe(0);
    s.resume();
    await vi.advanceTimersByTimeAsync(length / 2 - 200);
    expect(s.speaking).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(s.speaking).toBe(false);
    expect(log.filter((l) => l === "speaking:false")).toHaveLength(1);
  });

  it("speaks faster when the rate is raised", async () => {
    const { handlers } = events();
    const s = new Speaker(handlers);
    s.rate = 2;
    const text = "This sentence takes half the time at double speed.";
    s.say(text);
    await vi.advanceTimersByTimeAsync((estimateSpeechSeconds(text) / 2) * 1000 + 100);
    expect(s.speaking).toBe(false);
  });

  it("ignores empty text", () => {
    const { log, handlers } = events();
    const s = new Speaker(handlers);
    s.say("   \n ");
    expect(s.speaking).toBe(false);
    expect(log).toEqual([]);
  });
});
