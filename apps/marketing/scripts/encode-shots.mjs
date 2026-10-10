/**
 * Encode re-shot app screenshots (brief §8.2) into public/shots as AVIF +
 * WebP at the slot widths, and write src/assets/shots/manifest.json.
 *
 *   node scripts/encode-shots.mjs <dir of PNG masters>
 *
 * Masters are named <shot>.png (DPR 2 captures from
 * apps/web/e2e/marketing-shots.spec.ts). Widths larger than the master are
 * skipped; AVIF q≈55 per the brief.
 */
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import sharp from 'sharp';

const src = process.argv[2];
if (!src) {
  console.error('usage: node scripts/encode-shots.mjs <dir>');
  process.exit(2);
}
const WIDTHS = [390, 780, 1200, 1600];
mkdirSync('public/shots', { recursive: true });
sharp.concurrency(1); // memory is tight on the dev machine

const manifest = {};
for (const file of readdirSync(src).filter((f) => f.endsWith('.png')).sort()) {
  const name = basename(file, '.png');
  const input = join(src, file);
  const meta = await sharp(input).metadata();
  const widths = WIDTHS.filter((w) => w <= (meta.width ?? 0));
  if (!widths.length) widths.push(meta.width ?? 390);
  for (const w of widths) {
    const img = sharp(input).resize({ width: w });
    await img.clone().avif({ quality: 55, effort: 4 }).toFile(`public/shots/${name}-${w}.avif`);
    await img.clone().webp({ quality: 78 }).toFile(`public/shots/${name}-${w}.webp`);
  }
  // CSS size = half the DPR-2 master.
  manifest[name] = { width: Math.round((meta.width ?? 0) / 2), height: Math.round((meta.height ?? 0) / 2), widths };
  console.log(`${name}: ${widths.join(', ')}`);
}
writeFileSync('src/assets/shots/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(`manifest: ${Object.keys(manifest).length} shots`);
