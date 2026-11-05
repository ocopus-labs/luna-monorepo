import { describe, expect, it } from 'vitest';
import {
  BUSINESS_TYPE_CONFIGS,
  ESTIMATE_OPEN_STATUSES,
  GUEST_RESERVED_SEGMENTS,
  UI_CAPABILITIES,
  WAREHOUSE_FEATURES,
  addDaysToDate,
  can,
  canConvertEstimate,
  canDeleteEstimate,
  canEditEstimate,
  canMoveEstimate,
  compactInvoicePrefix,
  daysUntilExpiry,
  defaultValidUntil,
  effectiveEstimateStatus,
  estimateNumber,
  estimatePrefixClashes,
  estimateShareText,
  getFeatureBySlug,
  invoiceNumberFor,
  isValidEstimatePrefix,
  priceChange,
  priceOrder,
  resolvePromotions,
  toPricingLines,
  type CapabilityContext,
} from '../src/index';

describe('RX-70 estimate numbers', () => {
  it('prints EST2627/000001: its own series, never an invoice number', () => {
    expect(estimateNumber('EST', '2026-27', 1)).toBe('EST2627/000001');
    expect(estimateNumber('qt', '2026', 42)).toBe('QT2026/000042');
    expect(estimateNumber(null, '2026-27', 7)).toBe('EST2627/000007');
    // An invalid stored prefix falls back to EST.
    expect(estimateNumber('0BAD!', '2026-27', 7)).toBe('EST2627/000007');
    expect(() => estimateNumber('EST', '2026-27', 0)).toThrow(RangeError);
    const invoice = invoiceNumberFor({
      prefix: 'INV',
      financialYear: '2026-27',
      financialYearStart: 4,
      sequence: 1,
    }).number;
    expect(estimateNumber('EST', '2026-27', 1)).not.toBe(invoice);
  });

  it('a prefix is 1-4 letters or digits and never the invoice prefix', () => {
    expect(isValidEstimatePrefix('EST')).toBe(true);
    expect(isValidEstimatePrefix('QUOTE')).toBe(false);
    expect(isValidEstimatePrefix('0E')).toBe(false);
    expect(estimatePrefixClashes('inv', compactInvoicePrefix('INV'))).toBe(
      true,
    );
    expect(estimatePrefixClashes('EST', compactInvoicePrefix('INV'))).toBe(
      false,
    );
  });
});

describe('RX-70 estimate lifecycle', () => {
  it('draft -> sent -> accepted | declined; converted only by converting', () => {
    expect(canMoveEstimate('draft', 'sent')).toBe(true);
    expect(canMoveEstimate('draft', 'accepted')).toBe(false);
    expect(canMoveEstimate('sent', 'accepted')).toBe(true);
    expect(canMoveEstimate('sent', 'declined')).toBe(true);
    expect(canMoveEstimate('declined', 'sent')).toBe(true);
    expect(canMoveEstimate('sent', 'converted')).toBe(false);
    expect(canMoveEstimate('converted', 'sent')).toBe(false);
  });

  it('expired is worked out from the validity date, through the last day', () => {
    expect(effectiveEstimateStatus('sent', '2026-11-05', '2026-11-05')).toBe(
      'sent',
    );
    expect(effectiveEstimateStatus('sent', '2026-11-04', '2026-11-05')).toBe(
      'expired',
    );
    expect(
      effectiveEstimateStatus('accepted', '2026-11-01', '2026-11-05'),
    ).toBe('expired');
    expect(
      effectiveEstimateStatus('declined', '2026-11-01', '2026-11-05'),
    ).toBe('declined');
    expect(
      effectiveEstimateStatus('converted', '2026-11-01', '2026-11-05'),
    ).toBe('converted');
    expect(ESTIMATE_OPEN_STATUSES).toEqual(['draft', 'sent', 'accepted']);
  });

  it('edit, convert and delete by status', () => {
    expect(canEditEstimate('draft')).toBe(true);
    expect(canEditEstimate('accepted')).toBe(false);
    expect(canEditEstimate('accepted', true)).toBe(true);
    expect(canEditEstimate('declined', true)).toBe(false);
    expect(canConvertEstimate('accepted')).toBe(true);
    expect(canConvertEstimate('draft')).toBe(true);
    expect(canConvertEstimate('declined')).toBe(false);
    expect(canConvertEstimate('converted')).toBe(false);
    expect(canDeleteEstimate('declined')).toBe(true);
    expect(canDeleteEstimate('converted')).toBe(false);
  });

  it('validity dates on the business calendar', () => {
    expect(defaultValidUntil('2026-11-05')).toBe('2026-11-20');
    expect(defaultValidUntil('2026-12-25', 10)).toBe('2027-01-04');
    expect(defaultValidUntil('2026-11-05', 9999)).toBe(
      addDaysToDate('2026-11-05', 365),
    );
    expect(daysUntilExpiry('2026-11-08', '2026-11-05')).toBe(3);
    expect(daysUntilExpiry('2026-11-01', '2026-11-05')).toBe(-4);
  });

  it('price changes to the paisa; the share text has no contact details', () => {
    expect(priceChange('100.00', 100)).toBe('same');
    expect(priceChange('100.00', '100.01')).toBe('up');
    expect(priceChange(100, 99.99)).toBe('down');
    expect(
      estimateShareText({
        businessName: 'Shop',
        number: 'EST2627/000001',
        total: 'INR 1,200.00',
        validUntil: '20 Nov 2026',
        url: 'https://g.example.in/e/x',
      }),
    ).toBe(
      'Shop: estimate EST2627/000001 for INR 1,200.00, valid until 20 Nov 2026. https://g.example.in/e/x',
    );
  });

  it('`/e/` and `/estimate` are guest-host words, never a business slug', () => {
    expect(GUEST_RESERVED_SEGMENTS).toContain('e');
    expect(GUEST_RESERVED_SEGMENTS).toContain('estimate');
  });
});

describe('RX-70 estimates feature and routes', () => {
  it('is backed at Starter, offered to retail, the services verticals and (catering quotes) the food types', () => {
    expect(getFeatureBySlug('estimates')).toMatchObject({
      minimumTier: 'STARTER',
      backed: true,
    });
    for (const t of [
      'retail',
      'salon',
      'spa',
      'clinic',
      'other',
      'restaurant',
      'cafe',
      'bar',
      'food_truck',
    ]) {
      expect(BUSINESS_TYPE_CONFIGS[t]!.availableFeatures, t).toContain(
        'estimates',
      );
      expect(BUSINESS_TYPE_CONFIGS[t]!.defaultExtras, t).not.toContain(
        'estimates',
      );
    }
    expect(BUSINESS_TYPE_CONFIGS.gym!.availableFeatures).not.toContain(
      'estimates',
    );
    expect(WAREHOUSE_FEATURES).not.toContain('estimates');
  });

  const ctx = (
    role: string,
    over: Partial<CapabilityContext> = {},
  ): CapabilityContext => ({
    role,
    businessType: 'retail',
    businessStatus: 'active',
    enabledFeatures: ['pos', 'orders', 'customers', 'analytics', 'estimates'],
    planFeatures: { estimates: true, pos: true, orders: true },
    ...over,
  });
  const allowed = (c: CapabilityContext, id: keyof typeof UI_CAPABILITIES) =>
    can(c, UI_CAPABILITIES[id]).allowed;

  it('STAFF read and write at the route (the service checks the setting); MANAGER+ convert and delete', () => {
    const counter = [
      'estimates.read',
      'estimates.create',
      'estimates.update',
      'estimates.status',
      'estimates.share',
      'estimates.pdf',
    ] as const;
    for (const id of counter) expect(allowed(ctx('staff'), id), id).toBe(true);
    for (const id of [
      'estimates.convert',
      'estimates.delete',
      'estimates.settings',
    ] as const) {
      expect(allowed(ctx('staff'), id), id).toBe(false);
      expect(allowed(ctx('manager'), id), id).toBe(true);
    }
    expect(allowed(ctx('accountant'), 'estimates.read')).toBe(true);
    expect(allowed(ctx('accountant'), 'estimates.create')).toBe(false);
  });

  it('the feature gates every route', () => {
    const off = ctx('manager', { enabledFeatures: ['pos', 'orders'] });
    expect(can(off, UI_CAPABILITIES['estimates.read'])).toMatchObject({
      allowed: false,
      reason: 'feature_disabled',
    });
    expect(
      allowed(ctx('manager', { businessType: 'gym' }), 'estimates.read'),
    ).toBe(false);
    expect(
      allowed(ctx('manager', { businessType: 'restaurant' }), 'estimates.read'),
    ).toBe(true);
  });
});

describe('RX-70 typed lines are never matched by a scheme (noSchemes)', () => {
  const cat = { id: 'a', amount: 1000, quantity: 2, menuItemId: 'm-a' };
  const typed = { id: 'manual-1', amount: 2500, quantity: 1, noSchemes: true };
  it('an untargeted percent off takes nothing off a typed line', () => {
    const r = resolvePromotions([cat, typed], [{ id: 'all', name: '10% off', kind: 'percent_off', value: 10 }]);
    expect(r.lines[0]?.amount).toBe(100);
    expect(r.lines[1]).toBeUndefined();
  });
  it('a typed line never counts toward a bill tier', () => {
    const tier = {
      id: 't',
      name: '3000+',
      kind: 'bill_tier' as const,
      tiers: [{ minSubtotal: 3000, type: 'fixed' as const, value: 500 }],
    };
    expect(resolvePromotions([cat, typed], [tier]).total).toBe(0);
  });
  it('a typed line is never in a buy-x-get-y set', () => {
    const r = resolvePromotions(
      [{ ...cat, quantity: 2 }, { ...typed, quantity: 5 }],
      [{ id: 'bx', name: 'Buy 2 get 1', kind: 'buy_x_get_y', buyQty: 2, getQty: 1 }],
    );
    expect(r.total).toBe(0);
  });
  it('priceOrder carries the flag from the pricing lines', () => {
    const lines = toPricingLines([
      { id: 'a', name: 'Kettle', totalPrice: 1000, taxRate: 0, menuItemId: 'm-a' },
      { id: 'manual-1', name: 'Fitting', totalPrice: 500, taxRate: 0, noSchemes: true },
    ]);
    expect(lines[1]).toMatchObject({ noSchemes: true });
    const p = priceOrder({
      lines,
      tax: { mode: 'flat' },
      promotions: [{ id: 'all', name: '10% off', kind: 'percent_off', value: 10 }],
    } as never);
    expect(p.total).toBe(1400);
  });
});
