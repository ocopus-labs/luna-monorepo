import { describe, expect, it } from 'vitest';
import {
  ALTERATION_BOARD_COLUMNS,
  ALTERATION_SERVICE_TAX,
  ALTERATION_STATUSES,
  OFFLINE_REFUSED_COMMAND_KINDS,
  UI_CAPABILITIES,
  can,
  type CapabilityContext,
  alterationDueBucket,
  canMoveAlteration,
  formatAlterationNumber,
  getFeatureBySlug,
  isAlterationServiceCode,
  isOpenAlteration,
  offlineRefusalCode,
} from '../src';

describe('RX-49 alteration tickets', () => {
  it('the board is every status but cancelled, in order', () => {
    expect(ALTERATION_BOARD_COLUMNS).toEqual(['received', 'in_progress', 'ready', 'collected']);
    expect(ALTERATION_STATUSES).toContain('cancelled');
  });

  it('moves forward and one step back; collected and cancelled are final; collect is not a move', () => {
    expect(canMoveAlteration('received', 'in_progress')).toBe(true);
    expect(canMoveAlteration('received', 'ready')).toBe(true);
    expect(canMoveAlteration('in_progress', 'received')).toBe(true);
    expect(canMoveAlteration('ready', 'in_progress')).toBe(true);
    expect(canMoveAlteration('ready', 'collected')).toBe(false);
    expect(canMoveAlteration('received', 'cancelled')).toBe(false);
    for (const to of ALTERATION_STATUSES) {
      expect(canMoveAlteration('collected', to)).toBe(false);
      expect(canMoveAlteration('cancelled', to)).toBe(false);
    }
    expect(canMoveAlteration('nonsense', 'ready')).toBe(false);
    expect(isOpenAlteration('ready')).toBe(true);
    expect(isOpenAlteration('collected')).toBe(false);
  });

  it('numbers print as ALT-0042', () => {
    expect(formatAlterationNumber(42)).toBe('ALT-0042');
    expect(formatAlterationNumber(12345)).toBe('ALT-12345');
  });

  it('a tailoring/repair SAC is a service code; goods HSN never', () => {
    expect(isAlterationServiceCode('998822')).toBe(true);
    expect(isAlterationServiceCode('9988')).toBe(true);
    expect(isAlterationServiceCode(' 998729 ')).toBe(true);
    expect(isAlterationServiceCode('6201')).toBe(false);
    expect(isAlterationServiceCode('620333')).toBe(false);
    expect(isAlterationServiceCode('9963')).toBe(false);
    expect(isAlterationServiceCode(null)).toBe(false);
    expect(isAlterationServiceCode(ALTERATION_SERVICE_TAX.sac)).toBe(true);
    // Tailoring services, Heading 9988: 5 % GST, quoted before tax.
    expect(ALTERATION_SERVICE_TAX).toEqual({ sac: '998822', rate: 5, taxInclusive: false });
  });

  it('due buckets on the business date', () => {
    expect(alterationDueBucket('2026-10-26', '2026-10-27')).toBe('overdue');
    expect(alterationDueBucket('2026-10-27', '2026-10-27')).toBe('today');
    expect(alterationDueBucket('2026-11-02', '2026-10-27')).toBe('later');
  });

  it('is online only and backed at Growth', () => {
    expect(OFFLINE_REFUSED_COMMAND_KINDS).toContain('alteration.create');
    expect(offlineRefusalCode('alteration.create')).toBe('ALTERATION_OFFLINE_NOT_ALLOWED');
    expect(getFeatureBySlug('alterations')).toMatchObject({
      backed: true,
      minimumTier: 'GROWTH',
      routes: ['/alterations'],
    });
  });
});

describe('RX-49 alteration routes: who may do what', () => {
  const ctx = (role: string, over: Partial<CapabilityContext> = {}): CapabilityContext => ({
    role,
    businessType: 'retail',
    businessStatus: 'active',
    enabledFeatures: ['pos', 'orders', 'customers', 'analytics', 'alterations'],
    // A Growth plan grants it; the toggle switches it on.
    planFeatures: { alterations: true, pos: true, orders: true },
    ...over,
  });
  const allowed = (c: CapabilityContext, id: keyof typeof UI_CAPABILITIES) =>
    can(c, UI_CAPABILITIES[id]).allowed;

  it('STAFF take garments in, move and hand them back; only MANAGER+ cancel', () => {
    for (const id of [
      'alterations.read',
      'alterations.create',
      'alterations.update',
      'alterations.move',
      'alterations.collect',
    ] as const) {
      expect(allowed(ctx('staff'), id), id).toBe(true);
    }
    expect(allowed(ctx('staff'), 'alterations.cancel')).toBe(false);
    expect(allowed(ctx('manager'), 'alterations.cancel')).toBe(true);
    // The accountant reads, never writes.
    expect(allowed(ctx('accountant'), 'alterations.read')).toBe(true);
    expect(allowed(ctx('accountant'), 'alterations.create')).toBe(false);
  });

  it('the feature gates every route; a restaurant is never offered it', () => {
    const off = ctx('manager', { enabledFeatures: ['pos', 'orders'] });
    expect(can(off, UI_CAPABILITIES['alterations.read'])).toMatchObject({
      allowed: false,
      reason: 'feature_disabled',
    });
    const restaurant = ctx('manager', { businessType: 'restaurant' });
    expect(allowed(restaurant, 'alterations.read')).toBe(false);
  });
});
