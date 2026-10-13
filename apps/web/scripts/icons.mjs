#!/usr/bin/env node
/**
 * The PWA icon set and favicons (pwa-brief §4.2, PWA-02), from the Luna logo
 * files in `packages/brand/assets` (made by its `build-assets.mjs`). After
 * changing the logo, run
 *
 *   pnpm --filter @ocopus/brand assets
 *   pnpm --filter web exec node scripts/icons.mjs
 *
 * and commit `static/`. Shortcut icons use the Solar glyphs the nav already
 * shows for POS, Orders and the kitchen display, in Lime on the Ink tile.
 *
 * - favicon.svg / favicon.ico: the Ink mark on the Lime tile.
 * - any 192/512: the Lime mark on the Ink rounded tile (the app icon).
 * - maskable 192/512: full-bleed Ink, the mark inside the 80 % safe circle.
 * - monochrome 96/512: the mark alone, white on transparent (alpha is the mask).
 * - apple-touch 180: opaque, full-bleed Ink (iOS ignores maskable).
 * - shortcut 96 ×3: the glyph on the Ink rounded square.
 * - brand/email-mark.png: the email header mark (the app icon, 96 px).
 */
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const STATIC = join(here, '../static');
const OUT = join(STATIC, 'icons');
const BRAND = join(here, '../../../packages/brand/assets');
const GLYPHS = join(here, '../../../packages/ui/src/icons/glyphs.generated.ts');

/** The logo sheet's Ink and Lime (packages/brand LUNA_COLORS). */
const INK = '#151719';
const LIME = '#C9F36A';

const COPY = [
  ['png/icon-192.png', 'icons/icon-192.png'],
  ['png/icon-512.png', 'icons/icon-512.png'],
  ['png/maskable-192.png', 'icons/maskable-192.png'],
  ['png/maskable-512.png', 'icons/maskable-512.png'],
  ['png/monochrome-96.png', 'icons/monochrome-96.png'],
  ['png/monochrome-512.png', 'icons/monochrome-512.png'],
  ['png/apple-touch-icon-180.png', 'icons/apple-touch-icon-180.png'],
  ['png/favicon.ico', 'favicon.ico'],
  ['favicon.svg', 'favicon.svg'],
  ['png/email-mark.png', 'brand/email-mark.png'],
];

const glyphSource = readFileSync(GLYPHS, 'utf8');
const glyphs = JSON.parse(
  glyphSource
    .slice(glyphSource.indexOf('= {') + 2)
    .trim()
    .replace(/;\s*$/, ''),
);

/** A Solar glyph (linear, `currentColor` strokes) in Lime, centred on the Ink rounded square. */
function shortcut(size, glyphName) {
  const glyph = glyphs[glyphName];
  if (!glyph)
    throw new Error(`No glyph ${glyphName} in glyphs.generated.ts (add it to the registry)`);
  const inner = size * 0.5;
  const offset = (size - inner) / 2;
  const scale = inner / 24;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
      `<rect width="${size}" height="${size}" rx="${size * 0.22}" fill="${INK}"/>` +
      `<g transform="translate(${offset} ${offset}) scale(${scale})" color="${LIME}" style="color:${LIME}">${glyph.body}</g></svg>`,
  );
}

const SHORTCUTS = [
  ['shortcut-pos-96.png', 'card-linear'],
  ['shortcut-orders-96.png', 'clipboard-list-linear'],
  ['shortcut-kds-96.png', 'chef-hat-linear'],
];

mkdirSync(OUT, { recursive: true });
mkdirSync(join(STATIC, 'brand'), { recursive: true });
for (const [from, to] of COPY) copyFileSync(join(BRAND, from), join(STATIC, to));
for (const [name, glyph] of SHORTCUTS) {
  await sharp(shortcut(96, glyph), { density: 72 })
    .png({ compressionLevel: 9 })
    .toFile(join(OUT, name));
}
console.log(`icons: ${COPY.length + SHORTCUTS.length} files written to static/`);
