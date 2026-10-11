import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const GUARD = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'brand-guard.mjs');
const dirs: string[] = [];

function run(files: Record<string, string>, extra: string[] = []): { code: number; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'brand-guard-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  try {
    const out = execFileSync(process.execPath, [GUARD, ...extra, dir], { encoding: 'utf8', stdio: 'pipe' });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status: number; stderr: string };
    return { code: err.status, out: err.stderr };
  }
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('brand-guard', () => {
  it('passes clean files and the @ocopus/ import scope', () => {
    expect(run({ 'a.ts': "import { x } from '@ocopus/domain';\nconst n = BRAND.name;" }).code).toBe(0);
  });

  it('fails on a hardcoded name, case-insensitively, with file:line', () => {
    const r = run({ 'src/page.astro': '<h1>Welcome</h1>\n<p>Try OCOPUS today</p>', 'b.svelte': 'Orvia' });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/page\.astro:2: "OCOPUS"/);
    expect(r.out).toMatch(/b\.svelte:1: "Orvia"/);
  });

  it('checks _redirects and _headers too', () => {
    expect(run({ _redirects: '/a https://ocopus.in 301' }).code).toBe(1);
  });

  it('lets --allow exempt the active brand in built output', () => {
    expect(run({ 'index.html': '<title>Menova</title>' }, ['--allow', 'Menova']).code).toBe(0);
    expect(run({ 'index.html': '<title>Menova RestaurantPro</title>' }, ['--allow', 'Menova']).code).toBe(1);
  });
});
