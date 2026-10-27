import { describe, expect, it } from 'vitest';
import { offlineCommandSigningInput } from '@ocopus/domain/browser';
import {
  createOutbox,
  OutboxCaptureError,
  rowCommand,
  type CaptureInput,
} from '../src/outbox/outbox';
import { createOutboxStore } from '../src/outbox/store';
import { nodeBridge } from './node-bridge';
import { BIZ, CTX, DEVICE, deviceKeyPair, fakeClock } from './outbox-helpers';

// ORD-3: an offline instant sale is one `order.create` carrying its payments.

const ACTOR = 'u-staff';
const GRANT = 'g-1';

async function setup(tenders: readonly string[] = ['cash', 'card_terminal', 'upi_unverified']) {
  const store = createOutboxStore(nodeBridge(), DEVICE);
  const { key, verify } = await deviceKeyPair();
  const outbox = createOutbox({
    store,
    businessId: BIZ,
    deviceId: DEVICE,
    deviceKey: key,
    context: () => CTX,
    clock: fakeClock(),
    refs: () => ({ deviceCode: 'AB', day: '2026-10-24' }),
    capsFor: () => ({ orders: true, tenders }),
  });
  return { store, outbox, verify };
}

// Dosa 120 + 5 % = 126.
const counterSale = (
  payments: Array<Record<string, unknown>>,
  over: Record<string, unknown> = {},
  grantId = GRANT,
): CaptureInput =>
  ({
    kind: 'order.create',
    payload: {
      orderType: 'counter',
      items: [{ menuItemId: 'm-dosa', quantity: 1 }],
      settle: { payments },
      ...over,
    },
    actorUserId: ACTOR,
    grantId,
  }) as unknown as CaptureInput; // tenders may be deliberately malformed

describe('offline instant sale capture', () => {
  it('one signed command: settle in the payload, one minted payment id per tender, the sale closed locally', async () => {
    const { store, outbox, verify } = await setup();
    const r = await outbox.capture(
      counterSale([
        { method: 'cash', amount: 100, cashReceived: 100 },
        { method: 'card', amount: 26, cardLast4: '4242', approvalCode: 'AB12CD' },
      ]),
    );
    const rows = await store.unfinished(BIZ, 10);
    expect(rows).toHaveLength(1);
    const c = rowCommand(rows[0]!);
    expect(await verify(offlineCommandSigningInput(c), c.sig)).toBe(true);
    expect(c.kind).toBe('order.create');
    expect(c.payload.settle).toEqual({
      payments: [
        { method: 'cash', amount: 100, cashReceived: 100 },
        { method: 'card', amount: 26, cardLast4: '4242', approvalCode: 'AB12CD' },
      ],
    });
    const off = c.payload.offline as { paymentIds?: string[]; capturedTotal?: number };
    expect(off.paymentIds).toHaveLength(2);
    expect(new Set(off.paymentIds).size).toBe(2);
    const view = (await outbox.order(r.orderId!))!.order;
    expect(view).toMatchObject({
      orderType: 'counter',
      status: 'completed',
      paymentStatus: 'paid',
      balanceDue: 0,
    });
    expect(view.paymentIds).toEqual(off.paymentIds);
  });

  it('a counter order is captured only with its payment, and only a counter order carries one', async () => {
    const { outbox, store } = await setup();
    await expect(
      outbox.capture({
        kind: 'order.create',
        payload: { orderType: 'counter', items: [{ menuItemId: 'm-dosa', quantity: 1 }] },
        actorUserId: ACTOR,
        grantId: GRANT,
      }),
    ).rejects.toMatchObject({ code: 'OUTBOX_UNSUPPORTED' });
    await expect(
      outbox.capture(counterSale([{ method: 'cash', amount: 126 }], { orderType: 'takeaway' })),
    ).rejects.toMatchObject({ code: 'OUTBOX_UNSUPPORTED' });
    expect(await store.unfinished(BIZ, 10)).toHaveLength(0);
  });

  it('RX-48: a sale paid partly from store credit or a gift voucher is never captured', async () => {
    const { outbox, store } = await setup();
    for (const grantId of [GRANT, 'online']) {
      for (const sv of [
        { method: 'store_credit', amount: 26 },
        { method: 'gift_voucher', amount: 26, voucherCode: 'ABCDE-FGHJK-MNPQ7' },
      ]) {
        await expect(
          outbox.capture(
            counterSale([{ method: 'cash', amount: 100, cashReceived: 100 }, sv], {}, grantId),
          ),
        ).rejects.toMatchObject({ code: 'OUTBOX_STORED_VALUE_UNAVAILABLE' });
      }
    }
    expect(await store.unfinished(BIZ, 10)).toHaveLength(0);
  });

  it('OFF-06 tender rules apply to every payment of the sale', async () => {
    const { outbox } = await setup(['cash']);
    // A tender this person's grant doesn't list.
    await expect(
      outbox.capture(counterSale([{ method: 'upi', amount: 126, upiReference: '1234' }])),
    ).rejects.toMatchObject({ code: 'OUTBOX_TENDER_UNAVAILABLE' });
    const open = await setup();
    // Not an offline tender, a card without its slip, free text.
    for (const t of [
      { method: 'other', amount: 126 },
      { method: 'card', amount: 126 },
      { method: 'cash', amount: 126, transactionReference: 'x' },
      { method: 'cash', amount: 126, cashReceived: 100 },
    ]) {
      await expect(open.outbox.capture(counterSale([t]))).rejects.toBeInstanceOf(
        OutboxCaptureError,
      );
    }
  });

  it('ORD-5: return credit is never captured offline (credits are server-held)', async () => {
    const { outbox, store } = await setup();
    for (const t of [
      { method: 'return_credit', amount: 126, returnCreditId: 'cr-1' },
      { method: 'return_credit', amount: 126 },
    ]) {
      await expect(outbox.capture(counterSale([t]))).rejects.toBeInstanceOf(OutboxCaptureError);
    }
    expect(await store.unfinished(BIZ, 10)).toHaveLength(0);
  });

  it('online-captured: terminal and UPI details are refused', async () => {
    const { outbox } = await setup();
    await expect(
      outbox.capture(
        counterSale(
          [{ method: 'card', amount: 126, cardLast4: '4242', approvalCode: 'AB12' }],
          {},
          'online',
        ),
      ),
    ).rejects.toMatchObject({ code: 'OUTBOX_PAYLOAD_INVALID' });
  });
});
