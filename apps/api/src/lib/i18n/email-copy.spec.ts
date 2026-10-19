import { EMAIL_COPY } from './email-copy';
import {
  SERVER_LOCALES,
  guestLocale,
  staffLocale,
  toServerLocale,
} from './locale';
import { billingNoticeTemplate } from '../../modules/mail/templates/billing-notice.template';
import { dailySummaryEmailTemplate } from '../../modules/mail/templates/daily-summary.template';
import {
  buildDailySummary,
  type DailySummaryFigures,
} from '../../modules/daily-summary/daily-summary.builder';
import { loadAccountLocale, loadStaffLocales } from './recipients';

/**
 * Golden renders of every localized email in en, hi and mr (i18n PR 5):
 * subject, `<html lang>`, the words, and that names and links are escaped
 * and passed through untouched.
 */
const URL = 'https://app.example.in/x?token=abc';
// Pin the © year so the snapshot doesn't change on 1 January.
beforeAll(() => jest.useFakeTimers({ now: new Date('2026-10-19T09:00:00Z') }));
afterAll(() => jest.useRealTimers());

function notices(locale: (typeof SERVER_LOCALES)[number]) {
  const t = EMAIL_COPY[locale];
  return {
    otp_sign_in: t.otp('sign-in', '482913', 'Luna'),
    otp_verify: t.otp('email-verification', '482913', 'Luna'),
    otp_reset: t.otp('forget-password', '482913', 'Luna'),
    otp_change_email: t.otp('change-email', '482913', 'Luna'),
    welcome: t.welcome({ app: 'Luna', name: 'Asha', dashboardUrl: URL }),
    invite: t.invite({
      business: 'Apla Adda',
      inviter: 'Ravi',
      role: t.roles.manager,
      days: 7,
      note: 'See you Monday',
      url: URL,
    }),
    export_ready: t.exportReady({
      name: 'Asha',
      hours: 24,
      until: '20 Oct 2026, 09:00 UTC',
      url: URL,
    }),
  };
}

const figures: DailySummaryFigures = {
  businessName: 'Apla Adda',
  day: '2026-10-11',
  currency: 'INR',
  sections: ['sales', 'orders', 'top_items', 'payments', 'cash', 'low_stock'],
  closedDay: false,
  inventoryAvailable: true,
  sales: {
    netSales: 48250,
    bills: 132,
    refunds: 0,
    averageBill: 365.53,
    otherCurrencyRows: 0,
  },
  lastWeek: { netSales: 45000, bills: 120 },
  orders: { placed: 132, cancelled: 3 },
  apps: { netSales: 5200, bills: 9 },
  topItems: [{ name: 'Misal Pav', quantity: 41 }],
  payments: [
    { method: 'upi', net: 30250 },
    { method: 'cash', net: 18000 },
  ],
  cash: {
    closedSessions: 1,
    difference: -120,
    closedBy: 'Sunil Patil',
    closedAt: '23:10',
  },
  lowStock: { names: ['Pav', 'Milk', 'Onion'], total: 3 },
} as unknown as DailySummaryFigures;

describe('localized emails (en, hi, mr)', () => {
  it.each(SERVER_LOCALES)(
    '%s: notice emails render with the right lang and words',
    (locale) => {
      const out: Record<string, unknown> = {};
      for (const [name, copy] of Object.entries(notices(locale))) {
        const r = billingNoticeTemplate({ ...copy, lang: locale });
        expect(r.html).toContain(`<html lang="${locale}">`);
        expect(r.html).toContain(copy.heading.replace(/</g, '&lt;'));
        for (const a of copy.actions)
          expect(r.html).toContain(a.url.replace(/&/g, '&amp;'));
        out[name] = { subject: r.subject, text: r.text };
      }
      expect(out).toMatchSnapshot();
    },
  );

  it.each(SERVER_LOCALES)('%s: the daily summary email', (locale) => {
    const message = buildDailySummary(
      figures,
      'restaurant/apla-adda/dashboard',
      locale,
    );
    const r = dailySummaryEmailTemplate({
      lang: locale,
      businessName: 'Apla Adda',
      dayLabel: message.dayLabel,
      subject: message.subject,
      quiet: false,
      lines: message.lines,
      dashboardUrl: URL,
      stopUrl: 'https://app.example.in/dashboard/notifications',
    });
    expect(r.html).toContain(`<html lang="${locale}">`);
    // Money stays en-IN in every language.
    expect(r.text).toContain('₹48,250');
    expect(r.text).not.toMatch(/[०-९]/);
    expect({
      subject: r.subject,
      text: r.text,
      whatsapp: message.text,
    }).toMatchSnapshot();
  });

  it('escapes names in the HTML and keeps the subject plain', () => {
    const copy = EMAIL_COPY.hi.invite({
      business: 'Acme <Cafe>',
      inviter: 'R"avi',
      role: 'मैनेजर',
      days: 7,
      note: '<script>x</script>',
      url: URL,
    });
    const r = billingNoticeTemplate({ ...copy, lang: 'hi' });
    expect(r.html).not.toContain('<script>');
    expect(r.html).toContain('Acme &lt;Cafe&gt;');
    expect(r.subject).toBe('Acme <Cafe> से जुड़ें');
  });

  it('every locale has every role name the invitation uses', () => {
    for (const l of SERVER_LOCALES)
      expect(Object.keys(EMAIL_COPY[l].roles).sort()).toEqual([
        'accountant',
        'manager',
        'owner',
        'staff',
      ]);
  });
});

describe('recipient language chains', () => {
  it('toServerLocale reads BCP 47 tags leniently', () => {
    expect(toServerLocale('hi-IN')).toBe('hi');
    expect(toServerLocale('MR')).toBe('mr');
    expect(toServerLocale('en-IN')).toBe('en');
    expect(toServerLocale('de-DE')).toBeNull();
    expect(toServerLocale(null)).toBeNull();
  });

  it('staff: own choice → business default → English', () => {
    expect(staffLocale({ language: 'hi-IN' }, { language: 'mr' })).toBe('hi');
    expect(staffLocale({}, { language: 'mr' })).toBe('mr');
    expect(staffLocale({ language: null }, { language: 'mr' })).toBe('mr');
    expect(staffLocale(null, {})).toBe('en');
    // The pre-PR-5 stored default is not a choice; `en` is.
    expect(staffLocale({ language: 'en-IN' }, { language: 'mr' })).toBe('mr');
    expect(staffLocale({ language: 'en' }, { language: 'mr' })).toBe('en');
    expect(staffLocale({ language: 'xx' }, { language: 'bogus' })).toBe('en');
  });

  it('guests: the order language if still offered → the guest default → English', () => {
    const s = {
      storefront: { languages: { offered: ['en', 'hi'], default: 'hi' } },
    };
    expect(guestLocale('hi', s)).toBe('hi');
    expect(guestLocale('mr', s)).toBe('hi'); // not offered: the default
    expect(guestLocale(null, s)).toBe('hi');
    expect(guestLocale('mr', {})).toBe('en'); // English only by default
  });

  it('loadStaffLocales reads users and the business once', async () => {
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'a', preferences: { language: 'hi' } },
          { id: 'b', preferences: {} },
        ]),
      },
      restaurant: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ settings: { language: 'mr' } }),
      },
    };
    const m = await loadStaffLocales(prisma, ['a', 'b', 'a', 'gone'], 'biz-1');
    expect([...m.entries()]).toEqual([
      ['a', 'hi'],
      ['b', 'mr'],
      ['gone', 'mr'],
    ]);
    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.restaurant.findUnique).toHaveBeenCalledWith({
      where: { id: 'biz-1' },
      select: { settings: true },
    });
  });

  it('loadAccountLocale: own choice, else the default business, else English', async () => {
    const make = (prefs: unknown, settings: unknown) => ({
      user: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            prefs === undefined ? null : { id: 'u', preferences: prefs },
          ),
      },
      businessUser: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            settings === undefined ? null : { restaurant: { settings } },
          ),
      },
    });
    expect(
      await loadAccountLocale(
        make({ language: 'mr-IN' }, { language: 'hi' }) as never,
        { email: 'a@x' },
      ),
    ).toBe('mr');
    const p = make({ defaultBusinessId: 'biz-9' }, { language: 'hi' });
    expect(await loadAccountLocale(p as never, { id: 'u' })).toBe('hi');
    expect(p.businessUser.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u', status: 'active', restaurantId: 'biz-9' },
      }),
    );
    expect(
      await loadAccountLocale(make({}, undefined) as never, { id: 'u' }),
    ).toBe('en');
    expect(
      await loadAccountLocale(make(undefined, undefined) as never, {
        email: 'none@x',
      }),
    ).toBe('en');
  });
});
