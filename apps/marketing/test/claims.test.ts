import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEATURE_REGISTRY, LAUNCH_CONFIG, getFeatureTypeConfig } from '@ocopus/domain';
import { describe, expect, it } from 'vitest';
import {
  ALL_CLAIMS,
  CAPABILITY_CLAIMS,
  COMPARISON_ONLY_PHRASES,
  DENIED_PHRASES,
  DENIED_SLUGS,
  MODULE_CLAIMS,
  PILLARS,
  SUITE_CLAIMS,
  claimKey,
  regionsOf,
  stageOf,
} from '../src/content/claims';
import { COUNTRY_ALIASES, REGIONS } from '../src/content/regions';
import { SUITE } from '../src/content/suite';

/** The claims allowlist (brief §4.5, G3): every claim is tied to a real web route. */
const ROUTES = join(__dirname, '..', '..', 'web', 'src', 'routes');

describe('claims allowlist', () => {
  const registry = new Map(FEATURE_REGISTRY.map((f) => [f.slug, f]));

  it('claims only registry modules', () => {
    for (const c of MODULE_CLAIMS) expect(registry.has(c.slug), c.slug).toBe(true);
  });

  it('claims only modules a launch business type can use', () => {
    for (const c of MODULE_CLAIMS) {
      // A plan-only feature (full analytics) has no toggle: the tier grants it to every type.
      if (registry.get(c.slug)?.planOnly) continue;
      const usable = LAUNCH_CONFIG.launchBusinessTypes.some((t) => {
        const cfg = getFeatureTypeConfig(t);
        return cfg.coreFeatures.includes(c.slug) || cfg.availableFeatures.includes(c.slug);
      });
      expect(usable, `${c.slug} is available to no launch type`).toBe(true);
    }
  });

  it('claims nothing deferred at launch', () => {
    for (const c of MODULE_CLAIMS) expect(LAUNCH_CONFIG.deferredFeatures).not.toContain(c.slug);
  });

  it('never claims a denylisted module', () => {
    const claimed = new Set(MODULE_CLAIMS.map((c) => c.slug));
    for (const slug of DENIED_SLUGS) expect(claimed.has(slug), slug).toBe(false);
  });

  it('ties every claim to a route that exists in apps/web', () => {
    for (const c of [...MODULE_CLAIMS, ...CAPABILITY_CLAIMS]) {
      for (const route of c.shippedIn) {
        expect(existsSync(join(ROUTES, route)), `${'slug' in c ? c.slug : c.id}: ${route}`).toBe(true);
      }
    }
  });

  it('keeps denied phrases out of the source copy', () => {
    const src = join(__dirname, '..', 'src');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(astro|svelte|md)$/.test(e.name) || e.name === 'faq.ts') files.push(p);
      }
    };
    walk(src);
    // Comparisons and guides may name other products, or say plainly what we don't integrate with.
    const allowed = new Set<string>(COMPARISON_ONLY_PHRASES.map((p) => p.toLowerCase()));
    for (const f of files) {
      // The `claims:` frontmatter lists registry slugs (`white-label`), never rendered.
      const text = readFileSync(f, 'utf8').replace(/^claims: .*$/m, '').toLowerCase();
      const comparison = /[\\/]content[\\/](compare|guides)[\\/]/.test(f);
      for (const phrase of DENIED_PHRASES) {
        if (comparison && allowed.has(phrase.toLowerCase())) continue;
        expect(text.includes(phrase.toLowerCase()), `${f}: "${phrase}"`).toBe(false);
      }
    }
  });

  it('mentions WhatsApp and SMS only in the FAQ, to say they are not built', () => {
    const faq = readFileSync(join(__dirname, '..', 'src', 'content', 'faq.ts'), 'utf8');
    expect(faq).toMatch(/Not yet\. Bills print or go by email/);
    const home = readFileSync(join(__dirname, '..', 'src', 'pages', 'index.astro'), 'utf8');
    expect(home).not.toMatch(/whatsapp|\bsms\b/i);
  });
});

// ── Landing v3 (LP-1): pillars, stages and regions ──

const ALL_TYPES = [...LAUNCH_CONFIG.launchBusinessTypes, ...LAUNCH_CONFIG.flaggedBusinessTypes];
const offers = (type: string, slug: string): boolean => {
  const cfg = getFeatureTypeConfig(type);
  return cfg.coreFeatures.includes(slug) || cfg.availableFeatures.includes(slug);
};

/** Copy files a page renders, as in "keeps denied phrases out of the source copy". */
function copyFiles(): string[] {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(astro|svelte|md)$/.test(e.name) || e.name === 'faq.ts') files.push(p);
    }
  };
  walk(join(__dirname, '..', 'src'));
  return files;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A whole-word, literal match. */
const wordRe = (w: string, flags: string) => new RegExp(`\\b${escape(w)}\\b`, flags);

describe('claims by pillar, stage and region (landing v3)', () => {
  it('gives every claim a known pillar, and every pillar a suite entry', () => {
    for (const c of ALL_CLAIMS) expect(PILLARS, claimKey(c)).toContain(c.pillar);
    expect(SUITE.map((p) => p.id).sort()).toEqual([...PILLARS].sort());
    expect(SUITE.map((p) => p.order)).toEqual(SUITE.map((_, i) => i + 1));
  });

  it('backs every pillar with at least 3 built claims', () => {
    for (const p of PILLARS) {
      const built = ALL_CLAIMS.filter((c) => c.pillar === p && stageOf(c) === 'built');
      expect(built.length, p).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps claim keys unique', () => {
    const keys = [...MODULE_CLAIMS.map((c) => c.slug), ...CAPABILITY_CLAIMS.map((c) => `cap:${c.id}`), ...SUITE_CLAIMS.map((c) => `suite:${c.id}`)];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('never gives a building claim a screenshot, and gives it a plan', () => {
    for (const c of ALL_CLAIMS) if (stageOf(c) === 'building') expect(c.screenshot, claimKey(c)).toBeUndefined();
    for (const c of SUITE_CLAIMS) if (stageOf(c) === 'building') expect(String(c.plan ?? '').length, c.id).toBeGreaterThan(10);
  });

  it('ties every built suite claim to routes that exist in apps/web', () => {
    for (const c of SUITE_CLAIMS) {
      if (stageOf(c) !== 'built') continue;
      expect(c.shippedIn.length, c.id).toBeGreaterThan(0);
      expect(c.plan, c.id).toBeUndefined();
      for (const route of c.shippedIn) expect(existsSync(join(ROUTES, route)), `${c.id}: ${route}`).toBe(true);
    }
  });

  it('gates suite claims only on backed registry slugs, offered to the types it says', () => {
    const registry = new Map(FEATURE_REGISTRY.map((f) => [f.slug, f]));
    for (const c of SUITE_CLAIMS) {
      if (!c.slug) continue;
      const f = registry.get(c.slug);
      expect(f, `${c.id}: ${c.slug}`).toBeDefined();
      expect(f!.backed, `${c.id}: ${c.slug} is unbacked`).not.toBe(false);
      expect(DENIED_SLUGS as readonly string[], c.id).not.toContain(c.slug);
      expect(LAUNCH_CONFIG.deferredFeatures, c.id).not.toContain(c.slug);
      if (f!.planOnly) continue;
      const types = c.onlyFor ?? ALL_TYPES;
      for (const t of types) expect(offers(t, c.slug), `${c.id}: ${t} isn't offered ${c.slug}`).toBe(true);
      // `onlyFor` must be honest both ways: a food type that gets it too means the claim is wider.
      if (c.onlyFor) for (const t of LAUNCH_CONFIG.launchBusinessTypes) expect(offers(t, c.slug), `${c.id}: ${t} gets ${c.slug} too`).toBe(false);
    }
  });

  it('never says a claim is true outside a country Luna is available in', () => {
    const available = new Set(REGIONS.filter((r) => r.status === 'available').map((r) => r.code));
    for (const c of ALL_CLAIMS) for (const r of regionsOf(c)) expect(available.has(r), `${claimKey(c)}: ${r}`).toBe(true);
  });

  it('marks a region available only once its country pack exists', () => {
    expect(REGIONS.map((r) => r.code)).toContain('IN');
    expect(new Set(REGIONS.map((r) => r.code)).size).toBe(REGIONS.length);
    for (const r of REGIONS) {
      expect(['available', 'preparing', 'planned'], r.code).toContain(r.status);
      if (r.status === 'available') expect(LAUNCH_CONFIG.launchCountries, `${r.code} has no country pack`).toContain(r.code);
    }
  });

  it('keeps the v3 denied words out of the copy and every claim line', () => {
    const words = ['AI-native', 'agentic', 'autopilot', 'files your GST', 'GSP'];
    for (const w of words) expect(DENIED_PHRASES as readonly string[]).toContain(w);
    const res = words.map((w) => wordRe(w, 'i'));
    const texts: [string, string][] = [
      ...copyFiles().map((f): [string, string] => [f, readFileSync(f, 'utf8')]),
      ...ALL_CLAIMS.map((c): [string, string] => [claimKey(c), c.line]),
      ...SUITE.map((p): [string, string] => [p.id, `${p.title} ${p.menuLine}`]),
    ];
    for (const [where, text] of texts) for (const re of res) expect(re.test(text), `${where}: ${re}`).toBe(false);
  });

  it('names countries outside India only on /abroad and in the legal pages', () => {
    const names = [...REGIONS.filter((r) => r.code !== 'IN').map((r) => r.name), ...COUNTRY_ALIASES];
    // Acronyms match case-sensitively ("UK", not "uk"); names in any case.
    const res = names.map((n) => wordRe(n, n === n.toUpperCase() ? '' : 'i'));
    const texts: [string, string][] = [
      ...copyFiles()
        .filter((f) => !/[\\/]content[\\/]legal[\\/]/.test(f) && !/[\\/]pages[\\/]abroad/.test(f))
        .map((f): [string, string] => [f, readFileSync(f, 'utf8')]),
      ...ALL_CLAIMS.map((c): [string, string] => [claimKey(c), c.line]),
    ];
    for (const [where, text] of texts) for (const re of res) expect(re.test(text), `${where}: ${re}`).toBe(false);
  });
});
