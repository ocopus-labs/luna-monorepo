import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { APIRoute } from 'astro';

/** The brand's favicon.ico (16, 32, 48), for browsers and crawlers that ask for it. */
export const GET: APIRoute = () => {
  const require = createRequire(import.meta.url);
  const ico = readFileSync(require.resolve('@ocopus/brand/assets/png/favicon.ico'));
  return new Response(ico as BodyInit, { headers: { 'content-type': 'image/x-icon' } });
};
