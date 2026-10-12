import { describe, expect, it } from 'vitest';
import {
  aggregatorOrderLabel,
  aggregatorSettingsOf,
  enabledAggregatorChannels,
  normalizeExternalOrderId,
  orderTaxRegimeFor,
  section95BillLine,
  section95ShortLine,
} from '../src';

describe('orderTaxRegimeFor', () => {
  it('is 9(5) only for an aggregator order through a known channel', () => {
    expect(orderTaxRegimeFor('aggregator', 'swiggy')).toBe('ecom_9_5');
    expect(orderTaxRegimeFor('aggregator', 'zomato')).toBe('ecom_9_5');
    expect(orderTaxRegimeFor('aggregator', 'other')).toBe('ecom_9_5');
  });

  it('is regular for every other source, and for an unknown channel', () => {
    expect(orderTaxRegimeFor('pos', 'swiggy')).toBe('regular');
    expect(orderTaxRegimeFor('online', null)).toBe('regular');
    expect(orderTaxRegimeFor('aggregator', 'ubereats')).toBe('regular');
    expect(orderTaxRegimeFor('aggregator', null)).toBe('regular');
    expect(orderTaxRegimeFor(undefined, undefined)).toBe('regular');
  });
});

describe('normalizeExternalOrderId', () => {
  it('drops the leading #, spaces and case', () => {
    expect(normalizeExternalOrderId('  #4521 ')).toBe('4521');
    expect(normalizeExternalOrderId('ab 12-x')).toBe('AB12-X');
    expect(normalizeExternalOrderId('##Z/9_1')).toBe('Z/9_1');
  });

  it('refuses empty, too long and odd characters', () => {
    expect(normalizeExternalOrderId('')).toBeNull();
    expect(normalizeExternalOrderId('#')).toBeNull();
    expect(normalizeExternalOrderId('x'.repeat(41))).toBeNull();
    expect(normalizeExternalOrderId('12;DROP')).toBeNull();
    expect(normalizeExternalOrderId('-12')).toBeNull();
    expect(normalizeExternalOrderId(null)).toBeNull();
  });
});

describe('labels', () => {
  it('names the app and its order id', () => {
    expect(aggregatorOrderLabel('swiggy', '4521')).toBe('Swiggy #4521');
    expect(aggregatorOrderLabel('other', null)).toBe('Other app');
    expect(aggregatorOrderLabel('nope', '1')).toBe('Online app #1');
  });

  it('prints the 9(5) line with the operator', () => {
    expect(section95BillLine('zomato')).toBe(
      'GST payable by Zomato (e-commerce operator) under section 9(5)',
    );
    expect(section95BillLine('other')).toBe(
      'GST payable by the app (e-commerce operator) under section 9(5)',
    );
    expect(section95ShortLine('swiggy')).toBe('Tax paid by Swiggy (9(5))');
  });
});

describe('aggregatorSettingsOf', () => {
  it('defaults Swiggy and Zomato on, Other off, nothing filled in', () => {
    const s = aggregatorSettingsOf({});
    expect(enabledAggregatorChannels(s)).toEqual(['swiggy', 'zomato']);
    expect(s.channels.every((c) => c.operatorGstin === null && c.commissionPct === null)).toBe(
      true,
    );
  });

  it('reads saved rows leniently, in channel order, once each', () => {
    const s = aggregatorSettingsOf({
      aggregators: {
        channels: [
          { channel: 'other', enabled: true, commissionPct: '12.345' },
          { channel: 'zomato', enabled: false, operatorGstin: ' 29aaacz8888k1zm ' },
          { channel: 'zomato', enabled: true },
          { channel: 'swiggy', operatorGstin: 'not-a-gstin', commissionPct: 99 },
          { channel: 'ubereats', enabled: true },
        ],
      },
    });
    expect(s.channels.map((c) => c.channel)).toEqual(['swiggy', 'zomato', 'other']);
    expect(s.channels[0]).toEqual({
      channel: 'swiggy',
      enabled: true,
      operatorGstin: null,
      commissionPct: 60,
    });
    expect(s.channels[1]).toMatchObject({ enabled: false, operatorGstin: '29AAACZ8888K1ZM' });
    expect(s.channels[2]).toMatchObject({ enabled: true, commissionPct: 12.35 });
  });
});
