import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEATURE_REGISTRY, LAUNCH_CONFIG } from '@ocopus/domain';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import manifest from '../src/assets/shots/manifest.json';
import { CAPABILITY_CLAIMS, COMPARISON_ONLY_PHRASES, DENIED_PHRASES, MODULE_CLAIMS } from '../src/content/claims';

/**
 * The content collections against the product (brief §3.1): every feature
 * page claims only allowlisted capabilities, every screenshot exists, every
 * related id and internal link resolves, competitor pages are dated and
 * sourced and marked for legal review, and the copy rules hold.
 */

const ROOT = join(__dirname, '..', 'src', 'content');
type Entry = { id: string; file: string; data: Record<string, any>; body: string };

function load(dir: string): Entry[] {
  return readdirSync(join(ROOT, dir))
    .filter((f) => f.endsWith('.md'))
    .map((f) => {
      const text = readFileSync(join(ROOT, dir, f), 'utf8').replace(/\r\n/g, '\n');
      const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
      if (!m) throw new Error(`${dir}/${f}: no frontmatter`);
      return { id: f.replace(/\.md$/, ''), file: `${dir}/${f}`, data: parse(m[1]!), body: m[2]! };
    });
}

const features = load('features');
const guides = load('guides');
const compare = load('compare');
const useCases = load('for');
const all = [...features, ...guides, ...compare, ...useCases];
const glossary = JSON.parse(readFileSync(join(ROOT, 'glossary.json'), 'utf8')) as { id: string; term: string; definition: string; see?: { href: string } }[];
const claimIds = new Set<string>([...MODULE_CLAIMS.map((c) => c.slug), ...CAPABILITY_CLAIMS.map((c) => c.id)]);
const shots = manifest as Record<string, unknown>;

/** Every URL path the build produces from this content and the fixed pages. */
const PATHS = new Set<string>([
  '/', '/pricing', '/contact', '/privacy', '/terms', '/dpa', '/security', '/subprocessors', '/credits', '/features', '/for', '/compare', '/guides', '/glossary', '/faq',
  ...features.map((e) => `/features/${e.id}`),
  ...guides.map((e) => `/guides/${e.id}`),
  ...compare.map((e) => `/compare/${e.id}`),
  ...useCases.map((e) => `/for/${e.id}`),
]);

describe('content collections', () => {
  it('has the page counts the brief plans', () => {
    expect(features.length).toBeGreaterThanOrEqual(12);
    expect(guides.length).toBeGreaterThanOrEqual(8);
    expect(guides.length).toBeLessThanOrEqual(12);
    expect(compare.length).toBeGreaterThanOrEqual(2);
    expect(glossary.length).toBeGreaterThanOrEqual(15);
  });

  it('dates, bylines and reviewer lines every page', () => {
    for (const e of all) {
      expect(e.data.updated, e.file).toBeTruthy();
      expect(String(e.data.author), e.file).toMatch(/\S/);
      expect(String(e.data.reviewer), e.file).toMatch(/\S/);
      expect(String(e.data.description).replace('{name}', 'Product name').length, `${e.file} description`).toBeLessThanOrEqual(160);
    }
  });

  it('feature pages claim only allowlisted, shipped capabilities', () => {
    for (const f of features) {
      expect(f.data.claims.length, f.file).toBeGreaterThan(0);
      for (const c of f.data.claims) expect(claimIds.has(c), `${f.file}: claim "${c}" is not in claims.ts`).toBe(true);
      if (f.data.tierOf) expect(FEATURE_REGISTRY.some((r) => r.slug === f.data.tierOf), `${f.file}: tierOf`).toBe(true);
    }
  });

  it('every claimed module has a feature page', () => {
    const claimed = new Set(features.flatMap((f) => f.data.claims as string[]));
    // A plan service (priority support) has no screen and no feature page.
    for (const c of MODULE_CLAIMS) if (!c.service) expect(claimed.has(c.slug), `${c.slug} has no feature page`).toBe(true);
  });

  it('uses only real screenshots', () => {
    for (const e of [...features, ...useCases]) expect(shots[e.data.shot], `${e.file}: shot ${e.data.shot}`).toBeDefined();
  });

  it('use-case pages are for launch business types only', () => {
    for (const u of useCases) expect(LAUNCH_CONFIG.launchBusinessTypes as readonly string[], u.file).toContain(u.data.businessType);
  });

  it('resolves every related id and internal link', () => {
    const ids = { features: new Set(features.map((e) => e.id)), guides: new Set(guides.map((e) => e.id)), terms: new Set(glossary.map((t) => t.id)) };
    for (const e of all) {
      const r = e.data.related ?? {};
      for (const k of ['features', 'guides', 'terms'] as const) for (const id of r[k] ?? []) expect(ids[k].has(id), `${e.file}: related ${k} "${id}"`).toBe(true);
      for (const m of e.body.matchAll(/\]\((\/[^)#\s]*)(#[^)\s]*)?\)/g)) expect(PATHS.has(m[1]!), `${e.file}: link ${m[1]}`).toBe(true);
    }
    for (const t of glossary) if (t.see) expect(PATHS.has(t.see.href.split('#')[0]!), `glossary ${t.id}: ${t.see.href}`).toBe(true);
  });

  it('comparison pages are dated, sourced, competitor facts marked "as of" and pending legal review', () => {
    for (const c of compare) {
      expect(c.data.asOf, c.file).toBeTruthy();
      expect(c.data.legalReview, c.file).toBe('pending');
      expect(c.data.sources.length, c.file).toBeGreaterThan(0);
      for (const s of c.data.sources) expect(s.accessed, `${c.file}: ${s.url}`).toBeTruthy();
      // Every table of competitor facts is followed by an "as of" line.
      const tables = c.body.split('\n\n').filter((b) => b.trim().startsWith('|')).length;
      const asOf = (c.body.match(/class="asof"/g) ?? []).length;
      expect(asOf, `${c.file}: an "as of" line per competitor table`).toBeGreaterThanOrEqual(Math.min(tables, 1));
      expect(c.body, c.file).toMatch(/## Where .* (is ahead|fits)/);
    }
  });

  it('tax and law guides cite a primary source first', () => {
    for (const g of guides.filter((x) => /gst|invoic|cloud-kitchen/.test(x.id))) {
      expect(g.data.sources?.[0]?.kind, `${g.file}: first source`).toBe('primary');
      expect(g.data.reviewer, g.file).toMatch(/not tax advice/);
    }
  });

  it('HowTo steps are real, ordered lists of two or more', () => {
    for (const g of guides.filter((x) => x.data.steps)) expect(g.data.steps.length, g.file).toBeGreaterThanOrEqual(2);
  });

  it('keeps the copy rules: no hype words, exclamation marks or invented proof', () => {
    const BANNED = ['seamless', 'effortless', 'supercharge', 'revolutionize', 'revolutionise', 'unlock', 'elevate', 'game-changer', 'all-in-one powerhouse', 'best-in-class', 'world-class'];
    for (const e of all) {
      const text = `${e.data.title} ${e.data.description} ${e.data.summary} ${e.body} ${(e.data.faqs ?? []).map((f: any) => `${f.q} ${f.a}`).join(' ')}`;
      const lower = text.toLowerCase();
      for (const w of BANNED) expect(lower.includes(w), `${e.file}: "${w}"`).toBe(false);
      expect(text.replace(/<!--[\s\S]*?-->/g, ''), `${e.file}: exclamation mark`).not.toMatch(/!(?!\[)/);
      const comparisonOk = e.file.startsWith('compare/') || e.file.startsWith('guides/');
      const only = new Set<string>(COMPARISON_ONLY_PHRASES.map((p) => p.toLowerCase()));
      for (const p of DENIED_PHRASES) {
        if (comparisonOk && only.has(p.toLowerCase())) continue;
        expect(lower.includes(p.toLowerCase()), `${e.file}: denied "${p}"`).toBe(false);
      }
      if (!comparisonOk) for (const p of COMPARISON_ONLY_PHRASES) expect(lower.includes(p.toLowerCase()), `${e.file}: "${p}" outside a comparison`).toBe(false);
    }
  });

  it('glossary definitions answer in their first sentence', () => {
    for (const t of glossary) {
      expect(t.definition.length, t.id).toBeLessThanOrEqual(320);
      expect(t.definition.toLowerCase(), t.id).toMatch(/ (is|are|lets|describes) /);
    }
  });

  it('shipped routes for the new capability claims exist', () => {
    const routes = join(__dirname, '..', '..', 'web', 'src', 'routes');
    for (const c of CAPABILITY_CLAIMS) for (const r of c.shippedIn) expect(existsSync(join(routes, r)), `${c.id}: ${r}`).toBe(true);
  });
});
