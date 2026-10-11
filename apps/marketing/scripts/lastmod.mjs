// @ts-check
/**
 * `lastmod` for the sitemap (brief §3.1): each content page's frontmatter
 * `updated`, and a hub's newest child. Pages without a real date get none,
 * rather than the build time (Google ignores lastmod that changes on every
 * build, and it would fake freshness).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SECTIONS = { features: '/features', guides: '/guides', compare: '/compare', for: '/for' };

/** @param {string} root apps/marketing @returns {Map<string, string>} path → YYYY-MM-DD */
export function contentLastmod(root) {
  const out = new Map();
  for (const [dir, base] of Object.entries(SECTIONS)) {
    let newest = '';
    let files = [];
    try {
      files = readdirSync(join(root, 'src/content', dir)).filter((f) => f.endsWith('.md'));
    } catch {
      continue;
    }
    for (const f of files) {
      const fm = /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(root, 'src/content', dir, f), 'utf8').replace(/\r\n/g, '\n'))?.[1] ?? '';
      const updated = /^updated:\s*['"]?(\d{4}-\d{2}-\d{2})/m.exec(fm)?.[1];
      if (!updated) continue;
      out.set(`${base}/${f.replace(/\.md$/, '')}`, updated);
      if (updated > newest) newest = updated;
    }
    if (newest) out.set(base, newest);
  }
  return out;
}
