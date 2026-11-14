// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => ({}) }));
import { createQueryClient, createStaffClient, type StockTransfer } from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import TransferReceive from './TransferReceive.svelte';
import StockElsewhere from './StockElsewhere.svelte';
import {
  dispatchPrefill,
  receivedLabelLines,
  transferActions,
  transferTimeline,
  unplaceableLinesOf,
} from './transfers';

/**
 * RX-10 transfer screens' building blocks: receive by scan puts each scan on
 * its line and previews short / excess, sends only quantities and one key,
 * keeps the key after a lost answer; the "Other branches" popover shows
 * quantities only; the next step follows the side; no axe violations.
 */

let app: Record<string, unknown> | null = null;
beforeEach(() => localStorage.clear());
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

async function noAxeViolations(root: HTMLElement) {
  const result = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const line = (id: string, sku: string, variantId: string, sent: string) => ({
  id,
  lineNo: 1,
  name: `Linen kurta · ${variantId.toUpperCase()}`,
  sku,
  hsnCode: '6211',
  baseUnit: 'pc' as const,
  catalogItemId: 'kurta',
  variantId,
  fromItemId: null,
  toItemId: null,
  onHand: null,
  qtyRequested: sent,
  qtySent: sent,
  qtyReceived: '0.000',
  qtyDamaged: '0.000',
  qtyShort: '0.000',
  qtyExcess: '0.000',
  unitCost: null,
  valueSent: null,
  valueReceived: null,
  valueShort: null,
  valueExcess: null,
  valueDamaged: null,
  valueRounding: null,
  gstRate: null,
  taxableValue: null,
  cgst: null,
  sgst: null,
  igst: null,
  creditTaxable: null,
});

const TRANSFER: StockTransfer = {
  id: 't1',
  status: 'in_transit',
  side: 'destination',
  from: { id: 'wh', name: 'DC', kind: 'warehouse' },
  to: { id: 'st', name: 'Andheri', kind: 'store' },
  createdBy: 'source',
  note: null,
  challanNumber: 'WH2627/T000001',
  challanDate: '2026-10-26',
  gstin: '27AAACR5055K1Z7',
  createdAt: '2026-10-26T04:00:00Z',
  approvedAt: '2026-10-26T04:00:00Z',
  dispatchedAt: '2026-10-26T05:00:00Z',
  closedAt: null,
  cancelledAt: null,
  cancelReason: null,
  valueSent: null,
  valueReceived: null,
  valueShort: null,
  valueExcess: null,
  valueDamaged: null,
  valueRounding: null,
  documentKind: 'challan',
  invoice: null,
  lineCount: 2,
  lines: [line('l-m', 'KUR-M', 'v-m', '3.000'), line('l-l', 'KUR-L', 'v-l', '2.000')],
  receipts: [],
};

function harness(reply: (path: string, body: unknown) => Response | Promise<Response>) {
  const sent: Array<{ path: string; body: Record<string, unknown> | null }> = [];
  const fetch = vi.fn(async (req: Request) => {
    const path = new URL(req.url).pathname;
    const body =
      req.method === 'POST' ? ((await req.clone().json()) as Record<string, unknown>) : null;
    sent.push({ path, body });
    return reply(path, body);
  }) as unknown as typeof globalThis.fetch;
  return { client: createStaffClient({ baseUrl: 'https://api.test', fetch }), sent };
}
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

async function settle() {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await tick();
  }
  flushSync();
}

function mountIn(component: unknown, props: Record<string, unknown>): HTMLElement {
  const target = document.createElement('main');
  document.body.appendChild(target);
  app = mount(QueryHarness, {
    target,
    props: { client: createQueryClient(), component: component as never, props },
  });
  flushSync();
  return target;
}

async function scan(root: HTMLElement, code: string) {
  const input = root.querySelector<HTMLInputElement>('input[enterkeyhint="go"]')!;
  input.value = code;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle();
}

describe('CQ-24 transfer helpers', () => {
  it('dispatch starts at what was asked, never above what the source holds', () => {
    expect(dispatchPrefill({ qtyRequested: '6.000', onHand: null })).toBe('6');
    expect(dispatchPrefill({ qtyRequested: '6.000', onHand: '4.000' })).toBe('4');
    expect(dispatchPrefill({ qtyRequested: '6.000', onHand: '-2.000' })).toBe('0');
    expect(dispatchPrefill({ qtyRequested: '2.000', onHand: '9.000' })).toBe('2');
  });

  it('reads the unplaceable lines of a refused dispatch defensively', () => {
    const l = { lineId: 'l1', name: 'Kurta', sku: 'K', reason: 'missing' };
    expect(unplaceableLinesOf({ lines: [l, null, { name: 'x' }] })).toEqual([l]);
    expect(unplaceableLinesOf(undefined)).toEqual([]);
  });

  it('a receive refused for a missing stock item offers to create it here, then sends createMissing', async () => {
    let calls = 0;
    const { client, sent } = harness((path) => {
      if (!path.endsWith('/receive')) return json({});
      calls++;
      return calls === 1
        ? json(
            {
              statusCode: 422,
              code: 'TRANSFER_LINE_NO_STOCK_LINK',
              message: 'no stock item',
              details: { lineId: 'l-m', sku: 'KUR-M', item: 'Linen kurta · M', canCreate: true },
            },
            422,
          )
        : json({ transfer: { ...TRANSFER, status: 'partially_received' } });
    });
    const onReceived = vi.fn();
    const root = mountIn(TransferReceive, {
      client,
      businessId: 'st',
      transfer: TRANSFER,
      onReceived,
    });
    await settle();
    const mRow = root.querySelector('[data-receive-line="KUR-M"]')!;
    const good = mRow.querySelectorAll('input')[0] as HTMLInputElement;
    good.value = '3';
    good.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    root.querySelector<HTMLButtonElement>('[data-transfer-receive-submit]')!.click();
    await settle();
    const offer = root.querySelector('[data-transfer-create-missing]')!;
    expect(offer.textContent).toContain('Linen kurta · M');
    expect(offer.textContent).toContain('KUR-M');
    await noAxeViolations(root);
    root.querySelector<HTMLButtonElement>('[data-transfer-create-here]')!.click();
    await settle();
    const posts = sent.filter((s) => s.path.endsWith('/transfers/t1/receive'));
    expect(posts).toHaveLength(2);
    expect(posts[0]!.body!.createMissing).toBeUndefined();
    expect(posts[1]!.body).toMatchObject({
      createMissing: true,
      lines: [{ lineId: 'l-m', qtyReceived: 3 }],
    });
    expect(posts[1]!.body!.idempotencyKey).not.toBe(posts[0]!.body!.idempotencyKey);
    expect(onReceived).toHaveBeenCalled();
  });
});

describe('TransferReceive (RX-10)', () => {
  it('scans onto lines, previews short, sends quantities with one key, no axe violations', async () => {
    const lookups: Record<string, unknown> = {
      '2900000000011': {
        code: '2900000000011',
        inventoryItemId: 's-m',
        name: 'Linen kurta M',
        sku: 'KUR-M',
        baseUnit: 'pc',
        displayUnit: 'piece',
        unit: 'piece',
        factorBase: '1',
        catalogItemId: 'kurta',
        variantId: 'v-m',
        description: 'Linen kurta · M',
        lastUnitCost: null,
        purchaseOrderItemId: null,
      },
    };
    const received = { ...TRANSFER, status: 'partially_received' };
    const { client, sent } = harness((path) => {
      if (path.endsWith('/goods-receipts/lookup')) return json(lookups['2900000000011']);
      if (path.endsWith('/receive')) return json({ transfer: received });
      return json({});
    });
    const onReceived = vi.fn();
    const root = mountIn(TransferReceive, {
      client,
      businessId: 'st',
      transfer: TRANSFER,
      onReceived,
    });
    await settle();
    await noAxeViolations(root);

    await scan(root, '2900000000011');
    await scan(root, '2900000000011');
    const mRow = root.querySelector('[data-receive-line="KUR-M"]')!;
    expect((mRow.querySelectorAll('input')[0] as HTMLInputElement).value).toBe('2');
    expect(mRow.querySelector('[data-receive-after]')!.textContent).toContain('1 pc short');

    root.querySelector<HTMLButtonElement>('[data-transfer-receive-submit]')!.click();
    await settle();
    const post = sent.find((s) => s.path.endsWith('/transfers/t1/receive'))!;
    expect(post.body).toMatchObject({ lines: [{ lineId: 'l-m', qtyReceived: 2 }] });
    expect(typeof post.body!.idempotencyKey).toBe('string');
    // No price, cost or value ever goes up.
    expect(JSON.stringify(post.body)).not.toMatch(/cost|price|value/i);
    expect(onReceived).toHaveBeenCalledWith(received);
    expect(Object.keys(localStorage).filter((k) => k.includes('transfer-attempt'))).toEqual([]);
  });

  it('a scan that is not on the transfer says so; a lost answer keeps the attempt for a retry', async () => {
    const { client } = harness((path) => {
      if (path.endsWith('/goods-receipts/lookup'))
        return json({
          code: 'X',
          inventoryItemId: 's-x',
          name: 'Socks',
          sku: 'SOCK',
          baseUnit: 'pc',
          displayUnit: 'piece',
          unit: 'piece',
          factorBase: '1',
          catalogItemId: null,
          variantId: null,
          description: null,
          lastUnitCost: null,
          purchaseOrderItemId: null,
        });
      if (path.endsWith('/receive')) return json({ message: 'down' }, 503);
      return json({});
    });
    const root = mountIn(TransferReceive, {
      client,
      businessId: 'st',
      transfer: TRANSFER,
      onReceived: vi.fn(),
    });
    await settle();
    await scan(root, 'X');
    expect(root.textContent).toContain('Socks isn’t on this transfer.');

    const good = root.querySelector('[data-receive-line="KUR-L"]')!.querySelectorAll('input')[0]!;
    good.value = '2';
    good.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    root.querySelector<HTMLButtonElement>('[data-transfer-receive-submit]')!.click();
    await settle();
    expect(localStorage.getItem('ocopus:transfer-attempt:st:receive:t1')).toContain('l-l');
    expect(root.textContent).toContain('Send it again');
  });
});

describe('StockElsewhere (RX-10)', () => {
  it('shows other outlets’ quantities only, warehouses marked, no axe violations', async () => {
    const { client, sent } = harness(() =>
      json({
        name: 'Linen kurta · M',
        sku: 'KUR-M',
        outlets: [
          {
            id: 'b',
            name: 'Bandra',
            kind: 'store',
            onHand: null,
            baseUnit: null,
            transferable: true,
            byInvoice: false,
          },
          {
            id: 'wh',
            name: 'DC',
            kind: 'warehouse',
            onHand: '14.000',
            baseUnit: 'pc',
            transferable: true,
            byInvoice: false,
          },
          {
            id: 'gj',
            name: 'Surat',
            kind: 'store',
            onHand: '2.000',
            baseUnit: 'pc',
            // RX-11: another GSTIN of the entity moves on a tax invoice.
            transferable: true,
            byInvoice: true,
          },
          {
            id: 'nr',
            name: 'Thane',
            kind: 'store',
            onHand: '1.000',
            baseUnit: 'pc',
            transferable: false,
            byInvoice: false,
          },
        ],
      }),
    );
    const root = mountIn(StockElsewhere, {
      client,
      businessId: 'st',
      target: { catalogItemId: 'kurta', variantId: 'v-m' },
      name: 'Linen kurta · M',
    });
    // Nothing is read until it opens.
    expect(sent).toHaveLength(0);
    root.querySelector<HTMLButtonElement>('[data-stock-elsewhere]')!.click();
    await settle();
    expect(sent[0]!.path.endsWith('/business/st/inventory/transfers/stock-elsewhere')).toBe(true);
    const list = document.querySelector('[data-elsewhere-list]')!;
    const rows = [...list.querySelectorAll('li')].map((li) =>
      li.textContent!.replace(/\s+/g, ' ').trim(),
    );
    expect(rows[0]).toContain('DC');
    expect(rows[0]).toContain('14 pc');
    expect(rows[1]).toContain('Other GSTIN: on a tax invoice');
    expect(rows.find((r) => r.includes('Thane'))).toContain('Needs a GSTIN');
    expect(rows.find((r) => r.includes('Bandra'))).toContain('Not stocked');
    expect(list.textContent).not.toMatch(/₹/);
    await noAxeViolations(document.body);
  });
});

describe('transfer helpers (RX-10)', () => {
  it('offers each side only its own next step, and nothing to a reader', () => {
    expect(transferActions(TRANSFER, true)).toEqual({
      approve: false,
      dispatch: false,
      cancel: false,
      receive: true,
    });
    const atSource = { ...TRANSFER, side: 'source', status: 'requested' } as StockTransfer;
    expect(transferActions(atSource, true)).toMatchObject({
      approve: true,
      cancel: true,
      receive: false,
    });
    expect(transferActions(atSource, false)).toEqual({
      approve: false,
      dispatch: false,
      cancel: false,
      receive: false,
    });
  });

  it('tags only the good pieces received, and lists the history newest first', () => {
    const t = {
      ...TRANSFER,
      lines: [
        { ...TRANSFER.lines[0]!, qtyReceived: '2.000', qtyDamaged: '1.000' },
        TRANSFER.lines[1]!,
      ],
      receipts: [
        {
          id: 'r1',
          receivedAt: '2026-10-26T06:00:00Z',
          receivedByName: 'Asha',
          closes: false,
          value: null,
          note: null,
        },
      ],
    };
    expect(receivedLabelLines(t)).toEqual([{ catalogItemId: 'kurta', variantId: 'v-m', qty: 2 }]);
    expect(transferTimeline(t).map((s) => s.id)).toEqual(['receipt-r1', 'dispatched', 'created']);
  });
});

describe('transfer helpers (RX-11)', () => {
  it('an inter-GSTIN transfer is dispatched on its tax invoice, not a challan', () => {
    const t: StockTransfer = {
      ...TRANSFER,
      challanNumber: null,
      challanDate: null,
      documentKind: 'invoice',
      invoice: {
        number: 'WH2627/B000001',
        date: '2026-10-26',
        valuation: 'wac',
        supplyType: 'inter',
        placeOfSupply: '24',
        sellerGstin: '27AAACR5055K1Z7',
        buyerGstin: '24AAACR5055K1ZD',
        taxableValue: null,
        cgst: null,
        sgst: null,
        igst: null,
        total: null,
        creditNote: {
          due: false,
          number: null,
          date: null,
          taxableValue: null,
          cgst: null,
          sgst: null,
          igst: null,
          total: null,
        },
        itc: null,
      },
    };
    const step = transferTimeline(t).find((s) => s.id === 'dispatched');
    expect(step?.text).toContain('WH2627/B000001');
    expect(step?.text).toContain('tax invoice');
  });
});
