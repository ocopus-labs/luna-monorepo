#!/usr/bin/env node
/**
 * Module boundary ratchet (BND-2, foundations plan §6). Wraps the BND-1
 * dependency-cruiser config (.dependency-cruiser.cjs) with one cruise and
 * three checks:
 *
 *   pnpm --filter api boundaries          check (CI step "API module boundaries")
 *   pnpm --filter api boundaries:ratchet  rewrite the baseline after fixing violations
 *
 * check fails when
 *   1. a violation is not in .dependency-cruiser-known-violations.json (new debt);
 *   2. a file changed against the base ref imports another module's internals
 *      instead of its index.ts barrel, even if that import is in the baseline
 *      (touch a file, clean its imports; untouched legacy files are grandfathered);
 *   3. the baseline lists violations that no longer exist (stale: run
 *      boundaries:ratchet and commit the smaller file);
 *   4. the baseline has more entries than the base ref's copy (it may only shrink).
 *
 * ratchet rewrites the baseline from the current code but refuses while any
 * violation is new, so it can only shrink the file. `--accept-new` overrides
 * that for a deliberate exception (say so in the PR); check 4 still fails in
 * CI if the file grew overall.
 *
 * Base ref: $BOUNDARIES_BASE_REF, default origin/dev (CI passes HEAD^1: the PR
 * merge commit's first parent, or the previous commit on a push). The changed
 * set is the diff from merge-base(base, HEAD) plus uncommitted and untracked
 * files. If git or the ref is unavailable, checks 2 and 4 are skipped with a
 * note; checks 1 and 3 always run.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cruise } from 'dependency-cruiser';
import extractDepcruiseOptions from 'dependency-cruiser/config-utl/extract-depcruise-options';
import extractTSConfig from 'dependency-cruiser/config-utl/extract-ts-config';

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_NAME = '.dependency-cruiser-known-violations.json';
const BASELINE = join(API_DIR, BASELINE_NAME);
const BARREL_RULES = new Set([
  'no-deep-module-import',
  'no-deep-module-import-from-shared',
]);
const RATCHET_CMD = 'pnpm --filter api boundaries:ratchet';
const MAX_LIST = 40;

const mode = process.argv.includes('--ratchet') ? 'ratchet' : 'check';
const acceptNew = process.argv.includes('--accept-new');

const key = (v) => `${v.rule.name}|${v.from}|${v.to}`;
const show = (v) => `  ${v.rule.name}: ${v.from} -> ${v.to}`;

/** Entries of `a` not matched by an entry of `b` (multiset difference). */
function minus(a, b) {
  const left = new Map();
  for (const v of b) left.set(key(v), (left.get(key(v)) ?? 0) + 1);
  return a.filter((v) => {
    const n = left.get(key(v)) ?? 0;
    if (n === 0) return true;
    left.set(key(v), n - 1);
    return false;
  });
}

function printList(title, list, ruleComments) {
  console.error(`\n${title} (${list.length}):`);
  for (const v of list.slice(0, MAX_LIST)) console.error(show(v));
  if (list.length > MAX_LIST)
    console.error(`  ... and ${list.length - MAX_LIST} more`);
  if (ruleComments) {
    const rules = [...new Set(list.map((v) => v.rule.name))];
    for (const r of rules)
      if (ruleComments.get(r)) console.error(`  [${r}] ${ruleComments.get(r)}`);
  }
}

function git(args) {
  return execFileSync('git', args, {
    cwd: API_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

/** Changed files under apps/api (paths relative to it), or null without git/base. */
function changedFiles(base) {
  try {
    git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
  } catch {
    return null;
  }
  let from = base;
  try {
    from = git(['merge-base', base, 'HEAD']).trim();
  } catch {
    // Shallow clone without a merge base: diff against the ref itself.
  }
  const lines = [
    ...git([
      'diff',
      '--name-only',
      '--relative',
      '--diff-filter=ACMR',
      from,
      '--',
      '.',
    ]).split('\n'),
    ...git(['ls-files', '--others', '--exclude-standard', '--', '.']).split(
      '\n',
    ),
  ];
  return new Set(
    lines.map((l) => l.trim().replace(/\\/g, '/')).filter(Boolean),
  );
}

function baseBaseline(base) {
  try {
    return JSON.parse(git(['show', `${base}:apps/api/${BASELINE_NAME}`]));
  } catch {
    return null;
  }
}

async function cruiseNow() {
  const started = Date.now();
  const options = await extractDepcruiseOptions(
    join(API_DIR, '.dependency-cruiser.cjs'),
  );
  const tsConfig = extractTSConfig(join(API_DIR, 'tsconfig.json'));
  const cwd = process.cwd();
  process.chdir(API_DIR); // rule paths are relative to apps/api
  try {
    const result = await cruise(
      ['src'],
      { ...options, outputType: 'baseline' },
      null,
      { tsConfig },
    );
    const ruleComments = new Map(
      options.ruleSet.forbidden.map((r) => [r.name, r.comment]),
    );
    return {
      violations: JSON.parse(result.output),
      raw: result.output,
      ruleComments,
      ms: Date.now() - started,
    };
  } finally {
    process.chdir(cwd);
  }
}

const known = JSON.parse(readFileSync(BASELINE, 'utf8'));
const { violations, raw, ruleComments, ms } = await cruiseNow();
const fresh = minus(violations, known);
const fixed = minus(known, violations);

if (mode === 'ratchet') {
  if (fresh.length && !acceptNew) {
    printList(
      'New violations; fix these before ratcheting (the baseline only shrinks)',
      fresh,
      ruleComments,
    );
    console.error(
      `\nboundaries:ratchet refused. Use --accept-new only for a deliberate exception, and say so in the PR.`,
    );
    process.exit(1);
  }
  writeFileSync(BASELINE, raw.endsWith('\n') ? raw : `${raw}\n`);
  console.log(
    `Baseline rewritten: ${known.length} -> ${violations.length} entries` +
      ` (${fixed.length} fixed${fresh.length ? `, ${fresh.length} accepted as new` : ''}). Commit ${BASELINE_NAME}.`,
  );
  process.exit(0);
}

const base = process.env.BOUNDARIES_BASE_REF || 'origin/dev';
const errors = [];

if (fresh.length) {
  printList(
    'New boundary violations (not in the baseline)',
    fresh,
    ruleComments,
  );
  errors.push('new violations');
}

const changed = changedFiles(base);
if (changed) {
  const bypass = violations.filter(
    (v) => BARREL_RULES.has(v.rule.name) && changed.has(v.from),
  );
  const bypassOnlyKnown = minus(bypass, fresh);
  if (bypassOnlyKnown.length) {
    printList(
      `Barrel bypass in files changed vs ${base} (import 'src/modules/<x>', not its internals; ` +
        `then run ${RATCHET_CMD})`,
      bypassOnlyKnown,
      ruleComments,
    );
    errors.push('barrel bypass in changed files');
  }
} else {
  console.log(
    `note: ${base} not available; skipped the changed-files barrel check and the growth check.`,
  );
}

if (fixed.length) {
  printList(
    `Stale baseline: these violations are gone. Run ${RATCHET_CMD} and commit the smaller file`,
    fixed,
  );
  errors.push('stale baseline');
}

const baseKnown = changed ? baseBaseline(base) : null;
if (baseKnown) {
  if (known.length > baseKnown.length) {
    console.error(
      `\nThe baseline grew: ${baseKnown.length} entries on ${base}, ${known.length} now. ` +
        `It may only shrink; fix the new imports instead of adding them to ${BASELINE_NAME}.`,
    );
    errors.push('baseline grew');
  } else {
    const swapped = minus(known, baseKnown);
    if (swapped.length) {
      printList(
        `warning: baseline entries not on ${base} (allowed because the file did not grow; explain in the PR)`,
        swapped,
      );
    }
  }
}

if (errors.length) {
  console.error(
    `\nboundaries: FAILED (${errors.join(', ')}). ${violations.length} violations, baseline ${known.length}, ${ms} ms.`,
  );
  process.exit(1);
}
console.log(
  `boundaries: OK. ${violations.length} known violations (baseline ${known.length}` +
    `${baseKnown ? `, ${base} ${baseKnown.length}` : ''}), ` +
    `${changed ? `${changed.size} changed files checked for barrel imports` : 'changed-files check skipped'}, ${ms} ms.`,
);
