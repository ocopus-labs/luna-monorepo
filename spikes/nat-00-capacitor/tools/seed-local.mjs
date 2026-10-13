#!/usr/bin/env node
/**
 * Seed a spike business on a LOCAL test stack (API + web dev server against a
 * throwaway DB such as pos_test). Never point this at the hosted preview.
 *
 *   E2E_BASE_URL=http://localhost:5181 E2E_API_URL=http://localhost:3010 \
 *   E2E_DATABASE_URL=<pos_test url> node tools/seed-local.mjs [out.json]
 *
 * Reuses apps/web's e2e fixtures: the spec is copied into apps/web/tests/e2e,
 * run with Playwright (no browser is opened), then removed.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..', '..');
const web = join(repo, 'apps', 'web');
const target = join(web, 'tests', 'e2e', 'nat00-seed.spec.ts');
const out = resolve(process.argv[2] ?? join(here, '..', 'results', 'local-seed.json'));
for (const k of ['E2E_BASE_URL', 'E2E_API_URL', 'E2E_DATABASE_URL']) {
  if (!process.env[k]) {
    console.error(`set ${k} (local test stack only)`);
    process.exit(2);
  }
}
if (/rohitk06\.in/.test(process.env.E2E_BASE_URL + process.env.E2E_API_URL)) {
  console.error('refusing to seed the hosted preview');
  process.exit(2);
}
copyFileSync(join(here, 'seed', 'nat00-seed.spec.ts'), target);
try {
  const r = spawnSync('pnpm', ['exec', 'playwright', 'test', 'tests/e2e/nat00-seed.spec.ts', '--reporter=list'], {
    cwd: web,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, NAT00_SEED_OUT: out, DATABASE_URL: process.env.E2E_DATABASE_URL },
  });
  process.exitCode = r.status ?? 1;
} finally {
  rmSync(target, { force: true });
}
console.log(`seed written to ${out}`);
