// @ts-check
/**
 * Compiles messages/{en,hi,mr}.json into typed ESM message functions under
 * src/paraglide (gitignored). Runs as this package's `build`, so turbo runs
 * it before anything that depends on @ocopus/i18n is built, typechecked,
 * tested or linted. No network: the inlang plugin loads from node_modules.
 */
import { compile } from '@inlang/paraglide-js';
import { paraglideOptions } from '../paraglide.options.mjs';

await compile(paraglideOptions);
console.log('i18n: messages compiled');
