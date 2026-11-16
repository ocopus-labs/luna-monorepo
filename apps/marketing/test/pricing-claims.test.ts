import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEATURE_REGISTRY, type FeatureTier } from '@ocopus/domain';
import { describe, expect, it, vi } from 'vitest';
import { CAPABILITY_CLAIMS, CLAIMED_SLUGS, DENIED_SLUGS, MODULE_CLAIMS, UNCLAIMED } from '../src/content/claims';
import { objections, pricingFaq } from '../src/content/faq';
import { fetchPlans } from '../src/lib/plans';
import { availability, featureGroups, planAdds, planFacts } from '../src/lib/pricing';

/**
 * Pricing v3 P7: what the site says about plans can't contradict the feature
 * registry (`packages/domain`) or the plan rows the API seeds and syncs
 * (`apps/api/prisma/seed.ts`, `apps/api/src/lib/billing/plans-v3.ts`).
 * Each of those is read here, so a change on either side fails until the
 * copy follows.
 */

const ROOT = join(__dirname, '..', '..', '..');
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8');
const TIER: Readonly<Record<string, FeatureTier>> = { Free: 'FREE', Starter: 'STARTER', Growth: 'GROWTH', Pro: 'PRO', Enterprise: 'ENTERPRISE' };
const registryTier = (slug: string): FeatureTier => {
  const f = FEATURE_REGISTRY.find((x) => x.slug === slug);
  if (!f) throw new Error(`${slug} is not in the registry`);
  return f.minimumTier;
};

// ── The plan rows, as the API seeds them and plans:v3-sync corrects them ──

const SLUGS = ['free', 'starter', 'growth', 'pro', 'enterprise'] as const;

function seededPlans(): Record<string, unknown>[] {
  const seed = read('apps', 'api', 'prisma', 'seed.ts');
  const v3 = read('apps', 'api', 'src', 'lib', 'billing', 'plans-v3.ts');
  return SLUGS.map((slug, i) => {
    const block = new RegExp(`slug: '${slug}',([\\s\\S]*?)sortOrder: (\\d+)`).exec(seed)?.[1];
    if (!block) throw new Error(`seed.ts has no ${slug} plan`);
    const num = (key: string, src: string) => {
      const m = new RegExp(`${key}: (-?\\d+)`).exec(src);
      if (!m) throw new Error(`${slug}: no ${key}`);
      return Number(m[1]);
    };
    const limits = new RegExp(`\\b${slug}: \\{([^}]*)\\}`).exec(v3.slice(v3.indexOf('PLANS_V3_LIMITS')))?.[1];
    if (!limits) throw new Error(`plans-v3.ts has no ${slug} limits`);
    const ai = /aiMessagesPerPeriod: (\d+)/.exec(limits)?.[1];
    const lim = (n: number) => (n < 0 ? null : n);
    const price = num('priceMonthly', block);
    return {
      slug,
      displayName: slug.charAt(0).toUpperCase() + slug.slice(1),
      priceMonthly: `${price}.00`,
      currency: 'INR',
      contactSales: slug === 'enterprise',
      maxTeamMembers: lim(num('maxTeamMembers', block)),
      maxOrdersPerMonth: lim(num('maxOrdersPerMonth', block)),
      maxDevices: lim(num('maxDevices', limits)),
      aiMessagesPerPeriod: lim(ai !== undefined ? Number(ai) : num('aiMessagesPerPeriod', block)),
      aiTrialMessages: lim(num('aiTrialMessages', block)),
      sortOrder: i,
    };
  });
}

async function v3Snapshot() {
  const body = { plans: seededPlans(), pricesTaxExclusive: true, gstRatePercent: 18, trial: { days: 14, planSlug: 'pro' } };
  const f = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  return fetchPlans('http://api.test', { fetchImpl: f as unknown as typeof fetch });
}

describe('plan facts against the seeded v3 plan rows', () => {
  it('reads the approved v3 ladder from the API sources (PLANS.md §3, §10)', () => {
    const plans = Object.fromEntries(seededPlans().map((p) => [p.slug, p]));
    expect(SLUGS.map((s) => plans[s]!.priceMonthly)).toEqual(['0.00', '299.00', '699.00', '1199.00', '0.00']);
    expect(SLUGS.map((s) => plans[s]!.maxDevices)).toEqual([1, 3, null, null, null]);
    expect(SLUGS.map((s) => plans[s]!.aiMessagesPerPeriod)).toEqual([null, null, 50, 1000, 5000].map((n) => n ?? 0));
  });

  it('states devices, the assistant and the Free page from the plan rows and the registry', async () => {
    const snap = await v3Snapshot();
    expect(snap.status).toBe('ok');
    const faq = pricingFaq({ days: 14, plan: 'Pro' }, planFacts(snap));
    const answer = (id: string) => faq.find((f) => f.id === id)!.a;
    expect(answer('devices')[1]).toBe('Free includes 1 paired device, Starter 3, and Growth and above have no limit.');
    expect(answer('assistant')).toEqual([
      "Growth includes 50 assistant messages a month, Pro 1,000 and Enterprise 5,000. Free and Starter don’t include it.",
      'The Pro trial includes 150.',
    ]);
    expect(answer('free-page')[1]).toBe('Online ordering, QR ordering at the table, online table bookings and guest reviews are on Starter and above.');
  });

  it('points at the plan cards instead of guessing when the build had no prices', () => {
    const faq = pricingFaq(null, null);
    expect(faq.find((f) => f.id === 'devices')!.a[1]).toMatch(/plan card/);
    expect(faq.find((f) => f.id === 'assistant')!.a[0]).toMatch(/^The assistant is on Growth and above\./);
  });

  it('keeps the numbers written into feature pages equal to the plan rows', () => {
    const plans = Object.fromEntries(seededPlans().map((p) => [p.slug, p]));
    const fmt = (n: unknown) => Number(n).toLocaleString('en-IN');
    const ai = read('apps', 'marketing', 'src', 'content', 'features', 'ai-assistant.md');
    for (const slug of ['growth', 'pro', 'enterprise']) {
      const name = slug.charAt(0).toUpperCase() + slug.slice(1);
      expect(ai, `ai-assistant.md ${name}`).toContain(`| ${name} | ${fmt(plans[slug]!.aiMessagesPerPeriod)} a month |`);
    }
    expect(ai).toContain(`| Pro trial | ${fmt(plans.pro!.aiTrialMessages)} |`);
    const restaurants = read('apps', 'marketing', 'src', 'content', 'for', 'restaurants.md');
    expect(restaurants).toContain(`with ${fmt(plans.free!.maxOrdersPerMonth)} orders a month and one paired device`);
    expect(plans.free!.maxDevices).toBe(1);
    const petpooja = read('apps', 'marketing', 'src', 'content', 'compare', 'petpooja.md');
    expect(petpooja).toContain(`Free: ${plans.free!.maxTeamMembers} users and ${plans.free!.maxDevices} paired device.`);
    expect(petpooja).toContain(`${plans.starter!.maxDevices} paired devices on Starter, unlimited from Growth`);
    expect(plans.growth!.maxDevices).toBeNull();
  });
});

// ── The pricing table and plan cards, against the registry ──

describe('pricing table against the feature registry', () => {
  it('decides every registry feature: claimed, not yet claimed (with a reason), or denied', () => {
    const unclaimed = new Set(Object.keys(UNCLAIMED));
    const denied = new Set<string>(DENIED_SLUGS);
    for (const f of FEATURE_REGISTRY) {
      const lists = [CLAIMED_SLUGS.has(f.slug), unclaimed.has(f.slug), denied.has(f.slug)].filter(Boolean).length;
      expect(lists, `${f.slug} must be in exactly one of MODULE_CLAIMS, UNCLAIMED, DENIED_SLUGS`).toBe(1);
    }
    for (const reason of Object.values(UNCLAIMED)) expect(reason.length).toBeGreaterThan(20);
  });

  it('never claims an unbacked registry feature', () => {
    for (const f of FEATURE_REGISTRY) if (f.backed === false) expect(CLAIMED_SLUGS.has(f.slug), f.slug).toBe(false);
  });

  it('marks each row on exactly the plans whose tier reaches it', () => {
    const order: FeatureTier[] = ['FREE', 'STARTER', 'GROWTH', 'PRO', 'ENTERPRISE'];
    for (const row of featureGroups().flatMap((g) => g.rows)) {
      expect(row.minimumTier, row.slug).toBe(registryTier(row.slug));
      SLUGS.forEach((slug, i) => {
        const want = i >= order.indexOf(row.minimumTier) ? 'included' : slug === 'free' && row.freePick ? 'pick' : 'no';
        expect(availability(slug, row), `${row.slug} on ${slug}`).toBe(want);
      });
    }
  });

  it('lists on each card exactly the claimed features its tier introduces', () => {
    for (const slug of SLUGS) {
      const tier = TIER[slug.charAt(0).toUpperCase() + slug.slice(1)]!;
      const own = FEATURE_REGISTRY.filter((f) => f.minimumTier === tier && CLAIMED_SLUGS.has(f.slug));
      expect(planAdds(slug).items.length, slug).toBe(tier === 'FREE' ? 0 : own.length);
    }
    expect(planAdds('growth').below).toBe('Starter');
  });

  it('ties every claim to a route unless it is a plan service', () => {
    for (const c of MODULE_CLAIMS) {
      if (c.service) expect(c.shippedIn, c.slug).toEqual([]);
      else expect(c.shippedIn.length, c.slug).toBeGreaterThan(0);
    }
  });
});

// ── "X on Growth and above" written anywhere in the copy ──

/** Words that name a tiered feature in the copy → its registry slug. */
const KEYWORDS: readonly [RegExp, string][] = [
  [/kitchen display/gi, 'kds'],
  [/\bQR (table )?ordering\b|\border by QR\b/gi, 'qr-ordering'],
  [/recipe-based inventory|stock by recipe|inventory with recipes|\binventory\b/gi, 'inventory'],
  [/\bloyalty\b/gi, 'loyalty'],
  [/\bcoupons\b/gi, 'coupons'],
  [/email campaigns/gi, 'campaigns'],
  [/\breservations\b/gi, 'reservations'],
  [/\brota\b/gi, 'scheduling'],
  [/\battendance\b/gi, 'attendance'],
  [/\bassistant\b/gi, 'ai-assistant'],
  [/full analytics|\btrends\b/gi, 'full-analytics'],
  [/\bexpenses\b/gi, 'expenses'],
  [/ordering page|online ordering|order ahead/gi, 'online-ordering'],
  [/\bbook(s|ing)? (a table )?(online|from your)/gi, 'online-bookings'],
  [/\bTally\b/g, 'accounting-integrations'],
  [/\bdelivery\b(?! apps?\b| partner)/gi, 'delivery'],
];
const MENTION = /\b(Free|Starter|Growth|Pro|Enterprise) and above\b|\bon (Free|Starter|Growth|Pro|Enterprise)\b|\bfrom (Starter|Growth|Pro)\b/g;
const ADDS = /\*\*(Free|Starter|Growth|Pro)\*\* adds\b/;

/** Mismatches between a tier the copy names and the registry's, in one text. */
function tierMismatches(text: string): string[] {
  const out: string[] = [];
  const sentences = text.split(/\n|(?<=[.;?!])\s+/);
  for (const s of sentences) {
    if (/\bnot\b|n't\b/.test(s)) continue; // "The assistant is not on Free or Starter."
    const hits: { at: number; slug: string }[] = [];
    for (const [re, slug] of KEYWORDS) for (const m of s.matchAll(re)) hits.push({ at: m.index!, slug });
    if (hits.length === 0) continue;
    hits.sort((a, b) => a.at - b.at);
    const adds = ADDS.exec(s);
    if (adds) {
      for (const h of hits) if (registryTier(h.slug) !== TIER[adds[1]!]) out.push(`"${s.trim()}": ${h.slug} is ${registryTier(h.slug)}, not ${adds[1]}`);
      continue;
    }
    const used = new Set<number>();
    for (const m of s.matchAll(MENTION)) {
      const name = m[1] ?? m[2] ?? m[3]!;
      if (name === 'Free' && /\bpicks?\b/.test(s)) continue; // "one of the picks on Free"
      const before = hits.filter((h) => h.at < m.index!).at(-1);
      const target = before ?? hits.find((h) => h.at > m.index!);
      if (!target || used.has(target.at)) continue; // "50 on Growth, 1,000 on Pro": the first mention names the tier
      used.add(target.at);
      if (registryTier(target.slug) !== TIER[name]) out.push(`"${s.trim()}": ${target.slug} is ${registryTier(target.slug)}, not ${name}`);
    }
  }
  return out;
}

describe('tier names in the copy', () => {
  it('catches a contradiction (self-test)', () => {
    expect(tierMismatches('The assistant is on Pro and above.')).toHaveLength(1);
    expect(tierMismatches('Coupons are on Starter and above (and one of the picks on Free), loyalty on Growth and above.')).toEqual([]);
    expect(tierMismatches('| AI assistant | Base Plan | 50 messages a month on Growth, 1,000 on Pro |')).toEqual([]);
    // Pricing v4 moved the kitchen display to Starter; loyalty stays Growth.
    expect(tierMismatches('- **Starter** adds loyalty.')).toHaveLength(1);
  });

  it('matches the registry in every content page, page and generated answer', () => {
    const src = join(__dirname, '..', 'src');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(md|astro)$/.test(e.name) && !/[\\/]legal[\\/]/.test(p)) files.push(p);
      }
    };
    walk(src);
    const problems = files.flatMap((f) => tierMismatches(readFileSync(f, 'utf8')).map((m) => `${f}: ${m}`));
    const generated = [
      ...objections({ trialDays: 14, trialPlan: 'Pro' }),
      ...pricingFaq({ days: 14, plan: 'Pro' }, null),
    ].flatMap((f) => f.a);
    const lines = [...MODULE_CLAIMS.map((c) => c.line), ...CAPABILITY_CLAIMS.map((c) => c.line), ...generated];
    problems.push(...lines.flatMap((l) => tierMismatches(l)));
    expect(problems).toEqual([]);
  });
});
