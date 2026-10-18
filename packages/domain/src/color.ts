/**
 * Colour maths shared by the palette contrast check
 * (`packages/ui/scripts/check-contrast.ts`) and the guest page accent
 * (`storefront-theme.ts`): OKLCH ⇄ sRGB, WCAG 2.x contrast and OKLab ΔE,
 * optionally under a colour-vision-deficiency simulation. Pure numbers, no
 * dependencies, browser-safe.
 */

export type Rgb = [number, number, number];

/** An OKLCH colour as numbers: L 0–1, C ≥ 0, H in degrees 0–360. */
export interface Oklch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

/** oklch(L C H) → linear sRGB, unclipped (components may leave 0–1). */
export function oklchToLinearRaw(L: number, C: number, H: number): Rgb {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** oklch(L C H) → linear sRGB, gamut-clipped. */
export function oklchToLinear(L: number, C: number, H: number): Rgb {
  return oklchToLinearRaw(L, C, H).map((x) => Math.min(1, Math.max(0, x))) as Rgb;
}

/** Whether oklch(L C H) is inside the sRGB gamut (with a hair of tolerance). */
export function inSrgbGamut(L: number, C: number, H: number): boolean {
  return oklchToLinearRaw(L, C, H).every((x) => x >= -1e-4 && x <= 1 + 1e-4);
}

/** The largest chroma ≤ `C` that keeps oklch(L · H) inside sRGB. */
export function clampChroma(L: number, C: number, H: number): number {
  if (inSrgbGamut(L, C, H)) return C;
  let lo = 0;
  let hi = C;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (inSrgbGamut(L, mid, H)) lo = mid;
    else hi = mid;
  }
  return lo;
}

export const srgbEncode = (x: number): number =>
  x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
export const srgbDecode = (x: number): number =>
  x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;

/** Parse `oklch(L C H)` or `oklch(L C H / a)`; alpha is ignored. */
export function parseOklch(value: string): [number, number, number] {
  const m = /oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(value);
  if (!m) throw new Error(`Not an oklch() colour: ${value}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** An `oklch(…)` string → linear sRGB (clipped). */
export function toLinear(value: string): Rgb {
  return oklchToLinear(...parseOklch(value));
}

/** Linear sRGB → `#rrggbb`. */
export function linearToHex(rgb: Rgb): string {
  return `#${rgb
    .map((x) =>
      Math.round(srgbEncode(Math.min(1, Math.max(0, x))) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/** An `oklch(…)` string → `#rrggbb`. */
export function toHex(value: string): string {
  return linearToHex(toLinear(value));
}

/** `#rrggbb` (case-insensitive) → linear sRGB, or null for anything else. */
export function hexToLinear(hex: string): Rgb | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return null;
  return [m[1], m[2], m[3]].map((p) => srgbDecode(parseInt(p, 16) / 255)) as Rgb;
}

/** WCAG relative luminance of a linear sRGB colour. */
export const relativeLuminance = ([r, g, b]: Rgb): number =>
  0.2126 * r + 0.7152 * g + 0.0722 * b;

/** WCAG 2.x contrast ratio between two linear sRGB colours. */
export function contrastLinear(a: Rgb, b: Rgb): number {
  const x = relativeLuminance(a);
  const y = relativeLuminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** WCAG 2.x contrast ratio between two `oklch(…)` strings. */
export function contrast(a: string, b: string): number {
  return contrastLinear(toLinear(a), toLinear(b));
}

/** WCAG 2.x contrast ratio between two OKLCH colours (clipped to sRGB). */
export function contrastOklch(a: Oklch, b: Oklch): number {
  return contrastLinear(oklchToLinear(a.l, a.c, a.h), oklchToLinear(b.l, b.c, b.h));
}

/** Linear sRGB → OKLab. */
export function linearToOklab([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Linear sRGB → OKLCH (hue 0 for greys). */
export function linearToOklch(rgb: Rgb): Oklch {
  const [L, a, b] = linearToOklab(rgb);
  const c = Math.hypot(a, b);
  let h = c < 1e-4 ? 0 : (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c, h };
}

/*
 * Machado, Oliveira & Fernandes (2009), severity 1.0, applied to linear sRGB:
 * how the colour reads to someone with no L, M or S cone response.
 */
export const CVD_MATRICES: Readonly<Record<string, readonly (readonly number[])[]>> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

function simulate(rgb: Rgb, matrix: readonly (readonly number[])[] | null): Rgb {
  if (!matrix) return rgb;
  // The matrices are defined on gamma-encoded values in the paper's code;
  // applying them in linear light is the common, slightly stricter choice.
  return matrix.map((row) =>
    Math.min(1, Math.max(0, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2])),
  ) as Rgb;
}

/** Perceptual distance (ΔE in OKLab) between two linear sRGB colours. */
export function distanceLinear(a: Rgb, b: Rgb, vision: string | null = null): number {
  const m = vision ? (CVD_MATRICES[vision] ?? null) : null;
  const x = linearToOklab(simulate(a, m));
  const y = linearToOklab(simulate(b, m));
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** Perceptual distance (ΔE in OKLab) between two `oklch(…)` strings, optionally under a CVD simulation. */
export function distance(a: string, b: string, vision: string | null = null): number {
  return distanceLinear(toLinear(a), toLinear(b), vision);
}
