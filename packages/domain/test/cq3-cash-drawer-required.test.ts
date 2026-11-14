import { describe, expect, it } from 'vitest';
import { base64UrlEncode, canonicalJson, utf8Encode } from '../src/canonical';
import { offlineCashDrawerWarning } from '../src/offline-commands';
import {
  decodeOfflineGrant,
  grantCashDrawerRequired,
  offlineGrantLimitsOf,
  offlineSettingsOf,
  type OfflineGrantLimits,
} from '../src/offline-grant';
import { BUSINESS_SETTINGS_FIELD_SECTIONS, cashDrawerRequired } from '../src/settings';

/**
 * CQ-3 (QA R-3, A-7, RE-5): cash needs an open drawer from the very first
 * sale. Before, only a business that had once opened a drawer was held to
 * it, so a new business took cash into no drawer and closed "Balanced".
 */
describe('cashDrawerRequired (CQ-3, PD-20)', () => {
  it('is required by default: no settings, empty settings, unset key', () => {
    expect(cashDrawerRequired(null)).toBe(true);
    expect(cashDrawerRequired(undefined)).toBe(true);
    expect(cashDrawerRequired({})).toBe(true);
    expect(cashDrawerRequired({ paymentMethods: ['cash'] })).toBe(true);
  });

  it('only an explicit false opts out (malformed values stay required)', () => {
    expect(cashDrawerRequired({ cashDrawerRequired: false })).toBe(false);
    expect(cashDrawerRequired({ cashDrawerRequired: true })).toBe(true);
    for (const v of ['false', 0, null, 'no', {}]) {
      expect(cashDrawerRequired({ cashDrawerRequired: v })).toBe(true);
    }
  });

  it('is saved with the payment methods section (one version)', () => {
    expect(BUSINESS_SETTINGS_FIELD_SECTIONS.cashDrawerRequired).toBe('paymentMethods');
  });
});

describe('the offline grant carries the drawer rule (CQ-3)', () => {
  const settings = offlineSettingsOf({});

  it('limits say whether a drawer is required (default required)', () => {
    expect(offlineGrantLimitsOf(settings, 'INR').cashDrawerRequired).toBe(true);
    expect(offlineGrantLimitsOf(settings, 'INR', false).cashDrawerRequired).toBe(false);
  });

  it('a grant from before CQ-3 (no flag) reads as required', () => {
    const { cashDrawerRequired: _drop, ...old } = offlineGrantLimitsOf(settings, 'INR');
    const preCq3: OfflineGrantLimits = old;
    expect(grantCashDrawerRequired(preCq3)).toBe(true);
    expect(grantCashDrawerRequired(null)).toBe(true);
    expect(grantCashDrawerRequired({ cashDrawerRequired: false })).toBe(false);
  });

  function token(limits: unknown): string {
    const claims = {
      iss: 'luna',
      typ: 'offline-grant+v1',
      jti: 'g-1',
      sub: 'dev-1',
      bid: 'biz-1',
      iat: 1_792_000_000,
      nbf: 1_792_000_000,
      exp: 1_792_000_000 + 3600,
      srv: new Date(1_792_000_000_000).toISOString(),
      deviceCode: null,
      tz: 'Asia/Kolkata',
      fyStart: 4,
      menuRevision: 1,
      taxVersion: 1,
      staff: [],
      device: { mode: 'counter' },
      limits,
    };
    const enc = (v: unknown) => base64UrlEncode(utf8Encode(canonicalJson(v)));
    return `${enc({ alg: 'EdDSA', kid: 'k1', typ: 'offline-grant+v1' })}.${enc(claims)}.${base64UrlEncode(new Uint8Array(64))}`;
  }

  it('decodes grants with or without the flag, and refuses a non-boolean one', () => {
    const limits = offlineGrantLimitsOf(settings, 'INR', false);
    expect(decodeOfflineGrant(token(limits))?.claims.limits.cashDrawerRequired).toBe(false);
    const { cashDrawerRequired: _drop, ...old } = limits;
    expect(decodeOfflineGrant(token(old))).not.toBeNull();
    expect(decodeOfflineGrant(token({ ...limits, cashDrawerRequired: 'yes' }))).toBeNull();
  });
});

describe('offlineCashDrawerWarning (CQ-3)', () => {
  it('warns for cash when a drawer is required and the till last saw it closed', () => {
    expect(
      offlineCashDrawerWarning({ method: 'cash', cashDrawerRequired: true, drawerOpen: false }),
    ).toBe('CASH_NOT_IN_DRAWER');
  });

  it('says nothing when the drawer is open, unknown, optional, or the tender is not cash', () => {
    const base = { method: 'cash', cashDrawerRequired: true, drawerOpen: false } as const;
    expect(offlineCashDrawerWarning({ ...base, drawerOpen: true })).toBeNull();
    expect(offlineCashDrawerWarning({ ...base, drawerOpen: null })).toBeNull();
    expect(offlineCashDrawerWarning({ ...base, cashDrawerRequired: false })).toBeNull();
    expect(offlineCashDrawerWarning({ ...base, method: 'upi' })).toBeNull();
  });
});
