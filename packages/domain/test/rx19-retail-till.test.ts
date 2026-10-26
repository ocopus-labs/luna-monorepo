import { describe, expect, it } from 'vitest';
import {
  BUSINESS_SETTINGS_FIELD_SECTIONS,
  BUSINESS_TYPES,
  ERROR_CODES,
  LAUNCH_CONFIG,
  STAFF_RETURN_LIMIT_MAX,
  errorCodeLane,
  isLaunchBusinessType,
  offeredBusinessTypes,
  orderUsesKitchen,
  posLayoutFor,
  staffReturnLimitOf,
} from '../src';

describe('posLayoutFor (RX-19)', () => {
  it('retail gets the shop counter: counter fixed, no kitchen, code search, SKU on lines', () => {
    const l = posLayoutFor('retail');
    expect(l).toMatchObject({
      kind: 'counter',
      fixedOrderType: 'counter',
      kitchen: false,
      codeSearch: true,
      cartShowsSku: true,
      invoiceBarcode: true,
      returnsOnTill: true,
    });
    // The fixed type never sends anything to a kitchen.
    expect(orderUsesKitchen(l.fixedOrderType)).toBe(false);
  });

  it('every other type keeps the food till unchanged (no fixed type, KOT offered)', () => {
    for (const t of Object.values(BUSINESS_TYPES)) {
      if (t === 'retail') continue;
      expect(posLayoutFor(t)).toMatchObject({
        kind: 'kitchen',
        fixedOrderType: null,
        kitchen: true,
        codeSearch: false,
        cartShowsSku: false,
        invoiceBarcode: false,
        returnsOnTill: false,
      });
    }
  });

  it('an unknown or missing type is the food till; the type is matched case-insensitively', () => {
    expect(posLayoutFor(null).kind).toBe('kitchen');
    expect(posLayoutFor('bakery').kind).toBe('kitchen');
    expect(posLayoutFor('RETAIL').kind).toBe('counter');
  });
});

describe('retail launch switch (RX-19, default on since RX-41)', () => {
  it('is offered by default, after the launch types', () => {
    expect(offeredBusinessTypes()).toEqual([...LAUNCH_CONFIG.launchBusinessTypes, 'retail']);
    expect(isLaunchBusinessType('retail')).toBe(true);
  });

  it('the kill switch (retail: false) hides it again', () => {
    expect(offeredBusinessTypes({ retail: false })).toEqual(LAUNCH_CONFIG.launchBusinessTypes);
    expect(isLaunchBusinessType('retail', LAUNCH_CONFIG, { retail: false })).toBe(false);
  });

  it('is offered after the launch types when the switch is on', () => {
    expect(offeredBusinessTypes({ retail: true })).toEqual([
      ...LAUNCH_CONFIG.launchBusinessTypes,
      'retail',
    ]);
    expect(isLaunchBusinessType('retail', LAUNCH_CONFIG, { retail: true })).toBe(true);
    // The switch brings only retail: salons stay off.
    expect(isLaunchBusinessType('salon', LAUNCH_CONFIG, { retail: true })).toBe(false);
  });

  it('flagged types are real types', () => {
    for (const t of LAUNCH_CONFIG.flaggedBusinessTypes) {
      expect(Object.values(BUSINESS_TYPES)).toContain(t);
    }
  });
});

describe('staff return limit (RX-19)', () => {
  it('is a settings field in the defaults section', () => {
    expect(BUSINESS_SETTINGS_FIELD_SECTIONS.staffReturnLimit).toBe('defaults');
  });

  it('reads leniently: unset, 0, negative or malformed = no STAFF returns', () => {
    expect(staffReturnLimitOf(null)).toBe(0);
    expect(staffReturnLimitOf({})).toBe(0);
    expect(staffReturnLimitOf({ staffReturnLimit: 0 })).toBe(0);
    expect(staffReturnLimitOf({ staffReturnLimit: -5 })).toBe(0);
    expect(staffReturnLimitOf({ staffReturnLimit: '500' })).toBe(0);
    expect(staffReturnLimitOf({ staffReturnLimit: Number.NaN })).toBe(0);
    expect(staffReturnLimitOf({ staffReturnLimit: STAFF_RETURN_LIMIT_MAX + 1 })).toBe(0);
  });

  it('keeps a positive amount to the paisa', () => {
    expect(staffReturnLimitOf({ staffReturnLimit: 2000 })).toBe(2000);
    expect(staffReturnLimitOf({ staffReturnLimit: 1499.999 })).toBe(1500);
  });

  it('its refusal code is in lane T', () => {
    expect(ERROR_CODES.RETAIL_TILL_STAFF_RETURN_LIMIT.httpStatus).toBe(403);
    expect(errorCodeLane('RETAIL_TILL_STAFF_RETURN_LIMIT')).toBe('T');
  });
});
