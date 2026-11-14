import { describe, expect, it } from 'vitest';
import {
  checkGatewayKey,
  countOpenDays,
  invoiceExample,
  invoiceNumberPreview,
  launchEssentials,
  offeredRegimes,
  parseFeaturesView,
  parseLoyaltyProgramme,
  parsePaymentsReadiness,
  parseQrOrderingSettings,
  parseSettingsBusiness,
  parseTaxSettingsView,
  rateInEffect,
  unknownRegime,
  webhookUrl,
} from '../src';

describe('rateInEffect (SET-FR-23)', () => {
  it('an enabled GST regime wins over the flat rate', () => {
    expect(rateInEffect({ enabled: true, regime: 'gst_india', defaultTaxRate: 5 }, '12')).toEqual({
      kind: 'regime',
      regime: 'gst_india',
      rate: 5,
      label: 'GST India: default 5% (items with their own rate keep it)',
    });
  });

  it('falls back to the flat rate when tax is off', () => {
    expect(
      rateInEffect({ enabled: false, regime: 'gst_india', defaultTaxRate: 5 }, '12.5'),
    ).toEqual({
      kind: 'flat',
      rate: 12.5,
      label: 'Flat rate 12.5%',
    });
  });

  it('says no tax when off and the flat rate is 0 or missing', () => {
    expect(rateInEffect(null, '0').kind).toBe('none');
    expect(rateInEffect(null, undefined).label).toBe('No tax charged');
  });

  it('the custom regime is not a regime in effect', () => {
    expect(rateInEffect({ enabled: true, regime: 'custom', defaultTaxRate: 9 }, '5').kind).toBe(
      'flat',
    );
  });
});

describe('regimes offered at launch', () => {
  it('only GST is offered, whatever the API lists', () => {
    expect(
      offeredRegimes([{ id: 'gst_india' }, { id: 'vat_eu' }, { id: 'sales_tax_us' }]).map(
        (r) => r.id,
      ),
    ).toEqual(['gst_india']);
  });

  it('a stored hidden regime is reported so Save can be blocked', () => {
    expect(unknownRegime({ enabled: true, regime: 'vat_eu' })).toBe('vat_eu');
    expect(unknownRegime({ enabled: true, regime: 'gst_india' })).toBeNull();
    expect(unknownRegime({ enabled: false, regime: 'vat_eu' })).toBeNull();
  });
});

describe('invoiceExample (SET-FR-26)', () => {
  it('April start gives the Indian FY label in the business zone', () => {
    expect(invoiceExample('INV', 4, 'Asia/Kolkata', new Date('2026-10-06T10:00:00Z'))).toBe(
      'INV2627/000001',
    );
  });

  it('before April the FY is the previous one', () => {
    expect(invoiceExample('INV', 4, 'Asia/Kolkata', new Date('2027-02-01T10:00:00Z'))).toBe(
      'INV2627/000001',
    );
  });

  it('the business zone decides the date, not the browser', () => {
    // 31 Mar 20:00 UTC is already 1 Apr in India.
    expect(invoiceExample('A', 4, 'Asia/Kolkata', new Date('2027-03-31T20:00:00Z'))).toBe(
      'A2728/000001',
    );
    expect(invoiceExample('A', 4, 'Asia/Kolkata', new Date('2027-03-31T18:00:00Z'))).toBe(
      'A2627/000001',
    );
  });

  it('a January start is a calendar-year label', () => {
    expect(invoiceExample('INV', 1, 'Asia/Kolkata', new Date('2026-10-06T10:00:00Z'))).toBe(
      'INV2026/000001',
    );
  });
});

describe('invoiceNumberPreview (OFF-00)', () => {
  const oct = new Date('2026-10-06T10:00:00Z');

  it('D9: compact from launch, so no change is announced for next year', () => {
    expect(invoiceNumberPreview('INV', 4, 'Asia/Kolkata', oct)).toEqual({
      financialYear: '2026-27',
      thisYear: 'INV2627/000001',
      format: 'compact',
      nextYear: null,
      nextFinancialYear: '2027-28',
      derivedPrefix: null,
    });
  });

  it('a stored long prefix is compact now, with the derived prefix shown', () => {
    expect(invoiceNumberPreview('RESTO-KOL', 4, 'Asia/Kolkata', oct)).toMatchObject({
      thisYear: 'REST2627/000001',
      format: 'compact',
      nextYear: null,
      derivedPrefix: 'REST',
    });
  });

  it('from FY 2027-28 there is no further change', () => {
    expect(
      invoiceNumberPreview('INV', 4, 'Asia/Kolkata', new Date('2027-06-01T10:00:00Z')),
    ).toMatchObject({ thisYear: 'INV2728/000001', format: 'compact', nextYear: null });
  });
});

describe('launchEssentials (SET-FR-67)', () => {
  const readiness = parsePaymentsReadiness({
    ready: false,
    status: 'webhook_secret_missing',
    gateways: [],
    upi: {},
  });

  it('counts only what it was given and derives every item from data', () => {
    const items = launchEssentials({
      readiness,
      tax: { enabled: true, regime: 'gst_india', defaultTaxRate: 5 },
      businessHours: null,
      serviceCharge: 0,
    });
    expect(items.map((i) => [i.id, i.ready])).toEqual([
      ['gateway', false],
      ['tax', true],
      ['hours', false],
      ['serviceCharge', true],
    ]);
    expect(items[0].detail).toBe("Webhook secret missing, so payments won't be confirmed");
    expect(items[3].detail).toBe('No service charge');
  });

  it('CQ-17b: only tax (and FSSAI for food) are essentials; the rest are choices', () => {
    const items = launchEssentials({
      readiness,
      tax: { enabled: true, regime: 'gst_india', defaultTaxRate: 5 },
      businessHours: null,
      serviceCharge: null,
      onlineStoreEnabled: false,
      fssaiNumber: '',
    });
    expect(items.filter((i) => !i.optional).map((i) => i.id)).toEqual(['tax', 'fssai']);
    expect(items.filter((i) => i.optional).map((i) => i.id)).toEqual([
      'gateway',
      'hours',
      'serviceCharge',
      'onlineStore',
    ]);
  });

  it('CQ-17b: a shop or a salon is never asked about a service charge', () => {
    for (const vertical of ['retail', 'services', 'default'] as const) {
      const items = launchEssentials({ serviceCharge: null, vertical });
      expect(
        items.some((i) => i.id === 'serviceCharge'),
        vertical,
      ).toBe(false);
    }
    expect(
      launchEssentials({ serviceCharge: null, vertical: 'restaurant' }).map((i) => i.id),
    ).toEqual(['serviceCharge']);
  });

  it('tax switched off counts as decided', () => {
    const [tax] = launchEssentials({
      tax: { enabled: false, regime: 'custom', defaultTaxRate: 0 },
    });
    expect(tax).toMatchObject({ ready: true, detail: 'Not collecting tax' });
  });

  it('a service charge never decided needs attention; a hidden one is left out', () => {
    expect(launchEssentials({ serviceCharge: null })[0].ready).toBe(false);
    expect(launchEssentials({})).toEqual([]);
  });

  it('hours need one real open day', () => {
    expect(
      countOpenDays({
        Monday: { open: '09:00', close: '09:00', isClosed: false },
        Tuesday: { open: '22:00', close: '02:00', isClosed: false },
        Wednesday: { open: '09:00', close: '17:00', isClosed: true },
      }),
    ).toBe(1);
  });
});

describe('checkGatewayKey (SET-FR-21)', () => {
  it('a key for another field or provider is an error', () => {
    expect(checkGatewayKey('stripe', 'secretKey', 'pk_test_1', 'test').kind).toBe('error');
    expect(checkGatewayKey('razorpay', 'keyId', 'pk_test_1', 'test').kind).toBe('error');
  });

  it('a key for the other mode says which mode it is', () => {
    expect(checkGatewayKey('stripe', 'publishableKey', 'pk_live_1', 'test')).toMatchObject({
      kind: 'mode',
      keyMode: 'live',
    });
  });

  it('accepts matching keys, restricted keys and blank', () => {
    expect(checkGatewayKey('stripe', 'secretKey', 'rk_live_1', 'live').kind).toBe('ok');
    expect(checkGatewayKey('razorpay', 'keyId', ' rzp_test_x ', 'test').kind).toBe('ok');
    expect(checkGatewayKey('stripe', 'webhookSecret', 'whsec_1', 'live').kind).toBe('ok');
    expect(checkGatewayKey('stripe', 'secretKey', '', 'live').kind).toBe('ok');
  });
});

describe('webhookUrl', () => {
  it('normalises a trailing slash on the origin', () => {
    expect(webhookUrl('https://api.example.com/', 'razorpay', 'b-1')).toBe(
      'https://api.example.com/webhook/razorpay/b-1',
    );
  });
});

describe('settings parsers', () => {
  it('read section versions and never return secrets', () => {
    const b = parseSettingsBusiness({
      business: {
        id: 'b-1',
        name: 'Acme',
        settings: { versions: { hours: 3 }, serviceCharge: 0, taxRate: 5 },
        contact: { website: 'https://acme.in' },
      },
    });
    expect(b.versions.hours).toBe(3);
    expect(b.versions.identity).toBe(0);
    expect(b.serviceCharge).toBe(0);
    expect(b.taxRate).toBe('5');
    expect(b.website).toBe('https://acme.in');
  });

  it('reads the pin and how it was set (MAP-3)', () => {
    const b = parseSettingsBusiness({
      business: {
        id: 'b-1',
        address: { city: 'Pune', coordinates: { lat: 18.55, lng: 73.78 } },
        locationSource: 'gps',
        locationAccuracyM: 18,
      },
    });
    expect(b.address).toMatchObject({ lat: 18.55, lng: 73.78, source: 'gps', accuracyM: 18 });
    const legacy = parseSettingsBusiness({ business: { id: 'b-1', address: {} } });
    expect(legacy.address).toMatchObject({ lat: null, source: null, accuracyM: null });
  });

  it('reads whether the UPI QR can be drawn and the invoice series (QA-F2 POS-5/7)', () => {
    const none = parseSettingsBusiness({ business: { id: 'b-1', settings: {} } });
    expect(none.upiQrReady).toBe(false);
    expect(none.invoiceSeries).toEqual({ prefix: null, financialYearStart: 4 });
    const off = parseSettingsBusiness({
      business: { id: 'b-1', settings: { upi: { enabled: false, vpa: 'shop@upi' } } },
    });
    expect(off.upiQrReady).toBe(false);
    const noVpa = parseSettingsBusiness({
      business: { id: 'b-1', settings: { upi: { enabled: true, vpa: ' ' } } },
    });
    expect(noVpa.upiQrReady).toBe(false);
    const ready = parseSettingsBusiness({
      business: {
        id: 'b-1',
        settings: {
          upi: { enabled: true, vpa: 'shop@upi' },
          tax: { invoicePrefix: 'ANDH', financialYearStart: 1 },
        },
      },
    });
    expect(ready.upiQrReady).toBe(true);
    expect(ready.invoiceSeries).toEqual({ prefix: 'ANDH', financialYearStart: 1 });
  });

  it('reads the order board settings with their defaults (BE-PUB-01)', () => {
    const off = parseSettingsBusiness({ business: { id: 'b-1', settings: {} } });
    expect(off.display).toEqual({ publicBoard: false, readyWindowMinutes: 5 });
    expect(off.versions.display).toBe(0);
    const on = parseSettingsBusiness({
      business: {
        id: 'b-1',
        settings: {
          display: { publicBoard: true, readyWindowMinutes: 10 },
          versions: { display: 2 },
        },
      },
    });
    expect(on.display).toEqual({ publicBoard: true, readyWindowMinutes: 10 });
    expect(on.versions.display).toBe(2);
  });

  it('QR ordering defaults: seated gate off, PIN off, calls on; no prepay keys (BE-QR-02)', () => {
    expect(parseQrOrderingSettings({ settings: {} })).toEqual({
      selfOrderEnabled: true,
      qrRequireSeated: false,
      qrTablePin: false,
      // QA P2-10: later rounds from an accepted table skip approval by default.
      qrSkipApprovalAfterAccept: true,
      serviceRequestsEnabled: true,
      version: 0,
    });
    expect(
      parseQrOrderingSettings({ settings: { qrSkipApprovalAfterAccept: false } })
        .qrSkipApprovalAfterAccept,
    ).toBe(false);
    expect(
      parseQrOrderingSettings({ settings: { serviceRequestsEnabled: false } })
        .serviceRequestsEnabled,
    ).toBe(false);
    // A stale server that still sends the removed keys: they're dropped.
    const legacy = parseQrOrderingSettings({
      settings: { qrPrepayAbove: 0, requirePrepayment: true, qrTablePin: true, version: 4 },
    });
    expect(legacy).toMatchObject({ qrTablePin: true, version: 4 });
    expect(legacy).not.toHaveProperty('qrPrepayAbove');
    expect(legacy).not.toHaveProperty('requirePrepayment');
  });

  it('tax view carries its version and the GST block', () => {
    const t = parseTaxSettingsView({
      settings: {
        enabled: true,
        regime: 'gst_india',
        version: 2,
        gstConfig: { placeOfSupply: '27' },
      },
    });
    expect(t.version).toBe(2);
    expect(t.gstConfig.placeOfSupply).toBe('27');
    expect(t.financialYearStart).toBe(4);
  });

  it('tax view keeps the FY month the API sent, January included', () => {
    expect(
      parseTaxSettingsView({ settings: { regime: 'gst_india', financialYearStart: 1 } })
        .financialYearStart,
    ).toBe(1);
    expect(
      parseTaxSettingsView({ settings: { regime: 'vat_uk', financialYearStart: 4 } })
        .financialYearStart,
    ).toBe(4);
    // No month and not GST: the calendar year, like the API elsewhere.
    expect(parseTaxSettingsView({ settings: { regime: 'vat_uk' } }).financialYearStart).toBe(1);
  });

  it('features view keeps the grace date', () => {
    expect(
      parseFeaturesView({ graceActive: true, graceExpiresAt: '2026-10-20T00:00:00.000Z' })
        .graceExpiresAt,
    ).toBe('2026-10-20T00:00:00.000Z');
  });
});

describe('parseLoyaltyProgramme (customers-brief §2.4)', () => {
  it('reads the redemption caps', () => {
    const p = parseLoyaltyProgramme({
      settings: {
        enabled: true,
        pointsPerUnit: 1,
        redemptionRate: 0.1,
        minimumRedemption: 100,
        pointsExpiryDays: 90,
        redemption: { enabled: false, maxPctOfBill: 30, oncePerDay: true },
        version: 3,
      },
    });
    expect(p.redemption).toEqual({ enabled: false, maxPctOfBill: 30, oncePerDay: true });
    expect(p.version).toBe(3);
  });

  it('"show points on guest pages" defaults on and reads an off (CX13)', () => {
    expect(parseLoyaltyProgramme({ settings: { enabled: true } }).showOnGuestPages).toBe(true);
    expect(
      parseLoyaltyProgramme({ settings: { enabled: true, showOnGuestPages: false } })
        .showOnGuestPages,
    ).toBe(false);
  });

  it('defaults the caps as the server does when they are missing', () => {
    expect(parseLoyaltyProgramme({ settings: { enabled: true } }).redemption).toEqual({
      enabled: true,
      maxPctOfBill: 50,
      oncePerDay: false,
    });
  });
});
