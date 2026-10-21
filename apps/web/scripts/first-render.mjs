/**
 * The JS a few entry routes load before their first render (perf plan
 * §2.6.4): the static import closure of SvelteKit's entry, `app.js` and the
 * route's nodes, read from the client build's Vite manifest. Lazy chunks
 * (`import()`) are not part of it. Shared by `bundle-report.mjs` (sizes,
 * information only) and `check-lazy-vendors.mjs` (what must stay lazy).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** The routes measured: [label, route files, how many node files it needs]. */
export const FIRST_RENDER_ROUTES = [
  ['root (every route)', ['+layout.svelte'], 1],
  [
    'guest QR menu',
    ['+layout.svelte', '(store)/+layout.svelte', '(store)/order/[slug]/[table]/+page.svelte'],
    3,
  ],
  [
    'staff POS',
    [
      '+layout.svelte',
      '(protected)/+layout.svelte',
      '(protected)/[business]/[slug]/+layout.svelte',
      '(protected)/[business]/[slug]/pos/+layout.',
      '(protected)/[business]/[slug]/pos/+page.svelte',
    ],
    5,
  ],
];

/**
 * `{ label, files }` for every measured route in this build (files relative
 * to `<kitDir>/output/client`), `files: null` when the route isn't in it;
 * null when the build wrote no manifest.
 */
export function firstRenderClosures(kitDir) {
  const out = join(kitDir, 'output', 'client');
  const manifestPath = join(out, '.vite', 'manifest.json');
  if (!existsSync(manifestPath)) return null;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const keys = Object.keys(manifest);
  const kitEntry = keys.find((k) => k.endsWith('/runtime/client/entry.js'));
  const appEntry = keys.find((k) => k.endsWith('client-optimized/app.js'));

  // nodes/N.js → the route files it re-exports.
  const nodesDir = join(kitDir, 'generated', 'client-optimized', 'nodes');
  const nodeSource = new Map();
  if (existsSync(nodesDir)) {
    for (const name of readdirSync(nodesDir)) {
      nodeSource.set(name.replace(/\.js$/, ''), readFileSync(join(nodesDir, name), 'utf8'));
    }
  }
  /** Node keys whose files match every one of `parts` (the layouts and the page of a route). */
  function nodesFor(parts) {
    const found = [];
    for (const part of parts) {
      for (const [n, src] of nodeSource) {
        // The app build compiles a filtered copy of the routes (`src/.spa-routes`).
        // `…/+layout.` matches a layout node whether it has a component or only a load.
        const end = part.endsWith('.') ? '' : '"';
        if (
          src.includes(`src/routes/${part}${end}`) ||
          src.includes(`src/.spa-routes/${part}${end}`)
        ) {
          found.push(n);
        }
      }
    }
    // Manifest keys are relative to the project root (`<outDir>/generated/…`).
    return found
      .map((n) => keys.find((k) => k.endsWith(`client-optimized/nodes/${n}.js`)))
      .filter((k) => k && manifest[k]);
  }

  function closure(roots) {
    const seen = new Set();
    const stack = [...roots];
    while (stack.length) {
      const key = stack.pop();
      if (!key || seen.has(key) || !manifest[key]) continue;
      seen.add(key);
      for (const dep of manifest[key].imports ?? []) stack.push(dep);
    }
    return [...new Set([...seen].map((key) => manifest[key].file))];
  }

  return {
    dir: out,
    routes: FIRST_RENDER_ROUTES.map(([label, parts, wanted]) => {
      const nodes = nodesFor(parts);
      return {
        label,
        files: nodes.length < wanted ? null : closure([kitEntry, appEntry, ...nodes]),
      };
    }),
  };
}
