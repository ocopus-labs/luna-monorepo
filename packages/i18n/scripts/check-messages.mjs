#!/usr/bin/env node
// @ts-check
/**
 * The message catalogue check (i18n-plan §6.2). Runs as this package's `lint`
 * and inside its tests, so `turbo run lint` and `turbo run test` both fail on:
 *
 * - a key that isn't snake_case or doesn't start with a registered area
 *   (`areas.json`): `shell_*`, `auth_*`, …;
 * - a key in en.json missing from hi.json or mr.json, for every area marked
 *   `shipped` (other areas only warn, so an area can be converted before its
 *   translations land);
 * - a key in hi/mr that en.json doesn't have (stale), an empty translation, or
 *   a translation whose `{placeholders}` differ from English;
 * - a key no source file uses (`m.key(`, `m['key']`, or a registered dynamic
 *   prefix such as `nav_<id>`). Dead strings cost bytes and translator time.
 *
 * No network and no inlang CLI: it reads the JSON files directly.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(root, '..', '..');

/** Where message calls live (relative to the repo root). */
const SOURCE_DIRS = [
  'apps/web/src',
  'packages/ui/src',
  'packages/client-core/src',
  'packages/i18n/src',
];
const SKIP = new Set([
  'node_modules',
  '.svelte-kit',
  'build',
  'build-spa',
  'dist',
  'paraglide',
]);
const KEY = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

/** @param {string} file */
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/**
 * @typedef {{ shipped: boolean, description: string }} Area
 * @typedef {{ areas: Record<string, Area>, dynamic: string[] }} AreasFile
 */

/** @param {unknown} value @returns {string[]} every string inside a message (variants too) */
function strings(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') {
    const match = /** @type {{ match?: Record<string, unknown> }} */ (value)
      .match;
    return match ? Object.values(match).flatMap(strings) : [];
  }
  return [];
}

/** @param {unknown} value */
function placeholders(value) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const s of strings(value))
    for (const m of s.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) out.add(m[1]);
  return [...out].sort().join(',');
}

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((/** @type {string} */ name) => {
    if (SKIP.has(name)) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.(svelte|ts|js)$/.test(name) &&
      !/\.(test|spec|stories)\./.test(name)
      ? [path]
      : [];
  });
}

/** Every message key the source mentions: `m.key`, `m['key']`, `'key'` in a key map. */
function usedKeys() {
  /** @type {Set<string>} */
  const used = new Set();
  for (const dir of SOURCE_DIRS) {
    for (const file of walk(join(repo, dir))) {
      const src = readFileSync(file, 'utf8');
      for (const match of src.matchAll(/\bm\.([a-z][a-z0-9_]*)\b/g))
        used.add(match[1]);
      for (const match of src.matchAll(/\bm\[['"]([a-z][a-z0-9_]*)['"]\]/g))
        used.add(match[1]);
      // A key named as a string (a typed key map: `messageKey: 'shell_x'`).
      for (const match of src.matchAll(
        /['"`]([a-z][a-z0-9]*_[a-z0-9_]+)['"`]/g,
      ))
        used.add(match[1]);
    }
  }
  return used;
}

/**
 * @param {{ checkUnused?: boolean }} [options]
 * @returns {{ errors: string[], warnings: string[], counts: Record<string, number> }}
 */
export function checkMessages(options = {}) {
  const { checkUnused = true } = options;
  /** @type {AreasFile} */
  const areasFile = readJson(join(root, 'areas.json'));
  const settings = readJson(join(root, 'project.inlang', 'settings.json'));
  const base = settings.baseLocale;
  /** @type {string[]} */
  const locales = settings.locales;
  /** @type {Record<string, Record<string, unknown>>} */
  const catalogues = {};
  for (const locale of locales) {
    const { $schema: _schema, ...messages } = readJson(
      join(root, 'messages', `${locale}.json`),
    );
    catalogues[locale] = messages;
  }
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  const en = catalogues[base];
  const areaOf = (/** @type {string} */ key) =>
    Object.keys(areasFile.areas)
      .filter((a) => key.startsWith(`${a}_`))
      .sort((a, b) => b.length - a.length)[0];

  for (const [key, value] of Object.entries(en)) {
    if (!KEY.test(key))
      errors.push(`${base}: "${key}" is not snake_case with an area prefix`);
    const area = areaOf(key);
    if (!area)
      errors.push(
        `${base}: "${key}" has no registered area (packages/i18n/areas.json)`,
      );
    if (strings(value).some((s) => !s.trim()))
      errors.push(`${base}: "${key}" is empty`);
    for (const locale of locales) {
      if (locale === base) continue;
      const translated = catalogues[locale][key];
      if (translated === undefined) {
        const line = `${locale}: missing "${key}"`;
        (area && areasFile.areas[area].shipped ? errors : warnings).push(line);
        continue;
      }
      if (strings(translated).some((s) => !s.trim()))
        errors.push(`${locale}: "${key}" is empty`);
      if (placeholders(translated) !== placeholders(value)) {
        errors.push(
          `${locale}: "${key}" placeholders {${placeholders(translated)}} differ from English {${placeholders(value)}}`,
        );
      }
    }
  }
  for (const locale of locales) {
    if (locale === base) continue;
    for (const key of Object.keys(catalogues[locale])) {
      if (!(key in en))
        errors.push(
          `${locale}: "${key}" is not in ${base}.json (stale; remove it)`,
        );
    }
  }
  if (checkUnused) {
    const used = usedKeys();
    for (const key of Object.keys(en)) {
      if (used.has(key)) continue;
      if (areasFile.dynamic.some((prefix) => key.startsWith(prefix))) continue;
      errors.push(
        `${base}: "${key}" is not used anywhere (remove it, or register a dynamic prefix)`,
      );
    }
  }
  const counts = Object.fromEntries(
    locales.map((l) => [l, Object.keys(catalogues[l]).length]),
  );
  return { errors, warnings, counts };
}

const isMain =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const { errors, warnings, counts } = checkMessages();
  for (const w of warnings) console.warn(`warn  ${w}`);
  if (errors.length) {
    console.error(errors.map((e) => `error ${e}`).join('\n'));
    console.error(
      `\n${errors.length} message problem(s). See packages/i18n/README.md.`,
    );
    process.exit(1);
  }
  const where =
    relative(process.cwd(), join(root, 'messages')).split(sep).join('/') || '.';
  console.log(
    `messages ok (${Object.entries(counts)
      .map(([l, n]) => `${l} ${n}`)
      .join(', ')}; ${warnings.length} warning(s)) in ${where}`,
  );
}
