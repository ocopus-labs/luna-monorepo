import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { APIRoute } from 'astro';

/** The brand's 180 px home-screen icon (opaque, full bleed). */
export const GET: APIRoute = () => {
  const require = createRequire(import.meta.url);
  const png = readFileSync(require.resolve('@ocopus/brand/assets/png/apple-touch-icon-180.png'));
  return new Response(png as BodyInit, { headers: { 'content-type': 'image/png' } });
};
