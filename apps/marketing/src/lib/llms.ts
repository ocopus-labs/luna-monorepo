/**
 * `llms.txt` / `llms-full.txt` (llmstxt.org; marketing-brief §3.1). Built at
 * build time from the same content, claims and plans snapshot as the pages,
 * so it can't say more than the site does. Pure: test/llms.test.ts drives it
 * with plain data.
 */

export interface LlmsLink {
  title: string;
  url: string;
  note?: string;
}

export interface LlmsPlan {
  name: string;
  /** "₹299 a month per outlet, + 18% GST" / "Free" / "Contact us". */
  price: string;
  limits: string;
}

export interface LlmsInput {
  name: string;
  siteUrl: string;
  appUrl: string;
  supportEmail: string;
  summary: string;
  updated: string;
  facts: readonly string[];
  notBuilt: readonly string[];
  plans: readonly LlmsPlan[] | null;
  pricingNotes: readonly string[];
  sections: readonly { title: string; links: readonly LlmsLink[] }[];
}

const line = (l: LlmsLink) => `- [${l.title}](${l.url})${l.note ? `: ${l.note}` : ''}`;

export function llmsTxt(i: LlmsInput): string {
  const out: string[] = [];
  out.push(`# ${i.name}`, '', `> ${i.summary}`, '');
  out.push(
    `${i.name} is web-based restaurant POS and billing software for India, for restaurants, cafés, bars and food trucks. It runs in a browser on a phone, tablet or computer. Prices are in Indian rupees, per outlet. Facts on this page were generated from the site's content on ${i.updated}.`,
    '',
    `- Site: ${i.siteUrl}`,
    `- Sign up and sign in: ${i.appUrl}`,
    `- Contact: ${i.supportEmail}`,
    '',
    '## What it does',
    '',
    ...i.facts.map((f) => `- ${f}`),
    '',
    '## What it does not do yet',
    '',
    ...i.notBuilt.map((f) => `- ${f}`),
    '',
    '## Pricing',
    '',
  );
  if (i.plans && i.plans.length > 0) {
    out.push(...i.plans.map((p) => `- ${p.name}: ${p.price}. ${p.limits}`));
  } else {
    out.push('- Prices were unavailable when this file was built; see the pricing page.');
  }
  out.push(...i.pricingNotes.map((n) => `- ${n}`), '');
  for (const s of i.sections) {
    if (s.links.length === 0) continue;
    out.push(`## ${s.title}`, '', ...s.links.map(line), '');
  }
  return `${out.join('\n').trimEnd()}\n`;
}

export interface LlmsPage {
  title: string;
  url: string;
  updated: string;
  /** Markdown body (the page's own source text). */
  body: string;
}

/** llms.txt followed by the full text of every content page. */
export function llmsFullTxt(i: LlmsInput, pages: readonly LlmsPage[]): string {
  const parts = [llmsTxt(i).trimEnd(), ''];
  for (const p of pages) {
    parts.push('---', '', `# ${p.title}`, '', `Source: ${p.url} (updated ${p.updated})`, '', p.body.trim(), '');
  }
  return `${parts.join('\n').trimEnd()}\n`;
}
