import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { guestOnlyFiles, type ManifestChunk } from '../src/lib/pwa/precache-scope.ts';

/**
 * Hands the service worker the build files it leaves out of its precache
 * (`src/lib/pwa/precache-scope.ts` says which and why) as the build-time
 * constant `__OCOPUS_PRECACHE_SKIP__` (paths relative to `/_app/immutable/`).
 *
 * SvelteKit builds the worker after the client, inside the server build's
 * `writeBundle`, with that build's resolved `define`. So the server build
 * shares its `define` object here (`configResolved`), and the client build,
 * once its manifest is written, adds the list to it. If that ever stops
 * reaching the worker (a SvelteKit change), the constant is simply missing
 * and the worker precaches every build file, as it did before.
 */
const SHARED = Symbol.for('ocopus.serviceWorkerDefine');
type Shared = { [SHARED]?: Record<string, unknown> };

export function precacheScope(): Plugin {
  return {
    name: 'ocopus:precache-scope',
    apply: 'build',
    configResolved(config) {
      if (!config.build.ssr) return;
      (config as { define?: Record<string, unknown> }).define ??= {};
      (globalThis as Shared)[SHARED] = config.define!;
    },
    writeBundle(options) {
      const shared = (globalThis as Shared)[SHARED];
      if (!shared || !options.dir) return;
      const manifestPath = join(options.dir, '.vite', 'manifest.json');
      // Only the client build has a client manifest (and nodes to read).
      if (!existsSync(manifestPath) || !options.dir.split('\\').join('/').endsWith('/output/client')) {
        return;
      }
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<
        string,
        ManifestChunk
      >;
      const kitDir = resolve(options.dir, '..', '..');
      const nodesDir = join(kitDir, 'generated', 'client-optimized', 'nodes');
      const nodes = new Map<string, string>();
      for (const key of Object.keys(manifest)) {
        const name = /client-optimized\/nodes\/([^/]+)$/.exec(key)?.[1];
        const file = name && join(nodesDir, name);
        if (file && existsSync(file)) nodes.set(key, readFileSync(file, 'utf8'));
      }
      // Relative to `/_app/immutable/`: the worker adds the prefix back.
      const prefix = '/_app/immutable/';
      const skip = guestOnlyFiles(manifest, nodes).filter((f) => f.startsWith(prefix));
      shared.__OCOPUS_PRECACHE_SKIP__ = JSON.stringify(skip.map((f) => f.slice(prefix.length)));
      // For `scripts/precache-report.mjs` (outside the client output, never
      // served): the worker's `build` list still names these files, so the
      // report subtracts them to print what `install` really fetches.
      writeFileSync(join(kitDir, 'output', 'precache-skip.json'), JSON.stringify(skip));
    },
  };
}
