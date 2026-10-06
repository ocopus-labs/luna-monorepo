#!/usr/bin/env node
// @ts-check
/**
 * Web UI convention guards (PRD 00 §13, CLAUDE.md "Web UI conventions").
 * Runs first in `lint` for apps/web and packages/ui, ahead of ESLint, and
 * fails the build on a violation.
 *
 *   ocopus-guards [--raw-controls] [--tokens] <dir>...
 *
 * --tokens        no grey-scale palette utilities (bg-gray-500, text-zinc-400, …)
 *                 and no arbitrary hex colours (bg-[#123456]) in .svelte/.ts/.js
 *                 files; use the semantic tokens from @ocopus/ui/styles.css.
 * --raw-controls  no raw <button>, <input>, <select>, <textarea>, <dialog> or
 *                 <label> in .svelte files; use the @ocopus/ui primitives.
 *                 (packages/ui itself is exempt: it builds those primitives.)
 *
 * Always: no Lucide imports. Icons are Solar, through the @ocopus/ui `Icon`
 * registry (packages/ui/src/icons/registry.ts).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const args = process.argv.slice(2);
const checkTokens = args.includes('--tokens');
const checkRaw = args.includes('--raw-controls');
const dirs = args.filter((a) => !a.startsWith('--'));
if (dirs.length === 0 || (!checkTokens && !checkRaw)) {
  console.error('usage: ocopus-guards [--raw-controls] [--tokens] <dir>...');
  process.exit(2);
}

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
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} web-convention violation(s).`);
  process.exit(1);
}
console.log(`web conventions ok (${[checkRaw && 'raw controls', checkTokens && 'tokens'].filter(Boolean).join(', ')})`);
