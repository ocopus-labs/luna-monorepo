/**
 * SWC, plus the one rewrite it will not do for us.
 *
 * Several runtime dependencies are ESM-only — `@thallesp/nestjs-better-auth` is
 * `"type": "module"` with a single `dist/index.mjs`, and the AI SDK is the same
 * shape. Jest's CommonJS transform could not parse them at all, which is the
 * root of backend audit §4.4: it is why `mcp.service.ts` and its neighbours had
 * their logic extracted into import-free `*.core.ts` modules before anything
 * could be tested, and why `app.controller.spec.ts` was red.
 *
 * Down-levelling those files to CommonJS gets most of the way there, but the
 * compiler emits `import.meta` untouched when targeting CommonJS — it is a
 * syntax error in a CJS module, so the file still fails to load. Rewriting it
 * to the CommonJS equivalent is the whole job.
 *
 * Scoped to `.mjs`, so none of our own TypeScript is affected. Tests only; the
 * production build never goes through this.
 *
 * **Why SWC and not ts-jest.** This transformer never type-checked anything:
 * ts-jest ran here with `diagnostics: false`, because it checks each file in
 * isolation and resolves `.d.ts` differently from a whole-project build —
 * `@dodopayments/better-auth` bundles its own copy of the `DodoPayments` class
 * type, so `auth.config.ts` passes `tsc --noEmit` and failed here with "two
 * different types with this name exist", a false positive that made every
 * transitive importer unloadable. Once type checking is off, ts-jest is being
 * used purely as a transpiler, which is exactly what SWC does an order of
 * magnitude faster. `tsc --noEmit` remains the checker and covers the specs
 * too, so nothing goes unchecked — see the verification checklist.
 */

/** Mirrors `tsconfig.json`: decorators, their metadata, and ES2021 output. */
const SWC_OPTIONS = {
  /**
   * Ignore `.swcrc`. That file configures the *production* build, and its
   * `exclude` drops `*.spec.ts` from `dist` — merged in here it makes SWC
   * refuse to transform the very files Jest exists to run ("cannot process
   * file because it's ignored by .swcrc"). The two toolchains want different
   * things from the same compiler; this is the line that keeps them apart.
   */
  swcrc: false,
  jsc: {
    parser: {
      syntax: 'typescript',
      // `.mjs` dependencies are parsed by the ECMAScript parser instead; see
      // `optionsFor` below. Ours are all TypeScript.
      decorators: true,
      dynamicImport: true,
    },
    target: 'es2021',
    transform: {
      // Nest's DI reads `design:paramtypes`, which only exists when decorator
      // metadata is emitted. Without these two the container cannot resolve a
      // single constructor argument and every spec fails at `Test.compile()`
      // rather than at an assertion.
      legacyDecorator: true,
      decoratorMetadata: true,
    },
    // Nest identifies providers and exception filters by class name. SWC
    // renames classes when minifying or when a name collides; keeping them is
    // what stops a provider resolving to `undefined` under a mangled name.
    keepClassNames: true,
  },
  module: { type: 'commonjs' },
  sourceMaps: true,
};

const { createTransformer } = require('@swc/jest');

/**
 * The `.mjs` dependencies are JavaScript, not TypeScript.
 *
 * Handing them to the TypeScript parser is mostly harmless but wrong in one
 * way that matters: TS syntax and ES module syntax disagree about a handful of
 * ambiguous constructs, and a third-party bundle is exactly where those show
 * up. Parsing each file as what it actually is avoids guessing.
 */
const tsTransformer = createTransformer(SWC_OPTIONS);
const mjsTransformer = createTransformer({
  ...SWC_OPTIONS,
  jsc: {
    ...SWC_OPTIONS.jsc,
    parser: { syntax: 'ecmascript', importAssertions: true },
  },
});

function transformerFor(sourcePath) {
  return sourcePath.endsWith('.mjs') ? mjsTransformer : tsTransformer;
}

/** `import.meta.url` → the same URL, computed the CommonJS way. */
const IMPORT_META_URL = '(require("node:url").pathToFileURL(__filename).href)';

function rewrite(source) {
  return (
    source
      .replace(/import\.meta\.url/g, IMPORT_META_URL)
      // `import.meta.env` shows up in browser-targeted bundles that get pulled
      // in transitively. Undefined is what a Node build would see anyway.
      .replace(/import\.meta\.env/g, '({})')
      .replace(/import\.meta\.resolve/g, 'undefined')
  );
}

function sourceFor(sourceText, sourcePath) {
  return sourcePath.endsWith('.mjs') ? rewrite(sourceText) : sourceText;
}

module.exports = {
  canInstrument: true,

  process(sourceText, sourcePath, options) {
    return transformerFor(sourcePath).process(
      sourceFor(sourceText, sourcePath),
      sourcePath,
      options,
    );
  },

  processAsync(sourceText, sourcePath, options) {
    return transformerFor(sourcePath).processAsync(
      sourceFor(sourceText, sourcePath),
      sourcePath,
      options,
    );
  },

  getCacheKey(sourceText, sourcePath, options) {
    // The rewrite is part of the output, so it has to be part of the key —
    // otherwise a cache written by the previous transformer is reused verbatim.
    // Bumped whenever the transform changes; the `swc` suffix is what
    // invalidates every entry ts-jest left behind.
    const key = transformerFor(sourcePath).getCacheKey(
      sourceFor(sourceText, sourcePath),
      sourcePath,
      options,
    );
    return `${key}-esm-interop-swc-1`;
  },
};
