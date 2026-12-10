// Jarvis's face from the owner's own photo.
//
// The owner marks both eyes and the middle of the mouth. The photo is then lined up with the built-in
// portrait (those three points land on the portrait's own eyes and mouth), drawn in its hologram style,
// and blended into its scene: the panels, badge, halo and chest emblem stay, the face and shoulders become
// the owner's. Because the eyes and mouth sit exactly where the portrait's did, the living portrait's
// blinking, lip sync and gaze work on the result unchanged. Everything here runs in the browser; only the
// finished picture is sent to the owner's server.

import { PORTRAIT_SIZE } from "./portrait-shader";

export type Point = readonly [number, number];
export interface Marks {
  /** The eye on the left of the picture (the owner's right eye). */
  eyeL: Point;
  eyeR: Point;
  mouth: Point;
}

/** Where the built-in portrait has them, in its own pixels (831 x 1233). Kept in step with the shader. */
export const ANCHORS: Marks = { eyeL: [348, 447], eyeR: [486, 448], mouth: [414, 604] };
const HEAD_C: Point = [414, 430];
const HEAD_R: Point = [178, 268];
/** The face itself (brows to chin), always kept whatever its colour. */
const FACE_C: Point = [417, 520];
const FACE_R: Point = [118, 150];

const DEEP = [0.006, 0.05, 0.12];
const BASE = [0.07, 0.42, 0.95];
const GLOW = [0.52, 0.87, 1.0];
const WHITE = [0.86, 0.97, 1.0];

/** The affine map [a, b, c, d, e, f] (x' = a x + c y + e, y' = b x + d y + f) taking three points onto three others. */
export function affineFrom3(src: readonly [Point, Point, Point], dst: readonly [Point, Point, Point]): [number, number, number, number, number, number] {
  const [[x1, y1], [x2, y2], [x3, y3]] = src;
  const det = x1 * (y2 - y3) - x2 * (y1 - y3) + x3 * (y1 - y2);
  if (Math.abs(det) < 1e-6) throw new Error("The three marks are on one line.");
  const solve = (v1: number, v2: number, v3: number): [number, number, number] => [
    (v1 * (y2 - y3) - v2 * (y1 - y3) + v3 * (y1 - y2)) / det,
    (x1 * (v2 - v3) - x2 * (v1 - v3) + x3 * (v1 - v2)) / det,
    (x1 * (y2 * v3 - y3 * v2) - x2 * (y1 * v3 - y3 * v1) + x3 * (y1 * v2 - y2 * v1)) / det,
  ];
  const [a, c, e] = solve(dst[0][0], dst[1][0], dst[2][0]);
  const [b, d, f] = solve(dst[0][1], dst[1][1], dst[2][1]);
  return [a, b, c, d, e, f];
}

export function apply(m: readonly number[], [x, y]: Point): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** Whether three marks describe a face the right way up: eyes apart and side by side, the mouth below them. */
export function marksProblem(m: Marks): string | null {
  const dx = m.eyeR[0] - m.eyeL[0];
  const dy = m.eyeR[1] - m.eyeL[1];
  const apart = Math.hypot(dx, dy);
  if (apart < 12) return "Put the two eye marks on the two eyes.";
  if (dx <= 0) return "The eye marks are the wrong way round: the left mark goes on the eye on the left of the picture.";
  if (Math.abs(dy) > apart * 0.6) return "The face is tilted too far. Use a photo where the head is upright.";
  const mid: Point = [(m.eyeL[0] + m.eyeR[0]) / 2, (m.eyeL[1] + m.eyeR[1]) / 2];
  // How far below the line through the eyes the mouth sits, in eye widths.
  const below = ((m.mouth[0] - mid[0]) * -dy + (m.mouth[1] - mid[1]) * dx) / (apart * apart);
  if (below < 0.6 || below > 2.0) return "Put the mouth mark on the middle of the mouth, below the eyes.";
  return null;
}

/** First guesses for a photo of width w and height h: a head-and-shoulders picture, face near the middle. */
export function guessMarks(w: number, h: number): Marks {
  const unit = Math.min(w, h * 0.8) * 0.09;
  const cx = w / 2;
  const cy = h * 0.4;
  return { eyeL: [cx - unit, cy], eyeR: [cx + unit, cy], mouth: [cx, cy + unit * 2.3] };
}

const mix = (a: number[], b: number[], t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** A brightness from 0 to 1 as a colour of the hologram: deep blue in the shadows, glowing in the light. */
export function ramp(t: number): number[] {
  if (t < 0.45) return mix(DEEP, BASE, t / 0.45);
  if (t < 0.85) return mix(BASE, GLOW, (t - 0.45) / 0.4);
  return mix(GLOW, WHITE, (t - 0.85) / 0.15);
}

/** How much of the owner shows at a point of the portrait (its own pixels): head, neck and shoulders. */
export function figureMask(x: number, y: number, fit = 1): number {
  const ex = (x - HEAD_C[0]) / (HEAD_R[0] * fit);
  const ey = (y - HEAD_C[1]) / (HEAD_R[1] * fit);
  const head = 1 - smooth(0.82, 1.08, Math.hypot(ex, ey));
  const dx = Math.abs(x - HEAD_C[0]);
  const neck = (1 - smooth(92 * fit, 140 * fit, dx)) * smooth(600, 700, y);
  const shoulders = smooth(-40, 60, y - (720 + 0.38 * dx)) * (1 - smooth(330, 415, dx));
  const body = Math.max(neck, shoulders) * (1 - 0.45 * smooth(860, 1233, y));
  return Math.max(head, body);
}

/**
 * The photo with its edges faded out, and the colour of its backdrop: the average of a band around its
 * border, where a head-and-shoulders photo shows mostly background.
 */
function featheredPhoto(photo: CanvasImageSource, [w, h]: Point): { canvas: HTMLCanvasElement; backdrop: [number, number, number] } {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("This browser cannot draw pictures.");
  g.drawImage(photo, 0, 0, w, h);
  const band = Math.max(4, Math.round(Math.min(w, h) * 0.04));
  const sample = (x: number, y: number, sw: number, sh: number) => g.getImageData(x, y, Math.max(1, sw), Math.max(1, sh)).data;
  const sums = [0, 0, 0];
  let count = 0;
  for (const d of [sample(0, 0, w, band), sample(0, 0, band, h * 0.6), sample(w - band, 0, band, h * 0.6)]) {
    for (let i = 0; i < d.length; i += 4) {
      sums[0] += d[i];
      sums[1] += d[i + 1];
      sums[2] += d[i + 2];
      count++;
    }
  }
  g.globalCompositeOperation = "destination-in";
  const fade = Math.max(8, Math.min(w, h) * 0.06);
  const edges: [number, number, number, number][] = [[0, 0, fade, 0], [w, 0, w - fade, 0], [0, 0, 0, fade], [0, h, 0, h - fade]];
  for (const [x0, y0, x1, y1] of edges) {
    const grad = g.createLinearGradient(x0, y0, x1, y1);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(0,0,0,1)");
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  }
  g.globalCompositeOperation = "source-over";
  return { canvas: c, backdrop: [sums[0] / count, sums[1] / count, sums[2] / count] };
}

export interface Rendered {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

/**
 * Draw the owner's photo into the built-in scene. `base` is the built-in portrait, `photo` the owner's
 * picture with `marks` in its own pixels; `width` is the size of the result (its height follows the
 * portrait's shape). `fit` makes the head outline larger or smaller for hair and ears.
 */
export function renderFace(base: CanvasImageSource, photo: CanvasImageSource, photoSize: Point, marks: Marks, width: number, fit = 1): Rendered {
  const [pw, ph] = PORTRAIT_SIZE;
  const s = width / pw;
  const height = Math.round(ph * s);
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("This browser cannot draw pictures.");
  ctx.drawImage(base, 0, 0, width, height);
  const scene = ctx.getImageData(0, 0, width, height);

  // The photo, its edges faded so it never ends in a hard line, lined up with the portrait.
  const soft = featheredPhoto(photo, photoSize);
  const layer = document.createElement("canvas");
  layer.width = width;
  layer.height = height;
  const lctx = layer.getContext("2d", { willReadFrequently: true });
  if (!lctx) throw new Error("This browser cannot draw pictures.");
  const m = affineFrom3([marks.eyeL, marks.eyeR, marks.mouth], [ANCHORS.eyeL, ANCHORS.eyeR, ANCHORS.mouth]);
  lctx.imageSmoothingQuality = "high";
  lctx.setTransform(m[0] * s, m[1] * s, m[2] * s, m[3] * s, m[4] * s, m[5] * s);
  lctx.drawImage(soft.canvas, 0, 0, photoSize[0], photoSize[1]);
  const person = lctx.getImageData(0, 0, width, height).data;
  const backdrop = soft.backdrop;

  // Brightness of the photo and where it is the owner.
  const n = width * height;
  const lum = new Float32Array(n);
  const mask = new Float32Array(n);
  const geo = new Float32Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const x = (i % width) / s;
    const y = Math.floor(i / width) / s;
    const a = person[i * 4 + 3] / 255;
    const r = person[i * 4], g = person[i * 4 + 1], b = person[i * 4 + 2];
    lum[i] = (0.25 * r + 0.6 * g + 0.15 * b) / 255;
    // Away from the face itself, what looks like the photo's backdrop is the backdrop: it gives way to the scene.
    const away = Math.hypot((x - FACE_C[0]) / (FACE_R[0] * fit), (y - FACE_C[1]) / (FACE_R[1] * fit));
    const like = smooth(0.09, 0.26, Math.hypot(r - backdrop[0], g - backdrop[1], b - backdrop[2]) / 441);
    const keep = Math.max(1 - smooth(0.85, 1.05, away), 0.12 + 0.88 * like);
    geo[i] = figureMask(x, y, fit) * a;
    mask[i] = geo[i] * keep;
    if (mask[i] > 0.6) hist[Math.round(lum[i] * 255)]++;
  }
  // Stretch the owner's own range of light to the full ramp, whatever the photo's exposure.
  const total = hist.reduce((t, v) => t + v, 0);
  const pct = (q: number) => {
    let seen = 0;
    for (let v = 0; v < 256; v++) {
      seen += hist[v];
      if (seen >= total * q) return v / 255;
    }
    return 1;
  };
  const lo = total ? pct(0.02) : 0;
  const hi = Math.max(lo + 0.1, total ? pct(0.985) : 1);

  const px = scene.data;
  const eyes = [ANCHORS.eyeL, ANCHORS.eyeR].map(([x, y]) => [x * s, y * s]);
  for (let i = 0; i < n; i++) {
    const k = mask[i];
    // The built-in figure gives way wherever the owner's figure goes, even where the photo shows backdrop.
    const hide = 0.72 * geo[i];
    if (k <= 0.002 && hide <= 0.002) {
      continue;
    }
    const xi = i % width;
    const yi = (i - xi) / width;
    // Outlines glow, like the wireframe of the original.
    const l = (j: number) => lum[Math.min(n - 1, Math.max(0, j))];
    const gx = l(i - width + 1) + 2 * l(i + 1) + l(i + width + 1) - l(i - width - 1) - 2 * l(i - 1) - l(i + width - 1);
    const gy = l(i + width - 1) + 2 * l(i + width) + l(i + width + 1) - l(i - width - 1) - 2 * l(i - width) - l(i - width + 1);
    const edge = smooth(0.08, 0.5, Math.hypot(gx, gy));
    const t = Math.pow(Math.min(1, Math.max(0, (lum[i] - lo) / (hi - lo))), 0.92);
    const c = ramp(t);
    const scan = 0.9 + 0.1 * Math.cos((yi / s) * Math.PI * 0.8);
    let glow = 0;
    for (const [ex, ey] of eyes) {
      const d = Math.hypot(xi - ex, yi - ey) / (9 * s);
      glow += Math.exp(-d * d) * 0.28;
    }
    const rim = 4 * k * (1 - k) * 0.22;
    for (let ch = 0; ch < 3; ch++) {
      const sceneV = px[i * 4 + ch] / 255;
      const own = (c[ch] * scan + GLOW[ch] * (edge * 0.5 + glow + rim)) * 0.94;
      // The scene's circuitry still shows faintly through the figure.
      const v = sceneV * (1 - Math.max(0.9 * k, hide)) + own * k + sceneV * 0.12 * k;
      px[i * 4 + ch] = Math.round(Math.min(1, v) * 255);
    }
  }
  ctx.putImageData(scene, 0, 0);
  return { canvas: out, width, height };
}

/** The finished picture as a file the server accepts: WebP where the browser can write it, PNG otherwise. */
export async function encode(r: Rendered): Promise<Blob> {
  const blob = await new Promise<Blob | null>((done) => r.canvas.toBlob(done, "image/webp", 0.9));
  if (blob && blob.type === "image/webp") return blob;
  const png = await new Promise<Blob | null>((done) => r.canvas.toBlob(done, "image/png"));
  if (!png) throw new Error("This browser could not save the picture.");
  return png;
}

/** Where the face the owner chose is drawn from. */
export function faceSources(prefs: { face?: string; face_version?: string } | undefined): { full: string; small: string } {
  if (prefs?.face === "photo" && prefs.face_version) {
    const url = `/api/settings/face?v=${encodeURIComponent(prefs.face_version)}`;
    return { full: url, small: url };
  }
  return { full: "/avatar/jarvis-portrait.webp", small: "/avatar/jarvis-portrait-sm.webp" };
}

/** Whether this browser can write WebP; without it the picture is made at the portrait's own size as PNG. */
export function canWriteWebp(): boolean {
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  return c.toDataURL("image/webp").startsWith("data:image/webp");
}
