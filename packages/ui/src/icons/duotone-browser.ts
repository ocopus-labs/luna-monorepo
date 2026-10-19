import type { Glyph } from './glyph';

/**
 * `#server-duotone` in the browser (package.json `imports`): nothing. `Icon`
 * loads the duotone glyphs on first use there, so the client build never
 * puts them in the chunk every route loads first (perf plan §2.6.2).
 */
export const GLYPHS: Record<string, Glyph> | null = null;
