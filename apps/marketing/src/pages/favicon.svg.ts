import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { APIRoute } from 'astro';
import { BRAND } from '../lib/config';

/** The brand's logomark as the favicon, in the day accent on paper. */
export const GET: APIRoute = () => {
  const require = createRequire(import.meta.url);
  const svg = readFileSync(require.resolve(`@ocopus/brand/assets/${BRAND.mark}`), 'utf8')
    .replace(/ role="img"| aria-hidden="true"/g, '')
    .replace('fill="currentColor"', 'fill="#1f5b40"');
  return new Response(svg, { headers: { 'content-type': 'image/svg+xml' } });
};
