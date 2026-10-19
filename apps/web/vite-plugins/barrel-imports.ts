import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import type { Plugin } from 'vite';

/**
 * Barrel imports, rewritten to the modules that define each name (perf plan
 * §2.6.1, PR 5).
 *
 * `@ocopus/client-core` and `@ocopus/ui` are source-only packages behind one
 * big `export *` barrel each. Rolldown assigns a module to a chunk by which
 * entries can reach it in the module graph, and a barrel's re-exports count
 * as edges even when nothing uses the name. So the root layout importing
 * `createQueryClient` made the AI SDK, socket.io, the ESC/POS encoder, the
 * outbox and every other client-core area part of the JS loaded before the
 * first render, on every route (guest QR menu included).
 *
 * This plugin rewrites, in build only, `import { a, b as c } from
 * '@ocopus/client-core'` into imports from the files that declare `a` and
 * `b`, found by following the barrel's `export … from` / `export *`
 * statements (TypeScript's parser, syntax only). A name it can't trace keeps
 * importing from the barrel, so the worst case is today's output. Default
 * and namespace imports of a barrel are left alone.
 *
 * Both packages are `"sideEffects": false`, so skipping a barrel can't drop
 * code that runs on import. Dev (`vite dev`) is untouched.
 */

/** Barrels to see through, by import specifier. */
const BARRELS = [
  '@ocopus/client-core',
  '@ocopus/client-core/svelte',
  '@ocopus/ui',
  '@ocopus/domain/browser',
  '@ocopus/validation',
];

/**
 * `@ocopus/domain` ships a tsup bundle: one 286 KB module that the root
 * layout pulled in whole for a palette name and a consent version. In the
 * web build, `@ocopus/domain/browser` resolves to its TypeScript source
 * instead (the same code the bundle is built from), so it splits per module
 * like the other packages. The API and other Node consumers keep `dist/`.
 *
 * `@ocopus/validation` is the same (APK cold start): its tsup bundle is one
 * 361 KB module that builds every generated zod schema when it is evaluated,
 * about 0.5 s of main thread on the tablet, and the till evaluated it for a
 * discount cap and three small field rules. From source, `refinements/pos.ts`
 * comes on its own and `generated/zod.gen.ts` loads only where a page
 * imports a generated schema (the catalog editor).
 */
const SOURCE_ENTRIES: Record<string, string> = {
  '@ocopus/domain/browser': 'src/browser.ts',
  '@ocopus/validation': 'src/index.ts',
};

interface Target {
  /** Absolute path (forward slashes) or a bare specifier outside our sources. */
  readonly source: string;
  /** The name to import from `source` (`default` for a component). */
  readonly name: string;
  /**
   * Set when `source` only re-exports `name` from another package: importing
   * it straight from that package skips `source`'s other imports, when the
   * importer can resolve the package.
   */
  readonly bare?: string;
}

interface ParsedModule {
  /** Names this file defines (or re-exports as a namespace): terminal here. */
  readonly own: Set<string>;
  /** `export { a as b } from './m'` and import-then-export forms. */
  readonly reexports: Map<string, { from: string; imported: string }>;
  /** `export * from './m'`, resolved. */
  readonly stars: string[];
}

const EXTENSIONS = ['.ts', '.js', '.svelte.ts', '.svelte.js'];
const posix = (p: string) => p.split('\\').join('/');

/** `./x` from `file` to a file on disk (or the bare specifier itself). */
function resolveSpecifier(file: string, spec: string): string {
  if (!spec.startsWith('.')) return spec;
  const base = resolve(dirname(file), spec);
  const candidates = [
    base,
    ...EXTENSIONS.map((e) => base + e),
    ...EXTENSIONS.map((e) => base.replace(/\.js$/, '') + e),
    ...EXTENSIONS.map((e) => resolve(base, 'index' + e)),
  ];
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile()) return posix(c);
  }
  return posix(base);
}

/** A bare specifier (another package): the importer may not depend on it. */
const isBare = (source: string) => !source.startsWith('/') && !/^[A-Za-z]:\//.test(source);

const cache = new Map<string, ParsedModule | null>();

/** Only plain TS/JS modules are followed; a `.svelte` file is a leaf. */
function parse(file: string): ParsedModule | null {
  if (cache.has(file)) return cache.get(file)!;
  let result: ParsedModule | null = null;
  if (/\.(ts|js|mjs)$/.test(file) && existsSync(file)) {
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false);
    const own = new Set<string>();
    const reexports = new Map<string, { from: string; imported: string }>();
    const stars: string[] = [];
    /** Local import bindings: `import { x as a } from './m'` → a → (m, x). */
    const imports = new Map<string, { from: string; imported: string }>();
    const hasExport = (n: ts.Node) =>
      ts.canHaveModifiers(n) &&
      (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
        const from = resolveSpecifier(file, st.moduleSpecifier.text);
        const clause = st.importClause;
        if (!clause || clause.isTypeOnly) continue;
        if (clause.name) imports.set(clause.name.text, { from, imported: 'default' });
        const nb = clause.namedBindings;
        if (nb && ts.isNamedImports(nb)) {
          for (const el of nb.elements) {
            if (el.isTypeOnly) continue;
            imports.set(el.name.text, { from, imported: (el.propertyName ?? el.name).text });
          }
        }
        // `import * as ns`: a namespace defined here, terminal.
        continue;
      }
      if (ts.isExportDeclaration(st)) {
        if (st.isTypeOnly) continue;
        const from =
          st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)
            ? resolveSpecifier(file, st.moduleSpecifier.text)
            : null;
        if (!st.exportClause) {
          if (from) stars.push(from);
          continue;
        }
        if (ts.isNamespaceExport(st.exportClause)) {
          own.add(st.exportClause.name.text);
          continue;
        }
        for (const el of st.exportClause.elements) {
          if (el.isTypeOnly) continue;
          const exported = el.name.text;
          const local = (el.propertyName ?? el.name).text;
          if (from) reexports.set(exported, { from, imported: local });
          else if (imports.has(local)) reexports.set(exported, imports.get(local)!);
          else own.add(exported);
        }
        continue;
      }
      if (ts.isExportAssignment(st)) {
        own.add('default');
        continue;
      }
      if (!hasExport(st)) continue;
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name)) own.add(d.name.text);
          // Destructured exports: give up on this file (stay on the barrel).
          else return remember(file, null);
        }
      } else if (
        (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) &&
        st.name
      ) {
        const isDefault = (ts.getModifiers(st) ?? []).some(
          (m) => m.kind === ts.SyntaxKind.DefaultKeyword,
        );
        own.add(isDefault ? 'default' : st.name.text);
      }
      // Interfaces and type aliases: erased, never imported at runtime.
    }
    result = { own, reexports, stars };
  }
  return remember(file, result);
}

function remember(file: string, value: ParsedModule | null): ParsedModule | null {
  cache.set(file, value);
  return value;
}

/** Where `name`, as exported by `file`, is defined; null when it isn't exported (or can't be traced). */
function trace(file: string, name: string, depth = 0): Target | null {
  if (depth > 20 || isBare(file)) return null;
  if (!/\.(ts|js|mjs)$/.test(file)) return { source: file, name };
  const mod = parse(file);
  if (!mod) return null;
  if (mod.own.has(name)) return { source: file, name };
  const re = mod.reexports.get(name);
  if (re) {
    // Re-exported from another package: import it from this file, which
    // depends on that package (the app importing the barrel may not).
    if (isBare(re.from)) return { source: file, name, bare: re.from };
    return trace(re.from, re.imported, depth + 1) ?? { source: re.from, name: re.imported };
  }
  if (name === 'default') return null;
  for (const star of mod.stars) {
    // `export * from 'another-package'` can't be traced here: stay on the barrel.
    const hit = trace(star, name, depth + 1);
    if (hit) return hit;
  }
  return null;
}

interface EstreeNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

interface Spec {
  imported: string;
  local: string;
}

export function barrelImports(): Plugin {
  const require = createRequire(import.meta.url);
  const entries = new Map<string, string>();
  let unresolved = new Set<string>();
  return {
    name: 'ocopus:barrel-imports',
    apply: 'build',
    enforce: 'post',
    config() {
      const source = (pkg: string, spec: string) =>
        posix(resolve(dirname(require.resolve(`${pkg}/package.json`)), SOURCE_ENTRIES[spec]!));
      return {
        resolve: {
          alias: [
            {
              find: /^@ocopus\/domain\/browser$/,
              replacement: source('@ocopus/domain', '@ocopus/domain/browser'),
            },
            {
              find: /^@ocopus\/validation$/,
              replacement: source('@ocopus/validation', '@ocopus/validation'),
            },
          ],
        },
      };
    },
    buildStart() {
      cache.clear();
      unresolved = new Set();
      for (const spec of BARRELS) {
        // The packages' `exports` point at their TS sources (domain: see
        // SOURCE_ENTRIES).
        const [pkg, sub] = spec.startsWith('@')
          ? [spec.split('/').slice(0, 2).join('/'), spec.split('/').slice(2).join('/')]
          : [spec, ''];
        const pkgJson = require.resolve(`${pkg}/package.json`);
        const exp = JSON.parse(readFileSync(pkgJson, 'utf8')).exports?.[sub ? `./${sub}` : '.'];
        const rel =
          SOURCE_ENTRIES[spec] ?? (typeof exp === 'string' ? exp : (exp?.svelte ?? exp?.default));
        if (rel) entries.set(spec, posix(resolve(dirname(pkgJson), rel)));
      }
    },
    transform: {
      filter: { code: { include: /@ocopus\/(client-core|ui|domain|validation)/ } },
      async handler(code, id) {
        if (id.includes('node_modules') || id.startsWith('\0')) return null;
        let ast: { body: EstreeNode[] };
        try {
          ast = this.parse(code) as unknown as { body: EstreeNode[] };
        } catch {
          return null;
        }
        const edits: { start: number; end: number; text: string }[] = [];
        for (const node of ast.body) {
          if (node.type !== 'ImportDeclaration' && node.type !== 'ExportNamedDeclaration') continue;
          const source = (node.source as { value?: unknown } | null)?.value;
          if (typeof source !== 'string') continue;
          const entry = entries.get(source);
          if (!entry) continue;
          const isImport = node.type === 'ImportDeclaration';
          const specifiers = (node.specifiers as EstreeNode[]) ?? [];
          if (specifiers.length === 0) continue;
          // Default or namespace imports, `export *`: leave as is.
          const named: Spec[] = [];
          let plain = true;
          for (const s of specifiers) {
            if (isImport && s.type !== 'ImportSpecifier') plain = false;
            const imported = nameOf(isImport ? s.imported : s.local);
            const local = nameOf(isImport ? s.local : s.exported);
            if (!imported || !local) plain = false;
            else named.push({ imported, local });
          }
          if (!plain) continue;
          const groups = new Map<string, string[]>();
          for (const { imported, local } of named) {
            const hit = trace(entry, imported);
            if (!hit) unresolved.add(`${source}:${imported}`);
            let target = hit ?? { source, name: imported };
            if (target.bare && (await this.resolve(target.bare, id))) {
              target = { source: target.bare, name: target.name };
            }
            const list = groups.get(target.source) ?? [];
            list.push(target.name === local && isImport ? local : `${target.name} as ${local}`);
            groups.set(target.source, list);
          }
          const kw = isImport ? 'import' : 'export';
          const text = [...groups]
            .map(([from, list]) => `${kw} { ${list.join(', ')} } from ${JSON.stringify(from)};`)
            .join('\n');
          edits.push({ start: node.start, end: node.end, text });
        }
        if (edits.length === 0) return null;
        let out = code;
        for (const e of edits.sort((a, b) => b.start - a.start)) {
          out = out.slice(0, e.start) + e.text + out.slice(e.end);
        }
        return { code: out, map: null };
      },
    },
    buildEnd() {
      if (unresolved.size > 0) {
        this.warn(
          `barrel imports: ${unresolved.size} name(s) kept on their barrel: ${[...unresolved].slice(0, 10).join(', ')}`,
        );
      }
    },
  };
}

function nameOf(node: unknown): string | null {
  const n = node as { type?: string; name?: string; value?: string } | undefined;
  if (!n) return null;
  if (n.type === 'Identifier') return n.name ?? null;
  if (n.type === 'Literal' && typeof n.value === 'string') return n.value;
  return null;
}
