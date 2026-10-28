#!/usr/bin/env node
// @ts-check
/**
 * UI-3 page-structure guard (ui-system plan §3, archetypes.md §10
 * "Guardrails"). Runs in `lint:guards` next to `ocopus-guards`, and keeps
 * pages from drifting away from the shared page parts in `@ocopus/ui` again.
 *
 *   node scripts/check-ui-structure.mjs            check (fails on new debt)
 *   node scripts/check-ui-structure.mjs --update   rewrite the baseline; only
 *                                                  ever removes or lowers entries
 *
 * Rules (all on .svelte files under src/, stories excluded):
 *
 *   raw-table      A raw `<table>` in src/routes/** or src/lib/**. Use
 *                  `DataTable` (figure columns, sticky first column, row
 *                  actions). Ratcheted per file.
 *   page-h1        An `<h1>` in a staff/HQ/admin `+page.svelte`. Use
 *                  `PageHeader` (one h1 per page, in the shared type scale).
 *                  Ratcheted per file. Out of scope: the guest, public and auth
 *                  route groups `(store)`, `(public)`, `(auth)` and the till
 *                  surfaces (`pos`, `kitchen-display`, `captain`), which have
 *                  their own visual direction (archetypes.md, intro).
 *   private-copy   A per-domain re-implementation of a shared page part:
 *                  - a file on the baseline's `privateCopies` list may not gain
 *                    importers (the count is in the baseline; it only shrinks);
 *                  - a new src/lib file whose *shape* matches a shared part may
 *                    not appear. Shapes (by component name, then content):
 *                      *PageHeader*                        → PageHeader
 *                      *Header that renders an <h1> or
 *                        wraps PageHeader                  → PageHeader
 *                      *Skeleton*                          → TableSkeleton / ListSkeleton /
 *                                                            FormSkeleton / KpiGrid loading
 *                        (allowed: a wrapper that only composes the shared
 *                         TableSkeleton/ListSkeleton/FormSkeleton, with no
 *                         <Skeleton> bars or <Table.*> of its own)
 *                      *Empty*, *(Plan|Locked|Upgrade|State|Empty)Notice → PageEmpty
 *                      *Kpi*, *Strip (StatStrip, OutletsStrip…) → KpiGrid + Kpi
 *                      *Toolbar (ListToolbar…)            → FilterBar
 *                    The names only seed the heuristic: the Header and Skeleton
 *                    shapes also look at the content, so a guest StoreHeader
 *                    or a dialog's header row doesn't trip it. Shapes skip the
 *                    guest and till folders (lib/store, lib/pos, lib/kds,
 *                    lib/captain, lib/display, lib/rider, lib/print).
 *                  `exempt` files (section/SectionView: it binds client-core
 *                  SectionState and the offline status, which packages/ui can't
 *                  import) are never counted.
 *   kpi-count      A `<KpiGrid>` with more than 6 `<Kpi>` children (archetypes
 *                  §3: one lead and at most 5 more). Not ratcheted: always
 *                  fails. Kpis rendered from an `{#each}` can't be counted
 *                  statically; the Playwright page-structure spec measures the
 *                  rendered row instead.
 *
 * Ratchet (like BND-2's boundaries:ratchet). The baseline,
 * `ui-structure-baseline.json` next to package.json, can only shrink:
 *   - a count above its baseline entry, or a file not in it, fails;
 *   - a count below it, or an entry whose file is gone, prints "baseline can
 *     shrink" (not a failure, so parallel migrations don't block each other);
 *     run --update and commit the smaller file;
 *   - --update refuses while anything is above the baseline, so it can only
 *     remove or lower entries;
 *   - when git has the base ref ($UI_STRUCTURE_BASE_REF, default origin/dev),
 *     a baseline with an entry or count the base copy doesn't have fails
 *     ("baseline grew"), so the file can't be hand-edited upwards either.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_NAME = 'ui-structure-baseline.json';
const BASELINE_PATH = join(WEB_DIR, BASELINE_NAME);
const DOC = 'docs/frontend/design/archetypes.md';
const UPDATE_CMD = 'pnpm --filter web lint:ui-structure --update';
const KPI_MAX = 6;

/** The archetypes.md §10 anchor for each rule, and the shared part to use. */
export const RULES = {
  'raw-table': { part: 'DataTable (moneyColumn / countColumn / textColumn)', anchor: 'raw-tables' },
  'page-h1': { part: 'PageHeader', anchor: 'page-headers' },
  'private-copy': { part: 'the shared @ocopus/ui part', anchor: 'private-copies' },
  'kpi-count': { part: 'KpiGrid with one lead and at most 5 Kpis', anchor: 'kpi-count' },
};

/** @typedef {{ exempt: string[], rawTables: Record<string, number>, pageH1: Record<string, number>, privateCopies: Record<string, number> }} Baseline */
/** @typedef {{ rawTables: Record<string, number>, pageH1: Record<string, number>, privateCopies: Record<string, number>, shapes: {file: string, part: string}[], kpi: {file: string, line: number, count: number}[] }} Scan */

const SKIP_DIRS = new Set([
  'node_modules',
  '.svelte-kit',
  'build',
  'dist',
  'storybook-static',
  'coverage',
]);
const H1_OUT_OF_SCOPE = [
  /^src\/routes\/\((?:store|public|auth)\)\//,
  /^src\/routes\/\(protected\)\/\[business\]\/\[slug\]\/(?:pos|kitchen-display|captain)\//,
];
const SHAPE_OUT_OF_SCOPE = /^src\/lib\/(?:store|pos|kds|captain|display|rider|print)\//;

/**
 * Shapes of a private page part: [name test, content test, shared part].
 * @type {{ name: RegExp, content?: (src: string) => boolean, part: string }[]}
 */
export const SHAPES = [
  { name: /PageHeader/, part: 'PageHeader' },
  {
    name: /Header$/,
    content: (src) => /<h1(?=[\s>])/.test(src) || /\bPageHeader\b/.test(src),
    part: 'PageHeader',
  },
  {
    name: /Skeleton/,
    content: (src) =>
      !(
        /\b(?:TableSkeleton|ListSkeleton|FormSkeleton)\b/.test(src) &&
        !/<Skeleton(?=[\s/>])/.test(src) &&
        !/<Table\./.test(src)
      ),
    part: 'TableSkeleton / ListSkeleton / FormSkeleton, or KpiGrid loading',
  },
  { name: /Empty|(?:Plan|Locked|Upgrade|State)Notice$/, part: 'PageEmpty' },
  { name: /Kpi|Strip$/, part: 'KpiGrid + Kpi' },
  { name: /Toolbar$/, part: 'FilterBar' },
];

/** Blank out HTML and block comments, keeping line numbers. @param {string} src */
export function stripComments(src) {
  const blank = (/** @type {string} */ m) => m.replace(/[^\n]/g, ' ');
  return src.replace(/<!--[\s\S]*?-->/g, blank).replace(/\/\*[\s\S]*?\*\//g, blank);
}

/** @param {string} src @param {RegExp} re */
const count = (src, re) => (src.match(re) ?? []).length;

/** @param {string} src @param {number} index */
const lineOf = (src, index) => src.slice(0, index).split('\n').length;

/**
 * Every `<KpiGrid>…</KpiGrid>` block with more than KPI_MAX direct `<Kpi>`s.
 * @param {string} src
 */
export function kpiOverflows(src) {
  /** @type {{ line: number, count: number }[]} */
  const out = [];
  for (const m of src.matchAll(/<KpiGrid(?=[\s>])[\s\S]*?<\/KpiGrid>/g)) {
    const n = count(m[0], /<Kpi(?=[\s/>])/g);
    if (n > KPI_MAX) out.push({ line: lineOf(src, m.index ?? 0), count: n });
  }
  return out;
}

/**
 * The shared part a src/lib component re-implements, by its name and content.
 * @param {string} file repo-relative path (src/lib/…)
 * @param {string} src
 */
export function shapeOf(file, src) {
  if (!file.startsWith('src/lib/') || SHAPE_OUT_OF_SCOPE.test(file)) return null;
  const name = posix.basename(file, '.svelte');
  const shape = SHAPES.find((s) => s.name.test(name) && (!s.content || s.content(src)));
  return shape?.part ?? null;
}

/** @param {string} file */
export const h1InScope = (file) =>
  file.startsWith('src/routes/') &&
  file.endsWith('/+page.svelte') &&
  !H1_OUT_OF_SCOPE.some((re) => re.test(file));

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP_DIRS.has(name)) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.(svelte|ts|js)$/.test(name) ? [path] : [];
  });
}

const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+\.svelte)['"]/g;

/**
 * Repo-relative targets of every `.svelte` import in a file.
 * @param {string} file @param {string} src
 */
function svelteImports(file, src) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const m of src.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? '';
    if (spec.startsWith('$lib/')) out.add(`src/lib/${spec.slice(5)}`);
    else if (spec.startsWith('.')) out.add(posix.normalize(posix.join(posix.dirname(file), spec)));
  }
  return out;
}

/** @param {string} file */
const skipped = (file) => /\.(test|spec)\.ts$/.test(file) || /\.stories\.svelte$/.test(file);

/**
 * Count a file's imports of the private copies (in place).
 * @param {Record<string, number>} copies @param {string} file @param {string} src
 */
function countImporters(copies, file, src) {
  for (const target of svelteImports(file, src)) {
    if (target !== file && target in copies) copies[target] = (copies[target] ?? 0) + 1;
  }
}

/**
 * The per-file rules of one in-scope .svelte file (in place).
 * @param {Scan} out @param {Set<string>} known @param {string} file @param {string} src
 */
function scanComponent(out, known, file, src) {
  const tables = count(src, /<table(?=[\s>])/g);
  if (tables) out.rawTables[file] = tables;
  const h1 = h1InScope(file) ? count(src, /<h1(?=[\s>])/g) : 0;
  if (h1) out.pageH1[file] = h1;
  const part = known.has(file) ? null : shapeOf(file, src);
  if (part) out.shapes.push({ file, part });
  for (const k of kpiOverflows(src)) out.kpi.push({ file, ...k });
}

/**
 * Scan src/ against the baseline's private-copy list and exemptions.
 * @param {Baseline} baseline
 * @returns {Scan}
 */
export function scan(baseline, root = WEB_DIR) {
  const exempt = new Set(baseline.exempt);
  /** @type {Scan} */
  const out = { rawTables: {}, pageH1: {}, privateCopies: {}, shapes: [], kpi: [] };
  const known = new Set(Object.keys(baseline.privateCopies));
  for (const k of known) if (existsSync(join(root, k))) out.privateCopies[k] = 0;

  for (const abs of walk(join(root, 'src'))) {
    const file = relative(root, abs).split(sep).join('/');
    if (skipped(file)) continue;
    const src = stripComments(readFileSync(abs, 'utf8'));
    countImporters(out.privateCopies, file, src);
    if (file.endsWith('.svelte') && !exempt.has(file)) scanComponent(out, known, file, src);
  }
  return out;
}

/** @param {string} rule @param {string} text */
function message(rule, text) {
  const r = RULES[/** @type {keyof typeof RULES} */ (rule)];
  return `${text}\n      use ${r.part}: ${DOC}#${r.anchor}`;
}

/** @typedef {'rawTables' | 'pageH1' | 'privateCopies'} RatchetKey */
/** @type {[RatchetKey, string, (f: string, n: number, allowed: number) => string][]} */
const RATCHETS = [
  ['rawTables', 'raw-table', (f, n, a) => `${f}  ${n} raw <table>, ${a} allowed`],
  ['pageH1', 'page-h1', (f, n, a) => `${f}  ${n} hand-rolled <h1>, ${a} allowed`],
  [
    'privateCopies',
    'private-copy',
    (f, n, a) => `${f}  private page part with ${n} importer(s), ${a} allowed: don't add callers`,
  ],
];

/**
 * One ratchet: counts above the baseline are problems, below it can shrink.
 * @param {{ now: Record<string, number>, allowed: Record<string, number>, key: RatchetKey, fail: (file: string, n: number, a: number) => string }} r
 * @param {{ problems: string[], shrinkable: string[] }} out
 */
function ratchet({ now, allowed, key, fail }, out) {
  for (const [file, n] of Object.entries(now)) {
    const a = allowed[file] ?? 0;
    if (n > a) out.problems.push(fail(file, n, a));
    else if (n < a) out.shrinkable.push(`${key}: ${file} ${a} → ${n}`);
  }
  const gone = Object.entries(allowed).filter(([file, a]) => !(file in now) && a > 0);
  for (const [file, a] of gone) out.shrinkable.push(`${key}: ${file} ${a} → gone`);
}

/**
 * Compare a scan with the baseline.
 * @param {Scan} found @param {Baseline} baseline
 */
export function compare(found, baseline) {
  const out = { problems: /** @type {string[]} */ ([]), shrinkable: /** @type {string[]} */ ([]) };
  for (const [key, rule, text] of RATCHETS) {
    const fail = (/** @type {string} */ f, /** @type {number} */ n, /** @type {number} */ a) =>
      message(rule, text(f, n, a));
    ratchet({ now: found[key], allowed: baseline[key], key, fail }, out);
  }
  for (const s of found.shapes) {
    const text = `${s.file}  looks like a private copy of ${s.part} (new file, not in the baseline)`;
    out.problems.push(message('private-copy', text));
  }
  for (const k of found.kpi) {
    const text = `${k.file}:${k.line}  KpiGrid with ${k.count} Kpis, at most ${KPI_MAX}`;
    out.problems.push(message('kpi-count', text));
  }
  return out;
}

/**
 * Entries in `next` that `base` doesn't have, or has lower.
 * @param {Baseline} next @param {Baseline} base
 */
export function grownEntries(next, base) {
  const grown = RATCHETS.flatMap(([key]) =>
    Object.entries(next[key] ?? {})
      .filter(([file, n]) => !(n <= (base[key]?.[file] ?? -1)))
      .map(([file, n]) => `${key}: ${file} ${base[key]?.[file] ?? 'new'} → ${n}`),
  );
  const exempt = new Set(base.exempt ?? []);
  for (const file of next.exempt.filter((f) => !exempt.has(f))) {
    grown.push(`exempt: ${file} (new exemption)`);
  }
  return grown;
}

/** @param {string} path @returns {Baseline} */
function readBaseline(path) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  return {
    exempt: raw.exempt ?? [],
    rawTables: raw.rawTables ?? {},
    pageH1: raw.pageH1 ?? {},
    privateCopies: raw.privateCopies ?? {},
  };
}

/** @param {Record<string, number>} obj */
const sorted = (obj) =>
  Object.fromEntries(
    Object.entries(obj)
      .filter(([, n]) => n > 0)
      .sort(([a], [b]) => a.localeCompare(b)),
  );

/** @param {Baseline} baseline @param {Scan} found */
function shrunk(baseline, found) {
  /** @param {Record<string, number>} now @param {Record<string, number>} was */
  const min = (now, was) =>
    sorted(Object.fromEntries(Object.entries(was).map(([f, a]) => [f, Math.min(a, now[f] ?? 0)])));
  return {
    $comment:
      'UI-3 ratchet (scripts/check-ui-structure.mjs, archetypes.md §10): raw <table>s, hand-rolled page <h1>s and the importer count of each private page part. Entries may only go down or go away; regenerate with `pnpm --filter web lint:ui-structure --update`, which refuses to add.',
    exempt: baseline.exempt,
    rawTables: min(found.rawTables, baseline.rawTables),
    pageH1: min(found.pageH1, baseline.pageH1),
    privateCopies: min(found.privateCopies, baseline.privateCopies),
  };
}

/** @param {string} ref */
function baseCopy(ref) {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: WEB_DIR,
      encoding: 'utf8',
    }).trim();
    const rel = relative(top, BASELINE_PATH).split(sep).join('/');
    const text = execFileSync('git', ['show', `${ref}:${rel}`], {
      cwd: WEB_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const raw = JSON.parse(text);
    return /** @type {Baseline} */ ({
      exempt: raw.exempt ?? [],
      rawTables: raw.rawTables ?? {},
      pageH1: raw.pageH1 ?? {},
      privateCopies: raw.privateCopies ?? {},
    });
  } catch {
    return null;
  }
}

/** @param {Record<string, number>} o */
const total = (o) => Object.values(o).reduce((a, b) => a + b, 0);

function main() {
  const update = process.argv.includes('--update');
  const started = Date.now();
  const baseline = readBaseline(BASELINE_PATH);
  const found = scan(baseline);
  const { problems, shrinkable } = compare(found, baseline);

  if (update) {
    if (problems.length) {
      console.error(problems.join('\n'));
      console.error(
        `\nui-structure --update refused: ${problems.length} violation(s) above the baseline. The baseline only shrinks; fix them first.`,
      );
      process.exit(1);
    }
    const next = shrunk(baseline, found);
    writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    console.log(
      `ui-structure baseline written: ${total(next.rawTables)} raw tables, ${total(next.pageH1)} page h1s, ${Object.keys(next.privateCopies).length} private copies (${total(next.privateCopies)} importers); ${shrinkable.length} entr(ies) lowered or removed.`,
    );
    return;
  }

  const ref = process.env.UI_STRUCTURE_BASE_REF ?? 'origin/dev';
  const base = baseCopy(ref);
  const grown = base ? grownEntries(baseline, base) : [];
  if (grown.length) {
    problems.push(
      `${BASELINE_NAME} grew against ${ref} (it may only shrink; fix the code instead):\n  ${grown.join('\n  ')}`,
    );
  }

  if (shrinkable.length) {
    console.log(
      `ui-structure: baseline can shrink (${shrinkable.length}); run \`${UPDATE_CMD}\` and commit the smaller file:\n  ${shrinkable.join('\n  ')}`,
    );
  }
  if (problems.length) {
    console.error(problems.join('\n'));
    console.error(`\n${problems.length} ui-structure violation(s). See ${DOC}#10-guardrails.`);
    process.exit(1);
  }
  console.log(
    `ui-structure ok (${total(found.rawTables)} raw tables, ${total(found.pageH1)} page h1s, ${Object.keys(found.privateCopies).length} private copies with ${total(found.privateCopies)} importers; ${base ? `base ${ref}` : `no baseline on ${ref}, growth check skipped`}; ${Date.now() - started} ms)`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
