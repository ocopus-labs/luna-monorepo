/**
 * ts-jest, plus the one rewrite it will not do for us.
 *
 * Several runtime dependencies are ESM-only — `@thallesp/nestjs-better-auth` is
 * `"type": "module"` with a single `dist/index.mjs`, and the AI SDK is the same
 * shape. Jest's CommonJS transform could not parse them at all, which is the
 * root of backend audit §4.4: it is why `mcp.service.ts` and its neighbours had
 * their logic extracted into import-free `*.core.ts` modules before anything
 * could be tested, and why `app.controller.spec.ts` was red.
 *
 * Pointing ts-jest at those files (with `allowJs`) gets most of the way there,
 * but TypeScript emits `import.meta` untouched when targeting CommonJS — it is
 * a syntax error in a CJS module, so the file still fails to load. Rewriting it
 * to the CommonJS equivalent is the whole job.
 *
 * Scoped to `.mjs`, so none of our own TypeScript is affected. Tests only; the
 * production build never goes through this.
 */
const { createRequire } = require('node:module');
const path = require('node:path');

const tsJest = require('ts-jest');

// ts-jest exposes the factory on its default export under CommonJS interop.
const createTransformer =
  tsJest.default?.createTransformer ?? tsJest.createTransformer;

const inner = createTransformer({
  tsconfig: path.join(__dirname, '..', 'tsconfig.spec.json'),

  /**
   * Type errors are `tsc --noEmit`'s job, not the test runner's.
   *
   * ts-jest type-checks each file in isolation, which resolves `.d.ts` files
   * differently from a whole-project build. `@dodopayments/better-auth` bundles
   * its own copy of the `DodoPayments` class type, so `auth.config.ts`
   * type-checks clean under `tsc --noEmit` and fails here with "two different
   * types with this name exist" — a false positive that would make every
   * transitive importer of the auth config unloadable.
   *
   * The verification checklist runs `tsc --noEmit` over the same files,
   * including the specs, so nothing goes unchecked; it is only checked once
   * instead of twice, with the second check being the unreliable one.
   */
  diagnostics: false,
});

/** `import.meta.url` → the same URL, computed the CommonJS way. */
const IMPORT_META_URL = '(require("node:url").pathToFileURL(__filename).href)';

function rewrite(source) {
  return (
    source
      .replace(/import\.meta\.url/g, IMPORT_META_URL)
      // `import.meta.env` shows up in browser-targeted bundles that get pulled in
      // transitively. Undefined is what a Node build would see anyway.
      .replace(/import\.meta\.env/g, '({})')
      .replace(/import\.meta\.resolve/g, 'undefined')
  );
}

module.exports = {
  ...inner,

  process(sourceText, sourcePath, options) {
    const source = sourcePath.endsWith('.mjs')
      ? rewrite(sourceText)
      : sourceText;
    return inner.process(source, sourcePath, options);
  },

  processAsync(sourceText, sourcePath, options) {
    const source = sourcePath.endsWith('.mjs')
      ? rewrite(sourceText)
      : sourceText;
    return inner.processAsync(source, sourcePath, options);
  },

  getCacheKey(sourceText, sourcePath, options) {
    // The rewrite is part of the output, so it has to be part of the key —
    // otherwise a cache written before this file existed is reused verbatim.
    const key = inner.getCacheKey(sourceText, sourcePath, options);
    return `${key}-esm-interop-1`;
  },
};

// Referenced so the unused-import lint does not strip it; `createRequire` is
// what the rewritten `import.meta.url` stands in for conceptually.
void createRequire;
