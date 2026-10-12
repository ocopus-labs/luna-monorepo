#!/usr/bin/env node
/**
 * The PWA icon set (pwa-brief §4.2, PWA-02), rendered with sharp from the
 * placeholder brand mark in `src/lib/shell/Brand.svelte` (a ring on the
 * primary fill) and the ledger palette's tokens. No new artwork: when the
 * brand is chosen, change the mark here and in `Brand.svelte`, then run
 *
 *   pnpm --filter web exec node scripts/icons.mjs
 *
 * and commit `static/icons/`. Shortcut icons use the Solar glyphs the nav
 * already shows for POS, Orders and the kitchen display.
 *
 * - any 192/512: the rounded-square mark on a transparent canvas.
 * - maskable 192/512: full-bleed primary, the ring inside the 40 % safe circle.
 * - monochrome 96/512: the ring alone, white on transparent (alpha is the mask).
 * - apple-touch 180: opaque, full-bleed primary (iOS ignores maskable).
 * - shortcut 96 ×3: the glyph on the primary rounded square.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { readPalettes } from './manifest-colors.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, '../static/icons');
const GLYPHS = join(here, '../../../packages/ui/src/icons/glyphs.generated.ts');

const { primary, 'primary-foreground': onPrimary } = readPalettes().ledger.light;

/** The mark's ring, centred at (cx, cy) with outer radius r (Brand.svelte proportions). */
function ring(cx, cy, r, color) {
  // Brand.svelte: r 5.25 with a 2.5 stroke in a 24 box → outer 6.5, inner 4.
  const stroke = (2.5 / 6.5) * r;
  const mid = r - stroke / 2;
  return `<circle cx="${cx}" cy="${cy}" r="${mid}" fill="none" stroke="${color}" stroke-width="${stroke}"/>`;
}

const svg = (size, body) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${body}</svg>`,
  );

/** The mark as in the app: rounded square (rx 7/24) with the ring (outer 6.5/24). */
function anyIcon(size) {
  const pad = size * 0.0625;
  const box = size - pad * 2;
  return svg(
    size,
    `<rect x="${pad}" y="${pad}" width="${box}" height="${box}" rx="${(box * 7) / 24}" fill="${primary}"/>` +
      ring(size / 2, size / 2, (box * 6.5) / 24, onPrimary),
  );
}

/** Full bleed; the ring's diameter is 44 % of the canvas, well inside the 80 % safe circle. */
function maskable(size) {
  return svg(
    size,
    `<rect width="${size}" height="${size}" fill="${primary}"/>` +
      ring(size / 2, size / 2, size * 0.22, onPrimary),
  );
}

function monochrome(size) {
  return svg(size, ring(size / 2, size / 2, size * 0.3, '#ffffff'));
}

function appleTouch(size) {
  return svg(
    size,
    `<rect width="${size}" height="${size}" fill="${primary}"/>` +
      ring(size / 2, size / 2, size * 0.25, onPrimary),
  );
}

const glyphSource = readFileSync(GLYPHS, 'utf8');
const glyphs = JSON.parse(
  glyphSource
    .slice(glyphSource.indexOf('= {') + 2)
    .trim()
    .replace(/;\s*$/, ''),
);

/** A Solar glyph (linear, `currentColor` strokes) centred on the primary rounded square. */
function shortcut(size, glyphName) {
  const glyph = glyphs[glyphName];
  if (!glyph)
    throw new Error(`No glyph ${glyphName} in glyphs.generated.ts (add it to the registry)`);
  const inner = size * 0.5;
  const offset = (size - inner) / 2;
  const scale = inner / 24;
  return svg(
    size,
    `<rect width="${size}" height="${size}" rx="${size * 0.22}" fill="${primary}"/>` +
      `<g transform="translate(${offset} ${offset}) scale(${scale})" color="${onPrimary}" style="color:${onPrimary}">${glyph.body}</g>`,
  );
}

const ICONS = [
  ['icon-192.png', anyIcon(192)],
  ['icon-512.png', anyIcon(512)],
  ['maskable-192.png', maskable(192)],
  ['maskable-512.png', maskable(512)],
  ['monochrome-96.png', monochrome(96)],
  ['monochrome-512.png', monochrome(512)],
  ['apple-touch-icon-180.png', appleTouch(180)],
  ['shortcut-pos-96.png', shortcut(96, 'card-linear')],
  ['shortcut-orders-96.png', shortcut(96, 'clipboard-list-linear')],
  ['shortcut-kds-96.png', shortcut(96, 'chef-hat-linear')],
];

mkdirSync(OUT, { recursive: true });
/** Opaque by design: no transparent pixels in a maskable or Apple icon. */
const OPAQUE = /^(maskable|apple-touch)/;
for (const [name, source] of ICONS) {
  let image = sharp(source, { density: 72 });
  if (OPAQUE.test(name)) image = image.flatten({ background: primary }).removeAlpha();
  await image.png({ compressionLevel: 9 }).toFile(join(OUT, name));
}
console.log(`icons: ${ICONS.length} files written to static/icons`);
