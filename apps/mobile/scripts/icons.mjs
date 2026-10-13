#!/usr/bin/env node
/**
 * Launcher icons for the Android app from the brand assets (packages/brand,
 * #166): the ink tile with the lime mark. `pnpm --filter mobile icons`
 * rewrites the PNGs under android/app/src/main/res; commit the result.
 *
 * - `ic_launcher.png`: the rounded app tile (`app-icon.svg`), pre-Android-8.
 * - `ic_launcher_round.png`: the full-bleed tile (`app-icon-maskable.svg`) in a circle.
 * - `ic_launcher_foreground.png`: the mark alone on a transparent 108dp
 *   canvas for the adaptive icon (Android 8+), inside the 66dp safe zone; the
 *   background layer is the ink colour (`values/ic_launcher_background.xml`).
 *   It doubles as the monochrome (themed) icon and the splash mark.
 *
 * A placeholder generated from the brand, per NAT-03; a designer pass on the
 * adaptive layers is a NAT-07 store-listing task.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const res = join(here, '..', 'android', 'app', 'src', 'main', 'res');
const brandAssets = join(
  dirname(createRequire(import.meta.url).resolve('@ocopus/brand/package.json')),
  'assets',
);

const tile = readFileSync(join(brandAssets, 'app-icon.svg'), 'utf8');
const maskable = readFileSync(join(brandAssets, 'app-icon-maskable.svg'), 'utf8');
// The mark alone: the maskable tile without its background square.
const markOnly = maskable.replace(/<rect[^>]*\/>/, '');
if (markOnly === maskable)
  throw new Error('app-icon-maskable.svg: expected a background <rect/> to strip');

const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

async function png(svg, size, out, { circle = false } = {}) {
  let img = sharp(Buffer.from(svg), { density: 384 }).resize(size, size);
  if (circle) {
    const mask = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/></svg>`,
    );
    img = sharp(await img.png().toBuffer()).composite([{ input: mask, blend: 'dest-in' }]);
  }
  mkdirSync(dirname(out), { recursive: true });
  await img.png({ compressionLevel: 9 }).toFile(out);
}

for (const [density, scale] of Object.entries(DENSITIES)) {
  const dir = join(res, `mipmap-${density}`);
  await png(tile, Math.round(48 * scale), join(dir, 'ic_launcher.png'));
  await png(maskable, Math.round(48 * scale), join(dir, 'ic_launcher_round.png'), { circle: true });
  await png(markOnly, Math.round(108 * scale), join(dir, 'ic_launcher_foreground.png'));
}
console.log(`icons written to ${res}`);
