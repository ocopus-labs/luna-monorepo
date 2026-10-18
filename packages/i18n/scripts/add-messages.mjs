#!/usr/bin/env node
// @ts-check
/**
 * Adds messages to en/hi/mr in one step, from a fragment file:
 *
 *   pnpm --filter @ocopus/i18n i18n:add path/to/fragment.json
 *
 * The fragment maps each key to its three texts (a plain string, or an inlang
 * variant array for plurals):
 *
 *   { "pos_ticket_title": { "en": "Ticket", "hi": "टिकट", "mr": "तिकीट" } }
 *
 * Keys are merged into `messages/{en,hi,mr}.json`, which stay sorted with
 * `$schema` first. A key that already exists with different English text is
 * an error (pick another key, or edit it by hand on purpose); the same text
 * is a no-op, so reusing a key is safe. A lock directory makes concurrent
 * runs (several people or agents converting areas at once) safe.
 */
import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES = ['en', 'hi', 'mr'];
const KEY = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
const lock = join(root, 'messages', '.add-lock');

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: i18n:add <fragment.json> [...]');
  process.exit(2);
}

/** @param {number} ms */
const sleep = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function acquire() {
  for (let i = 0; i < 600; i += 1) {
    try {
      mkdirSync(lock);
      return;
    } catch {
      // A lock older than a minute was left by a crashed run.
      try {
        if (Date.now() - statSync(lock).mtimeMs > 60_000)
          rmSync(lock, { recursive: true });
      } catch {
        /* gone already */
      }
      sleep(100);
    }
  }
  throw new Error(`i18n:add: could not take ${lock}`);
}

acquire();
try {
  /** @type {Record<string, Record<string, unknown>>} */
  const catalogues = {};
  for (const locale of LOCALES) {
    catalogues[locale] = JSON.parse(
      readFileSync(join(root, 'messages', `${locale}.json`), 'utf8'),
    );
  }
  const errors = [];
  let added = 0;
  for (const file of files) {
    /** @type {Record<string, Record<string, unknown>>} */
    const fragment = JSON.parse(readFileSync(resolve(file), 'utf8'));
    for (const [key, texts] of Object.entries(fragment)) {
      if (!KEY.test(key)) {
        errors.push(`${key}: not snake_case with an area prefix`);
        continue;
      }
      const missing = LOCALES.filter((l) => texts?.[l] === undefined);
      if (missing.length) {
        errors.push(`${key}: missing ${missing.join(', ')}`);
        continue;
      }
      const existing = catalogues.en[key];
      if (existing !== undefined) {
        if (JSON.stringify(existing) !== JSON.stringify(texts.en))
          errors.push(
            `${key}: already exists with different English (${JSON.stringify(existing)})`,
          );
        continue;
      }
      for (const locale of LOCALES) catalogues[locale][key] = texts[locale];
      added += 1;
    }
  }
  if (errors.length) {
    console.error(`i18n:add: nothing written\n  ${errors.join('\n  ')}`);
    process.exitCode = 1;
  } else {
    for (const locale of LOCALES) {
      const { $schema, ...messages } = catalogues[locale];
      const sorted = Object.fromEntries(
        Object.entries(messages).sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0,
        ),
      );
      writeFileSync(
        join(root, 'messages', `${locale}.json`),
        `${JSON.stringify({ $schema, ...sorted }, null, 2)}\n`,
      );
    }
    console.log(`i18n:add: ${added} new key(s)`);
  }
} finally {
  rmSync(lock, { recursive: true, force: true });
}
