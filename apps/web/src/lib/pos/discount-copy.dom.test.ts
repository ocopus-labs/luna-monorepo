// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PosPricing } from '@ocopus/client-core';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import DiscountDialog from './DiscountDialog.svelte';
import RedeemPointsSheet from './RedeemPointsSheet.svelte';
import { quoteHasServiceCharge } from './money';

/**
 * CQ-17a (V-21): the discount note names the service charge only when the
 * bill carries one; a shop's bill (or a takeaway) has none to mention.
 */
let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function open(serviceCharge?: boolean) {
  app = mount(DiscountDialog, {
    target: document.body,
    props: {
      open: true,
      current: null,
      currency: 'INR',
      staffCap: false,
      canAskManager: false,
      ...(serviceCharge === undefined ? {} : { serviceCharge }),
      onApply: () => {},
      onOpenChange: () => {},
    },
  });
  flushSync();
}

describe('discount note (CQ-17a)', () => {
  it('mentions the service charge when the bill has one', () => {
    open(true);
    expect(document.body.textContent).toContain('Taken off before service charge and GST.');
  });

  it('says only GST without one', () => {
    open(false);
    expect(document.body.textContent).toContain('Taken off before GST.');
    expect(document.body.textContent).not.toContain('service charge');
  });

  it('says only GST by default', () => {
    open();
    expect(document.body.textContent).not.toContain('service charge');
  });

  it('reads the service charge off the shown quote, or the last one while updating', () => {
    const pricing = (minor: bigint) => ({ serviceChargeMinor: minor }) as PosPricing;
    expect(quoteHasServiceCharge({ status: 'ready', pricing: pricing(500n) })).toBe(true);
    expect(quoteHasServiceCharge({ status: 'ready', pricing: pricing(0n) })).toBe(false);
    expect(quoteHasServiceCharge({ status: 'updating', previous: pricing(500n) })).toBe(true);
    expect(quoteHasServiceCharge({ status: 'updating', previous: null })).toBe(false);
    expect(quoteHasServiceCharge({ status: 'empty' })).toBe(false);
  });
});

describe('points note (CQ-17a)', () => {
  function sheet(serviceCharge: boolean) {
    app = mount(RedeemPointsSheet, {
      target: document.body,
      props: {
        open: true,
        currency: 'INR',
        offer: null,
        current: null,
        customerName: 'Asha',
        serviceCharge,
        onConfirm: () => Promise.resolve(null),
        onRemove: () => {},
        onOpenChange: () => {},
      },
    });
    flushSync();
  }

  it('mentions the service charge only when the bill has one', () => {
    sheet(true);
    expect(document.body.textContent).toContain('Points come off before service charge and GST.');
  });

  it('says only GST without one', () => {
    sheet(false);
    expect(document.body.textContent).toContain('Points come off before GST.');
    expect(document.body.textContent).not.toContain('service charge');
  });
});
