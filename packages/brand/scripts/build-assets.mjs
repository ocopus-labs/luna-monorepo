#!/usr/bin/env node
/**
 * Luna's logo files, drawn from code so they stay exact (2026-10-13 logo
 * sheet, docs/brand/luna-brand-identity.png). The sheet's printed SVG is an
 * image render and isn't used; the mark is redrawn here.
 *
 *   pnpm --filter @ocopus/brand assets
 *
 * then commit `assets/`. Writes:
 *
 * - mark.svg: the mark alone, `currentColor`, 64 × 64.
 * - wordmark.svg: "luna" in Comfortaa Bold (OFL, assets/fonts/OFL.txt),
 *   outlined, `currentColor`. No font is needed to show it.
 * - logo-horizontal-light.svg / -dark.svg: the lockup, mark in Lime, word in
 *   Ink (for light grounds) or Chalk (for dark grounds). Mark and word only,
 *   no tagline.
 * - favicon.svg: Ink mark on a Lime tile (the sheet's small sizes).
 * - app-icon.svg: 1024, Lime mark on an Ink rounded tile.
 * - app-icon-maskable.svg: 1024, full-bleed Ink, the mark inside the 80 %
 *   safe circle.
 * - png/: favicon 16/32 + favicon.ico (16, 32, 48), apple-touch-icon 180,
 *   icon 192/512, maskable 192/512, monochrome 96/512, the email header mark
 *   and the 1200 × 630 OG image.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import opentype from 'opentype.js';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const ASSETS = join(here, '../assets');
const PNG = join(ASSETS, 'png');

/** The sheet's palette (BRAND.colors in src/index.ts). */
const INK = '#151719';
const LIME = '#C9F36A';
const CHALK = '#F5F5F0';

// ── The mark ────────────────────────────────────────────────────────────
// A rounded-rectangle ring with two square shoulders: at the top-left the top
// stroke runs on to the left edge and ends in a round cap; at the bottom-right
// the bottom stroke does the same (a half-turn copy). The other two corners
// are plain round corners. One even stroke, one path (outer contour + hole).
//
// Centre line: x 10..54, y 13..51, corner radius 13, stroke 12, so the
// outline fills x 4..60, y 7..57 of the 64 box. Readable at 16 px: the hole is
// 32 × 26 units, the stroke 12 (3 px at 16).
const S = 12; // stroke
const H = S / 2;
const X0 = 10;
const X1 = 54;
const Y0 = 13;
const Y1 = 51;
const R = 13; // centre-line corner radius
const RO = R + H; // outer
const RI = R - H; // inner

const f = (n) => Number(n.toFixed(3));

/**
 * Where the outer arc of a round corner (centre c, radius RO) meets the round
 * cap (centre p, radius H): the far one of the two intersections.
 */
function capJoin(cx, cy, px, py, sx, sy) {
  const dx = px - cx;
  const dy = py - cy;
  const d = Math.hypot(dx, dy);
  const a = (RO * RO - H * H + d * d) / (2 * d);
  const h = Math.sqrt(RO * RO - a * a);
  const mx = cx + (a * dx) / d;
  const my = cy + (a * dy) / d;
  // Perpendicular, picking the side (sx, sy) points to.
  const ux = -dy / d;
  const uy = dx / d;
  const sign = ux * sx + uy * sy > 0 ? 1 : -1;
  return [f(mx + sign * h * ux), f(my + sign * h * uy)];
}

// Bottom-right: corner centre (X1 - R, Y1 - R), cap at (X1, Y1); the join on
// the right-hand side. Top-left is the half-turn copy.
const [brx, bry] = capJoin(X1 - R, Y1 - R, X1, Y1, 1, -1);
const [tlx, tly] = capJoin(X0 + R, Y0 + R, X0, Y0, -1, 1);

const MARK_PATH = [
  // Outer contour, clockwise from the top-left cap's top.
  `M${X0} ${Y0 - H}`,
  `H${X1 - R}`,
  `A${RO} ${RO} 0 0 1 ${X1 + H} ${Y0 + R}`,
  `V${Y1 - R}`,
  `A${RO} ${RO} 0 0 1 ${brx} ${bry}`,
  `A${H} ${H} 0 0 1 ${X1} ${Y1 + H}`,
  `H${X0 + R}`,
  `A${RO} ${RO} 0 0 1 ${X0 - H} ${Y1 - R}`,
  `V${Y0 + R}`,
  `A${RO} ${RO} 0 0 1 ${tlx} ${tly}`,
  `A${H} ${H} 0 0 1 ${X0} ${Y0 - H}`,
  'Z',
  // The hole, counter-clockwise.
  `M${X0 + R} ${Y0 + H}`,
  `A${RI} ${RI} 0 0 0 ${X0 + H} ${Y0 + R}`,
  `V${Y1 - R}`,
  `A${RI} ${RI} 0 0 0 ${X0 + R} ${Y1 - H}`,
  `H${X1 - R}`,
  `A${RI} ${RI} 0 0 0 ${X1 - H} ${Y1 - R}`,
  `V${Y0 + R}`,
  `A${RI} ${RI} 0 0 0 ${X1 - R} ${Y0 + H}`,
  'Z',
].join('');

/** The mark as a group, scaled from its 64 box to `size` at (x, y). */
const markAt = (x, y, size, fill) =>
  `<path transform="translate(${f(x)} ${f(y)}) scale(${f(size / 64)})" fill="${fill}" fill-rule="evenodd" d="${MARK_PATH}"/>`;

// ── The wordmark ────────────────────────────────────────────────────────
// Comfortaa Bold, set tight, with a hairline of extra weight (a round-joined
// stroke the same colour as the fill) to match the sheet's heavier word.
const FONT = join(ASSETS, 'fonts/comfortaa-latin-700-normal.woff');
const fontBuf = readFileSync(FONT);
const font = opentype.parse(fontBuf.buffer.slice(fontBuf.byteOffset, fontBuf.byteOffset + fontBuf.byteLength));
const EM = 100;
const TRACK = -0.035 * EM;
const EMBOLDEN = 5; // stroke width in em/100 units

function wordPath() {
  // Glyph by glyph: opentype.js can't run this font's contextual lookups, and
  // "luna" needs none.
  const scale = EM / font.unitsPerEm;
  const glyphs = [...'luna'].map((c) => font.charToGlyph(c));
  let x = 0;
  let d = '';
  glyphs.forEach((g, i) => {
    d += g.getPath(x, 0, EM).toPathData({ decimalPlaces: 2, flipY: false });
    const next = glyphs[i + 1];
    x += g.advanceWidth * scale + TRACK + (next ? font.getKerningValue(g, next) * scale : 0);
  });
  return d;
}

const WORD_RAW = wordPath();
/** Box of the raw word, from the glyph paths (baseline at y 0). */
function wordBox() {
  const p = new opentype.Path();
  const scale = EM / font.unitsPerEm;
  const glyphs = [...'luna'].map((c) => font.charToGlyph(c));
  let x = 0;
  glyphs.forEach((g, i) => {
    p.extend(g.getPath(x, 0, EM));
    const next = glyphs[i + 1];
    x += g.advanceWidth * scale + TRACK + (next ? font.getKerningValue(g, next) * scale : 0);
  });
  const b = p.getBoundingBox();
  const pad = EMBOLDEN / 2;
  return { x: b.x1 - pad, y: b.y1 - pad, w: b.x2 - b.x1 + 2 * pad, h: b.y2 - b.y1 + 2 * pad };
}
const WB = wordBox();

/** The word, its top-left at (x, y) and `height` tall. */
const wordAt = (x, y, height, fill) => {
  const k = height / WB.h;
  return `<path transform="translate(${f(x - WB.x * k)} ${f(y - WB.y * k)}) scale(${f(k)})" fill="${fill}" stroke="${fill}" stroke-width="${EMBOLDEN}" stroke-linejoin="round" d="${WORD_RAW}"/>`;
};

// ── Files ───────────────────────────────────────────────────────────────
const svg = (w, h, body, extra = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f(w)} ${f(h)}"${extra}>${body}</svg>\n`;

const files = {};

files['mark.svg'] = svg(64, 64, `<path fill="currentColor" fill-rule="evenodd" d="${MARK_PATH}"/>`);

const WH = 64; // wordmark viewBox height
const WW = (WB.w / WB.h) * WH;
files['wordmark.svg'] = svg(WW, WH, wordAt(0, 0, WH, 'currentColor'));

/**
 * The lockup: the mark's outline (y 7..57 of its box) and the word's
 * ascender-to-descender box share a height; a gap of 0.3 mark.
 */
function lockup(wordFill) {
  const markSize = 64;
  const markVisible = 50; // y 7..57
  const wordH = markVisible * 1.02;
  const wordW = (WB.w / WB.h) * wordH;
  const gap = markSize * 0.36;
  const x = 60 + gap; // the mark's outline ends at x 60
  const w = x + wordW;
  return svg(w, 64, markAt(0, 0, markSize, LIME) + wordAt(x, 7 - (wordH - markVisible) / 2, wordH, wordFill));
}
files['logo-horizontal-light.svg'] = lockup(INK);
files['logo-horizontal-dark.svg'] = lockup(CHALK);

/** A tile with the mark centred, the mark `share` of the tile wide. */
function tile(size, rx, bg, fg, share) {
  const m = size * share;
  return svg(
    size,
    size,
    (rx === null ? `<rect width="${size}" height="${size}" fill="${bg}"/>` : `<rect width="${size}" height="${size}" rx="${rx}" fill="${bg}"/>`) +
      // The outline is centred in its 64 box, so centring the box centres it.
      markAt((size - m) / 2, (size - m) / 2, m, fg),
  );
}
files['favicon.svg'] = tile(64, 14, LIME, INK, 0.86);
files['app-icon.svg'] = tile(1024, 224, INK, LIME, 0.62);
// Safe circle: diameter 80 % (819 px). The mark's outline (56 × 50 of 64) at
// 0.56 × 1024 is 502 × 448, diagonal 672: inside.
files['app-icon-maskable.svg'] = tile(1024, null, INK, LIME, 0.56);
// Monochrome: white on transparent, the same safe-zone size as the maskable.
const MONO = svg(64, 64, markAt(64 * 0.22, 64 * 0.22, 64 * 0.56, '#ffffff'));

for (const [name, body] of Object.entries(files)) writeFileSync(join(ASSETS, name), body);

// ── PNGs ────────────────────────────────────────────────────────────────
mkdirSync(PNG, { recursive: true });
const raster = (source, size, opaque) => {
  let img = sharp(Buffer.from(source), { density: Math.max(72, (72 * size) / 64) }).resize(size, size);
  if (opaque) img = img.flatten({ background: INK }).removeAlpha();
  return img.png({ compressionLevel: 9 }).toBuffer();
};

const out = {};
for (const s of [16, 32, 48]) out[`favicon-${s}.png`] = await raster(files['favicon.svg'], s, false);
// iOS ignores maskable and transparency: full-bleed, opaque.
out['apple-touch-icon-180.png'] = await raster(tile(180, null, INK, LIME, 0.6), 180, true);
for (const s of [192, 512]) {
  out[`icon-${s}.png`] = await raster(files['app-icon.svg'], s, false);
  out[`maskable-${s}.png`] = await raster(files['app-icon-maskable.svg'], s, true);
}
for (const s of [96, 512]) out[`monochrome-${s}.png`] = await raster(MONO, s, false);

// Email header: the app icon at 3× for a 32 px render, beside the name set as
// text. The Ink tile and Lime mark read on light and dark-mode email alike; a
// lockup PNG's Ink word would vanish on a dark-mode card.
out['email-mark.png'] = await raster(tile(96, 21, INK, LIME, 0.62), 96, false);
const [lw, lh] = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(files['logo-horizontal-dark.svg']).slice(1).map(Number);

// OG: the dark lockup centred on Ink. No tagline.
{
  const W = 1200;
  const Hh = 630;
  const lockH = 132;
  const lockW = (lw / lh) * lockH;
  const dark = files['logo-horizontal-dark.svg'].replace(/^<svg[^>]*>|<\/svg>\s*$/g, '');
  const og = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${Hh}" viewBox="0 0 ${W} ${Hh}"><rect width="${W}" height="${Hh}" fill="${INK}"/><g transform="translate(${f((W - lockW) / 2)} ${f((Hh - lockH) / 2)}) scale(${f(lockH / 64)})">${dark}</g></svg>`;
  out['og.png'] = await sharp(Buffer.from(og)).png({ compressionLevel: 9 }).toBuffer();
}

for (const [name, buf] of Object.entries(out)) writeFileSync(join(PNG, name), buf);

// favicon.ico: PNG-in-ICO, 16 / 32 / 48.
{
  const sizes = [16, 32, 48];
  const pngs = sizes.map((s) => out[`favicon-${s}.png`]);
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((s, i) => {
    const e = 6 + i * 16;
    header.writeUInt8(s, e);
    header.writeUInt8(s, e + 1);
    header.writeUInt8(0, e + 2);
    header.writeUInt8(0, e + 3);
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(pngs[i].length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += pngs[i].length;
  });
  writeFileSync(join(PNG, 'favicon.ico'), Buffer.concat([header, ...pngs]));
}

console.log(`brand assets: ${Object.keys(files).length} SVG, ${Object.keys(out).length + 1} PNG/ICO written`);
