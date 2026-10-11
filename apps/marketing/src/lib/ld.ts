/**
 * schema.org JSON-LD builders (marketing-brief §3.1, §5). Pure functions over
 * plain data so test/ld.test.ts can check each type's required properties.
 * Rules: only state what the page shows; no ratings or reviews (we have
 * none); prices only when the build fetched them.
 */

export type Ld = Record<string, unknown>;

const CTX = 'https://schema.org';
const abs = (path: string, site: string) => new URL(path, site).toString();
const isoDate = (d: Date) => d.toISOString().slice(0, 10);

export interface Org {
  name: string;
  siteUrl: string;
  supportEmail: string;
}

export function organizationLd(o: Org): Ld {
  return {
    '@context': CTX,
    '@type': 'Organization',
    '@id': abs('/#organization', o.siteUrl),
    name: o.name,
    url: o.siteUrl,
    logo: abs('/favicon.svg', o.siteUrl),
    contactPoint: [
      { '@type': 'ContactPoint', contactType: 'customer support', email: o.supportEmail, areaServed: 'IN', availableLanguage: ['en-IN'] },
    ],
  };
}

/** No SearchAction: the site has no search. */
export function websiteLd(o: Org): Ld {
  return {
    '@context': CTX,
    '@type': 'WebSite',
    '@id': abs('/#website', o.siteUrl),
    name: o.name,
    url: o.siteUrl,
    inLanguage: 'en-IN',
    publisher: { '@id': abs('/#organization', o.siteUrl) },
  };
}

export interface Crumb {
  name: string;
  path: string;
}

export function breadcrumbLd(crumbs: readonly Crumb[], site: string): Ld {
  return {
    '@context': CTX,
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: abs(c.path, site) })),
  };
}

export interface QA {
  q: string;
  a: string;
}

/** Only for Q&A that is visible on the page. */
export function faqLd(items: readonly QA[]): Ld | null {
  if (items.length === 0) return null;
  return {
    '@context': CTX,
    '@type': 'FAQPage',
    mainEntity: items.map((i) => ({ '@type': 'Question', name: i.q, acceptedAnswer: { '@type': 'Answer', text: i.a } })),
  };
}

export interface ArticleInput {
  kind: 'Article' | 'TechArticle';
  title: string;
  description: string;
  path: string;
  published: Date;
  updated: Date;
  author: string;
  reviewer: string;
  image: string;
  sources: readonly { url: string; title: string }[];
}

export function articleLd(a: ArticleInput, o: Org): Ld {
  return {
    '@context': CTX,
    '@type': a.kind,
    headline: a.title,
    description: a.description,
    url: abs(a.path, o.siteUrl),
    mainEntityOfPage: abs(a.path, o.siteUrl),
    inLanguage: 'en-IN',
    datePublished: isoDate(a.published),
    dateModified: isoDate(a.updated),
    image: abs(a.image, o.siteUrl),
    author: { '@type': 'Organization', name: a.author, url: o.siteUrl },
    // "Reviewed by" is a process line until a named reviewer signs off.
    editor: a.reviewer,
    publisher: { '@id': abs('/#organization', o.siteUrl) },
    citation: a.sources.map((s) => ({ '@type': 'CreativeWork', name: s.title, url: s.url })),
  };
}

export interface Step {
  name: string;
  text: string;
}

/** Only where the steps are real and in order. */
export function howToLd(name: string, description: string, steps: readonly Step[], path: string, site: string): Ld | null {
  if (steps.length < 2) return null;
  return {
    '@context': CTX,
    '@type': 'HowTo',
    name,
    description,
    url: abs(path, site),
    step: steps.map((s, i) => ({ '@type': 'HowToStep', position: i + 1, name: s.name, text: s.text })),
  };
}

export interface Term {
  id: string;
  term: string;
  definition: string;
}

export function definedTermSetLd(terms: readonly Term[], path: string, site: string, name: string): Ld {
  const setUrl = abs(path, site);
  return {
    '@context': CTX,
    '@type': 'DefinedTermSet',
    '@id': setUrl,
    name,
    url: setUrl,
    inLanguage: 'en-IN',
    hasDefinedTerm: terms.map((t) => ({
      '@type': 'DefinedTerm',
      '@id': `${setUrl}#${t.id}`,
      name: t.term,
      description: t.definition,
      url: `${setUrl}#${t.id}`,
      inDefinedTermSet: setUrl,
    })),
  };
}

export interface PricedPlan {
  name: string;
  priceMonthly: string;
  currency: string;
  contactSales: boolean;
}

function offers(plans: readonly PricedPlan[], taxExclusive: boolean, site: string): Ld[] {
  return plans
    .filter((p) => !p.contactSales)
    .map((p) => ({
      '@type': 'Offer',
      name: p.name,
      price: p.priceMonthly,
      priceCurrency: p.currency,
      url: abs('/pricing', site),
      priceSpecification: {
        '@type': 'UnitPriceSpecification',
        price: p.priceMonthly,
        priceCurrency: p.currency,
        unitText: 'outlet per month',
        billingDuration: 'P1M',
        valueAddedTaxIncluded: !taxExclusive,
      },
    }));
}

/** Only when the build fetched prices: never state a price the page doesn't. */
export function softwareApplicationLd(o: Org, plans: readonly PricedPlan[] | null, taxExclusive: boolean, description: string): Ld {
  const ld: Ld = {
    '@context': CTX,
    '@type': 'SoftwareApplication',
    name: o.name,
    url: o.siteUrl,
    description,
    applicationCategory: 'BusinessApplication',
    applicationSubCategory: 'Restaurant POS',
    operatingSystem: 'Web browser',
    inLanguage: 'en-IN',
    publisher: { '@id': abs('/#organization', o.siteUrl) },
  };
  if (plans && plans.length > 0) ld.offers = offers(plans, taxExclusive, o.siteUrl);
  return ld;
}

/** Pricing: the product with its per-plan offers. */
export function productLd(o: Org, plans: readonly PricedPlan[], taxExclusive: boolean): Ld | null {
  const list = offers(plans, taxExclusive, o.siteUrl);
  if (list.length === 0) return null;
  return {
    '@context': CTX,
    '@type': 'Product',
    name: o.name,
    description: 'Restaurant POS and billing software for India, priced per outlet.',
    brand: { '@type': 'Brand', name: o.name },
    url: abs('/pricing', o.siteUrl),
    offers: list,
  };
}
