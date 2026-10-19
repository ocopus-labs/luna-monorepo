/**
 * Which build files the service worker leaves out of its precache
 * (pwa-brief §4.4, perf PR 5). Pure, so the rule is unit-tested; the Vite
 * plugin `vite-plugins/precache-scope.ts` feeds it the client manifest and
 * hands the result to the worker build.
 *
 * Left out: files only guest and public pages load (`(store)` and
 * `(public)`: the QR menu, online ordering, trackers, the order board,
 * invitations). The worker never answers those pages, online or offline
 * (`GUEST_PREFIXES` in `cache-policy.ts`), so precaching their code only
 * made every staff install download it. A file any staff route can load
 * (statically or lazily) stays. A left-out file a staff device does fetch
 * is still kept by the worker's runtime `/_app/immutable/` branch.
 */

/** The parts of a Vite client manifest entry this needs. */
export interface ManifestChunk {
  readonly file: string;
  readonly imports?: readonly string[];
  readonly dynamicImports?: readonly string[];
  readonly css?: readonly string[];
  readonly assets?: readonly string[];
}

/** Route groups whose pages the worker never serves. */
const GUEST_ROUTE = /src\/routes\/\((store|public)\)\//;

/**
 * @param manifest the client build's `.vite/manifest.json`
 * @param nodes SvelteKit's generated client node modules: manifest key →
 *   source text (`export { default as component } from ".../+page.svelte"`)
 * @returns build paths (`/_app/immutable/…`) to leave out of the precache
 */
export function guestOnlyFiles(
  manifest: Readonly<Record<string, ManifestChunk>>,
  nodes: ReadonlyMap<string, string>,
): string[] {
  const guest: string[] = [];
  const staff: string[] = [];
  for (const [key, source] of nodes) {
    if (!manifest[key]) continue;
    (GUEST_ROUTE.test(source.split('\\').join('/')) ? guest : staff).push(key);
  }
  if (guest.length === 0) return [];
  // The entry points every page loads: their static imports only (the app
  // entry lazily imports every node, guest ones included).
  const entries = Object.keys(manifest).filter(
    (k) => k.endsWith('/runtime/client/entry.js') || k.endsWith('client-optimized/app.js'),
  );

  const closure = (roots: readonly string[], lazy: boolean) => {
    const seen = new Set<string>();
    const stack = [...roots];
    while (stack.length) {
      const key = stack.pop()!;
      if (seen.has(key) || !manifest[key]) continue;
      seen.add(key);
      const chunk = manifest[key];
      stack.push(...(chunk.imports ?? []));
      if (lazy) stack.push(...(chunk.dynamicImports ?? []));
    }
    return seen;
  };
  const filesOf = (keys: Set<string>) => {
    const files = new Set<string>();
    for (const key of keys) {
      const chunk = manifest[key]!;
      files.add(chunk.file);
      for (const f of chunk.css ?? []) files.add(f);
      for (const f of chunk.assets ?? []) files.add(f);
    }
    return files;
  };

  const kept = filesOf(new Set([...closure(entries, false), ...closure(staff, true)]));
  const out = new Set<string>();
  for (const file of filesOf(closure(guest, true))) {
    if (!kept.has(file)) out.add(`/${file}`);
  }
  return [...out].sort();
}
