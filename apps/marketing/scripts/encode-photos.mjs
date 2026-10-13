/**
 * Photo slots (marketing-v2-brief §7): encode an owner-supplied photograph
 * into public/photos/<id>-{800,1600}.{avif,webp}. PhotoSlot.astro switches from
 * the placeholder to the picture once <id>-1600.webp exists.
 *
 *   node scripts/encode-photos.mjs <id> <source image>
 */
import { mkdirSync } from 'node:fs';
import sharp from 'sharp';

const [id, src] = process.argv.slice(2);
if (!id || !src) {
  console.error('usage: node scripts/encode-photos.mjs <id> <source image>');
  process.exit(1);
}
mkdirSync('public/photos', { recursive: true });
for (const w of [800, 1600]) {
  const img = sharp(src).resize({ width: w, withoutEnlargement: false });
  await img.clone().avif({ quality: 55, effort: 6 }).toFile(`public/photos/${id}-${w}.avif`);
  await img.clone().webp({ quality: 78 }).toFile(`public/photos/${id}-${w}.webp`);
  console.log(`${id}-${w}`);
}
