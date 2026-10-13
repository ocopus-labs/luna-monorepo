import { COMPANY_NAME, PRODUCT_NAME } from '../../../lib/branding/brand';
import { welcomeEmailTemplate } from './auth.template';
import { baseTemplate } from './base.template';

describe('baseTemplate branding', () => {
  it('signs platform mail "Luna by Ocopus Labs" with the © line', () => {
    const html = baseTemplate('<p>Hi</p>');
    expect(PRODUCT_NAME).toBe('Luna');
    expect(COMPANY_NAME).toBe('Ocopus Labs');
    expect(html).toContain('Luna by Ocopus Labs');
    expect(html).toContain(`© ${new Date().getFullYear()} Ocopus Labs`);
    expect(html).not.toMatch(/RestaurantPro|POS Platform|restaurantpro/i);
  });

  it('shows the hosted mark beside the name when given one', () => {
    const html = baseTemplate(
      '<p>Hi</p>',
      {},
      {
        markUrl: 'https://app.example.in/brand/email-mark.png',
      },
    );
    expect(html).toContain('src="https://app.example.in/brand/email-mark.png"');
    expect(html).toContain(
      '<span class="wordmark" style="vertical-align:middle;">Luna</span>',
    );
  });

  it("keeps a business's own logo instead of the mark", () => {
    const html = baseTemplate(
      '<p>Hi</p>',
      {},
      {
        appName: 'Masala Junction',
        logoUrl: 'https://cdn.example.in/logo.png',
        markUrl: 'https://app.example.in/brand/email-mark.png',
      },
    );
    expect(html).toContain('src="https://cdn.example.in/logo.png"');
    expect(html).not.toContain('email-mark.png');
  });

  it('ignores unset config values instead of blanking the defaults', () => {
    const html = baseTemplate(
      '<p>Hi</p>',
      {},
      { appName: undefined, supportEmail: '' },
    );
    expect(html).toContain('<title>Luna</title>');
    expect(html).toMatch(/mailto:support@example\.in|mailto:[^"]+@/);
  });

  it('welcomes to Luna, not a placeholder name', () => {
    const t = welcomeEmailTemplate({
      userName: 'Asha',
      email: 'asha@example.in',
      dashboardUrl: 'https://app.example.in/dashboard',
    });
    expect(t.subject).toBe('Welcome to Luna, Asha!');
    expect(t.text).toContain('running your business with Luna');
  });
});
