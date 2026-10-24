import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEATURE_REGISTRY, LAUNCH_CONFIG, getFeatureTypeConfig } from '@ocopus/domain';
import { describe, expect, it } from 'vitest';
import { CAPABILITY_CLAIMS, COMPARISON_ONLY_PHRASES, DENIED_PHRASES, DENIED_SLUGS, MODULE_CLAIMS } from '../src/content/claims';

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
