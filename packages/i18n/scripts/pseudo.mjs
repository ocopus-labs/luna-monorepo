// @ts-check
/**
 * The `en-XA` pseudo-locale (i18n-plan §3.5, §6.2): English made longer and
 * stranger so clipping, overflow and untranslated text show up before a
 * translator sees the screen.
 *
 *   Save  →  [Ŝàvé क्ष·]
 *
 * - accented Latin (the words stay readable),
 * - about 35 % padding (`·`), the width Hindi and Marathi add,
 * - one Devanagari conjunct, for the taller line box,
 * - `{placeholders}` and inlang variant structure kept as they are.
 *
 * It replaces English only when `I18N_PSEUDO=1` (`paraglide.options.mjs`):
 * `I18N_PSEUDO=1 pnpm --filter web dev`, and the Playwright overflow smoke.
 * A hard-coded string stays plain English and stands out. Never in a
 * production build (the web Vite config refuses `vite build` with it).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ACCENTS = /** @type {Record<string, string>} */ ({
  a: 'à',
  b: 'ƀ',
  c: 'ç',
  d: 'ð',
  e: 'é',
  f: 'ƒ',
  g: 'ĝ',
  h: 'ĥ',
  i: 'î',
  j: 'ĵ',
  k: 'ķ',
  l: 'ļ',
  m: 'ɱ',
  n: 'ñ',
  o: 'ö',
  p: 'þ',
  q: 'ǫ',
  r: 'ŕ',
  s: 'š',
  t: 'ţ',
  u: 'û',
  v: 'ṽ',
  w: 'ŵ',
  x: 'ẋ',
  y: 'ý',
  z: 'ž',
  A: 'À',
  B: 'Ɓ',
  C: 'Ç',
  D: 'Ð',
  E: 'É',
  F: 'Ƒ',
  G: 'Ĝ',
  H: 'Ĥ',
  I: 'Î',
  J: 'Ĵ',
  K: 'Ķ',
  L: 'Ļ',
  M: 'Ṁ',
  N: 'Ñ',
  O: 'Ö',
  P: 'Þ',
  Q: 'Ǫ',
  R: 'Ŕ',
  S: 'Ŝ',
  T: 'Ţ',
  U: 'Û',
  V: 'Ṽ',
  W: 'Ŵ',
  X: 'Ẋ',
  Y: 'Ý',
  Z: 'Ž',
});

/** One string: accents outside `{…}`, padding, a conjunct, brackets. @param {string} text */
export function pseudoText(text) {
  if (!text.trim()) return text;
  let out = '';
  let depth = 0;
  let letters = 0;
  for (const ch of text) {
    if (ch === '{') depth += 1;
    if (depth === 0 && ACCENTS[ch]) {
      out += ACCENTS[ch];
      letters += 1;
    } else out += ch;
    if (ch === '}' && depth > 0) depth -= 1;
  }
  const pad = '·'.repeat(Math.max(1, Math.round(letters * 0.35)));
  return `[${out} क्ष${pad}]`;
}

/** A message value: a string or an inlang variant array. @param {unknown} value @returns {unknown} */
export function pseudoMessage(value) {
  if (typeof value === 'string') return pseudoText(value);
  if (Array.isArray(value)) return value.map(pseudoMessage);
  if (value && typeof value === 'object') {
    const v = /** @type {Record<string, unknown>} */ (value);
    if (v.match && typeof v.match === 'object') {
      const match = /** @type {Record<string, unknown>} */ (v.match);
      return {
        ...v,
        match: Object.fromEntries(
          Object.entries(match).map(([k, s]) => [k, pseudoMessage(s)]),
        ),
      };
    }
  }
  return value;
}

/**
 * Write `.pseudo/{en,hi,mr}.json` under the package: English pseudo-localised,
 * Hindi and Marathi as they are (so a switch still shows real translations).
 * @param {string} root the package directory
 */
export function writePseudoCatalogues(root) {
  const dir = join(root, '.pseudo');
  mkdirSync(dir, { recursive: true });
  for (const locale of ['en', 'hi', 'mr']) {
    const raw = JSON.parse(
      readFileSync(join(root, 'messages', `${locale}.json`), 'utf8'),
    );
    const out =
      locale === 'en'
        ? Object.fromEntries(
            Object.entries(raw).map(([k, v]) => [
              k,
              k === '$schema' ? v : pseudoMessage(v),
            ]),
          )
        : raw;
    writeFileSync(
      join(dir, `${locale}.json`),
      `${JSON.stringify(out, null, 2)}\n`,
    );
  }
}
