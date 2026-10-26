import { describe, expect, it } from 'vitest';
import { outletHref, transferStatusLabel, transitAgeLabel } from './oversight';

describe('HQ oversight helpers (RX-43)', () => {
  it('opens an outlet screen only with a server link', () => {
    expect(outletHref({ type: 'retail', slug: 'andheri' }, '/inventory/payables')).toBe(
      '/retail/andheri/inventory/payables',
    );
    expect(outletHref(null, '/inventory/payables')).toBeNull();
    expect(outletHref({ type: 'retail', slug: 'a b' }, '/inventory/transfers/t1')).toBe(
      '/retail/a%20b/inventory/transfers/t1',
    );
  });

  it('labels statuses and age buckets, falling back to the raw value', () => {
    expect(transferStatusLabel('partially_received')).toBe('Partly received');
    expect(transferStatusLabel('weird')).toBe('weird');
    expect(transitAgeLabel('d15_plus')).toBe('15 days or more');
  });
});
