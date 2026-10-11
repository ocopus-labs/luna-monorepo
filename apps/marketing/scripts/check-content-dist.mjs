// @ts-check
/*
 * Post-build checks for the content pages (marketing-brief §3.1), run by
 * check-dist.mjs:
 *  - JSON-LD: every block parses with @context and @type; every indexable
 *    page has Organization + WebSite; each template has its own types with
 *    their required properties;
 *  - internal links: every href="/…" resolves to a built file;
 *  - the sitemap lists every indexable page, content pages with lastmod;
 *  - llms.txt has an H1 and links every content page; llms-full.txt exists.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Template → JSON-LD types it must carry ("A|B" = either). */
const EXPECT = [
  [/^features\/[^/]+\.html$/, ['BreadcrumbList', 'FAQPage']],
  [/^guides\/[^/]+\.html$/, ['BreadcrumbList', 'Article|TechArticle']],
  [/^compare\/[^/]+\.html$/, ['BreadcrumbList']],
  [/^for\/[^/]+\.html$/, ['BreadcrumbList']],
  [/^glossary\.html$/, ['DefinedTermSet', 'BreadcrumbList']],
  [/^faq\.html$/, ['FAQPage']],
  [/^pricing\.html$/, ['SoftwareApplication']],
  [/^index\.html$/, ['SoftwareApplication']],
];

const CONTENT_PAGE = /^(features|guides|compare|for)\/(?!index\.html$)[^/]+\.html$/;

/**
 * @param {string} dist
 * @param {string[]} pages absolute paths of the built HTML files
 */
export function checkContentDist(dist, pages) {
  /** @type {string[]} */
  const errors = [];
  const rel = (/** @type {string} */ p) => relative(dist, p).replace(/\\/g, '/');
  let ld = 0;
  let links = 0;

  // JSON-LD.
  for (const page of pages) {
    const name = rel(page);
    const html = readFileSync(page, 'utf8');
    const types = new Set();
    for (const m of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
      ld++;
      try {
        /** @type {any} */
        const o = JSON.parse(m[1] ?? '');
        if (o['@context'] !== 'https://schema.org' || !o['@type']) errors.push(`${name}: JSON-LD without @context/@type`);
        types.add(o['@type']);
        if (o['@type'] === 'FAQPage' && !(o.mainEntity?.length > 0)) errors.push(`${name}: empty FAQPage`);
        if (o['@type'] === 'FAQPage' && o.mainEntity?.some((/** @type {any} */ q) => q['@type'] !== 'Question' || !q.acceptedAnswer?.text)) errors.push(`${name}: FAQPage question without an answer`);
        if (o['@type'] === 'BreadcrumbList' && o.itemListElement?.some((/** @type {any} */ x, /** @type {number} */ i) => x.position !== i + 1 || !x.item)) errors.push(`${name}: breadcrumb items`);
        if (/Article$/.test(o['@type']) && !(o.headline && o.dateModified && o.datePublished && o.author)) errors.push(`${name}: Article missing headline/dates/author`);
        if (o['@type'] === 'HowTo' && !(o.step?.length >= 2)) errors.push(`${name}: HowTo with fewer than 2 steps`);
        if (o['@type'] === 'DefinedTermSet' && !(o.hasDefinedTerm?.length > 0)) errors.push(`${name}: empty DefinedTermSet`);
        for (const off of o.offers ?? []) if (off.price === undefined || !off.priceCurrency) errors.push(`${name}: offer without price`);
      } catch (e) {
        errors.push(`${name}: JSON-LD does not parse (${e instanceof Error ? e.message : e})`);
      }
    }
    if (name === '404.html') continue;
    for (const t of ['Organization', 'WebSite']) if (!types.has(t)) errors.push(`${name}: no ${t} JSON-LD`);
    for (const [re, want] of EXPECT) {
      if (!(/** @type {RegExp} */ (re)).test(name)) continue;
      if (/\/index\.html$/.test(name)) continue;
      for (const w of /** @type {string[]} */ (want)) {
        if (![...types].some((t) => new RegExp(`^(${w})$`).test(String(t)))) errors.push(`${name}: expected ${w} JSON-LD`);
      }
    }
  }

  // No unfilled brand placeholder anywhere a reader or a crawler sees.
  for (const page of pages) if (readFileSync(page, 'utf8').includes('{name}')) errors.push(`${rel(page)}: unfilled {name}`);
  for (const f of ['llms.txt', 'llms-full.txt', 'guides/rss.xml']) {
    if (existsSync(join(dist, f)) && readFileSync(join(dist, f), 'utf8').includes('{name}')) errors.push(`${f}: unfilled {name}`);
  }

  // Internal links.
  const resolves = (/** @type {string} */ href) => {
    const clean = href.replace(/[?#].*$/, '').replace(/\/$/, '');
    if (clean === '') return true;
    return [`${clean}.html`, `${clean}/index.html`, clean].some((c) => existsSync(join(dist, c)));
  };
  for (const page of pages) {
    const html = readFileSync(page, 'utf8');
    for (const m of html.matchAll(/href="(\/[^"]*)"/g)) {
      links++;
      if (!resolves(m[1] ?? '')) errors.push(`${rel(page)}: broken link ${m[1]}`);
    }
  }

  // Sitemap.
  const sitemap = readdirSync(dist)
    .filter((f) => /^sitemap-\d+\.xml$/.test(f))
    .map((f) => readFileSync(join(dist, f), 'utf8'))
    .join('\n');
  const entries = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1] ?? '');
  const locs = new Map(
    entries.map((e) => {
      const loc = /<loc>([^<]+)<\/loc>/.exec(e)?.[1] ?? '';
      return [new URL(loc).pathname.replace(/\/$/, '') || '/', /<lastmod>/.test(e)];
    }),
  );
  for (const page of pages) {
    const name = rel(page);
    if (name === '404.html') continue;
    const robots = /<meta name="robots" content="([^"]+)"/.exec(readFileSync(page, 'utf8'))?.[1] ?? '';
    if (/noindex/.test(robots)) continue;
    const path = `/${name.replace(/\.html$/, '').replace(/(^|\/)index$/, '')}`.replace(/(.)\/$/, '$1');
    if (!locs.has(path)) errors.push(`sitemap: missing ${path}`);
    else if (CONTENT_PAGE.test(name) && !locs.get(path)) errors.push(`sitemap: ${path} has no lastmod`);
  }

  // llms.txt.
  const llmsPath = join(dist, 'llms.txt');
  if (!existsSync(llmsPath) || !existsSync(join(dist, 'llms-full.txt'))) {
    errors.push('llms.txt or llms-full.txt missing');
  } else {
    const llms = readFileSync(llmsPath, 'utf8');
    if (!llms.startsWith('# ')) errors.push('llms.txt: no H1');
    for (const page of pages) {
      const name = rel(page);
      if (!CONTENT_PAGE.test(name)) continue;
      if (!llms.includes(`/${name.replace(/\.html$/, '')})`)) errors.push(`llms.txt: missing /${name.replace(/\.html$/, '')}`);
    }
  }

  return { errors, ld, links };
}
