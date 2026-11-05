/**
 * Post-build checks on dist/ (marketing-brief §3.6, §4.3, §4.5):
 *  - brand-guard over the built output, allowing only the active brand's name;
 *  - no denylisted claim in any page;
 *  - JS budgets: per-page JS before interaction (scripts the HTML loads) and
 *    each island chunk against its row in §3.5, gzipped.
 *
 *   node scripts/check-dist.mjs [--report]
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';

const DIST = 'dist';
const report = process.argv.includes('--report');
const require = createRequire(import.meta.url);
const brandDir = require.resolve('@ocopus/brand/package.json').replace(/package\.json$/, '');
const { resolveBrand } = await import(new URL(`file:///${join(brandDir, 'src/index.ts').replace(/\\/g, '/')}`).href);
const brand = resolveBrand(process.env);
const errors = [];

// 1. Brand names in the output.
try {
  execFileSync(process.execPath, [join(brandDir, 'scripts/brand-guard.mjs'), '--allow', brand.name, DIST], { stdio: 'pipe' });
} catch (e) {
  errors.push(String(e.stderr || e.message).trim());
}

function* files(dir, ext) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p, ext);
    else if (p.endsWith(ext)) yield p;
  }
}
const gz = (buf) => gzipSync(buf, { level: 9 }).length;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

// 2. Denied claims (visible text only, scripts and styles stripped). A
// comparison, a guide or the FAQ hub (which repeats them) may name another
// product or say plainly what we don't integrate with: COMPARISON_ONLY in
// src/content/claims.ts.
const DENIED = [
  'AI-powered', 'franchise', 'white label', 'white-label', 'API access', 'delivery partner', 'trusted by', 'bank-grade',
  'uptime', 'ISO 27001', 'SOC 2', 'AI-native', 'agentic', 'autopilot', 'files your GST',
];
const COMPARISON_ONLY = ['Petpooja', 'Swiggy', 'Zomato', 'works offline', 'offline mode'];
const pages = [...files(DIST, '.html')];
for (const page of pages) {
  const name = relative(DIST, page).replace(/\\/g, '/');
  const text = readFileSync(page, 'utf8')
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ');
  const comparison = /^(compare|guides)(\/|\.html$)/.test(name) || name === 'faq.html';
  for (const phrase of [...DENIED, ...(comparison ? [] : COMPARISON_ONLY)]) {
    if (text.toLowerCase().includes(phrase.toLowerCase())) errors.push(`${name}: denied claim "${phrase}"`);
  }
}

// 2b–2e. JSON-LD, internal links, the sitemap and llms.txt (check-content-dist.mjs).
const { checkContentDist } = await import('./check-content-dist.mjs');
const content = checkContentDist(DIST, pages);
errors.push(...content.errors);

// 3. JS budgets (brief §3.6): what each page runs before any interaction.
const BEFORE = { 'index.html': 2 * 1024, 'pricing.html': 6 * 1024, default: 1 * 1024 };
const TOTAL_HOME = 8 * 1024; // no islands since the calm direction (was 45 KB with the demos)
const jsSize = new Map();
for (const f of files(join(DIST, '_astro'), '.js')) jsSize.set(`/_astro/${relative(join(DIST, '_astro'), f).replace(/\\/g, '/')}`, gz(readFileSync(f)));
const totalJs = [...jsSize.values()].reduce((a, b) => a + b, 0);

const rows = [];
for (const page of pages) {
  const html = readFileSync(page, 'utf8');
  let before = 0;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/application\/ld\+json/.test(m[1])) continue;
    const src = /src="([^"]+)"/.exec(m[1])?.[1];
    before += src ? (jsSize.get(src) ?? 0) : gz(Buffer.from(m[2]));
  }
  // Static imports of the entry are fetched up front too.
  for (const m of html.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)) before += jsSize.get(m[1]) ?? 0;
  const name = relative(DIST, page).replace(/\\/g, '/');
  const limit = BEFORE[name] ?? BEFORE.default;
  rows.push([name, before, limit]);
  if (before > limit) errors.push(`${name}: ${kb(before)} JS before interaction > ${kb(limit)}`);
}
if (totalJs > TOTAL_HOME) errors.push(`total JS ${kb(totalJs)} > ${kb(TOTAL_HOME)}`);

if (report || errors.length) {
  console.log('JS before interaction (gz):');
  for (const [n, b, l] of rows) console.log(`  ${n.padEnd(16)} ${kb(b).padStart(9)}  (budget ${kb(l)})`);
  console.log(`All JS chunks (gz): ${kb(totalJs)} (home budget ${kb(TOTAL_HOME)})`);
  for (const [n, s] of [...jsSize].sort((a, b) => b[1] - a[1])) console.log(`  ${n.padEnd(48)} ${kb(s).padStart(9)}`);
}
if (errors.length) {
  console.error(`check-dist failed:\n  ${errors.join('\n  ')}`);
  process.exit(1);
}
console.log(`check-dist: ${pages.length} pages clean (${content.ld} JSON-LD blocks, ${content.links} internal links; sitemap and llms.txt complete), JS within budget`);
