// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
const net = vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
  return { seen: [] as string[] };
});
vi.mock('$lib/session/staff', async () => {
  const { createStaffClient } = await import('@ocopus/client-core');
  const fetch = async (req: Request) => {
    net.seen.push(`${req.method} ${new URL(req.url).pathname}`);
    return new Response(
      JSON.stringify({
        business: {
          id: 'b1',
          name: 'Trendz',
          slug: 'trendz',
          type: 'retail',
          address: { street: '12 MG Road', city: 'Pune', postalCode: '411001', country: 'IN' },
          contact: { phone: '020 4000 1000', email: 'hello@trendz.in' },
          currency: 'INR',
          settings: { labels: { sizeChart: { M: 'Chest 102 cm' } } },
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  };
  const client = createStaffClient({
    baseUrl: 'https://api.test',
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  return { browserStaffClient: () => client };
});
import { createQueryClient, parseCatalogItem, priceTagRows } from '@ocopus/client-core';
import PrintTagsDialog from './PrintTagsDialog.svelte';
import QueryHarness from './test/QueryHarness.svelte';

/**
 * RX-14 tag dialog: one row per variant with its quantity, a preview of the
 * tag, the MRP warning, and the A4 sheet sent to a print frame carrying
 * every tag (the web build has no label printer).
 */

const item = parseCatalogItem({
  id: 'item-ox',
  name: 'Oxford Shirt',
  price: '999.00',
  mrp: '1299.00',
  categoryId: 'c1',
  variantAxes: [
    { key: 'colour', label: 'Colour' },
    { key: 'size', label: 'Size' },
  ],
  variants: [
    {
      id: 'v-m',
      values: { colour: 'Navy', size: 'M' },
      sku: 'OX1-NAVY-M',
      barcode: '2000000000015',
      barcodeFormat: 'EAN13',
      price: null,
      mrp: null,
      isAvailable: true,
      sortOrder: 1,
    },
    {
      id: 'v-l',
      values: { colour: 'Navy', size: 'L' },
      sku: 'OX1-NAVY-L',
      barcode: null,
      barcodeFormat: null,
      price: null,
      mrp: '0',
      isAvailable: true,
      sortOrder: 2,
    },
  ],
});

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  net.seen = [];
});

function render() {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const onOpenChange = vi.fn();
  app = mount(QueryHarness, {
    target,
    props: {
      client: createQueryClient(),
      component: PrintTagsDialog as never,
      props: {
        open: true,
        businessId: 'b1',
        rows: priceTagRows(item, 2),
        subject: 'Oxford Shirt',
        onOpenChange,
      },
    },
  });
  flushSync();
  return { onOpenChange };
}

const settle = async (ms = 0) => {
  await new Promise((r) => setTimeout(r, ms));
  flushSync();
};
async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 60; i++) {
    if (check()) return;
    await settle(25);
  }
  throw new Error(`timed out waiting for ${label}`);
}
const q = <T extends Element>(sel: string) => document.body.querySelector<T>(sel);

describe('PrintTagsDialog (RX-14)', () => {
  it('lists each variant with its quantity, previews the tag and warns about a missing MRP', async () => {
    render();
    await until(() => !!q('[data-print-tags]'), 'the form');
    expect(net.seen).toContain('GET /api/v1/business/b1');
    const rows = [...document.body.querySelectorAll('[data-tag-row]')];
    expect(rows.map((r) => r.getAttribute('data-tag-row'))).toEqual(['OX1-NAVY-M', 'OX1-NAVY-L']);
    const qty = rows[0]!.querySelector<HTMLInputElement>('input')!;
    expect(qty.value).toBe('2');
    const preview = q<HTMLImageElement>('[data-tag-preview]')!;
    const svg = decodeURIComponent(preview.src.split(',')[1]!);
    expect(svg).toContain('MRP Rs. 1,299.00');
    expect(svg).toContain('data-value="2000000000015"');
    // The L's MRP of 0 means the item's (RX-13): no warning.
    expect(document.body.textContent).not.toContain('No MRP set');
    expect(document.body.textContent).toContain('Tags: 4');
  });

  it('prints an A4 sheet through a print frame with every tag', async () => {
    const { onOpenChange } = render();
    await until(() => !!q('[data-print-tags]'), 'the form');
    const rows = [...document.body.querySelectorAll('[data-tag-row] input')] as HTMLInputElement[];
    rows[1]!.value = '0';
    rows[1]!.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    q<HTMLFormElement>('[data-print-tags]')!.requestSubmit();
    await until(() => !!q('iframe[data-tag-sheet]'), 'the print frame');
    const doc = q<HTMLIFrameElement>('iframe[data-tag-sheet]')!.srcdoc;
    expect(doc).toContain('@page{size:A4;margin:0}');
    // Two of the M (the L set to 0), on one 40-up sheet.
    expect(doc.match(/data-value="2000000000015"/g)).toHaveLength(2);
    expect(doc).not.toContain('OX1-NAVY-L');
    expect(doc).toContain('Size: M (Chest 102 cm)');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('has no serious accessibility violation', async () => {
    render();
    await until(() => !!q('[data-print-tags]'), 'the form');
    const result = await axe.run(q('[role="dialog"]') ?? document.body, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(
      result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });
});
