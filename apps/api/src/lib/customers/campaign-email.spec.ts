/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-explicit-any -- hand-built Prisma mocks are untyped */
import { listUnsubscribeHeaders, renderCampaignEmail } from './campaign-email';

/** The campaign email body and its fixed footer (customers-brief §5.7). */
const input = {
  subject: 'Diwali thali',
  body: 'Hello **friends**,\n\nOur thali is back. See the [menu](https://cafe.example/menu?a=1&b=2).\nSecond line.',
  businessName: 'Cafe Uno',
  postalAddress: '12 MG Road, Bengaluru 560038',
  accent: '#0f766e',
  unsubscribeUrl: 'https://app.example/unsubscribe/v1.abc.def',
};

describe('renderCampaignEmail', () => {
  it('always appends the footer: business, address, why, Unsubscribe', () => {
    const r = renderCampaignEmail(input);
    for (const out of [r.html, r.text]) {
      expect(out).toContain('Cafe Uno · 12 MG Road, Bengaluru 560038');
      expect(out).toContain('agreed to hear from Cafe Uno');
      expect(out).toContain('https://app.example/unsubscribe/v1.abc.def');
    }
    expect(r.html).toContain('>Unsubscribe</a>');
  });

  it('renders paragraphs, bold and http(s) links, and escapes everything else', () => {
    const r = renderCampaignEmail({
      ...input,
      body: '<script>x</script> **hi** [x](javascript:alert(1)) [ok](https://a.b/c)',
    });
    expect(r.html).not.toContain('<script>');
    expect(r.html).toContain('&lt;script&gt;');
    expect(r.html).toContain('<strong>hi</strong>');
    expect(r.html).not.toContain('href="javascript:');
    expect(r.html).toContain('href="https://a.b/c"');
  });

  it('the text part reads links as "label (url)" with no markdown', () => {
    const r = renderCampaignEmail(input);
    expect(r.text).toContain('Hello friends,');
    expect(r.text).toContain('menu (https://cafe.example/menu?a=1&b=2)');
    expect(r.text).not.toContain('**');
  });

  it('an unusable accent falls back to a neutral ink', () => {
    const r = renderCampaignEmail({
      ...input,
      accent: 'red;background:url(x)',
    });
    expect(r.html).not.toContain('url(x)');
  });
});

describe('List-Unsubscribe headers (RFC 2369 / 8058)', () => {
  it('names the one-click URL and the One-Click post body', () => {
    expect(listUnsubscribeHeaders('https://api.example/u/t')).toEqual({
      'List-Unsubscribe': '<https://api.example/u/t>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });
});
