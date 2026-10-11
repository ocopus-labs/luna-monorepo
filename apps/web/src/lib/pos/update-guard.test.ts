import { describe, expect, it } from 'vitest';
import { posDefersUpdate } from './update-guard';

describe('POS update guard (pwa-brief §5.2)', () => {
  it('defers while a sale, a payment or a sync is in flight', () => {
    expect(posDefersUpdate({ cartLines: 0, paymentOpen: false, syncing: false })).toBe(false);
    expect(posDefersUpdate({ cartLines: 2, paymentOpen: false, syncing: false })).toBe(true);
    expect(posDefersUpdate({ cartLines: 0, paymentOpen: true, syncing: false })).toBe(true);
    expect(posDefersUpdate({ cartLines: 0, paymentOpen: false, syncing: true })).toBe(true);
  });
});
