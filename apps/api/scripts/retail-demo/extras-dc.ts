/**
 * The brand seed's warehouse books and central buying, each queued on the
 * history day it belongs to (a day hook runs inside that day's shifted
 * window):
 *
 * - purchase bills for the opening GRNs, the newest left unbilled (Goods
 *   received not invoiced has a balance); vendor payments (paid in full,
 *   part paid, one supplier never paid: overdue on the ageing); a debit note
 *   for defective pieces;
 * - RX-51 central buying: a festive re-order at the DC allocated to every
 *   store, received, turned into transfers (challans in Maharashtra, branch
 *   transfer invoices to the other states), dispatched and received; billed
 *   two days later.
 */
import {
  ctxDay,
  oid,
  onDay,
  outletOf,
  round2,
  stockByVariant,
  type Ctx,
  type Variant,
} from './context';
import { dcManager, unitCost } from './purchasing';
import { receiveTransfer } from './transfers';
import type { Wired } from './extras-wiring';

const dcOf = (ctx: Ctx) => oid(ctx, ctx.dc.key);

/** Bills, vendor payments and a debit note on their history days. */
export function queueDcBooks(ctx: Ctx, w: Wired): void {
  const h = ctx.spec.historyDays;
  onDay(ctx, h - 2, async () => {
    const receipts = await ctx.prisma.purchaseReceipt.findMany({
      where: { businessId: dcOf(ctx) },
      select: { id: true },
      orderBy: { receivedAt: 'asc' },
    });
    // The newest GRN stays unbilled: Goods received, not invoiced.
    await billReceipts(
      ctx,
      w,
      receipts.slice(0, -1).map((x) => x.id),
    );
  });
  onDay(ctx, h - 20, () => debitNote(ctx, w));
  const payments: Array<[number, string, number]> = [
    [h - 25, 'bhiwandi', 1],
    [h - 30, 'tiruppur', 0.6],
    [22, 'jaipur', 1],
    [12, 'surat', 0.5],
    [6, 'tiruppur', 1],
  ];
  // Ganga Leather is never paid in the history: overdue on the ageing.
  for (const [day, supplier, share] of payments) {
    onDay(ctx, day, () => payBills(ctx, w, { supplier, share }));
  }
}

type Billable = Awaited<
  ReturnType<Wired['bills']['billable']>
>['receipts'][number];

/** A GRN's bill lines: every unbilled piece at its PO price, its charges. */
function billLines(rc: Billable) {
  const goods = rc.lines
    .filter((l) => Number(l.unbilledQty) > 0)
    .map((l) => ({
      kind: 'goods' as const,
      receiptLineId: l.receiptLineId,
      quantity: Number(l.unbilledQty),
      unitPrice: Number(l.refUnitPrice),
    }));
  const charges =
    !rc.chargesBilled && Number(rc.charges) > 0
      ? [
          {
            kind: 'charges' as const,
            receiptId: rc.receiptId,
            unitPrice: Number(rc.charges),
          },
        ]
      : [];
  return [...goods, ...charges];
}

/** One bill per GRN (its supplier invoice number and date). */
async function billReceipts(
  ctx: Ctx,
  w: Wired,
  receiptIds: string[],
): Promise<void> {
  for (const [key, supplierId] of Object.entries(ctx.supplierIds ?? {})) {
    const billable = await w.bills.billable(dcOf(ctx), supplierId);
    for (const rc of billable.receipts.filter((x) =>
      receiptIds.includes(x.receiptId),
    )) {
      await w.bills.create(
        dcOf(ctx),
        {
          supplierId,
          supplierInvoiceNo: rc.supplierInvoiceNo ?? rc.grnNumber,
          supplierInvoiceDate:
            rc.supplierInvoiceDate ?? ctxDay(ctx, ctx.spec.historyDays + 9),
          lines: billLines(rc),
          idempotencyKey: `${ctx.spec.prefix}-pb-${key}-${rc.grnNumber}`,
        },
        dcManager(ctx),
      );
    }
  }
}

/** Defective pieces back to the knitwear supplier, on its first bill. */
async function debitNote(ctx: Ctx, w: Wired): Promise<void> {
  const supplierId = ctx.supplierIds?.tiruppur;
  if (!supplierId) return;
  const bill = await ctx.prisma.purchaseBill.findFirst({
    where: { businessId: dcOf(ctx), supplierId, status: 'posted' },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (!bill) return;
  const lines = await ctx.prisma.purchaseBillLine.findMany({
    where: { businessId: dcOf(ctx), billId: bill.id, kind: 'goods' },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, qty: true },
    take: 2,
  });
  await w.debitNotes.create(
    dcOf(ctx),
    {
      supplierId,
      billId: bill.id,
      reasonCode: 'defective',
      note: 'Stitching defects found on QC',
      lines: lines.map((l) => ({
        billLineId: l.id,
        quantity: Math.min(2, Number(l.qty)),
      })),
      idempotencyKey: `${ctx.spec.prefix}-dn-1`,
    } as never,
    dcManager(ctx),
  );
}

/** What each posted bill of the supplier still owes, oldest first. */
async function openBills(
  ctx: Ctx,
  supplierId: string,
): Promise<Array<{ billId: string; due: number }>> {
  const bills = await ctx.prisma.purchaseBill.findMany({
    where: { businessId: dcOf(ctx), supplierId, status: 'posted' },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      totalAmount: true,
      paidAmount: true,
      returns: { select: { totalAmount: true } },
    },
  });
  return bills
    .map((b) => {
      const credited = b.returns.reduce((a, x) => a + Number(x.totalAmount), 0);
      return {
        billId: b.id,
        due: round2(Number(b.totalAmount) - Number(b.paidAmount) - credited),
      };
    })
    .filter((b) => b.due > 0);
}

/** Allocate `amount` over the open bills, oldest first (pure). */
export function allocate(
  open: Array<{ billId: string; due: number }>,
  amount: number,
): Array<{ target: 'bill'; billId: string; amount: number }> {
  let left = round2(amount);
  const out: Array<{ target: 'bill'; billId: string; amount: number }> = [];
  for (const a of open) {
    if (left <= 0) break;
    const take = round2(Math.min(a.due, left));
    out.push({ target: 'bill', billId: a.billId, amount: take });
    left = round2(left - take);
  }
  return out;
}

/** Pay `share` of what the supplier's posted bills still owe. */
async function payBills(
  ctx: Ctx,
  w: Wired,
  pay: { supplier: string; share: number },
): Promise<void> {
  const supplierId = ctx.supplierIds?.[pay.supplier];
  if (!supplierId) return;
  const open = await openBills(ctx, supplierId);
  const owed = open.reduce((a, b) => a + b.due, 0);
  const allocations = allocate(open, owed * pay.share);
  if (!allocations.length) return;
  const tag = `${pay.supplier}-${Math.round(pay.share * 100)}-${open.length}`;
  await w.vendorPayments.create(
    dcOf(ctx),
    {
      supplierId,
      amount: round2(allocations.reduce((a, b) => a + b.amount, 0)),
      method: 'bank_transfer',
      reference: `NEFT-${tag.toUpperCase()}`,
      allocations,
      idempotencyKey: `${ctx.spec.prefix}-vp-${tag}`,
    } as never,
    dcManager(ctx),
  );
}

// ── Central buying (RX-51) ──────────────────────────────────────────────

const CENTRAL = { daysAgo: 40, supplier: 'jaipur', perStore: 2, lines: 120 };

export function queueCentralBuying(
  ctx: Ctx,
  w: Wired,
  variants: Variant[],
): void {
  if (ctx.spec.historyDays < CENTRAL.daysAgo + 10) return;
  const state: { receiptId?: string } = {};
  onDay(ctx, CENTRAL.daysAgo, async () => {
    const poId = await centralPo(ctx, variants);
    await allocateToStores(ctx, w, poId);
    state.receiptId = await receiveCentralPo(ctx, poId);
    await transfersFromReceipt(ctx, w, poId);
    for (const st of ctx.states ?? [])
      st.stock = await stockByVariant(ctx.prisma, st.id);
  });
  onDay(ctx, CENTRAL.daysAgo - 2, async () => {
    if (state.receiptId) await billReceipts(ctx, w, [state.receiptId]);
  });
}

/** The festive re-order of one supplier's range, sent (and approved). */
async function centralPo(ctx: Ctx, variants: Variant[]): Promise<string> {
  const lines = variants
    .filter((v) => ctx.spec.styles[v.styleIdx].supplier === CENTRAL.supplier)
    .slice(0, CENTRAL.lines);
  const { purchaseOrder } = await ctx.svc.pos.create(
    dcOf(ctx),
    {
      supplierId: ctx.supplierIds[CENTRAL.supplier],
      orderDate: ctxDay(ctx, CENTRAL.daysAgo),
      notes: 'Festive re-order, allocated to the stores',
      items: lines.map((v) => ({
        catalogItemId: v.itemId,
        variantId: v.id,
        quantity: CENTRAL.perStore * ctx.stores.length,
        unitPrice: unitCost(v),
      })),
      idempotencyKey: `${ctx.spec.prefix}-po-central`,
    },
    dcManager(ctx),
  );
  const sent = await ctx.svc.pos.markSent(
    dcOf(ctx),
    purchaseOrder.id,
    dcManager(ctx),
  );
  if (sent.status === 'pending_approval') {
    await ctx.svc.pos.approve(dcOf(ctx), purchaseOrder.id, {
      userId: ctx.owner.id,
      name: ctx.owner.name,
      role: 'restaurant_owner',
    });
  }
  return purchaseOrder.id;
}

async function allocateToStores(
  ctx: Ctx,
  w: Wired,
  poId: string,
): Promise<void> {
  const full = await ctx.svc.pos.findById(dcOf(ctx), poId, true);
  const entries = full.lines.flatMap((l) =>
    ctx.stores.map((o) => ({
      purchaseOrderItemId: l.id,
      businessId: oid(ctx, o.key),
      qty: CENTRAL.perStore,
    })),
  );
  await w.central.setAllocations(
    dcOf(ctx),
    poId,
    { entries, idempotencyKey: `${ctx.spec.prefix}-alloc` },
    dcManager(ctx),
  );
}

async function receiveCentralPo(
  ctx: Ctx,
  poId: string,
): Promise<string | undefined> {
  const full = await ctx.svc.pos.findById(dcOf(ctx), poId, true);
  await ctx.svc.pos.receiveItems(
    dcOf(ctx),
    poId,
    {
      items: full.lines.map((l) => ({
        purchaseOrderItemId: l.id,
        receivedQuantity: Number(l.qtyBase),
      })),
      supplierInvoiceNo: `${ctx.spec.suppliers[CENTRAL.supplier].code}/26-27/2210`,
      supplierInvoiceDate: ctxDay(ctx, CENTRAL.daysAgo),
      freightAmount: 4200,
      landedBasis: 'value',
      idempotencyKey: `${ctx.spec.prefix}-grn-central`,
    } as never,
    dcManager(ctx),
  );
  const receipt = await ctx.prisma.purchaseReceipt.findFirst({
    where: { businessId: dcOf(ctx), purchaseOrderId: poId },
    select: { id: true },
  });
  return receipt?.id;
}

/** RX-51's run: one transfer per store, dispatched by the DC, received. */
async function transfersFromReceipt(
  ctx: Ctx,
  w: Wired,
  poId: string,
): Promise<void> {
  const mgr = dcManager(ctx);
  const run = await w.central.createTransfers(
    dcOf(ctx),
    poId,
    `${ctx.spec.prefix}-alloc-run`,
    mgr,
  );
  for (const res of run.results.filter((x) => x.transferId)) {
    const key = `${ctx.spec.prefix}-central-${res.businessId.slice(0, 8)}`;
    const t = await ctx.svc.transfers.get(dcOf(ctx), res.transferId, 'manager');
    if (t.status === 'requested') {
      await ctx.svc.transfers.approve(
        dcOf(ctx),
        res.transferId,
        { idempotencyKey: `${key}-ap` },
        mgr,
      );
    }
    await ctx.svc.transfers.dispatch(
      dcOf(ctx),
      res.transferId,
      { idempotencyKey: `${key}-dis` },
      mgr,
    );
    const store = ctx.stores.find((o) => oid(ctx, o.key) === res.businessId);
    await receiveTransfer(ctx, {
      to: outletOf(ctx, store.key),
      id: res.transferId,
      key,
      discrepancy: false,
    });
  }
}
