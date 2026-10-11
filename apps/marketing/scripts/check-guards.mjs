/**
 * Source guards for apps/marketing (marketing-brief §4.2, §4.3), run by
 * `lint`, `test` and `build`:
 *  1. brand-guard: no hardcoded brand names in src/, public/ or the config.
 *  2. imports: client-core only from its root entry and only pure helpers (no
 *     API clients, auth, TanStack Query or socket.io); never @ocopus/ui.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, relative } from 'node:path';

const require = createRequire(import.meta.url);
const guard = require.resolve('@ocopus/brand/package.json').replace(/package\.json$/, 'scripts/brand-guard.mjs');
execFileSync(process.execPath, [guard, 'src', 'public', 'astro.config.mjs'], { stdio: 'inherit' });

const BANNED_MODULES = [
  /^@ocopus\/client-core\/svelte/,
  /^@ocopus\/ui/,
  /^@ocopus\/contract/,
  /^@tanstack\//,
  /^socket\.io/,
  /^bits-ui/,
];
// Named imports from client-core that would pull the network/auth layer in.
const BANNED_NAMES = /\b(create(Staff|Customer)Client|createStaffAuth|createQueryClient|fetch[A-Z]\w*|queryKeys|apiUrl)\b/;

const hits = [];
function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (['.ts', '.astro', '.svelte', '.mjs', '.js'].includes(extname(e.name))) yield p;
  }
}
const IMPORT = /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
for (const file of walk('src')) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(IMPORT)) {
    const spec = m[2] ?? m[3];
    if (BANNED_MODULES.some((r) => r.test(spec))) hits.push(`${relative('.', file)}: imports ${spec}`);
    if (spec === '@ocopus/client-core' && m[1] && BANNED_NAMES.test(m[1])) {
      hits.push(`${relative('.', file)}: imports ${m[1].match(BANNED_NAMES)[0]} from @ocopus/client-core`);
    }
  }
}
if (hits.length) {
  console.error(`marketing import guard: ${hits.length} banned import(s)\n  ${hits.join('\n  ')}`);
  process.exit(1);
}
console.log('marketing import guard: clean');
