/**
 * The ₹ check (marketing-brief §3.2, D4): every shipped font subset and the
 * build-time instances must contain U+20B9, and the shipped face must
 * stay within its budget. Fails the test run otherwise.
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as fontkit from 'fontkit';

const RUPEE = 0x20b9;
const REQUIRED = [0x2013, 0x2014, 0x2019, 0x201c, 0x201d, 0xd7, 0xe9];
const BUDGET = 60 * 1024; // one variable face with optical sizes (brief §3.0; was 95 KB for three faces)

const files = [
  ...readdirSync('public/fonts').filter((f) => f.endsWith('.woff2')).map((f) => join('public/fonts', f)),
  ...readdirSync('src/assets/fonts').filter((f) => f.endsWith('.ttf')).map((f) => join('src/assets/fonts', f)),
];
let shipped = 0;
const errors = [];
for (const file of files) {
  const font = fontkit.openSync(file);
  if (!font.hasGlyphForCodePoint(RUPEE)) errors.push(`${file}: no ₹ (U+20B9) glyph`);
  for (const cp of REQUIRED) {
    if (!font.hasGlyphForCodePoint(cp)) errors.push(`${file}: missing U+${cp.toString(16).toUpperCase().padStart(4, '0')}`);
  }
  if (file.endsWith('.woff2')) shipped += statSync(file).size;
}
if (shipped > BUDGET) errors.push(`shipped fonts ${(shipped / 1024).toFixed(1)} KB > ${BUDGET / 1024} KB budget`);
if (errors.length) {
  console.error(`font check failed:\n  ${errors.join('\n  ')}`);
  process.exit(1);
}
console.log(`font check: ₹ in ${files.length} files; shipped ${(shipped / 1024).toFixed(1)} KB of ${BUDGET / 1024} KB`);
