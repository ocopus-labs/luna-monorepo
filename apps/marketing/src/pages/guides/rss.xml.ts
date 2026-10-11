import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { brand, pathOf } from '../../lib/content';
import { BRAND } from '../../lib/config';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** RSS 2.0 for the guides (brief §3.1), most recently changed first. */
export const GET: APIRoute = async () => {
  const guides = (await getCollection('guides')).sort((a, b) => b.data.updated.getTime() - a.data.updated.getTime());
  const site = BRAND.siteUrl;
  const items = guides
    .map((g) => {
      const url = new URL(pathOf('guides', g.id), site).toString();
      return `    <item>
      <title>${esc(brand(g.data.title))}</title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      <description>${esc(brand(g.data.summary))}</description>
      <pubDate>${g.data.published.toUTCString()}</pubDate>
    </item>`;
    })
    .join('\n');
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${esc(`${BRAND.name} guides`)}</title>
    <link>${new URL('/guides', site).toString()}</link>
    <atom:link href="${new URL('/guides/rss.xml', site).toString()}" rel="self" type="application/rss+xml" />
    <description>Guides for restaurant owners in India.</description>
    <language>en-IN</language>
    <lastBuildDate>${(guides[0]?.data.updated ?? new Date(0)).toUTCString()}</lastBuildDate>
${items}
  </channel>
</rss>
`;
  return new Response(body, { headers: { 'content-type': 'application/rss+xml; charset=utf-8' } });
};
