// @ts-check
/**
 * The one set of Paraglide compiler options: `scripts/compile.mjs` (turbo
 * `build` / `i18n:compile`) and the web app's Vite plugin (dev watch) both
 * read it, so the generated runtime is the same either way.
 *
 * - `strategy`: the server (SSR) reads the `ocopus-locale` cookie the web app
 *   writes; the browser's `getLocale` is replaced by the app's own resolver
 *   (apps/web/src/lib/i18n), so the cookie is only the server's copy.
 * - `message-modules`: one module per message, so a route chunk carries only
 *   the messages it calls (all three locales of each).
 * - `I18N_PSEUDO=1` (dev and the Playwright overflow smoke only): English is
 *   replaced by the `en-XA` pseudo-locale (`scripts/pseudo.mjs`), compiled
 *   from `.pseudo/` (gitignored) instead of `messages/`.
 */
import { fileURLToPath } from 'node:url';
import { writePseudoCatalogues } from './scripts/pseudo.mjs';

const here = (/** @type {string} */ p) =>
  fileURLToPath(new URL(p, import.meta.url));

/** `en-XA` instead of English (never in a production build). */
export const pseudoLocale = process.env.I18N_PSEUDO === '1';
if (pseudoLocale) writePseudoCatalogues(here('.'));

/** @type {import('@inlang/paraglide-js').CompilerOptions} */
export const paraglideOptions = {
  project: here(pseudoLocale ? './project.pseudo.inlang' : './project.inlang'),
  outdir: here('./src/paraglide'),
  strategy: ['cookie', 'baseLocale'],
  cookieName: 'ocopus-locale',
  // A year: the cookie only mirrors the device's choice for the first paint.
  cookieMaxAge: 60 * 60 * 24 * 365,
  outputStructure: 'message-modules',
  emitTsDeclarations: true,
  emitReadme: false,
  emitPrettierIgnore: true,
  emitGitIgnore: true,
};
