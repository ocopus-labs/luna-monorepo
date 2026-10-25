import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareSpaRoutes, scanServerRoutes } from '../../scripts/spa-routes.mjs';

/** The SPA build's route tree (TAURI-02, tauri-offline-brief §3.1). */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tree(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'spa-routes-'));
  dirs.push(root);
  const source = join(root, 'routes');
  for (const [rel, body] of Object.entries(files)) {
    const file = join(source, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  return { source, target: join(root, 'out') };
}

describe('scripts/spa-routes.mjs', () => {
  it('no staff route in this app loads on the server any more', () => {
    expect(scanServerRoutes().offending).toEqual([]);
  });

  it('copies the staff tree without (public), (store) and the web endpoints', () => {
    const { source, target } = tree({
      '+layout.svelte': '',
      '(public)/+server.ts': '',
      '(public)/display/[slug]/+page.server.ts': '',
      '(public)/maintenance/+page.ts': '',
      '(public)/maintenance/+page.svelte': '',
      '(public)/credits/+page.svelte': '',
      '(public)/invite/[token]/+page.svelte': '',
      '(device)/pair/[[code]]/+page.svelte': '',
      '(store)/order/[slug]/+layout.server.ts': '',
      'launch/[[surface]]/+server.ts': '',
      'sw.js/+server.ts': '',
      '(auth)/login/+page.svelte': '',
      '(auth)/forget-password/+server.ts': '',
      '(protected)/+layout.ts': '',
      '(protected)/[business]/[slug]/pos/+layout.ts': '',
    });
    prepareSpaRoutes({ source, target });
    const has = (rel: string) => existsSync(join(target, rel));
    expect(has('(auth)/login/+page.svelte')).toBe(true);
    expect(has('(protected)/[business]/[slug]/pos/+layout.ts')).toBe(true);
    expect(has('(public)/maintenance/+page.ts')).toBe(true);
    expect(has('(public)/credits/+page.svelte')).toBe(true);
    // NAT-04: invitations and device pairing open inside the app.
    expect(has('(public)/invite/[token]/+page.svelte')).toBe(true);
    expect(has('(device)/pair/[[code]]/+page.svelte')).toBe(true);
    expect(has('(public)/+server.ts')).toBe(false);
    expect(has('(public)/display')).toBe(false);
    expect(has('(store)')).toBe(false);
    expect(has('launch')).toBe(false);
    expect(has('sw.js')).toBe(false);
    expect(has('(auth)/forget-password/+server.ts')).toBe(false);
    // The SPA's `/` (the web's is a server redirect to `/launch`).
    expect(readFileSync(join(target, '+page.ts'), 'utf8')).toContain("redirect(307, '/start')");
  });

  it('fails the build when a staff route loads on the server', () => {
    const { source, target } = tree({
      '(protected)/+layout.ts': '',
      '(protected)/[business]/[slug]/orders/+layout.server.ts': '',
      '(auth)/+page.server.ts': '',
    });
    expect(() => prepareSpaRoutes({ source, target })).toThrow(
      /\(protected\)\/\[business\]\/\[slug\]\/orders\/\+layout\.server\.ts/,
    );
    expect(scanServerRoutes(source).offending).toHaveLength(2);
  });
});
