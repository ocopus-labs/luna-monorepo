import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MARKETING_FAQ_IDS,
  MARKETING_PLACEMENTS,
  PRIVACY_NOTICE_DATE,
  RETENTION,
  RETENTION_POLICY,
  SUBPROCESSORS,
} from '@ocopus/domain';
import { objections, pricingFaq } from '../src/content/faq';
import { PLACEMENTS } from '../src/lib/cta';
import { LEGAL_STATUS, brandText, retentionTableHtml, subprocessorTableHtml } from '../src/lib/legal';

/**
 * The legal pages (compliance PR-5): every placeholder the markdown uses is
 * filled, the generated tables carry every row, the review marker is one
 * constant, and the notice keeps the parts DPDP Rule 3 asks for.
 */
const DIR = join(__dirname, '..', 'src', 'content', 'legal');
const doc = (name: string) => readFileSync(join(DIR, `${name}.md`), 'utf8');

describe('legal pages', () => {
  it('ship as drafts until legal sign-off (one constant flips them all)', () => {
    expect(['draft', 'final']).toContain(LEGAL_STATUS);
    for (const name of ['privacy', 'terms', 'dpa', 'security']) {
      expect(doc(name), name).not.toMatch(/^status:/m);
    }
  });

  it('fills every {placeholder} the markdown uses', () => {
    const html = brandText(
      ['privacy', 'terms', 'dpa', 'security']
        .map(doc)
        .join('\n')
        .replace(/\{retentionTable\}/g, '<p>{retentionTable}</p>')
        .replace(/\{subprocessorSummary\}/g, '<p>{subprocessorSummary}</p>'),
    );
    expect(html.match(/\{[a-zA-Z]+\}/g) ?? []).toEqual([]);
  });

  it('links the privacy request form in the web app (compliance PR-4)', () => {
    expect(brandText('<p>Use our {requestForm}.</p>')).toMatch(/<a href="https?:\/\/[^"]+\/privacy\/request">request form<\/a>/);
  });

  it('marks [bracketed] gaps so a draft shows what is still to fill', () => {
    expect(brandText('<p>[Grievance Officer name]</p>')).toContain('<span class="placeholder">[Grievance Officer name]</span>');
  });

  it('renders the sub-processor list in full', () => {
    const subs = subprocessorTableHtml();
    for (const s of SUBPROCESSORS) expect(subs).toContain(s.name.replace(/&/g, '&amp;'));
    expect(subs).toContain('Switched off');
  });

  it('generates the privacy retention table from RETENTION_POLICY, row for row (drift check)', () => {
    // The page's table is the policy the API's retention sweeps run on. A row
    // added, removed, reordered or reworded on either side fails here.
    const unesc = (v: string) =>
      v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    const body = (retentionTableHtml().split('<tbody>')[1] ?? '').split('</tbody>')[0] ?? '';
    const rows = [...body.matchAll(/<tr><td>(.*?)<\/td><td>(.*?)<\/td><\/tr>/g)].map((m) => [unesc(m[1] ?? ''), unesc(m[2] ?? '')]);
    expect(rows).toEqual(
      RETENTION_POLICY.map((r) => [r.data, `${r.rule}${r.pendingLegal ? ' (to be confirmed)' : ''}`]),
    );
    // The page only ever shows the generated table, never a hand-kept copy.
    const privacy = doc('privacy');
    expect(privacy.match(/\{retentionTable\}/g) ?? []).toHaveLength(1);
    expect(privacy).not.toMatch(/interim/i);
  });

  it('no longer says the automatic deletion is being built', () => {
    for (const name of ['privacy', 'dpa']) expect(doc(name), name).not.toMatch(/being built/i);
  });

  it('keeps the parts the notice needs (DPDP Rule 3) and both roles', () => {
    const privacy = doc('privacy');
    for (const part of [
      'Part A',
      'Part B',
      'Grievance Officer',
      'Data Protection Board of India',
      'Name someone',
      'Withdraw a consent',
      '{retentionTable}',
      '/subprocessors',
      'OpenRouter',
      'Children',
      'Version history',
      'Hindi',
    ]) {
      expect(privacy, part).toContain(part);
    }
  });

  it('describes PostHog analytics as of the notice date (PostHog plan PR 1)', () => {
    const privacy = doc('privacy');
    expect(privacy).toMatch(new RegExp(`^lastUpdated: ${PRIVACY_NOTICE_DATE}$`, 'm'));
    for (const part of ['PostHog', 'European Union', 'without cookies', 'Account › Privacy', 'usage statistics about a business']) {
      expect(privacy, part).toContain(part);
    }
    // Plausible stays only in the version history.
    expect(privacy.match(/Plausible/g) ?? []).toHaveLength(1);
    const html = brandText(privacy);
    expect(html).toContain(`kept for ${RETENTION.productAnalyticsEventDays} days and recordings for ${RETENTION.sessionRecordingDays} days`);
  });

  it('lists every CTA placement and FAQ id in the product-event catalog', () => {
    expect([...MARKETING_PLACEMENTS].sort()).toEqual([...PLACEMENTS].sort());
    const faqIds = new Set(
      [...objections({ trialDays: 14, trialPlan: 'pro' }), ...pricingFaq({ days: 14, plan: 'pro' })].map((f) => f.id),
    );
    expect([...faqIds].filter((id) => !(MARKETING_FAQ_IDS as readonly string[]).includes(id))).toEqual([]);
  });

  it('no longer says the app needs an internet connection to work, and links the DPA from the terms', () => {
    const terms = doc('terms');
    expect(terms).not.toMatch(/runs in a web browser and needs an internet connection\./);
    expect(terms).toContain('(/dpa)');
  });

  it('avoids the claims the dist check denies', () => {
    const all = ['privacy', 'terms', 'dpa', 'security'].map(doc).join('\n').toLowerCase();
    for (const phrase of ['iso 27001', 'soc 2', 'uptime', 'franchise', 'works offline', 'offline mode', 'bank-grade']) {
      expect(all, phrase).not.toContain(phrase);
    }
  });
});
