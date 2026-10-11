import { describe, expect, it } from 'vitest';
import {
  articleLd,
  breadcrumbLd,
  definedTermSetLd,
  faqLd,
  howToLd,
  organizationLd,
  productLd,
  softwareApplicationLd,
  websiteLd,
  type Ld,
} from '../src/lib/ld';

/** Each JSON-LD type with the properties schema.org / Google require for it. */

const ORG = { name: 'Product name', siteUrl: 'https://example.in', supportEmail: 'support@example.in' };
const PLANS = [
  { name: 'Free', priceMonthly: '0.00', currency: 'INR', contactSales: false },
  { name: 'Starter', priceMonthly: '299.00', currency: 'INR', contactSales: false },
  { name: 'Enterprise', priceMonthly: '0.00', currency: 'INR', contactSales: true },
];
const ctx = (ld: Ld | null, type: string) => {
  expect(ld).not.toBeNull();
  expect(ld!['@context']).toBe('https://schema.org');
  expect(ld!['@type']).toBe(type);
  // Round-trips as JSON (what the page emits).
  expect(JSON.parse(JSON.stringify(ld))).toEqual(ld);
};
const isUrl = (v: unknown) => typeof v === 'string' && /^https:\/\/example\.in\//.test(v);

describe('JSON-LD', () => {
  it('Organization and WebSite (no SearchAction)', () => {
    const o = organizationLd(ORG);
    ctx(o, 'Organization');
    expect(o.name).toBe('Product name');
    expect(isUrl(o.logo)).toBe(true);
    const w = websiteLd(ORG);
    ctx(w, 'WebSite');
    expect(w.potentialAction).toBeUndefined();
    expect(w.inLanguage).toBe('en-IN');
  });

  it('BreadcrumbList positions from 1 with absolute items', () => {
    const b = breadcrumbLd([{ name: 'Home', path: '/' }, { name: 'Guides', path: '/guides' }], ORG.siteUrl);
    ctx(b, 'BreadcrumbList');
    const items = b.itemListElement as Ld[];
    expect(items.map((i) => i.position)).toEqual([1, 2]);
    expect(items.every((i) => i['@type'] === 'ListItem' && isUrl(i.item))).toBe(true);
  });

  it('FAQPage: Question with acceptedAnswer; none when there are no questions', () => {
    const f = faqLd([{ q: 'Does it do GST?', a: 'Yes.' }]);
    ctx(f, 'FAQPage');
    const q = (f!.mainEntity as Ld[])[0]!;
    expect(q['@type']).toBe('Question');
    expect((q.acceptedAnswer as Ld)['@type']).toBe('Answer');
    expect(faqLd([])).toBeNull();
  });

  it('Article / TechArticle carry headline, author, dates and citations', () => {
    const a = articleLd(
      {
        kind: 'TechArticle',
        title: 'GST on restaurant bills',
        description: 'd',
        path: '/guides/gst',
        published: new Date('2026-10-11'),
        updated: new Date('2026-10-12'),
        author: 'The Product name team',
        reviewer: 'Checked',
        image: '/og/x.png',
        sources: [{ title: 'CBIC', url: 'https://cbic-gst.gov.in/' }],
      },
      ORG,
    );
    ctx(a, 'TechArticle');
    expect(a.headline).toBe('GST on restaurant bills');
    expect(a.dateModified).toBe('2026-10-12');
    expect(a.datePublished).toBe('2026-10-11');
    expect((a.author as Ld).name).toBe('The Product name team');
    expect(isUrl(a.image)).toBe(true);
    expect((a.citation as Ld[]).length).toBe(1);
  });

  it('HowTo only with two or more ordered steps', () => {
    const h = howToLd('Switch', 'd', [{ name: 'a', text: 'first step' }, { name: 'b', text: 'second step' }], '/guides/s', ORG.siteUrl);
    ctx(h, 'HowTo');
    expect((h!.step as Ld[]).map((s) => s.position)).toEqual([1, 2]);
    expect(howToLd('x', 'd', [{ name: 'a', text: 'only one' }], '/g', ORG.siteUrl)).toBeNull();
  });

  it('DefinedTermSet with anchored DefinedTerms', () => {
    const d = definedTermSetLd([{ id: 'kot', term: 'KOT', definition: 'A KOT is a ticket.' }], '/glossary', ORG.siteUrl, 'Glossary');
    ctx(d, 'DefinedTermSet');
    const t = (d.hasDefinedTerm as Ld[])[0]!;
    expect(t['@type']).toBe('DefinedTerm');
    expect(t.url).toBe('https://example.in/glossary#kot');
    expect(t.inDefinedTermSet).toBe('https://example.in/glossary');
  });

  it('SoftwareApplication: offers only with prices, never a "Contact us" plan', () => {
    const withPrices = softwareApplicationLd(ORG, PLANS, true, 'd');
    ctx(withPrices, 'SoftwareApplication');
    const offers = withPrices.offers as Ld[];
    expect(offers.map((o) => o.name)).toEqual(['Free', 'Starter']);
    expect((offers[1]!.priceSpecification as Ld).valueAddedTaxIncluded).toBe(false);
    expect(softwareApplicationLd(ORG, null, true, 'd').offers).toBeUndefined();
  });

  it('Product on pricing with per-plan Offers', () => {
    const p = productLd(ORG, PLANS, true);
    ctx(p, 'Product');
    expect((p!.offers as Ld[]).every((o) => o['@type'] === 'Offer' && o.priceCurrency === 'INR')).toBe(true);
    expect(productLd(ORG, [PLANS[2]!], true)).toBeNull();
  });
});
