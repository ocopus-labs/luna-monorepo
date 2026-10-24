import {
  LEGACY_BUSINESS_ID_KEY as OLD,
  withLegacyBusinessId,
} from './legacy-business-id.util';

describe('withLegacyBusinessId (FND-1 wire alias)', () => {
  it('adds the old key beside businessId, nested in objects and arrays', () => {
    const at = new Date('2026-10-24T10:00:00Z');
    const body = {
      order: {
        id: 'o1',
        businessId: 'b1',
        createdAt: at,
        table: { id: 't1', businessId: 'b1' },
      },
      orders: [{ id: 'o2', businessId: 'b1' }],
    };
    const out = withLegacyBusinessId(body) as any;
    expect(OLD).toBe('restaurant' + 'Id');
    expect(out.order).toEqual({
      id: 'o1',
      businessId: 'b1',
      [OLD]: 'b1',
      createdAt: at,
      table: { id: 't1', businessId: 'b1', [OLD]: 'b1' },
    });
    expect(out.order.createdAt).toBe(at);
    expect(out.orders[0]).toEqual({ id: 'o2', businessId: 'b1', [OLD]: 'b1' });
  });

  it('never overwrites an existing old key and never mutates the input', () => {
    const row = { businessId: 'b1', [OLD]: 'kept' };
    expect((withLegacyBusinessId(row) as any)[OLD]).toBe('kept');
    const plain = { businessId: 'b2' };
    withLegacyBusinessId(plain);
    expect(plain).toEqual({ businessId: 'b2' });
  });

  it('leaves non-plain values and objects without a businessId alone', () => {
    expect(withLegacyBusinessId(null)).toBeNull();
    expect(withLegacyBusinessId('x')).toBe('x');
    expect(withLegacyBusinessId({ id: 1 })).toEqual({ id: 1 });
    expect(withLegacyBusinessId({ businessId: null })).toEqual({
      businessId: null,
    });
  });
});
