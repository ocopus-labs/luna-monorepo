#!/usr/bin/env node
// @ts-check
/**
 * Web UI convention guards (PRD 00 §13, CLAUDE.md "Web UI conventions").
 * Runs first in `lint` for apps/web and packages/ui, ahead of ESLint, and
 * fails the build on a violation.
 *
 *   ocopus-guards [--raw-controls] [--tokens] [--raw-strings [--update-baseline]] <dir>...
 *
 * --tokens        no grey-scale palette utilities (bg-gray-500, text-zinc-400, …)
 *                 and no arbitrary hex colours (bg-[#123456]) in .svelte/.ts/.js
 *                 files; use the semantic tokens from @ocopus/ui/styles.css.
 * --raw-controls  no raw <button>, <input>, <select>, <textarea>, <dialog> or
 *                 <label> in .svelte files; use the @ocopus/ui primitives.
 *                 (packages/ui itself is exempt: it builds those primitives.)
 * --raw-strings   hard-coded UI English in .svelte files, as a ratchet against
 *                 `i18n-baseline.json` in the working directory (see
 *                 raw-strings.mjs): no file may gain one; converted files hold
 *                 at zero. `--update-baseline` rewrites the counts.
 *
 * Always: no Lucide imports. Icons are Solar, through the @ocopus/ui `Icon`
 * registry (packages/ui/src/icons/registry.ts).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { rawStrings, readBaseline, writeBaseline } from './raw-strings.mjs';

const args = process.argv.slice(2);
const checkTokens = args.includes('--tokens');
const checkRaw = args.includes('--raw-controls');
const checkStrings = args.includes('--raw-strings');
const updateBaseline = args.includes('--update-baseline');
const dirs = args.filter((a) => !a.startsWith('--'));
if (dirs.length === 0 || (!checkTokens && !checkRaw && !checkStrings)) {
  console.error(
    'usage: ocopus-guards [--raw-controls] [--tokens] [--raw-strings [--update-baseline]] <dir>...',
  );
  process.exit(2);
}
const BASELINE = 'i18n-baseline.json';
const baseline = checkStrings ? readBaseline(BASELINE) : { exempt: [], files: {} };
/** @type {Record<string, number>} */
const stringCounts = {};
/** @type {string[]} */
const lowered = [];

const SKIP = new Set(['node_modules', '.svelte-kit', 'build', 'dist', 'storybook-static', 'coverage']);
const GREY = /\b(?:[a-z]+:)*(?:bg|text|border|ring|fill|stroke|from|via|to|outline|divide|placeholder|decoration|accent|caret|shadow|ring-offset)-(?:gray|slate|zinc|neutral|stone)-\d{2,3}\b/g;
const HEX_UTILITY = /\b(?:[a-z]+:)*[a-z-]+-\[#[0-9a-fA-F]{3,8}\]/g;
const RAW = /<(button|input|select|textarea|dialog|label)(?=[\s>/])/g;
const LUCIDE = /from\s+['"](?:@lucide\/|lucide-)[^'"]*['"]/g;

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.(svelte|ts|js)$/.test(name) ? [path] : [];
  });
}

/** Blank out comments, keeping line numbers. @param {string} src */
function stripComments(src) {
  const blank = (/** @type {string} */ m) => m.replace(/[^\n]/g, ' ');
  return src.replace(/<!--[\s\S]*?-->/g, blank).replace(/\/\*[\s\S]*?\*\//g, blank);
}

/** @param {string} src @param {number} index */
const lineOf = (src, index) => src.slice(0, index).split('\n').length;

/** @type {string[]} */
const problems = [];
for (const dir of dirs) {
  for (const file of walk(dir)) {
    if (/\.(test|spec)\.ts$/.test(file)) continue;
    const src = stripComments(readFileSync(file, 'utf8'));
    const where = relative(process.cwd(), file).split(sep).join('/');
    if (checkTokens) {
      for (const re of [GREY, HEX_UTILITY]) {
        for (const m of src.matchAll(re)) {
          problems.push(`${where}:${lineOf(src, m.index)}  hardcoded colour "${m[0]}": use a semantic token`);
        }
      }
    }
    for (const m of src.matchAll(LUCIDE)) {
      problems.push(`${where}:${lineOf(src, m.index)}  Lucide import: use the @ocopus/ui Icon registry (Solar)`);
    }
    if (checkRaw && file.endsWith('.svelte')) {
      for (const m of src.matchAll(RAW)) {
        problems.push(`${where}:${lineOf(src, m.index)}  raw <${m[1]}>: use the @ocopus/ui primitive`);
      }
    }
    if (checkStrings && file.endsWith('.svelte') && !/\.stories\.svelte$/.test(file)) {
      if (baseline.exempt.some((prefix) => where.startsWith(prefix))) continue;
      const found = rawStrings(readFileSync(file, 'utf8'));
      stringCounts[where] = found.length;
      const allowed = baseline.files[where] ?? 0;
      if (!updateBaseline && found.length > allowed) {
        const sample = found
          .slice(0, 5)
          .map((f) => `    ${where}:${f.line}  "${f.text.slice(0, 60)}"`)
          .join('\n');
        problems.push(
          `${where}  ${found.length} hard-coded UI string(s), ${allowed} allowed: use a message from @ocopus/i18n (packages/i18n/README.md)\n${sample}`,
        );
      } else if (found.length < allowed) {
        lowered.push(`${where} ${allowed} → ${found.length}`);
      }
    }
  }
}

if (checkStrings && updateBaseline) {
  writeBaseline(BASELINE, { exempt: baseline.exempt, files: stringCounts });
  const total = Object.values(stringCounts).reduce((a, b) => a + b, 0);
  console.log(`i18n baseline written: ${total} string(s) in ${Object.values(stringCounts).filter(Boolean).length} file(s)`);
} else if (checkStrings) {
  for (const where of Object.keys(baseline.files)) {
    if (!(where in stringCounts) && !baseline.exempt.some((p) => where.startsWith(p))) {
      lowered.push(`${where} (gone)`);
    }
  }
  if (lowered.length) {
    console.log(
      `i18n: ${lowered.length} file(s) now below the baseline; tighten it with --update-baseline:\n  ${lowered.join('\n  ')}`,
    );
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} web-convention violation(s).`);
  process.exit(1);
}
const total = Object.values(stringCounts).reduce((a, b) => a + b, 0);
console.log(
  `web conventions ok (${[
    checkRaw && 'raw controls',
    checkTokens && 'tokens',
    checkStrings && `raw strings: ${total} left in the baseline`,
  ]
    .filter(Boolean)
    .join(', ')})`,
);
