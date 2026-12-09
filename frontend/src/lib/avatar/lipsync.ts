// Lip sync: turn text and speech timing into mouth shapes.
//
// Three sources, best first:
//   1. character timestamps from the speech provider (ElevenLabs "alignment"),
//   2. word boundaries reported by the browser's speech synthesis,
//   3. no timing at all: a timeline estimated from the text, or the audio level.
// All three produce the same thing: a list of cues the avatar samples every frame.

export interface MouthShape {
  /** Jaw opening, 0 (closed) to 1. */
  open: number;
  /** Lips stretched sideways, as in "ee". */
  wide: number;
  /** Lips rounded and pushed forward, as in "oo". */
  pucker: number;
}

export type Viseme = "sil" | "PP" | "FF" | "TH" | "DD" | "kk" | "CH" | "SS" | "nn" | "RR" | "aa" | "E" | "I" | "O" | "U";

export interface Cue {
  /** Start time in seconds. */
  t: number;
  /** Duration in seconds. */
  d: number;
  v: Viseme;
}

export const VISEME_SHAPES: Record<Viseme, MouthShape> = {
  sil: { open: 0, wide: 0, pucker: 0 },
  PP: { open: 0, wide: 0, pucker: 0.1 },
  FF: { open: 0.1, wide: 0.15, pucker: 0 },
  TH: { open: 0.2, wide: 0.1, pucker: 0 },
  DD: { open: 0.26, wide: 0.15, pucker: 0 },
  kk: { open: 0.3, wide: 0.1, pucker: 0 },
  CH: { open: 0.24, wide: 0, pucker: 0.5 },
  SS: { open: 0.14, wide: 0.45, pucker: 0 },
  nn: { open: 0.22, wide: 0.1, pucker: 0 },
  RR: { open: 0.26, wide: 0, pucker: 0.4 },
  aa: { open: 0.95, wide: 0.15, pucker: 0 },
  E: { open: 0.5, wide: 0.55, pucker: 0 },
  I: { open: 0.3, wide: 0.7, pucker: 0 },
  O: { open: 0.62, wide: 0, pucker: 0.65 },
  U: { open: 0.3, wide: 0, pucker: 0.95 },
};

export const CLOSED: MouthShape = VISEME_SHAPES.sil;

const VOWELS = new Set<Viseme>(["aa", "E", "I", "O", "U"]);

/** How long each viseme lasts at a natural speaking rate. */
function baseDuration(v: Viseme): number {
  if (VOWELS.has(v)) return 0.092;
  if (v === "PP") return 0.066;
  return 0.058;
}

// Letter groups, longest first. Good enough for English; other languages degrade gracefully
// because every vowel still opens the mouth.
const GROUPS: [string, Viseme[]][] = [
  ["tch", ["CH"]], ["igh", ["aa", "I"]], ["eau", ["O"]],
  ["th", ["TH"]], ["sh", ["CH"]], ["ch", ["CH"]], ["ph", ["FF"]], ["wh", ["U"]], ["qu", ["kk", "U"]],
  ["ck", ["kk"]], ["ng", ["nn"]], ["dg", ["CH"]], ["gh", []], ["kn", ["nn"]], ["wr", ["RR"]],
  ["oo", ["U"]], ["ee", ["I"]], ["ea", ["I"]], ["ou", ["aa", "U"]], ["ow", ["O"]], ["ai", ["E"]], ["ay", ["E"]],
  ["ei", ["E"]], ["ey", ["E"]], ["oa", ["O"]], ["oi", ["O", "I"]], ["oy", ["O", "I"]], ["au", ["O"]], ["aw", ["O"]],
  ["ie", ["I"]], ["ue", ["U"]], ["er", ["RR"]], ["ir", ["RR"]], ["ur", ["RR"]], ["ar", ["aa", "RR"]], ["or", ["O", "RR"]],
];

const SINGLE: Record<string, Viseme[]> = {
  a: ["aa"], e: ["E"], i: ["I"], o: ["O"], u: ["U"], y: ["I"],
  b: ["PP"], p: ["PP"], m: ["PP"], f: ["FF"], v: ["FF"], t: ["DD"], d: ["DD"], n: ["nn"], l: ["nn"],
  k: ["kk"], g: ["kk"], c: ["kk"], q: ["kk"], x: ["kk", "SS"], s: ["SS"], z: ["SS"], r: ["RR"], w: ["U"], j: ["CH"], h: [],
};

const DIGITS: Record<string, string> = {
  "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four", "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine",
};

/** The visemes of one word, in order. */
export function wordToVisemes(raw: string): Viseme[] {
  let word = raw.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  word = word.replace(/[0-9]/g, (d) => DIGITS[d] ?? "");
  word = word.replace(/[^a-z]/g, "");
  if (!word) return [];
  // A final "e" is usually silent ("make", "time"), but not in short words ("the", "me").
  if (word.length > 3 && word.endsWith("e") && !/[aeiou]e$/.test(word.slice(-2)) && !word.endsWith("le")) word = word.slice(0, -1);
  const out: Viseme[] = [];
  let i = 0;
  while (i < word.length) {
    let matched = false;
    for (const [letters, visemes] of GROUPS) {
      if (word.startsWith(letters, i)) {
        out.push(...visemes);
        i += letters.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    const ch = word[i]!;
    const next = word[i + 1] ?? "";
    if (ch === "c" && "eiy".includes(next) && next !== "") out.push("SS");
    else out.push(...(SINGLE[ch] ?? []));
    i += 1;
  }
  // Collapse immediate repeats ("ll", "ss") into one longer hold.
  return out.filter((v, k) => k === 0 || v !== out[k - 1]);
}

function pauseAfter(token: string): number {
  if (/[.!?]["')\]]?$/.test(token)) return 0.32;
  if (/[,;:]$/.test(token) || /[—–]/.test(token)) return 0.17;
  return 0.035;
}

/** A timeline estimated from the text alone, at a natural speaking rate. */
export function textToCues(text: string): Cue[] {
  const cues: Cue[] = [];
  let t = 0.06;
  for (const token of text.split(/\s+/).filter(Boolean)) {
    for (const v of wordToVisemes(token)) {
      const d = baseDuration(v);
      cues.push({ t, d, v });
      t += d;
    }
    t += pauseAfter(token);
  }
  return cues;
}

/** Seconds a text takes to say, by the same estimate as textToCues. */
export function estimateSpeechSeconds(text: string): number {
  const cues = textToCues(text);
  const last = cues[cues.length - 1];
  return last ? last.t + last.d + 0.1 : 0;
}

/** Stretch or squeeze a timeline so it ends at the given time. */
export function fitCues(cues: Cue[], seconds: number): Cue[] {
  const last = cues[cues.length - 1];
  if (!last || seconds <= 0) return cues;
  const k = seconds / (last.t + last.d);
  return cues.map((c) => ({ t: c.t * k, d: c.d * k, v: c.v }));
}

export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

/** Cues from word timings: each word's visemes share that word's time span. */
export function wordsToCues(words: TimedWord[]): Cue[] {
  const cues: Cue[] = [];
  for (const w of words) {
    const visemes = wordToVisemes(w.text);
    if (!visemes.length || w.end <= w.start) continue;
    const total = visemes.reduce((sum, v) => sum + baseDuration(v), 0);
    let t = w.start;
    for (const v of visemes) {
      const d = (baseDuration(v) / total) * (w.end - w.start);
      cues.push({ t, d, v });
      t += d;
    }
  }
  return cues;
}

/** Cues from per-character timestamps (the alignment the speech provider returns). */
export function alignmentToCues(chars: string[], starts: number[], ends: number[]): Cue[] {
  const words: TimedWord[] = [];
  let text = "";
  let start = 0;
  let end = 0;
  const flush = () => {
    if (text.trim()) words.push({ text, start, end });
    text = "";
  };
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i] ?? "";
    if (/\s/.test(ch)) {
      flush();
      continue;
    }
    if (!text) start = starts[i] ?? end;
    text += ch;
    end = ends[i] ?? start;
  }
  flush();
  return wordsToCues(words);
}

/** The mouth shape a timeline asks for at time t (seconds). Closed outside every cue. */
export function sampleMouth(cues: Cue[], t: number): MouthShape {
  // Cues are in time order; a binary search keeps this cheap for long replies.
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cues[mid]!;
    if (t < c.t) hi = mid - 1;
    else if (t >= c.t + c.d) lo = mid + 1;
    else return VISEME_SHAPES[c.v];
  }
  return CLOSED;
}

/** A plausible mouth shape when only the loudness of the audio is known. */
export function levelToMouth(level: number, t: number): MouthShape {
  const open = Math.min(1, Math.pow(Math.max(0, level) * 1.25, 0.9));
  return {
    open,
    wide: open * (0.18 + 0.3 * Math.max(0, Math.sin(t * 7.3))),
    pucker: open * 0.3 * Math.max(0, Math.sin(t * 4.1 + 2)),
  };
}
