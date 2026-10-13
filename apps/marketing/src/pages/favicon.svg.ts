import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { APIRoute } from 'astro';
import { BRAND } from '../lib/config';

/**
 * The favicon: the brand's own `favicon.svg` (the mark on its accent tile)
 * when it has one, else the bare mark in the day accent on paper.
 */
export const GET: APIRoute = () => {
  const require = createRequire(import.meta.url);
  const asset = (f: string) => readFileSync(require.resolve(`@ocopus/brand/assets/${f}`), 'utf8');
  const svg = BRAND.colors
    ? asset('favicon.svg')
    : asset(BRAND.mark)
        .replace(/ role="img"| aria-hidden="true"/g, '')
        .replace('fill="currentColor"', 'fill="#1f5b40"');
  return new Response(svg, { headers: { 'content-type': 'image/svg+xml' } });
};
