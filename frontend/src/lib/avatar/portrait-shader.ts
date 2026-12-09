// Jarvis portrait shader.
//
// The owner supplied a hologram image and asked for it to be Jarvis. This shader brings that
// single image to life: the mouth opens for lip sync, the eyelids blink, the eyes follow the
// pointer, the head sways and turns by depth parallax, and the rings, circuitry and chest
// emblem pulse with the voice. Every landmark below is measured in pixels of the original
// image (831 x 1233); the texture can be any size with the same framing.
//
// The module has no dependencies, so it can also be loaded by a bare page when tuning the look.

export const PORTRAIT_SIZE: readonly [number, number] = [831, 1233];

/** How much of the figure a stage shows. */
export type FrameMode = "stage" | "bust" | "face";

export const PORTRAIT_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const PORTRAIT_FRAGMENT = /* glsl */ `
precision highp float;

varying vec2 vUv;

uniform sampler2D uMap;
uniform float uAspect;   // canvas width / height
uniform vec3 uFrame;     // centre x, centre y, visible height (image pixels)
uniform float uTime;
uniform vec4 uHead;      // sway x, sway y (px), roll (rad), zoom
uniform vec2 uTurn;      // yaw, pitch: parallax in pixels at unit depth
uniform float uBreath;   // -1..1
uniform vec4 uMouth;     // open, wide, pucker, smile (-1..1)
uniform vec2 uBlink;     // image-left eye, image-right eye
uniform vec2 uGaze;      // px
uniform vec4 uBrow;      // inner up, down, outer up (left), outer up (right)
uniform float uPulse;    // voice level 0..1
uniform float uListen;
uniform float uThink;
uniform float uSpeak;
uniform float uAlert;
uniform float uReveal;   // 0 = not materialised, 1 = fully present
uniform float uMotion;   // 0 = reduced motion
uniform float uEnergy;

const vec2 SIZE = vec2(831.0, 1233.0);
const vec2 HEAD_C = vec2(414.0, 430.0);
const vec2 HEAD_R = vec2(178.0, 268.0);
const vec2 NECK = vec2(415.0, 760.0);
const vec2 NOSE = vec2(417.0, 505.0);
const vec2 EYE_L = vec2(348.0, 447.0);
const vec2 EYE_R = vec2(486.0, 448.0);
const vec2 MOUTH = vec2(414.0, 604.0);
const float MOUTH_HW = 62.0;
const vec2 EMBLEM = vec2(406.0, 1096.0);
const vec2 EMBLEM2 = vec2(596.0, 982.0);
const vec2 HALO = vec2(420.0, 392.0);
const vec2 BADGE = vec2(675.0, 190.0);
const vec3 GLOW = vec3(0.52, 0.87, 1.0);
const vec3 BASE = vec3(0.07, 0.42, 0.95);
const vec3 DEEP = vec3(0.006, 0.05, 0.12);
const float TAU = 6.2831853;

float hash11(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float gauss(vec2 p, vec2 c, float r) { vec2 d = (p - c) / r; return exp(-dot(d, d)); }
vec2 rot(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
float ell(vec2 p, vec2 c, vec2 r) { return length((p - c) / r); }

float headMask(vec2 p) { return 1.0 - smoothstep(0.93, 1.3, ell(p, HEAD_C, HEAD_R)); }

// Height of the surface toward the viewer; zero at the silhouette so a turn keeps the outline.
float depth(vec2 p) {
  float e = ell(p, HEAD_C, HEAD_R);
  float d = (1.0 - smoothstep(0.5, 1.2, e)) * (0.6 + 0.4 * sqrt(max(0.0, 1.0 - 0.7 * e * e)));
  vec2 n = (p - NOSE) / vec2(27.0, 52.0);
  d += 0.36 * exp(-dot(n, n));
  d += 0.14 * smoothstep(720.0, 900.0, p.y);
  return d;
}

float figure(vec2 p) {
  float head = 1.0 - smoothstep(0.98, 1.05, ell(p, HEAD_C, HEAD_R));
  float dx = abs(p.x - 415.0);
  float torso = smoothstep(-10.0, 14.0, p.y - (735.0 + 0.35 * dx));
  float neck = (1.0 - smoothstep(100.0, 124.0, dx)) * smoothstep(650.0, 700.0, p.y);
  return max(head, max(torso, neck));
}

// The closed lip line in the image: the corners sit a little higher than the centre.
float lipLine(float x) {
  float u = clamp((x - MOUTH.x) / MOUTH_HW, -1.0, 1.0);
  return MOUTH.y - 8.0 * u * u;
}
float lipProfile(float x) {
  float u = (x - MOUTH.x) / MOUTH_HW;
  return pow(max(0.0, 1.0 - u * u), 0.62);
}
// How far the lower face drops at source point s when the jaw opens by "open" pixels.
float jawField(vec2 s, float open) {
  float d = max(s.y - lipLine(s.x), 0.0);
  float bell = exp(-pow((s.x - MOUTH.x) / 100.0, 2.0));
  float fade = 1.0 - smoothstep(700.0, 778.0, s.y);
  return open * mix(lipProfile(s.x), bell, smoothstep(0.0, 48.0, d)) * fade;
}
// How far the upper lip lifts.
float lipField(vec2 s, float lift) {
  float d = max(lipLine(s.x) - s.y, 0.0);
  return lift * lipProfile(s.x) * (1.0 - smoothstep(0.0, 34.0, d));
}

float arcs(float a, float n, float duty, float spin) {
  float f = fract(a / TAU * n + spin);
  float w = fwidth(a / TAU * n) * 1.2;
  return smoothstep(0.0, w, f) * (1.0 - smoothstep(duty, duty + w, f));
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec2 p = uFrame.xy + vec2(ndc.x * uAspect, -ndc.y) * uFrame.z * 0.5;
  float aa = max(fwidth(p.y), 1e-3);
  vec2 gx = dFdx(p) / SIZE, gy = dFdy(p) / SIZE;
  float t = uTime;

  // A brief tear across the picture when something goes wrong.
  float tear = step(0.93, hash21(vec2(floor(p.y / 22.0), floor(t * 9.0)))) * uAlert * uMotion;
  p.x += (hash21(vec2(floor(p.y / 22.0), floor(t * 9.0) + 3.0)) - 0.5) * 14.0 * tear;

  // ---- pose: undo, in reverse order, what the figure has done ---------------------------
  vec2 q = p;
  float body = smoothstep(690.0, 860.0, q.y) * (1.0 - smoothstep(1160.0, 1233.0, q.y));
  q.y += uBreath * 1.5 * body;
  vec2 qb = q;                                   // body space: moves with the breath only
  float hm = headMask(q);
  vec2 unposed = NECK + rot(q - uHead.xy - NECK, -uHead.z) / (1.0 + uHead.w);
  q = mix(q, unposed, hm);
  q -= depth(q) * uTurn;

  // ---- expression: small displacement fields around the brows and mouth corners ---------
  vec2 v = vec2(0.0);
  float browY = -7.0 * uBrow.x + 5.0 * uBrow.y;
  v += vec2(2.5 * uBrow.y, browY) * gauss(q, vec2(385.0, 399.0), 24.0);
  v += vec2(-2.5 * uBrow.y, browY) * gauss(q, vec2(452.0, 399.0), 24.0);
  v += vec2(0.0, -6.0 * uBrow.z + 2.0 * uBrow.y) * gauss(q, vec2(322.0, 396.0), 26.0);
  v += vec2(0.0, -6.0 * uBrow.w + 2.0 * uBrow.y) * gauss(q, vec2(514.0, 394.0), 26.0);
  vec2 corner = vec2(-7.0 * uMouth.y + 12.0 * uMouth.z, -6.5 * uMouth.w);
  v += corner * gauss(q, vec2(352.0, 597.0), 30.0);
  v += vec2(-corner.x, corner.y) * gauss(q, vec2(476.0, 597.0), 30.0);
  float cheek = -2.6 * max(uMouth.w, 0.0);
  v.y += cheek * (gauss(q, vec2(322.0, 540.0), 46.0) + gauss(q, vec2(508.0, 540.0), 46.0));
  q -= v;

  // ---- mouth: the lower face drops, the upper lip lifts, and the gap shows the inside ----
  float open = uMouth.x * 24.0;
  float down = open * 0.84, lift = open * 0.16;
  float yl = lipLine(q.x);
  float k = lipProfile(q.x);
  float yTop = yl - lift * k, yBot = yl + down * k;
  vec2 s = q;
  if (q.y >= yBot) {
    float sy = q.y - jawField(q, down);
    sy = q.y - jawField(vec2(q.x, sy), down);
    sy = q.y - jawField(vec2(q.x, sy), down);
    s.y = max(sy, yl);
  } else if (q.y <= yTop) {
    float sy = q.y + lipField(q, lift);
    sy = q.y + lipField(vec2(q.x, sy), lift);
    s.y = min(sy, yl);
  } else {
    s.y = yl;
  }
  float gap = yBot - yTop;
  float inside = clamp(min(q.y - yTop, yBot - q.y) / aa + 0.5, 0.0, 1.0) * clamp(gap / (aa * 1.5), 0.0, 1.0);

  vec3 col = textureGrad(uMap, vec2(s.x / SIZE.x, 1.0 - s.y / SIZE.y), gx, gy).rgb;

  if (inside > 0.0) {
    float u = (q.x - MOUTH.x) / MOUTH_HW;
    float vv = clamp((q.y - yTop) / max(gap, 1e-3), 0.0, 1.0);
    vec3 cavity = DEEP * 0.55;
    float teethH = min(7.0, gap * 0.5);
    float teeth = (1.0 - smoothstep(teethH - 1.5, teethH + 0.5, q.y - yTop)) * (1.0 - smoothstep(0.62, 0.9, abs(u))) * smoothstep(2.5, 7.0, gap);
    float between = 0.82 + 0.18 * smoothstep(0.03, 0.16, abs(fract(q.x / 9.6 + 0.62) - 0.5));
    cavity = mix(cavity, mix(BASE, GLOW, 0.55) * 0.5 * between, teeth);
    float tongue = smoothstep(0.5, 1.0, vv) * (1.0 - smoothstep(0.25, 0.85, abs(u))) * smoothstep(8.0, 15.0, gap);
    cavity += BASE * 0.16 * tongue;
    cavity *= 0.6 + 0.4 * smoothstep(0.0, 0.3, vv);
    col = mix(col, cavity, inside);
  }

  // ---- eyes: the lid closes over the eye; the gaze slides the iris inside the opening ---
  for (int i = 0; i < 2; i++) {
    vec2 E = i == 0 ? EYE_L : EYE_R;
    float blink = i == 0 ? uBlink.x : uBlink.y;
    float u = (q.x - E.x) / 23.5;
    float kk = pow(max(0.0, 1.0 - u * u), 0.9);
    float yU = E.y - 10.0 * kk, yLo = E.y + 9.5 * kk;
    float yB = E.y - 34.0;
    if (abs(u) < 1.0 && q.y > yB && q.y < yLo + 2.0) {
      float yC = mix(yU, yLo - 0.5, blink);
      vec2 sLid = q;
      if (q.y > yC - 5.0) sLid.y = q.y - (yC - yU);
      else sLid.y = yB + (q.y - yB) * ((yU - 5.0) - yB) / max((yC - 5.0) - yB, 1.0);
      sLid.y = min(sLid.y, yU);
      float within = smoothstep(0.0, 3.0, q.y - yU) * smoothstep(0.0, 3.0, yLo - q.y) * (1.0 - smoothstep(0.72, 1.0, abs(u)));
      vec2 sEye = q - uGaze * within;
      float lid = 1.0 - smoothstep(yC - aa, yC + aa, q.y);
      vec3 cLid = textureGrad(uMap, vec2(sLid.x / SIZE.x, 1.0 - sLid.y / SIZE.y), gx, gy).rgb;
      vec3 cEye = textureGrad(uMap, vec2(sEye.x / SIZE.x, 1.0 - sEye.y / SIZE.y), gx, gy).rgb;
      // the eye is a light source: it brightens with the voice and dims as the lid closes
      cEye += GLOW * (0.16 * uSpeak * uPulse + 0.08 * uThink) * within;
      // a closed lid is lit only by the face around it
      cLid *= mix(1.0, 0.62, blink * smoothstep(yU - 6.0, yU + 2.0, q.y));
      col = mix(cEye, cLid, lid);
    }
    col *= 1.0 - 0.42 * blink * gauss(q, E, 30.0);
  }

  // ---- light: energy running through the figure -------------------------------------------
  float lum = dot(col, vec3(0.2, 0.55, 0.25));
  float lines = smoothstep(0.3, 0.72, lum);
  float fig = figure(p);
  float wave = pow(0.5 + 0.5 * sin(s.y * 0.05 - t * 2.4 + sin(s.x * 0.021) * 3.0), 7.0);
  col += col * lines * wave * (0.32 + 0.3 * uSpeak * uPulse) * fig * uMotion;

  float sweep = fract(t / mix(7.5, 2.4, uThink));
  float bandY = mix(110.0, 1190.0, sweep);
  float band = exp(-pow((p.y - bandY) / 11.0, 2.0)) * uMotion;
  col += col * band * (0.3 + 0.6 * uThink) + GLOW * band * 0.012;

  // ---- chest emblem: the voice lives here ------------------------------------------------
  vec2 de = qb - EMBLEM;
  float re = length(de), ae = atan(de.y, de.x);
  float beat = 0.5 + 0.5 * sin(t * 1.7);
  col += col * exp(-pow(re / 64.0, 2.0)) * (0.1 + 0.12 * beat * uMotion + 0.75 * uPulse * max(uSpeak, uListen * 0.6));
  col += GLOW * exp(-pow(re / 20.0, 2.0)) * (0.05 + 0.5 * uPulse * uSpeak);
  float ringA = (1.0 - smoothstep(0.9, 0.9 + aa, abs(re - 101.0))) * arcs(ae, 3.0, 0.62, t * 0.05 * uMotion);
  float ringB = (1.0 - smoothstep(0.7, 0.7 + aa, abs(re - 109.0))) * arcs(ae, 48.0, 0.42, -t * 0.02 * uMotion);
  col += GLOW * (ringA * 0.3 + ringB * 0.16) * (0.55 + 0.45 * uSpeak);
  // voice bars around the emblem
  float nb = 84.0;
  float bi = floor((ae / TAU + 0.5) * nb), bf = fract((ae / TAU + 0.5) * nb);
  float tick = t * 11.0;
  float lvl = mix(hash21(vec2(bi, floor(tick))), hash21(vec2(bi, floor(tick) + 1.0)), fract(tick));
  float voice = max(uSpeak, uListen) * (0.12 + 0.88 * uPulse);
  float barLen = 2.0 + 26.0 * lvl * voice;
  float barW = fwidth(bf) * 1.2;
  float bar = smoothstep(0.3 - barW, 0.3, bf) * (1.0 - smoothstep(0.7, 0.7 + barW, bf));
  bar *= smoothstep(115.0 - aa, 115.0, re) * (1.0 - smoothstep(115.0 + barLen, 115.0 + barLen + aa, re));
  col += mix(BASE, GLOW, 0.7) * bar * 0.62 * max(uSpeak, uListen);
  // rings leaving the emblem while Jarvis speaks
  for (int i = 0; i < 2; i++) {
    float ph = fract(t * 0.7 + float(i) * 0.5);
    float rr = mix(120.0, 215.0, ph);
    col += GLOW * (1.0 - smoothstep(1.0, 1.0 + aa * 1.5, abs(re - rr))) * (1.0 - ph) * 0.42 * uSpeak * uPulse * uMotion;
  }
  vec2 d2 = qb - EMBLEM2;
  float r2 = length(d2), a2 = atan(d2.y, d2.x);
  col += col * exp(-pow(r2 / 40.0, 2.0)) * (0.08 + 0.16 * (0.5 + 0.5 * sin(t * 2.3 + 1.0)) * uMotion + 0.3 * uThink);
  col += GLOW * (1.0 - smoothstep(0.8, 0.8 + aa, abs(r2 - 70.0))) * arcs(a2, 4.0, 0.5, -t * 0.09 * uMotion - uThink * t * 0.5) * 0.3;

  // ---- instruments behind the figure -----------------------------------------------------
  float back = 1.0 - fig;
  vec2 dh = p - HALO;
  float rh = length(dh), ah = atan(dh.y, dh.x);
  float above = 1.0 - smoothstep(660.0, 760.0, p.y);
  float haloA = (1.0 - smoothstep(0.8, 0.8 + aa, abs(rh - 297.0))) * arcs(ah, 5.0, 0.55, t * 0.018 * uMotion);
  float haloB = (1.0 - smoothstep(0.6, 0.6 + aa, abs(rh - 306.0))) * arcs(ah, 90.0, 0.35, -t * 0.006 * uMotion);
  col += GLOW * (haloA * 0.34 + haloB * 0.16) * back * above * (0.7 + 0.6 * uListen);
  // thinking: two comets chase each other round the halo
  float c1 = pow(fract(ah / TAU - t * 0.42), 7.0) * (1.0 - smoothstep(1.6, 1.6 + aa, abs(rh - 297.0)));
  float c2 = pow(fract(-ah / TAU - t * 0.3 + 0.4), 9.0) * (1.0 - smoothstep(1.2, 1.2 + aa, abs(rh - 318.0)));
  col += GLOW * (c1 + c2 * 0.7) * uThink * back * above * 1.1;
  // listening: sound arriving from outside in
  for (int i = 0; i < 3; i++) {
    float ph = fract(t * 0.5 + float(i) / 3.0);
    float rr = mix(372.0, 318.0, ph);
    float ripple = (1.0 - smoothstep(1.0, 1.0 + aa * 1.5, abs(rh - rr))) * sin(ph * 3.14159);
    col += GLOW * ripple * 0.3 * uListen * (0.35 + 0.65 * uPulse) * back * above * uMotion;
  }
  vec2 db = p - BADGE;
  float rb = length(db), ab = atan(db.y, db.x);
  col += GLOW * (1.0 - smoothstep(0.7, 0.7 + aa, abs(rb - 121.0))) * arcs(ab, 36.0, 0.3, t * 0.03 * uMotion) * 0.22;
  col += col * exp(-pow(rb / 95.0, 2.0)) * 0.1 * (0.5 + 0.5 * sin(t * 1.1)) * uMotion;
  // panels in the background tick over now and then
  float cell = hash21(floor(p / vec2(58.0, 24.0)) + floor(t * 1.4) * 7.0);
  col *= 1.0 + back * 0.1 * smoothstep(0.86, 0.98, cell) * uMotion;

  // ---- materialise -------------------------------------------------------------------------
  float front = mix(1290.0, -60.0, uReveal);
  float shown = smoothstep(front - 6.0, front + 30.0, p.y);
  float edge = exp(-pow((p.y - front) / 9.0, 2.0)) * (1.0 - step(0.999, uReveal));
  col = col * mix(0.07, 1.0, shown) * mix(0.35, 1.0, smoothstep(0.0, 0.9, uReveal)) + GLOW * edge * 0.5;

  // ---- trouble: the hologram runs amber ----------------------------------------------------
  float grey = dot(col, vec3(0.25, 0.6, 0.15));
  vec3 amber = vec3(1.0, 0.5, 0.2) * grey * 1.35;
  col = mix(col, amber, uAlert * 0.82);
  col *= 1.0 - uAlert * 0.12 * step(0.5, hash11(floor(t * 14.0))) * uMotion;

  // ---- the photo's edges dissolve into a matching backdrop ---------------------------------
  vec2 inset = min(p, SIZE - p);
  float inImage = smoothstep(0.0, 84.0, inset.x) * smoothstep(0.0, 22.0, inset.y);
  vec3 bg = mix(vec3(0.004, 0.028, 0.068), vec3(0.008, 0.085, 0.19), 0.75 * smoothstep(-200.0, 1300.0, p.y));
  vec2 gd = abs(fract(p / 66.0 + 0.5) - 0.5) * 66.0;
  bg += BASE * 0.07 * (1.0 - smoothstep(0.5, 0.5 + aa, min(gd.x, gd.y)));
  bg += BASE * 0.1 * (1.0 - smoothstep(0.8, 0.8 + aa, abs(rh - 520.0))) + BASE * 0.07 * (1.0 - smoothstep(0.8, 0.8 + aa, abs(rh - 700.0)));
  // On a wide stage the photo's own background carries on to both sides, out of focus:
  // mirrored at the edge, blurred, dimmed, and thinning out with distance.
  vec2 mir = vec2(abs(p.x), p.y);
  if (mir.x > SIZE.x) mir.x = 2.0 * SIZE.x - mir.x;
  mir = clamp(mir, vec2(3.0), SIZE - 3.0);
  float beyond = max(max(-p.x, p.x - SIZE.x), 0.0);
  float lod = log2(float(textureSize(uMap, 0).x) / SIZE.x) + 4.3;
  vec3 far = textureLod(uMap, vec2(mir.x / SIZE.x, 1.0 - mir.y / SIZE.y), lod).rgb;
  float keep = (1.0 - smoothstep(30.0, 620.0, beyond)) * mix(1.0, 0.45, smoothstep(500.0, 780.0, p.y)) * smoothstep(-60.0, 10.0, p.y);
  bg += far * 0.6 * keep;
  bg = mix(bg, vec3(1.0, 0.5, 0.2) * dot(bg, vec3(0.25, 0.6, 0.15)) * 1.3, uAlert * 0.82);
  col = mix(bg * mix(0.3, 1.0, uReveal), col, inImage);

  float vig = 1.0 - 0.38 * pow(length(ndc * vec2(0.82, 0.74)), 2.6);
  col *= vig * uEnergy;
  gl_FragColor = vec4(col, 1.0);
}
`;

// Starting values for every uniform except the texture.
export function portraitUniforms() {
  return {
    uAspect: { value: 1 },
    uFrame: { value: [415, 616, 1233] },
    uTime: { value: 0 },
    uHead: { value: [0, 0, 0, 0] },
    uTurn: { value: [0, 0] },
    uBreath: { value: 0 },
    uMouth: { value: [0, 0, 0, 0] },
    uBlink: { value: [0, 0] },
    uGaze: { value: [0, 0] },
    uBrow: { value: [0, 0, 0, 0] },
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

// Which part of the image a stage of the given size shows: [centre x, centre y, visible height].
// "stage" keeps the whole figure; "bust" suits short, wide stages; "face" is for the small tile.
export function portraitFrame(width: number, height: number, mode: FrameMode): [number, number, number] {
  const aspect = width / Math.max(height, 1);
  if (mode === "face") return [415, 452, 660];
  // A short strip (the drawer tile): the whole head with room above it for the status line.
  if (height < 300 && mode !== "stage") return [415, 545, 1060];
  if (mode === "bust" || height < 430) return [415, 548, Math.max(940, 860 / Math.max(aspect, 0.5))];
  // Tall stages: show everything; if the stage is narrower than the image, fit the width.
  const fitWidth = 800 / aspect;
  return [415, 610, Math.max(1190, fitWidth)];
}
