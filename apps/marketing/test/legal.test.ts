import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INTERIM_RETENTION, SUBPROCESSORS } from '@ocopus/domain';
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

  it('marks [bracketed] gaps so a draft shows what is still to fill', () => {
    expect(brandText('<p>[Grievance Officer name]</p>')).toContain('<span class="placeholder">[Grievance Officer name]</span>');
  });

  it('renders the interim retention table and the sub-processor list in full', () => {
    const retention = retentionTableHtml();
    for (const r of INTERIM_RETENTION) expect(retention).toContain(r.data.replace(/&/g, '&amp;'));
    const subs = subprocessorTableHtml();
    for (const s of SUBPROCESSORS) expect(subs).toContain(s.name.replace(/&/g, '&amp;'));
    expect(subs).toContain('Switched off');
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
