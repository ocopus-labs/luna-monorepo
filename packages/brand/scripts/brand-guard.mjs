#!/usr/bin/env node
/**
 * brand-guard: fail when a brand name is hardcoded outside packages/brand
 * (marketing-brief §4.3). Every name in GUARDED_BRAND_NAMES is matched
 * case-insensitively as a whole word. Ignored: the `@ocopus/` workspace scope
 * and other internal identifiers (`ocopus-guards`, `ocopus-shell-*`,
 * `ocopus:theme`, `x-ocopus-client`), which are company-scoped and stay, and a
 * company name from GUARD_ALLOWED_PHRASES ("Ocopus Labs"): the company isn't
 * the product.
 *
 *   brand-guard [--allow <name>] <path>...
 *
 * Paths may be files or directories (node_modules, .astro and .turbo are
 * skipped). `--allow` exempts one name, which is how the built-output check
 * lets the active brand's own name through. Exits 1 with file:line per hit.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { GUARD_ALLOWED_PHRASES, GUARDED_BRAND_NAMES } from '../src/index.ts';

const TEXT = new Set([
  '.astro', '.svelte', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.mdx',
  '.css', '.html', '.svg', '.txt', '.xml', '.yml', '.yaml', '.webmanifest',
]);
const SKIP_DIRS = new Set(['node_modules', '.astro', '.turbo', '.lighthouseci']);
const SPECIAL_FILES = new Set(['_redirects', '_headers']);

const args = process.argv.slice(2);
const allow = new Set();
const roots = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--allow') allow.add(String(args[++i] ?? '').toLowerCase());
  else roots.push(args[i]);
}
if (roots.length === 0) {
  console.error('brand-guard: give at least one path');
  process.exit(2);
}

const names = GUARDED_BRAND_NAMES.filter((n) => !allow.has(n.toLowerCase()));
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A name followed by the rest of an allowed phrase ("Ocopus" + " Labs") is the
// company, not the product, so it doesn't match.
const term = (name) => {
  const rests = GUARD_ALLOWED_PHRASES.filter((p) => p.toLowerCase().startsWith(`${name.toLowerCase()} `)).map(
    (p) => `(?!\\s+${p.slice(name.length).trim().split(/\s+/).map(escape).join('\\s+')}(?!\\w))`,
  );
  return `${escape(name)}(?![\\w:-])${rests.join('')}`;
};
// Whole word, case-insensitive. Internal identifiers never match: the
// `@ocopus/` package scope, and a name joined to an identifier by `-`, `:` or
// `%` (`ocopus-guards`, `ocopus-shell-*`, `ocopus:theme`, `x-ocopus-client`,
// `%ocopus.palette%`). Those are company-scoped and never shown to customers.
const pattern = new RegExp(`(?<![@\\w%-])(?:${names.map(term).join('|')})`, 'i');

function* files(path) {
  if (statSync(path).isFile()) {
    yield path;
    return;
  }
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const full = join(path, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* files(full);
    } else if (TEXT.has(extname(entry.name).toLowerCase()) || SPECIAL_FILES.has(entry.name)) {
      yield full;
    }
  }
}

const hits = [];
for (const root of roots) {
  for (const file of files(root)) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      const m = line.match(pattern);
      if (m) hits.push(`${relative(process.cwd(), file)}:${i + 1}: "${m[0]}"`);
    });
  }
}

if (hits.length) {
  console.error(
    `brand-guard: ${hits.length} hardcoded brand name(s). Read the name from @ocopus/brand instead:\n  ${hits.join('\n  ')}`,
  );
  process.exit(1);
}
console.log(`brand-guard: clean (${roots.join(', ')})`);
