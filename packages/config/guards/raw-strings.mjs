// @ts-check
/**
 * Hard-coded user-facing English in .svelte files (i18n-plan §6.2), for
 * `ocopus-guards --raw-strings`. Counts, per file:
 *
 * - markup text with a word in it (`<p>Sign in</p>`), outside `{…}`;
 * - a literal user-facing attribute: `placeholder`, `aria-label`, `title`,
 *   `alt`, `label`, `description`, `message`, `confirmLabel`, `cancelLabel`
 *   (`label="Close"`, not `label={m.common_close()}`);
 * - a literal toast: `toast.error('Couldn’t save')`.
 *
 * Not counted: `<script>`/`<style>`, comments, regions between
 * `<!-- i18n-ignore-start -->` and `<!-- i18n-ignore-end -->`, text made only
 * of acronyms and symbols staff read as they are (KOT, GST, UPI, POS, …), and
 * attribute values that are examples rather than words (`you@restaurant.in`,
 * `abcde-12345`).
 *
 * It is a ratchet, not a ban: `i18n-baseline.json` (next to the package that
 * runs it) records each unconverted file's count. A file over its count, or a
 * new file with any, fails; converting a file lowers its count
 * (`--update-baseline` rewrites the file). Files under `exempt` (platform
 * admin: English only, decision D3) are skipped.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** Words that read the same in every launch language. */
const ALLOWED_WORDS = new Set([
  'KOT', 'GST', 'GSTIN', 'UPI', 'POS', 'KDS', 'HSN', 'SAC', 'CGST', 'SGST', 'IGST', 'IST',
  'PIN', 'OTP', 'QR', 'CSV', 'PDF', 'ID', 'OK', 'Rs',
]);
const ATTRS = [
  'placeholder', 'aria-label', 'title', 'alt', 'label', 'description', 'message',
  'confirmLabel', 'cancelLabel',
];
const ATTR_RE = new RegExp(`\\s(?:${ATTRS.join('|')})="([^"{}]*)"`, 'g');
const TOAST_RE = /\btoast(?:\.(?:success|error|info|warning|message))?\(\s*(['"`])((?:(?!\1).)*)\1/g;
const WORD = /[A-Za-z]{2,}/g;

/** @param {string} s */
const blank = (s) => s.replace(/[^\n]/g, ' ');

/** A text or attribute value that needs translating. @param {string} text */
function isWords(text) {
  const words = text.match(WORD) ?? [];
  return words.some((w) => !ALLOWED_WORDS.has(w));
}

/** An example value, not words: an email, a code, a URL. @param {string} value */
function isExample(value) {
  const v = value.trim();
  return /@/.test(v) || /^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(v) || /^https?:\/\//.test(v);
}

/** Drop `{…}` expressions (nesting-aware), keeping line breaks. @param {string} src */
function stripExpressions(src) {
  let out = '';
  let depth = 0;
  for (const ch of src) {
    if (ch === '{') depth += 1;
    if (depth > 0) out += ch === '\n' ? '\n' : ' ';
    else out += ch;
    if (ch === '}' && depth > 0) depth -= 1;
  }
  return out;
}

/**
 * Raw strings in one .svelte source.
 * @param {string} source
 * @returns {{ line: number, text: string }[]}
 */
export function rawStrings(source) {
  let src = source
    .replace(/<!--\s*i18n-ignore-start\s*-->[\s\S]*?<!--\s*i18n-ignore-end\s*-->/g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank);
  const found = [];
  const lineOf = (/** @type {number} */ i) => src.slice(0, i).split('\n').length;
  // Toasts live in <script>: look before the script is blanked.
  for (const m of src.matchAll(TOAST_RE)) {
    if (isWords(m[2])) found.push({ line: lineOf(m.index), text: m[2] });
  }
  src = src
    .replace(/<script[\s\S]*?<\/script>/g, blank)
    .replace(/<style[\s\S]*?<\/style>/g, blank);
  for (const m of src.matchAll(ATTR_RE)) {
    if (isWords(m[1]) && !isExample(m[1])) found.push({ line: lineOf(m.index), text: m[1] });
  }
  const markup = stripExpressions(src);
  for (const m of markup.matchAll(/>([^<>]+)</g)) {
    const text = m[1].replace(/&[a-z]+;|&#\d+;/g, ' ').trim();
    if (text && isWords(text)) found.push({ line: lineOf(m.index), text });
  }
  return found;
}

/**
 * @typedef {{ exempt: string[], files: Record<string, number> }} Baseline
 * @param {string} path
 * @returns {Baseline}
 */
export function readBaseline(path) {
  if (!existsSync(path)) return { exempt: [], files: {} };
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  return { exempt: raw.exempt ?? [], files: raw.files ?? {} };
}

/** @param {string} path @param {Baseline} baseline */
export function writeBaseline(path, baseline) {
  const files = Object.fromEntries(
    Object.entries(baseline.files)
      .filter(([, n]) => n > 0)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const out = {
    $comment:
      'i18n ratchet (ocopus-guards --raw-strings): hard-coded UI strings per .svelte file not converted to messages yet. A file may only go down; files not listed must have none. Regenerate after converting with `ocopus-guards --raw-strings --update-baseline <dir>`.',
    exempt: baseline.exempt,
    files,
  };
  writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
}
