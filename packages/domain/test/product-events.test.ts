import { describe, expect, it } from 'vitest';
import {
  COUNT_BUCKETS,
  PRODUCT_EVENTS,
  PRODUCT_EVENT_SOURCES,
  PRODUCT_FLAGS,
  countBucket,
  defaultProductFlags,
  isProductEvent,
  productEventProps,
  productFlagsFrom,
  type ProductEventFrom,
  type ProductEventProp,
  type ProductEventProps,
  type ProductFlagSpec,
} from '../src';

/**
 * The product-events guard (PostHog plan §1.5): the catalog can't grow a
 * property that carries a person's details, free text or money, and every
 * flag works without the flag service.
 */

/** A property key that looks personal, free-form or monetary. */
const PERSONAL_KEY = /name|email|phone|mobile|address|amount|total|price|tip|note|reason|token|code|url|gstin|upi|card/i;
const SNAKE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const ENUM_VALUE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const events = Object.entries(PRODUCT_EVENTS) as [string, { source: string; props: Record<string, ProductEventProp> }][];

describe('PRODUCT_EVENTS', () => {
  it('names every event and property in snake_case', () => {
    for (const [name, spec] of events) {
      expect(name, name).toMatch(SNAKE);
      for (const key of Object.keys(spec.props)) expect(key, `${name}.${key}`).toMatch(SNAKE);
    }
  });

  it('has no property key that looks like personal data, free text or money', () => {
    for (const [name, spec] of events) {
      for (const key of Object.keys(spec.props)) expect(key, `${name}.${key}`).not.toMatch(PERSONAL_KEY);
    }
  });

  it('uses only closed kinds, with short lowercase enum values', () => {
    for (const [name, spec] of events) {
      expect(PRODUCT_EVENT_SOURCES, name).toContain(spec.source);
      for (const [key, prop] of Object.entries(spec.props)) {
        expect(['enum', 'boolean', 'count', 'bucket'], `${name}.${key}`).toContain(prop.kind);
        if (prop.kind !== 'enum') continue;
        expect(prop.values.length, `${name}.${key}`).toBeGreaterThan(0);
        expect(new Set(prop.values).size, `${name}.${key}`).toBe(prop.values.length);
        for (const v of prop.values) expect(v, `${name}.${key}`).toMatch(ENUM_VALUE);
      }
    }
  });

  it('keeps the marketing shapes the site already sends', () => {
    expect(Object.keys(PRODUCT_EVENTS.cta_click.props).sort()).toEqual(['placement', 'plan']);
    expect(Object.keys(PRODUCT_EVENTS.signin_click.props)).toEqual(['placement']);
    expect(Object.keys(PRODUCT_EVENTS.mailto_click.props)).toEqual(['kind']);
    expect(Object.keys(PRODUCT_EVENTS.faq_open.props)).toEqual(['id']);
  });

  it('keeps what is declared and in range, and drops everything else', () => {
    expect(
      productEventProps('pos_order_submitted', {
        order_type: 'takeaway',
        offline: true,
        customer_name: 'Asha',
        total: 420,
      }),
    ).toEqual({ order_type: 'takeaway', offline: true });
    expect(productEventProps('pos_order_submitted', { order_type: 'Takeaway', offline: 'yes' })).toEqual({});
    expect(productEventProps('outbox_synced', { count: '6-20' })).toEqual({ count: '6-20' });
    expect(productEventProps('outbox_synced', { count: 12 })).toEqual({});
    expect(productEventProps('kds_ticket_bumped', null)).toEqual({});
    expect(productEventProps('$autocapture', {})).toBeNull();
    expect(isProductEvent('toString')).toBe(false);
  });

  it('buckets counts', () => {
    expect([0, 1, 2, 5, 6, 20, 21, 100, 101, -3, Number.NaN].map(countBucket)).toEqual([
      '0',
      '1',
      '2-5',
      '2-5',
      '6-20',
      '6-20',
      '21-100',
      '21-100',
      'over_100',
      '0',
      '0',
    ]);
    for (const b of COUNT_BUCKETS) expect(b).toMatch(ENUM_VALUE);
  });

  it('types properties from the catalog', () => {
    const ok = { order_type: 'dine_in', offline: false } satisfies ProductEventProps<'pos_order_submitted'>;
    // @ts-expect-error: not an order type
    const bad: ProductEventProps<'pos_order_submitted'> = { order_type: 'pizza', offline: false };
    const guest: ProductEventFrom<'guest'> = 'guest_order_placed';
    // @ts-expect-error: a staff event is not a guest event
    const wrong: ProductEventFrom<'guest'> = 'pos_order_submitted';
    expect([ok, bad, guest, wrong]).toHaveLength(4);
  });
});

describe('PRODUCT_FLAGS', () => {
  const flags = Object.entries(PRODUCT_FLAGS) as [string, ProductFlagSpec][];

  it('gives every flag a snake_case key and a default of its own kind', () => {
    expect(flags.length).toBeGreaterThan(0);
    for (const [key, spec] of flags) {
      expect(key).toMatch(SNAKE);
      if (spec.kind === 'boolean') expect(typeof spec.default, key).toBe('boolean');
      else expect(spec.variants, key).toContain(spec.default);
    }
  });

  it('keeps Android recording off by default', () => {
    expect(defaultProductFlags().replay_android).toBe(false);
  });

  it('reads only catalog flags of the right kind, defaulting the rest', () => {
    expect(productFlagsFrom({ replay_android: true, admin_mode: true })).toEqual({ replay_android: true });
    expect(productFlagsFrom({ replay_android: 'true' })).toEqual(defaultProductFlags());
    expect(productFlagsFrom(undefined)).toEqual(defaultProductFlags());
  });
});
