import { describe, expect, it } from 'vitest';
import { guestOnlyFiles, type ManifestChunk } from './precache-scope';

const N = '.svelte-kit/generated/client-optimized/nodes';
const node = (route: string) =>
  `export { default as component } from "../../../../src/routes/${route}";`;

const manifest: Record<string, ManifestChunk> = {
  'node_modules/@sveltejs/kit/src/runtime/client/entry.js': {
    file: '_app/immutable/entry/start.a.js',
    imports: ['_shared.js'],
  },
  '.svelte-kit/generated/client-optimized/app.js': {
    file: '_app/immutable/entry/app.a.js',
    imports: ['_shared.js'],
    dynamicImports: [`${N}/0.js`, `${N}/5.js`, `${N}/9.js`],
  },
  '_shared.js': { file: '_app/immutable/chunks/shared.js' },
  [`${N}/0.js`]: {
    file: '_app/immutable/nodes/0.a.js',
    imports: ['_shared.js'],
    css: ['_app/immutable/assets/0.css'],
  },
  // A staff page: a static and a lazy chunk, and one it shares with the guest page.
  [`${N}/5.js`]: {
    file: '_app/immutable/nodes/5.a.js',
    imports: ['_both.js'],
    dynamicImports: ['_chart.js'],
  },
  // The guest QR menu: its own chunk, its CSS, and the shared one.
  [`${N}/9.js`]: {
    file: '_app/immutable/nodes/9.a.js',
    imports: ['_both.js', '_menu.js'],
    css: ['_app/immutable/assets/9.css'],
  },
  '_both.js': { file: '_app/immutable/chunks/both.js' },
  '_menu.js': {
    file: '_app/immutable/chunks/menu.js',
    assets: ['_app/immutable/assets/serif.woff2'],
  },
  '_chart.js': { file: '_app/immutable/chunks/chart.js' },
};
const nodes = new Map([
  [`${N}/0.js`, node('+layout.svelte')],
  [`${N}/5.js`, node('(protected)/[business]/[slug]/pos/+page.svelte')],
  [`${N}/9.js`, node('(store)/order/[slug]/[table]/+page.svelte')],
]);

describe('guestOnlyFiles', () => {
  it('lists only what guest and public pages alone load', () => {
    expect(guestOnlyFiles(manifest, nodes)).toEqual([
      '/_app/immutable/assets/9.css',
      '/_app/immutable/assets/serif.woff2',
      '/_app/immutable/chunks/menu.js',
      '/_app/immutable/nodes/9.a.js',
    ]);
  });

  it('keeps a file any staff route can load, statically or lazily', () => {
    const out = guestOnlyFiles(manifest, nodes);
    for (const kept of ['both.js', 'chart.js', 'shared.js', 'nodes/5.a.js', 'nodes/0.a.js']) {
      expect(out.some((f) => f.endsWith(kept))).toBe(false);
    }
  });

  it('leaves out nothing when there are no guest pages (the app build)', () => {
    const staffOnly = new Map([...nodes].filter(([k]) => !k.endsWith('/9.js')));
    expect(guestOnlyFiles(manifest, staffOnly)).toEqual([]);
  });

  it('treats (public) pages like guest pages', () => {
    const pub = new Map(nodes);
    pub.set(`${N}/9.js`, node('(public)/invite/[token]/+page.svelte'));
    expect(guestOnlyFiles(manifest, pub)).toContain('/_app/immutable/nodes/9.a.js');
  });
});
