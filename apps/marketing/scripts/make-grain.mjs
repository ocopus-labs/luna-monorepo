/**
 * One-off: the paper grain (brief §3.2), a 128 px tile of 2 % monochrome
 * noise as AVIF (≤ 3 KB). Committed as public/grain.avif.
 */
import sharp from 'sharp';

const size = 128;
const px = Buffer.alloc(size * size * 2);
let seed = 42;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
for (let i = 0; i < size * size; i++) {
  const n = rand();
  px[i * 2] = n > 0.5 ? 0 : 255; // grey
  px[i * 2 + 1] = Math.round(rand() * 14); // alpha ≈ 0-5 %
}
await sharp(px, { raw: { width: size, height: size, channels: 2 } })
  .avif({ quality: 30, effort: 9 })
  .toFile('public/grain.avif');
const { size: bytes } = await import('node:fs').then((fs) => fs.statSync('public/grain.avif'));
console.log(`public/grain.avif ${bytes} bytes`);
