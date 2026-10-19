import { writeFileSync } from 'node:fs';
export const chunkStats = {
  name: 'chunk-stats',
  apply: 'build',
  generateBundle(opts, bundle) {
    const out = {};
    let roots = [];
    for (const [name, c] of Object.entries(bundle)) {
      if (c.type !== 'chunk') continue;
      if (c.isEntry && /nodes\/0\.|entry\//.test(name) && c.facadeModuleId) roots.push(c.facadeModuleId);
      out[name] = { imports: c.imports, dyn: c.dynamicImports, mods: Object.fromEntries(Object.entries(c.modules ?? {}).map(([id, m]) => [id, m.renderedLength])) };
    }
    const reach = new Set(); const st = [...roots];
    while (st.length) { const id = st.pop(); if (reach.has(id)) continue; reach.add(id); const info = this.getModuleInfo(id); for (const d of info?.importedIds ?? []) st.push(d); }
    const why = {};
    for (const id of reach) { const info = this.getModuleInfo(id); for (const d of info?.importedIds ?? []) (why[d] ??= []).push(id); }
    writeFileSync(process.env.CHUNK_STATS_OUT ?? 'D:/tmp-chunkstats.json', JSON.stringify({ chunks: out, roots, reach: [...reach], why }));
  },
};
