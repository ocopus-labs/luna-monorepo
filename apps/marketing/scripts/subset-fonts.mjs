/**
 * One-off: subset the OFL font sources into the shipped woff2 files and the
 * static TTF instances the build uses (wordmark paths, OG images).
 *
 *   node scripts/subset-fonts.mjs <dir with the source TTFs>
 *
 * Source (google/fonts, OFL): Inter[opsz,wght].ttf, the one face (brief §3.0).
 * It has the ₹ glyph. The outputs are committed; check-fonts.mjs verifies ₹
 * is in each of them.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import subsetFont from 'subset-font';

const src = process.argv[2];
if (!src) {
  console.error('usage: node scripts/subset-fonts.mjs <source dir>');
  process.exit(2);
}

// ASCII, ₹, the typographic dashes and quotes, and the few other characters
// the copy uses (no-break space, ©, ·, ×, é for café, →, −, …, •, thin and
// narrow no-break spaces). Keeping Latin-1 out holds the face small; a new accented word needs its code point added here.
const ranges = [
  [0x20, 0x7e],
  [0xa0, 0xa0],
  [0xa9, 0xa9],
  [0xb7, 0xb7],
  [0xd7, 0xd7],
  [0xe9, 0xe9],
  [0x2009, 0x2009],
  [0x2013, 0x2014],
  [0x2018, 0x2019],
  [0x201c, 0x201d],
  [0x2022, 0x2022],
  [0x2026, 0x2026],
  [0x202f, 0x202f],
  [0x20b9, 0x20b9],
  [0x2192, 0x2192],
  [0x2212, 0x2212],
];
const text = ranges
  .flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => String.fromCodePoint(a + i)))
  .join('');

const out = 'public/fonts';
const build = 'src/assets/fonts';
mkdirSync(out, { recursive: true });
mkdirSync(build, { recursive: true });

const jobs = [
  // The site's one face (brief §3.0 reference lock): Inter, variable 400–500,
  // optical sizes kept so 60 px headlines get Inter's display cut.
  {
    from: 'Inter[opsz,wght].ttf',
    to: join(out, 'sans.woff2'),
    format: 'woff2',
    axes: { wght: { min: 400, max: 500 }, opsz: { min: 14, max: 32 } },
  },
  // Static instances for the build only (opentype.js wordmark, Satori OG).
  { from: 'Inter[opsz,wght].ttf', to: join(build, 'sans-600.ttf'), format: 'truetype', axes: { wght: 600, opsz: 32 } },
  { from: 'Inter[opsz,wght].ttf', to: join(build, 'sans-500.ttf'), format: 'truetype', axes: { wght: 500, opsz: 32 } },
  { from: 'Inter[opsz,wght].ttf', to: join(build, 'sans-400.ttf'), format: 'truetype', axes: { wght: 400, opsz: 14 } },
];

let shipped = 0;
for (const job of jobs) {
  const input = readFileSync(join(src, job.from));
  const buf = await subsetFont(input, text, {
    targetFormat: job.format,
    ...(job.axes ? { variationAxes: job.axes } : {}),
  });
  writeFileSync(job.to, buf);
  const size = statSync(job.to).size;
  if (job.format === 'woff2') shipped += size;
  console.log(`${job.to}  ${(size / 1024).toFixed(1)} KB`);
}
console.log(`shipped woff2 total ${(shipped / 1024).toFixed(1)} KB (budget 60 KB)`);
