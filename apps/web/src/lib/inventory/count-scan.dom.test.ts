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
import {
  createQueryClient,
  createStaffClient,
  type StockCountDetail,
  type StockCountScanResult,
} from '@ocopus/client-core';
import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import CountScanField from './CountScanField.svelte';
import CountEntry from './CountEntry.svelte';

/**
 * RX-12 count by scan: a scan sends the code, the zone and one key; the
 * zone is kept per count on the device; a lost answer keeps the attempt and
 * the next scan resends it first (same key and body) so nothing counts twice;
 * "Take back one" sends the item and −1; the entry rows show what was scanned
 * by zone; no axe violations.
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

const LINE = {
  inventoryItemId: 'kurta-m',
  name: 'Kurta M',
  category: 'retail',
  baseUnit: 'pc' as const,
  displayUnit: 'piece',
  units: [],
  countedBase: '1.000',
  countedEntry: null,
  countedBy: 'Sam',
  countedAt: '2026-10-26T10:00:00.000Z',
  scannedBase: '1.000',
  zones: [{ zone: 'Rack A', qtyBase: '1.000', scans: 1 }],
  reasonCode: null,
  note: null,
};

const result = (over: Partial<StockCountScanResult['scan']> = {}): StockCountScanResult => ({
  scan: {
    id: 'scan-1',
    inventoryItemId: 'kurta-m',
    zone: 'Rack A',
    qty: 1,
    qtyBase: '1.000',
    code: 'KUR-M',
    variantId: 'v-m',
    createdAt: '2026-10-26T10:00:00.000Z',
    ...over,
  },
  label: 'Kurta · M',
  line: LINE,
  lineCount: 3,
  countedCount: 1,
});

function harness(reply: (path: string, body: Record<string, unknown> | null) => Response) {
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

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

async function scan(root: HTMLElement, code: string) {
  const input = root.querySelector<HTMLInputElement>('input[enterkeyhint="go"]')!;
  type(input, code);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle();
}

const scansOf = (sent: Array<{ path: string; body: Record<string, unknown> | null }>) =>
  sent.filter((s) => s.path.endsWith('/inventory/counts/cnt-1/scans')).map((s) => s.body!);

describe('CountScanField (RX-12)', () => {
  it('sends the code, the zone and a key; keeps the zone for this count; no axe violations', async () => {
    const { client, sent } = harness(() => json(result()));
    const onScanned = vi.fn();
    const root = mountIn(CountScanField, {
      client,
      businessId: 'b1',
      countId: 'cnt-1',
      onScanned,
      onResync: vi.fn(),
    });
    await settle();
    await noAxeViolations(root);

    const zone = root.querySelector<HTMLInputElement>('input[maxlength="40"]')!;
    type(zone, 'Rack A');
    await scan(root, 'KUR-M');

    const [body] = scansOf(sent);
    expect(body).toMatchObject({ code: 'KUR-M', zone: 'Rack A' });
    expect(body).not.toHaveProperty('qty');
    expect(typeof body!.idempotencyKey).toBe('string');
    expect(onScanned).toHaveBeenCalledWith(expect.objectContaining({ label: 'Kurta · M' }));
    expect(root.textContent).toContain('Kurta · M +1 pc · Rack A');
    expect(localStorage.getItem('ocopus:count-zone:b1:cnt-1')).toBe('Rack A');
    // Answered: no attempt left behind.
    expect(Object.keys(localStorage).filter((k) => k.includes('count-scan-attempt'))).toEqual([]);
    await noAxeViolations(root);
  });

  it('a lost answer keeps the attempt; the next scan resends it first with the same key', async () => {
    let down = true;
    const { client, sent } = harness(() =>
      down ? json({ message: 'down' }, 503) : json(result()),
    );
    const root = mountIn(CountScanField, {
      client,
      businessId: 'b1',
      countId: 'cnt-1',
      onScanned: vi.fn(),
      onResync: vi.fn(),
    });
    await settle();
    await scan(root, 'KUR-M');
    expect(root.textContent).toContain('didn’t get an answer'.replace('’', "'"));
    const first = scansOf(sent)[0]!;

    down = false;
    await scan(root, 'KUR-L');
    const bodies = scansOf(sent);
    expect(bodies).toHaveLength(3);
    // The lost one again, byte for byte, then the new one under a new key.
    expect(bodies[1]).toEqual(first);
    expect(bodies[2]).toMatchObject({ code: 'KUR-L' });
    expect(bodies[2]!.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it('"Take back one" sends the code scanned and −1 in the same zone', async () => {
    const { client, sent } = harness((_path, body) =>
      json(body?.qty === -1 ? result({ id: 'scan-2', qty: -1, qtyBase: '-1.000' }) : result()),
    );
    const root = mountIn(CountScanField, {
      client,
      businessId: 'b1',
      countId: 'cnt-1',
      onScanned: vi.fn(),
      onResync: vi.fn(),
    });
    await settle();
    await scan(root, 'KUR-M');
    const undo = [...root.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Take back one'),
    )!;
    undo.click();
    await settle();
    expect(scansOf(sent)[1]).toMatchObject({ code: 'KUR-M', qty: -1, zone: 'Rack A' });
    expect(scansOf(sent)[1]).not.toHaveProperty('inventoryItemId');
    expect(root.textContent).toContain('Took back one Kurta · M');
  });

  it('a refusal shows the server sentence and leaves no attempt', async () => {
    const { client } = harness(() =>
      json(
        {
          code: 'STOCK_AUDIT_NOT_ON_COUNT',
          message: 'Kurta · L isn’t on this count.',
          details: { item: 'Kurta · L' },
        },
        422,
      ),
    );
    const root = mountIn(CountScanField, {
      client,
      businessId: 'b1',
      countId: 'cnt-1',
      onScanned: vi.fn(),
      onResync: vi.fn(),
    });
    await settle();
    await scan(root, 'KUR-L');
    expect(root.textContent).toContain('Kurta · L');
    expect(root.textContent).toContain('this count');
    expect(Object.keys(localStorage).filter((k) => k.includes('count-scan-attempt'))).toEqual([]);
  });
});

describe('CountEntry with scans (RX-12)', () => {
  it('shows the scanned tally by zone and the counted total; no axe violations', async () => {
    const { client } = harness(() => json({}));
    const count = {
      id: 'cnt-1',
      number: 3,
      type: 'full',
      status: 'counting',
      blind: true,
      scope: {},
      notes: null,
      startedBy: 'Asha',
      startedAt: '2026-10-26T09:00:00.000Z',
      submittedBy: null,
      submittedAt: null,
      postedBy: null,
      postedAt: null,
      cancelledAt: null,
      lineCount: 1,
      countedCount: 1,
      outsideCount: null,
      lines: [
        {
          ...LINE,
          countedBase: '6.000',
          countedEntry: [{ unit: 'piece', qty: '1' }],
          scannedBase: '5.000',
          zones: [
            { zone: 'Rack A', qtyBase: '3.000', scans: 3 },
            { zone: '', qtyBase: '2.000', scans: 1 },
          ],
        },
      ],
      canSeeExpected: false,
      canPost: false,
      postBlockedCode: 'ROLE_REQUIRED',
      ownerNotified: false,
    } as unknown as StockCountDetail;
    const root = mountIn(CountEntry, {
      count,
      businessId: 'b1',
      timezone: 'Asia/Kolkata',
      client,
      editable: true,
    });
    await settle();
    const tally = root.querySelector('[data-scanned="kurta-m"]')!.textContent!;
    expect(tally).toContain('Rack A');
    expect(tally).toContain('No zone');
    expect(tally).toContain('6');
    await noAxeViolations(root);
  });
});
