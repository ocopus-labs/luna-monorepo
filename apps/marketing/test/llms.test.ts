import { describe, expect, it } from 'vitest';
import { llmsFullTxt, llmsTxt, type LlmsInput } from '../src/lib/llms';
import { robotsTxt, AI_AGENTS } from '../src/pages/robots.txt';

const INPUT: LlmsInput = {
  name: 'Product name',
  siteUrl: 'https://example.in',
  appUrl: 'https://app.example.in',
  supportEmail: 'support@example.in',
  summary: 'Billing, kitchen and tables for restaurants in India.',
  updated: '2026-10-11',
  facts: ['GST on each line.'],
  notBuilt: ['Offline billing.'],
  plans: [
    { name: 'Free', price: 'Free', limits: 'Orders a month: 300.' },
    { name: 'Enterprise', price: 'Contact us', limits: 'Priced with you.' },
  ],
  pricingNotes: ['Plans are billed monthly for now.'],
  sections: [
    { title: 'Features', links: [{ title: 'POS and billing', url: 'https://example.in/features/pos-billing', note: 'GST, UPI' }] },
    { title: 'Empty', links: [] },
  ],
};

describe('llms.txt (llmstxt.org format)', () => {
  const txt = llmsTxt(INPUT);

  it('starts with an H1 name and a blockquote summary', () => {
    const lines = txt.split('\n');
    expect(lines[0]).toBe('# Product name');
    expect(lines[2]).toBe('> Billing, kitchen and tables for restaurants in India.');
  });

  it('lists sections as H2 with markdown links, absolute URLs, and skips empty ones', () => {
    expect(txt).toContain('## Features\n\n- [POS and billing](https://example.in/features/pos-billing): GST, UPI');
    expect(txt).not.toContain('## Empty');
    for (const m of txt.matchAll(/\]\(([^)]+)\)/g)) expect(m[1]).toMatch(/^https:\/\//);
  });

  it('states prices only from the snapshot, and says what is not built', () => {
    expect(txt).toContain('- Enterprise: Contact us.');
    expect(txt).toContain('## What it does not do yet\n\n- Offline billing.');
    expect(llmsTxt({ ...INPUT, plans: null })).toContain('Prices were unavailable when this file was built');
  });

  it('llms-full.txt appends each page with its source URL and date', () => {
    const full = llmsFullTxt(INPUT, [{ title: 'What is a KOT', url: 'https://example.in/guides/what-is-a-kot', updated: '2026-10-11', body: 'A KOT is a ticket.' }]);
    expect(full.startsWith(txt.trimEnd())).toBe(true);
    expect(full).toContain('# What is a KOT\n\nSource: https://example.in/guides/what-is-a-kot (updated 2026-10-11)\n\nA KOT is a ticket.');
  });
});

describe('robots.txt', () => {
  it('names the AI crawlers, allows all and points at the sitemap', () => {
    const r = robotsTxt(false, 'https://example.in');
    for (const a of ['OAI-SearchBot', 'ChatGPT-User', 'GPTBot', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended']) {
      expect(AI_AGENTS as readonly string[]).toContain(a);
      expect(r).toContain(`User-agent: ${a}`);
    }
    expect(r).toContain('Allow: /');
    expect(r).not.toContain('Disallow');
    expect(r).toContain('Sitemap: https://example.in/sitemap-index.xml');
  });

  it('disallows everything on a noindex (staging) build', () => {
    expect(robotsTxt(true, 'https://example.in')).toBe('User-agent: *\nDisallow: /\n');
  });
});
