/**
 * The opening buying at the warehouse, through the real services: the
 * suppliers (`SupplierService`), one PO per supplier per 60 lines (create →
 * send → owner approval above the threshold), received three days later
 * with the supplier invoice and freight (one PO part received, one line
 * part damaged), a re-order still open, a direct GRN; and, for a store the
 * spec makes buy for itself, its own direct receipts.
 */
import { sizeWeight } from './data';
import {
  actor,
  atTime,
  chunk,
  ctxDay,
  debug,
  oid,
  outletOf,
  ownerActor,
  type Ctx,
  type OpeningPo,
  type Variant,
} from './context';
import { istAt } from './time-shift';
import type { DemoOutlet, DemoSupplier } from './spec';

/** What a piece costs the chain (42 % of the tag). */
export const unitCost = (v: Variant) => Math.round(v.price * 0.42);
/** Lines per PO / GRN (the API allows 200). */
const PO_LINES = 60;

const dcOf = (ctx: Ctx) => oid(ctx, ctx.dc.key);
/** The spec's stock depth (× the RX-15 quantities). */
export const depth = (ctx: Ctx) => ctx.spec.stockDepth ?? 1;
export const dcManager = (ctx: Ctx) =>
  actor(ctx, ctx.spec.outletTeam(ctx.dc).manager, 'manager');

/** The supplier master row the service takes. */
const supplierInput = (sp: DemoSupplier, n: number) => ({
  name: sp.name,
  code: sp.code,
  stateCode: sp.stateCode,
  taxId: sp.gstin,
  city: sp.city,
  pincode: sp.pincode,
  address: sp.address,
  creditDays: sp.creditDays,
  paymentTerms: `Net ${sp.creditDays}`,
  contactPerson: 'Accounts desk',
  phone: `+9190000${String(30000 + n).padStart(5, '0')}`,
  ...(sp.bank ? { bank: sp.bank } : {}),
});

/** Every supplier of the spec at the DC; returns key → supplier id. */
async function createSuppliers(ctx: Ctx): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [n, key] of Object.keys(ctx.spec.suppliers).entries()) {
    const created = await ctx.svc.suppliers.create(
      dcOf(ctx),
      supplierInput(ctx.spec.suppliers[key], n),
      dcManager(ctx),
    );
    out[key] = created.id;
  }
  return out;
}

/** The supplier in a GSTIN's state, else the first. */
function localSupplier(ctx: Ctx, gstin: string): string {
  const keys = Object.keys(ctx.spec.suppliers);
  return (
    keys.find((k) => ctx.spec.suppliers[k].stateCode === gstin.slice(0, 2)) ??
    keys[0]
  );
}

export async function seedPurchasing(
  ctx: Ctx,
  variants: Variant[],
): Promise<void> {
  const { spec } = ctx;
  const days = {
    order: ctxDay(ctx, spec.historyDays + 12),
    invoice: ctxDay(ctx, spec.historyDays + 9),
  };
  await atTime(ctx, istAt(days.order, 11), async () => {
    ctx.supplierIds = await createSuppliers(ctx);
  });
  const pos: OpeningPo[] = [];
  await atTime(ctx, istAt(days.order, 12), async () => {
    pos.push(...(await openingPos(ctx, variants, days)));
    await openReorderPo(ctx, variants, days.order);
  });
  // The last PO arrives short: partially received, the rest still open.
  pos[pos.length - 1].partial = true;
  await atTime(ctx, istAt(days.invoice, 15), async () => {
    await receiveOpeningPos(ctx, pos, days.invoice);
    await directGrn(ctx, variants, days.invoice);
  });
  ctx.openingPos = pos;
  for (const key of spec.directBuy) {
    await directBuyStore(ctx, outletOf(ctx, key), {
      variants,
      day: days.invoice,
    });
  }
}

/** Send a PO; above the approval threshold the owner approves it. */
async function sendPo(ctx: Ctx, id: string): Promise<void> {
  const sent = await ctx.svc.pos.markSent(dcOf(ctx), id, dcManager(ctx));
  if (sent.status === 'pending_approval') {
    await ctx.svc.pos.approve(dcOf(ctx), id, ownerActor(ctx));
  }
}

/** One PO per supplier per `PO_LINES` lines. */
async function openingPos(
  ctx: Ctx,
  variants: Variant[],
  days: { order: string; invoice: string },
): Promise<OpeningPo[]> {
  const { spec } = ctx;
  const out: OpeningPo[] = [];
  for (const key of Object.keys(spec.suppliers)) {
    const lines = variants.filter(
      (v) => spec.styles[v.styleIdx].supplier === key,
    );
    for (const [i, part] of chunk(lines, PO_LINES).entries()) {
      const t0 = Date.now();
      const { purchaseOrder } = await ctx.svc.pos.create(
        dcOf(ctx),
        {
          supplierId: ctx.supplierIds[key],
          orderDate: days.order,
          expectedDate: days.invoice,
          notes: 'Season opening stock',
          items: part.map((v) => ({
            catalogItemId: v.itemId,
            variantId: v.id,
            quantity: Math.max(
              6,
              Math.round(30 * depth(ctx) * sizeWeight(v.size)),
            ),
            unitPrice: unitCost(v),
          })),
          idempotencyKey: `${spec.prefix}-po-${key}-${i}`,
        },
        dcManager(ctx),
      );
      await sendPo(ctx, purchaseOrder.id);
      out.push({
        id: purchaseOrder.id,
        lines: part,
        supplier: key,
        partial: false,
      });
      debug(`PO ${key}-${i} ${part.length} lines ${Date.now() - t0} ms`);
    }
  }
  return out;
}

/** A top-up PO still awaiting delivery (sent, nothing received). */
async function openReorderPo(
  ctx: Ctx,
  variants: Variant[],
  orderDay: string,
): Promise<void> {
  const { spec } = ctx;
  const top = variants
    .filter((v) => spec.styles[v.styleIdx].id === spec.topUpStyle)
    .slice(0, 12);
  if (!top.length) return;
  const supplier = spec.styles[top[0].styleIdx].supplier;
  const { purchaseOrder } = await ctx.svc.pos.create(
    dcOf(ctx),
    {
      supplierId: ctx.supplierIds[supplier],
      orderDate: orderDay,
      notes: `${top[0].name} re-order`,
      items: top.map((v) => ({
        catalogItemId: v.itemId,
        variantId: v.id,
        quantity: 20,
        unitPrice: unitCost(v),
      })),
      idempotencyKey: `${spec.prefix}-po-topup`,
    },
    dcManager(ctx),
  );
  await ctx.svc.pos.markSent(dcOf(ctx), purchaseOrder.id, dcManager(ctx));
}

/** What a GRN receives of a PO line: half on a short PO, 1 damaged once. */
function receivedLine(po: OpeningPo, n: number) {
  return (l: { id: string; qtyBase: unknown }, i: number) => ({
    purchaseOrderItemId: l.id,
    receivedQuantity:
      po.partial && i % 3 === 0
        ? Math.floor(Number(l.qtyBase) * 0.5)
        : Number(l.qtyBase),
    ...(n === 0 && i === 1 ? { damagedQuantity: 1 } : {}),
  });
}

async function receiveOpeningPos(
  ctx: Ctx,
  pos: OpeningPo[],
  invoiceDay: string,
): Promise<void> {
  const { spec, svc } = ctx;
  for (const [n, po] of pos.entries()) {
    const full = await svc.pos.findById(dcOf(ctx), po.id, true);
    const items = full.lines.map(receivedLine(po, n));
    const t1 = Date.now();
    await svc.pos.receiveItems(
      dcOf(ctx),
      po.id,
      {
        items: items.filter((x) => x.receivedQuantity > 0),
        supplierInvoiceNo: `${spec.suppliers[po.supplier].code}/26-27/${1040 + n}`,
        supplierInvoiceDate: invoiceDay,
        freightAmount: 1500 + n * 250,
        landedBasis: 'value',
        idempotencyKey: `${spec.prefix}-grn-${n}`,
      } as never,
      dcManager(ctx),
    );
    debug(`GRN ${n} ${items.length} lines ${Date.now() - t1} ms`);
  }
}

/** A direct GRN (no PO): a basic bought locally. */
async function directGrn(
  ctx: Ctx,
  variants: Variant[],
  invoiceDay: string,
): Promise<void> {
  const { spec } = ctx;
  const lines = variants.filter(
    (v) => spec.styles[v.styleIdx].id === spec.directGrnStyle,
  );
  if (!lines.length) return;
  const local = localSupplier(ctx, ctx.dc.gstin);
  await ctx.svc.grn.createDirect(
    dcOf(ctx),
    {
      supplierId: ctx.supplierIds[local],
      supplierInvoiceNo: `${spec.suppliers[local].code}/26-27/0991`,
      supplierInvoiceDate: invoiceDay,
      lines: lines.map((v) => ({
        catalogItemId: v.itemId,
        variantId: v.id,
        quantity: 24,
        unitCost: Math.round(v.price * 0.4),
      })),
      idempotencyKey: `${spec.prefix}-grn-direct`,
    },
    dcManager(ctx),
  );
}

/** A store on another GSTIN buys its own opening stock (RX-15 Ahmedabad). */
async function directBuyStore(
  ctx: Ctx,
  store: DemoOutlet,
  buy: { variants: Variant[]; day: string },
): Promise<void> {
  const { spec, svc } = ctx;
  const id = oid(ctx, store.key);
  const sp = spec.suppliers[localSupplier(ctx, store.gstin)];
  await atTime(ctx, istAt(buy.day, 17), async () => {
    const supplier = await svc.suppliers.create(
      id,
      {
        name: sp.name,
        code: sp.code,
        stateCode: sp.stateCode,
        taxId: sp.gstin,
        city: sp.city,
        pincode: sp.pincode,
        address: sp.address,
        creditDays: sp.creditDays,
      },
      actor(ctx, spec.outletTeam(store).manager, 'manager'),
    );
    for (const [i, part] of chunk(buy.variants, PO_LINES).entries()) {
      await svc.grn.createDirect(
        id,
        {
          supplierId: supplier.id,
          supplierInvoiceNo: `${sp.code}/26-27/A${200 + i}`,
          supplierInvoiceDate: buy.day,
          freightAmount: 800,
          landedBasis: 'value',
          lines: part.map((v) => ({
            catalogItemId: v.itemId,
            variantId: v.id,
            quantity: Math.max(1, Math.round(4 * sizeWeight(v.size))),
            unitCost: unitCost(v),
          })),
          idempotencyKey: `${spec.prefix}-${store.key}-grn-${i}`,
        } as never,
        // Opening stock over the receipt approval limit: the owner receives it.
        ownerActor(ctx),
      );
    }
  });
}
