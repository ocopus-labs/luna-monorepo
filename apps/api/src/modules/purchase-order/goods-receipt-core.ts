import {
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  formatGoodsReceiptNumber,
  type LandedCostBasis,
  type ReceiveVerdict,
} from '@ocopus/domain';
import {
  allocateLandedCost,
  dec,
  landedUnitCostBase,
  roundCost,
  roundMoney,
  roundPrice,
  ZERO,
  type Decimal,
} from 'src/lib/inventory';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { readPricingMenu } from 'src/modules/catalog';
import {
  ensureBrandVariantStock,
  refsWithoutLink,
} from 'src/modules/inventory';
import {
  resolveCatalogLines,
  type CatalogLineRef,
  type PoCatalogItem,
  type ResolvedCatalogLine,
} from './po-catalog-lines';
import type { PurchaseReceiptDto } from './dto';

/**
 * Goods receipts v2 (RX-04): the parts a receive against a PO and a direct
 * receipt share. The number, the supplier invoice, landed charges and the
 * receipt view. Every query is scoped by `businessId`; every amount is a
 * `Prisma.Decimal`, computed here and never read from the client.
 */

/** What a receipt read includes, for {@link goodsReceiptView}. */
export const RECEIPT_INCLUDE = {
  supplier: { select: { id: true, name: true } },
  purchaseOrder: { select: { orderNumber: true } },
  lines: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      inventoryItem: { select: { name: true, displayUnit: true } },
      purchaseOrderItem: {
        select: {
          unit: true,
          catalogItemId: true,
          variantId: true,
          description: true,
        },
      },
    },
  },
} satisfies Prisma.PurchaseReceiptInclude;

export type LoadedReceipt = Prisma.PurchaseReceiptGetPayload<{
  include: typeof RECEIPT_INCLUDE;
}>;

const money = (v: Prisma.Decimal | string | number, see: boolean) =>
  see ? dec(v).toFixed(2) : null;

/**
 * UI-4c: what of a receipt is still to bill, as RX-05 `billable` counts it:
 * each line's quantity past its billed quantity at the receipt price, plus
 * the freight and other charges while no bill carries them.
 */
export function receiptBilling(
  r: Pick<LoadedReceipt, 'chargesBillId' | 'freightAmount' | 'otherCharges'> & {
    lines: Array<{
      qty: Prisma.Decimal.Value;
      billedQty: Prisma.Decimal.Value;
      unitCost: Prisma.Decimal.Value;
    }>;
  },
): { billing: PurchaseReceiptDto['billing']; unbilled: Decimal } {
  let goods = ZERO;
  let open = 0;
  let touched = 0;
  for (const l of r.lines) {
    const left = dec(l.qty).sub(dec(l.billedQty));
    if (dec(l.billedQty).gt(0)) touched++;
    if (left.gt(0)) {
      open++;
      goods = goods.add(roundMoney(left.mul(dec(l.unitCost))));
    }
  }
  const charges = dec(r.freightAmount).add(dec(r.otherCharges));
  const chargesOpen = r.chargesBillId == null && charges.gt(0);
  if (r.chargesBillId != null) touched++;
  const unbilled = chargesOpen ? goods.add(charges) : goods;
  const billing =
    open === 0 && !chargesOpen ? 'billed' : touched > 0 ? 'part' : 'none';
  return { billing, unbilled };
}

function billingView(
  r: LoadedReceipt,
  canSeeCost: boolean,
): Pick<PurchaseReceiptDto, 'billing' | 'unbilledValue'> {
  const { billing, unbilled } = receiptBilling(r);
  return { billing, unbilledValue: money(unbilled, canSeeCost) };
}

/** One receipt as the API serves it; costs only for cost roles (D19). */
export function goodsReceiptView(
  r: LoadedReceipt,
  canSeeCost: boolean,
): PurchaseReceiptDto {
  return {
    id: r.id,
    number: r.number,
    grnNumber: formatGoodsReceiptNumber(r.number),
    kind: r.kind === 'direct' ? 'direct' : 'po',
    purchaseOrderId: r.purchaseOrderId,
    orderNumber: r.purchaseOrder?.orderNumber ?? null,
    supplier: r.supplier ? { id: r.supplier.id, name: r.supplier.name } : null,
    supplierInvoiceNo: r.supplierInvoiceNo,
    supplierInvoiceDate: r.supplierInvoiceDate
      ? r.supplierInvoiceDate.toISOString().slice(0, 10)
      : null,
    receivedAt: r.receivedAt.toISOString(),
    receivedBy: r.receivedByName ?? 'Unknown',
    note: r.note,
    value: money(r.goodsValue, canSeeCost),
    freightAmount: money(r.freightAmount, canSeeCost),
    otherCharges: money(r.otherCharges, canSeeCost),
    landedBasis: r.landedBasis === 'qty' ? 'qty' : 'value',
    landedValue: money(r.landedValue, canSeeCost),
    damagedValue: money(r.damagedValue, canSeeCost),
    // The owner's note may name a price: cost roles only (D19).
    costOverride:
      canSeeCost && r.costOverrideBy
        ? { by: r.costOverrideBy, note: r.costOverrideNote }
        : null,
    ...billingView(r, canSeeCost),
    lines: r.lines.map((l) => {
      const qty = dec(l.qty);
      const landed = dec(l.landedCost);
      return {
        id: l.id,
        purchaseOrderItemId: l.purchaseOrderItemId,
        inventoryItemId: l.inventoryItemId,
        name: l.inventoryItem.name,
        unit:
          l.unit ?? l.purchaseOrderItem?.unit ?? l.inventoryItem.displayUnit,
        qty: qty.toFixed(3),
        qtyBase: dec(l.qtyBase).toFixed(3),
        receivedTotalBase: dec(l.receivedTotalBase).toFixed(3),
        variancePct: dec(l.variancePct).toFixed(2),
        verdict: l.verdict as ReceiveVerdict,
        reasonCode: l.reasonCode,
        note: l.note,
        unitCost: canSeeCost ? dec(l.unitCost).toFixed(4) : null,
        value: money(l.value, canSeeCost),
        catalogItemId:
          l.catalogItemId ?? l.purchaseOrderItem?.catalogItemId ?? null,
        variantId: l.variantId ?? l.purchaseOrderItem?.variantId ?? null,
        description: l.description ?? l.purchaseOrderItem?.description ?? null,
        landedCost: money(landed, canSeeCost),
        landedUnitCost: canSeeCost
          ? qty.gt(0)
            ? roundPrice(dec(l.value).add(landed).div(qty)).toFixed(4)
            : dec(l.unitCost).toFixed(4)
          : null,
        damagedQty: dec(l.damagedQty).toFixed(3),
        damagedValue: money(l.damagedValue, canSeeCost),
        varianceValue: money(l.varianceValue, canSeeCost),
      };
    }),
  };
}

/**
 * The business's next goods-receipt number, under a per-business advisory
 * lock held to the end of the transaction, so two receipts (on two POs, or
 * direct) never take the same number.
 */
export async function nextGoodsReceiptNumber(
  tx: Prisma.TransactionClient,
  businessId: string,
): Promise<number> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`grn:${businessId}`}))`;
  const [row] = await tx.$queryRaw<{ next: number }[]>`
    SELECT coalesce(max("number"), 0)::int + 1 AS next
    FROM "purchase_receipts" WHERE "business_id" = ${businessId}`;
  return Number(row?.next ?? 1);
}

const invoiceInvalid = (message: string) =>
  new UnprocessableEntityException({
    code: 'GRN_INVOICE_INVALID',
    message,
    details: { field: 'supplierInvoiceDate' },
  });

/**
 * A supplier invoice date (`YYYY-MM-DD`) as the `@db.Date` value: a real
 * calendar date, not after today in the business's time zone.
 */
export function invoiceDateOf(
  key: string | null | undefined,
  timeZone: string,
  now: Date = new Date(),
): Date | null {
  const k = key?.trim();
  if (!k) return null;
  const d = new Date(`${k}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || Number.isNaN(d.getTime())) {
    throw invoiceInvalid('The invoice date isn’t a date. Pick it again.');
  }
  if (d.toISOString().slice(0, 10) !== k) {
    throw invoiceInvalid('The invoice date isn’t a date. Pick it again.');
  }
  if (k > formatDateOnlyInTz(now, timeZone)) {
    throw invoiceInvalid('The invoice date can’t be in the future.');
  }
  return d;
}

export interface ReceiptCharges {
  freight: Decimal;
  other: Decimal;
  total: Decimal;
  basis: LandedCostBasis;
}

/**
 * The receipt's landed charges from the request (2 dp). Entering a charge is
 * a cost action: refused for roles that don't see cost.
 */
export function chargesOf(
  dto: {
    freightAmount?: number;
    otherCharges?: number;
    landedBasis?: LandedCostBasis;
  },
  canSeeCost: boolean,
): ReceiptCharges {
  const freight = roundMoney(dec(dto.freightAmount ?? 0));
  const other = roundMoney(dec(dto.otherCharges ?? 0));
  if ((freight.gt(0) || other.gt(0)) && !canSeeCost) {
    throw new ForbiddenException({
      code: 'STOCK_ACTION_NOT_ALLOWED',
      message: 'Only a manager can enter freight or other charges.',
      details: { field: freight.gt(0) ? 'freightAmount' : 'otherCharges' },
    });
  }
  return {
    freight,
    other,
    total: freight.add(other),
    basis: dto.landedBasis === 'qty' ? 'qty' : 'value',
  };
}

/**
 * Each line's share of the charges (sums to them exactly), or 422
 * `GRN_LANDED_NO_LINES` when there are charges and nothing stocked to carry
 * them. `stocked` = the line goes into stock (tracked item, qty > 0).
 */
export function landedShares(
  lines: ReadonlyArray<{ value: Decimal; qty: Decimal; stocked: boolean }>,
  charges: ReceiptCharges,
): Decimal[] {
  const shares = allocateLandedCost(
    lines.map((l) => ({ value: l.value, qty: l.stocked ? l.qty : ZERO })),
    charges.total,
    charges.basis,
  );
  if (!shares) {
    throw new UnprocessableEntityException({
      code: 'GRN_LANDED_NO_LINES',
      message:
        'Nothing on this receipt goes into stock, so freight and other charges have nowhere to go. Remove them.',
      details: { field: 'freightAmount' },
    });
  }
  return shares;
}

/** The most one receipt may hold (the 14,2 money columns). */
const MAX_RECEIPT_VALUE = '999999999999.99';

/** 422 instead of a numeric overflow when a receipt is too large for one GRN. */
export function assertReceiptSize(
  goodsValue: Decimal,
  charges: ReceiptCharges,
): void {
  if (goodsValue.add(charges.total).gt(MAX_RECEIPT_VALUE)) {
    throw new UnprocessableEntityException({
      code: 'GRN_LINE_INVALID',
      message: 'This delivery is too large for one receipt. Split it.',
      details: { index: 0, reason: 'too_large' },
    });
  }
}

/**
 * The cost per base unit a received line posts to the ledger (and the
 * weighted average learns). With a landed share: (value + share) ÷ base
 * quantity, so stock value = goods + charges. Without one: the invoice price
 * per base unit, as before RX-04, so a sub-paisa price (₹0.004 a piece) is
 * not rounded away through the line value.
 */
export function postedUnitCostBase(
  value: Decimal,
  landed: Decimal,
  qtyBase: Decimal,
  unitCost: Decimal,
  factor: Decimal,
): Decimal {
  if (landed.gt(0) && qtyBase.gt(0))
    return landedUnitCostBase(value, landed, qtyBase);
  return roundCost(unitCost.div(factor));
}

type CatalogDb = Prisma.TransactionClient;

/**
 * Catalog lines → their stock items (RX-03): the items as the outlet's
 * menu serves them (archived and hidden are absent) and their stock-link
 * recipes, both scoped to the business. RX-39: a brand variant without a
 * stock link here gets its stock item + recipe first (this receipt or PO
 * line is its first stock touch at the outlet), in the caller's
 * transaction or its own.
 */
export async function loadCatalogLines(
  db: CatalogDb,
  businessId: string,
  refs: ReadonlyArray<CatalogLineRef & { index: number }>,
  /**
   * `link: false`: read only (the scan lookup, a GET STAFF may call, never
   * creates stock items; the receipt or PO write links).
   */
  opts: { link?: boolean; userId?: string | null } = {},
): Promise<Map<number, ResolvedCatalogLine>> {
  const itemIds = [...new Set(refs.map((r) => r.catalogItemId))];
  const variantIds = [
    ...new Set(refs.flatMap((r) => (r.variantId ? [r.variantId] : []))),
  ];
  const menu = await readPricingMenu(db, businessId, itemIds, 0);
  const readRecipes = () =>
    db.recipe.findMany({
      where: {
        businessId,
        menuItemId: { in: itemIds },
        OR: [
          { ownerType: 'catalog_option', optionId: { in: variantIds } },
          { ownerType: 'catalog_item', optionId: null },
        ],
      },
      select: {
        ownerType: true,
        menuItemId: true,
        optionId: true,
        lines: { select: { inventoryItemId: true } },
      },
    });
  let recipes = await readRecipes();
  const unlinked = opts.link === false ? [] : refsWithoutLink(refs, recipes);
  if (unlinked.length) {
    const made = await ensureBrandVariantStock(
      db,
      businessId,
      unlinked,
      opts.userId ?? null,
    );
    if (made.linked) recipes = await readRecipes();
  }
  const items = new Map<string, PoCatalogItem>(
    menu.items.map((i) => [i.id, i as unknown as PoCatalogItem]),
  );
  return resolveCatalogLines(refs, items, recipes);
}
