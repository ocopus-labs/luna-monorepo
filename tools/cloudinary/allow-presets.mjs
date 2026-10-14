#!/usr/bin/env node
/**
 * Cloudinary strict transformations allow-list (read-layer-brief §7.2, D-R10,
 * READ-01). Run by a human with the account's API secret, never in CI.
 *
 *   node tools/cloudinary/allow-presets.mjs                 # dry run: print the strings
 *   CLOUDINARY_CLOUD_NAME=… CLOUDINARY_API_KEY=… CLOUDINARY_API_SECRET=… \
 *     node tools/cloudinary/allow-presets.mjs --apply [--probe <versioned image URL>]
 *
 * `--apply` marks every preset string (`@ocopus/domain` IMAGE_PRESETS, one
 * canonical string per preset and DPR) `allowed_for_strict` through the Admin
 * API. Do this BEFORE turning strict transformations on (Settings › Security
 * › "Strict transformations"), or every resized photo 404s until it is done
 * (the web then falls back to the original URL, so photos still show, at full
 * size).
 *
 * `--probe <url>` (after strict mode is on) checks one of our versioned image
 * URLs: every preset must answer 200 and an unlisted variant (`w_123`) must be
 * refused. The secret is read from the environment and never printed.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// The built CJS entry of the domain package (pnpm --filter @ocopus/domain build).
const { allImagePresetTransformations } = require('../../packages/domain/dist/index.cjs');

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const probeAt = args.indexOf('--probe');
const probe = probeAt >= 0 ? args[probeAt + 1] : null;
const strings = allImagePresetTransformations();

console.log(`Preset transformations (${strings.length}):`);
for (const s of strings) console.log(`  ${s}`);

const cloud = process.env.CLOUDINARY_CLOUD_NAME;
const key = process.env.CLOUDINARY_API_KEY;
const secret = process.env.CLOUDINARY_API_SECRET;

if (apply) {
  if (!cloud || !key || !secret) {
    console.error('Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.');
    process.exit(2);
  }
  const auth = `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`;
  for (const t of strings) {
    const body = new URLSearchParams({ transformation: t, allowed_for_strict: 'true' });
    const res = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/transformations`, {
      method: 'PUT',
      headers: { authorization: auth, 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    // A string Cloudinary hasn't derived yet may 404 on update; create it first.
    if (res.status === 404) {
      const created = await fetch(
        `https://api.cloudinary.com/v1_1/${cloud}/transformations/${encodeURIComponent(t)}`,
        {
          method: 'POST',
          headers: { authorization: auth, 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ transformation: t, allowed_for_strict: 'true' }),
        },
      );
      console.log(`${created.ok ? 'created+allowed' : `FAILED ${created.status}`}  ${t}`);
      continue;
    }
    console.log(`${res.ok ? 'allowed' : `FAILED ${res.status}`}  ${t}`);
  }
}

if (probe) {
  const m = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(?:.*?\/)?(v\d+\/.+)$/.exec(probe);
  if (!m) {
    console.error('--probe needs a versioned res.cloudinary.com image URL');
    process.exit(2);
  }
  let ok = true;
  for (const t of strings) {
    const res = await fetch(`${m[1]}${t}/${m[2]}`, { method: 'GET' });
    if (res.status !== 200) ok = false;
    console.log(`${res.status}  ${t}`);
  }
  const rogue = await fetch(`${m[1]}w_123/${m[2]}`);
  console.log(`${rogue.status}  w_123 (must be refused once strict mode is on)`);
  if (rogue.status < 400) ok = false;
  process.exit(ok ? 0 : 1);
}

if (!apply && !probe) console.log('\nDry run. Add --apply (and the env vars) to allow-list them.');
