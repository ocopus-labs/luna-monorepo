import { getCollection } from 'astro:content';
import { CAPABILITY_CLAIMS, MODULE_CLAIMS } from '../content/claims';
import { BRAND, CONFIG } from './config';
import { brand, isoDay, pathOf } from './content';
import type { LlmsInput, LlmsPage } from './llms';
import { plansForBuild } from './plans';
import { assistantCell, fromCustom, fromLabel, fromYearly, limitCell, limitLabel, planAdds, planSummary, priceView } from './pricing';
import { planName, trialOf } from './trial';

/** Assembles llms.txt input from the content collections and the plans snapshot. */

const NOT_BUILT = [
  'Taking orders or billing without an internet connection.',
  'Integrations with food delivery apps.',
  'E-invoicing (IRN from the GST portal), GSTR-3B and composition-scheme billing.',
  'Bills on WhatsApp or SMS, and SMS or WhatsApp campaigns.',
  'Automatic confirmation of UPI payments at the counter: the UPI QR is shown with the amount, and staff record the payment.',
];

const addsLine = (slug: string): string => {
  const a = planAdds(slug);
  return a.below && a.items.length ? ` Everything in ${a.below}, plus: ${a.items.join(', ')}.` : '';
};

const abs = (path: string) => new URL(path, BRAND.siteUrl).toString();

export async function llmsInput(): Promise<LlmsInput> {
  const snap = await plansForBuild({ ...CONFIG, production: import.meta.env.PROD });
  const trial = trialOf(snap, CONFIG.trialDaysFallback);
  const catalog = snap.status === 'ok' ? snap.catalog : undefined;
  const gst = catalog?.pricesTaxExclusive ? `, + ${catalog.gstRatePercent}% GST` : '';
  const plans = catalog
    ? catalog.plans.map((p) => {
        const m = priceView(p, 'monthly');
        const y = priceView(p, 'yearly');
        const price = p.contactSales && p.fromPrice
          ? `${fromLabel(p.fromPrice)} a month per outlet, + GST`
          : m.perMonth
          ? `${m.amount} a month per outlet${gst}${y.amount !== m.amount ? ` (${y.amount} a month when billed yearly; ${y.detail.replace(/^Billed yearly, /, '').replace(/\.$/, '')})` : ''}`
          : m.amount;
        const limits = p.contactSales
          ? `${planSummary(p.slug, true)}${p.fromPrice ? ` ${fromYearly(p.fromPrice)} ${fromCustom(p.fromPrice)}` : ''}`
          : `${planSummary(p.slug)}${addsLine(p.slug)} Orders a month: ${limitLabel(p.limits.maxOrdersPerMonth)}. Team members: ${limitLabel(p.limits.maxTeamMembers)}. Paired devices: ${limitCell(snap.status === 'ok' ? snap.devices[p.slug] : undefined)}. Assistant messages: ${assistantCell(p.assistantMessages)}.`;
        return { name: p.name, price, limits };
      })
    : null;
  const pricingNotes = [
    ...(trial ? [`${planName(trial.planSlug, catalog)} is free for ${trial.days} days on an owner's first outlet, with no card.`] : []),
    'Plans are billed monthly for now; yearly prices are shown for comparison.',
    'Online payments from customers go through the restaurant\'s own Razorpay or Stripe account; no cut of sales is taken.',
    `Full pricing: ${abs('/pricing')}`,
  ];

  const [features, useCases, guides, compare] = await Promise.all([
    getCollection('features'),
    getCollection('useCases'),
    getCollection('guides'),
    getCollection('compare'),
  ]);
  const updated = [...features, ...useCases, ...guides, ...compare].map((e) => e.data.updated).sort((a, b) => b.getTime() - a.getTime())[0];

  return {
    name: BRAND.name,
    siteUrl: BRAND.siteUrl,
    appUrl: BRAND.appUrl,
    supportEmail: BRAND.supportEmail,
    summary: 'Billing, kitchen and tables for restaurants in India: GST bills, UPI at the counter, kitchen order tickets and a kitchen display, floor plans, QR table ordering, takeaway ordering, stock, customers, staff and the GST return.',
    updated: updated ? isoDay(updated) : isoDay(new Date()),
    facts: [...MODULE_CLAIMS.map((c) => c.line), ...CAPABILITY_CLAIMS.map((c) => c.line)],
    notBuilt: NOT_BUILT,
    plans,
    pricingNotes,
    sections: [
      {
        title: 'Main pages',
        links: [
          { title: 'Home', url: abs('/') },
          { title: 'Pricing', url: abs('/pricing'), note: 'live plans in rupees' },
          { title: 'Features', url: abs('/features') },
          { title: 'FAQ', url: abs('/faq'), note: 'every question on the site' },
          { title: 'Glossary', url: abs('/glossary') },
          { title: 'Contact', url: abs('/contact') },
        ],
      },
      { title: 'Features', links: features.sort((a, b) => a.data.order - b.data.order).map((e) => ({ title: e.data.label, url: abs(pathOf('features', e.id)), note: brand(e.data.description) })) },
      { title: 'Business types', links: useCases.sort((a, b) => a.data.order - b.data.order).map((e) => ({ title: e.data.label, url: abs(pathOf('useCases', e.id)), note: brand(e.data.description) })) },
      { title: 'Guides', links: guides.map((e) => ({ title: brand(e.data.title), url: abs(pathOf('guides', e.id)), note: brand(e.data.description) })) },
      { title: 'Comparisons', links: compare.map((e) => ({ title: brand(e.data.h1), url: abs(pathOf('compare', e.id)), note: brand(e.data.description) })) },
      { title: 'Optional', links: [{ title: 'Full text of every page', url: abs('/llms-full.txt') }, { title: 'Guides RSS', url: abs('/guides/rss.xml') }] },
    ],
  };
}

export async function llmsPages(): Promise<LlmsPage[]> {
  const out: LlmsPage[] = [];
  const add = (title: string, path: string, updated: Date, body: string | undefined) =>
    out.push({ title, url: abs(path), updated: isoDay(updated), body: brand(body ?? '') });
  for (const e of (await getCollection('features')).sort((a, b) => a.data.order - b.data.order)) add(brand(e.data.h1), pathOf('features', e.id), e.data.updated, `${brand(e.data.summary)}\n\n${e.body ?? ''}`);
  for (const e of (await getCollection('useCases')).sort((a, b) => a.data.order - b.data.order)) add(brand(e.data.h1), pathOf('useCases', e.id), e.data.updated, `${brand(e.data.summary)}\n\n${e.body ?? ''}`);
  for (const e of await getCollection('guides')) add(brand(e.data.title), pathOf('guides', e.id), e.data.updated, `${brand(e.data.summary)}\n\n${e.body ?? ''}`);
  for (const e of await getCollection('compare')) add(brand(e.data.h1), pathOf('compare', e.id), e.data.updated, `${brand(e.data.summary)}\n\n${e.body ?? ''}`);
  const terms = (await getCollection('glossary')).sort((a, b) => a.data.term.localeCompare(b.data.term));
  out.push({
    title: 'Glossary',
    url: abs('/glossary'),
    updated: out[0]?.updated ?? isoDay(new Date()),
    body: terms.map((t) => `- **${t.data.term}**${t.data.alt ? ` (${t.data.alt})` : ''}: ${t.data.definition}`).join('\n'),
  });
  return out;
}
