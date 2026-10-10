import type { APIRoute } from 'astro';
import { BRAND, CONFIG } from '../lib/config';

/** Allow all and point at the sitemap; staging/preview builds disallow all. */
export const GET: APIRoute = () => {
  const body = CONFIG.noindex
    ? 'User-agent: *\nDisallow: /\n'
    : `User-agent: *\nAllow: /\n\nSitemap: ${new URL('/sitemap-index.xml', BRAND.siteUrl).toString()}\n`;
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
