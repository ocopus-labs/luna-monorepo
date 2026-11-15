import { m } from '@ocopus/i18n/messages';
import {
  aggregatorOrderLabel,
  lineVeg,
  type PromotionHint,
  type Vertical,
} from '@ocopus/domain/browser';
import type { Schema } from '@ocopus/contract';
import {
  minorFromApi,
  orderOptionNames,
  orderOptionPicks,
  orderRemovals,
  parsePricing,
  type PosPricing,
  type TaxLine,
} from './model';
import { dailyOf } from './till';

/**
 * Server documents the till shows (POS API batch, PR #52): the quote's
 * priced lines, the per-order receipt and the kitchen ticket. Money is minor
 * units; nothing here adds anything up.
 */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** One priced line of a quote, in request order (`lineIndex` = cart line index). */
export interface QuoteLine {
  readonly lineIndex: number;
  readonly menuItemId: string;
  readonly name: string;
  readonly quantity: number;
  /** Item plus options, per unit. */
  readonly unitMinor: bigint;
  readonly totalMinor: bigint;
  readonly taxRate: number;
  /** CQ-6A: the rate rule that set `taxRate` (the apparel slab), or null (the item's own rate). */
  readonly taxRule: string | null;
  /** RX-20: what the line's own discount takes off `totalMinor` (`0n` = none). */
  readonly lineDiscountMinor: bigint;
  /** RX-21: the scheme on the line (the one that took the most off), or null. */
  readonly promotion: { readonly id: string; readonly name: string } | null;
  /** RX-21: what schemes take off `totalMinor`, before the line discount (`0n` = none). */
  readonly promotionMinor: bigint;
}

/**
 * What points the attached customer can pay with on this bill
 * (`OrderQuoteResponseDto.loyalty`): present only with a customer and the
 * `loyalty` feature on. Every figure is the server's; `maxPoints` is the
 * stepper's preset (min of balance, the % cap and the programme maximum).
 */
export interface PosQuoteLoyalty {
  /** Redemption at the till is on (feature, programme and its switch). */
  readonly enabled: boolean;
  readonly balance: number;
  /** Currency per point. */
  readonly rate: number;
  readonly minimumRedemption: number;
  readonly maxPctOfBill: number;
  readonly oncePerDay: boolean;
  /** Once a day is on and the customer already redeemed today. */
  readonly redeemedToday: boolean;
  /** Most points this bill takes; 0 when below the minimum or redeemed today. */
  readonly maxPoints: number;
  readonly maxValueMinor: bigint;
}

export interface PosQuote {
  readonly pricing: PosPricing;
  readonly lines: readonly QuoteLine[];
  readonly loyalty: PosQuoteLoyalty | null;
  /** AG-05: `ecom_9_5` on an app order: show `taxNote` instead of GST lines. */
  readonly taxRegime: 'regular' | 'ecom_9_5';
  /** "Tax paid by Swiggy (9(5))"; null on a regular quote. */
  readonly taxNote: string | null;
  /**
   * RX-22: what the cart is one step short of ("add 1 more to get 1 free"),
   * the server's answer for exactly these lines (empty = nothing).
   */
  readonly promotionHints: readonly PromotionHint[];
}

export function parseQuote(raw: Schema<'OrderQuoteResponseDto'>): PosQuote {
  const currency = raw.currency;
  const m = (v: unknown) => minorFromApi(v, currency);
  const l = raw.loyalty;
  return {
    pricing: parsePricing(raw.pricing, currency),
    taxRegime: raw.taxRegime === 'ecom_9_5' ? 'ecom_9_5' : 'regular',
    taxNote: raw.taxNote ?? null,
    promotionHints: (raw.promotionHints ?? []).map((h) => ({
      ...h,
      ...(h.tier && { tier: { ...h.tier } }),
    })),
    loyalty: l
      ? {
          enabled: l.enabled === true,
          balance: Math.max(0, Math.trunc(Number(l.balance) || 0)),
          rate: Number(l.rate) || 0,
          minimumRedemption: Math.max(0, Math.trunc(Number(l.minimumRedemption) || 0)),
          maxPctOfBill: Number(l.maxPctOfBill) || 0,
          oncePerDay: l.oncePerDay === true,
          redeemedToday: l.redeemedToday === true,
          maxPoints: Math.max(0, Math.trunc(Number(l.maxPoints) || 0)),
          maxValueMinor: m(l.maxValue),
        }
      : null,
    lines: (raw.lines ?? []).map((l) => ({
      lineIndex: l.lineIndex,
      menuItemId: l.menuItemId,
      name: l.name,
      quantity: l.quantity,
      unitMinor: m(l.basePrice) + m(l.modifierUnitPrice),
      totalMinor: m(l.totalPrice),
      taxRate: l.taxRate,
      taxRule: l.taxRule ?? null,
      lineDiscountMinor: m(l.lineDiscountAmount),
      promotion: l.promotionId ? { id: l.promotionId, name: l.promotionName ?? '' } : null,
      promotionMinor: m(l.promotionAmount),
    })),
  };
}

export interface ReceiptLine {
  readonly name: string;
  readonly quantity: number;
  readonly unitMinor: bigint;
  readonly totalMinor: bigint;
  /** Option names, then "No …" removals (English: the bill's body is English). */
  readonly details: readonly string[];
  readonly note: string | null;
  /** PR 4's multilingual menu name (`{ hi: { name } }`), when the server sends it: the bill's local line. */
  readonly translations?: unknown;
  /** RX-20: what the line's own discount took off `totalMinor` (`0n` = none). */
  readonly lineDiscountMinor?: bigint;
  /** RX-21: the scheme on the line and what schemes took off `totalMinor`. */
  readonly promotionName?: string;
  readonly promotionMinor?: bigint;
  /** QA-F1 (RCP-1): the line's HSN/SAC on a tax invoice. */
  readonly hsn?: string;
  /** QA-F1 (RCP-1): the GST rate charged on the line (percent), on a tax invoice. */
  readonly taxRate?: number;
  /** CQ-6A: the rate rule that set `taxRate` (the apparel slab), on a tax invoice. */
  readonly taxRule?: string;
  /** CQ-16: the per-unit MRP kept at the sale, when above the price charged. */
  readonly mrpMinor?: bigint;
}

/** QA-F1 (RCP-1, CGST Rule 46): the taxable value and each head at one GST rate. */
export interface ReceiptGstRate {
  readonly rate: number;
  readonly taxableValueMinor: bigint;
  readonly components: readonly {
    readonly name: string;
    readonly rate: number;
    readonly amountMinor: bigint;
  }[];
}

export interface ReceiptPayment {
  readonly id: string;
  readonly method: string;
  readonly status: string;
  readonly amountMinor: bigint;
  readonly cashReceivedMinor: bigint | null;
  readonly changeMinor: bigint | null;
  readonly tipMinor: bigint | null;
  readonly refundedMinor: bigint;
  readonly reference: string | null;
  /** QA P2-1: the share of a split bill this payment covers; null for a plain payment. */
  readonly split?: ReceiptSplit | null;
  /**
   * RX-48: the gift voucher a payment spent (its number) and what was left on
   * it, or the store credit left; printed beside the tender, never the code.
   */
  readonly storedValue?: {
    readonly voucherNumber: string | null;
    readonly leftMinor: bigint;
  } | null;
}

/** One split payment's share (QA P2-1), in minor units. */
export interface ReceiptSplit {
  readonly mode: 'equal' | 'items';
  readonly part: number;
  readonly parts: number | null;
  readonly lines: readonly {
    readonly name: string;
    readonly quantity: number;
    readonly amountMinor: bigint;
  }[];
  readonly subtotalMinor: bigint;
  readonly discountMinor: bigint;
  readonly serviceChargeMinor: bigint;
  readonly deliveryFeeMinor: bigint;
  readonly taxLines: readonly TaxLine[];
  readonly taxMinor: bigint;
  readonly totalMinor: bigint;
  readonly final: boolean;
}

/** `GET …/orders/:id/receipt` (BE-POS-07): the whole order, every payment, the GST lines. */
/** RX-48: a receipt payment's stored-value part (when the API sends one). */
function storedValueLeft(
  p: unknown,
  currency: string,
): { voucherNumber: string | null; leftMinor: bigint } | null {
  const sv = (p as { storedValue?: unknown }).storedValue;
  if (!sv || typeof sv !== 'object') return null;
  const s = sv as { kind?: unknown; voucherNumber?: unknown; balanceAfter?: unknown };
  if (s.balanceAfter === undefined || s.balanceAfter === null) return null;
  return {
    voucherNumber:
      s.kind === 'voucher' && typeof s.voucherNumber === 'string' ? s.voucherNumber : null,
    leftMinor: minorFromApi(s.balanceAfter, currency),
  };
}

export interface PosReceipt {
  readonly currency: string;
  readonly business: {
    readonly name: string;
    /** The business logo (Cloudinary URL), or null. */
    readonly logo: string | null;
    readonly address: string | null;
    readonly phone: string | null;
    readonly gstin: string | null;
    /** CQ-16: a food business's 14-digit FSSAI number; null otherwise. */
    readonly fssai?: string | null;
  };
  /** CQ-16: the customer on the bill (name, last four phone digits); null when none. */
  readonly customer?: { readonly name: string; readonly phoneLast4?: string } | null;
  readonly orderId: string;
  readonly orderNumber: string;
  readonly dailyNumber: number | null;
  readonly invoiceNumber: string | null;
  /** The tax invoice date (ISO); null until invoiced. */
  readonly invoicedAt: string | null;
  /** OFF-05a: the time of supply when earlier than the invoice (taken offline); else null. */
  readonly suppliedAt: string | null;
  /** RX-19: the invoice number to print as a Code 128 barcode (retail), else null/absent. */
  readonly invoiceBarcode?: string | null;
  /**
   * QA-F1 (RCP-1): `tax_invoice` (print "Tax invoice", HSN and rates),
   * `bill_of_supply` (a composition dealer), or null (no GST document).
   */
  readonly documentKind?: 'tax_invoice' | 'bill_of_supply' | null;
  /** QA-F1 (RCP-3): put on the customer's account, due on this day (`YYYY-MM-DD`); else null. */
  readonly dueDate?: string | null;
  /** QA-F1 (RCP-1): GST by rate on a tax invoice (empty otherwise). */
  readonly gstSummary?: readonly ReceiptGstRate[];
  readonly orderType: string;
  readonly tableNumber: string | null;
  readonly staffName: string | null;
  /** RX-20: the sale's salespeople by first name (empty = none). */
  readonly salespeople?: readonly string[];
  readonly createdAt: string;
  readonly paymentStatus: string;
  readonly lines: readonly ReceiptLine[];
  readonly discounts: readonly { readonly label: string; readonly amountMinor: bigint }[];
  readonly subtotalMinor: bigint;
  readonly discountMinor: bigint;
  /** The coupon code when the discount is a coupon (it has its own line in `discounts`). */
  readonly couponCode: string | null;
  /** Points redeemed, in money: its own line, after the discounts (D6). */
  readonly pointsDiscountMinor: bigint;
  /** Points redeemed (0 when none). */
  readonly pointsRedeemed: number;
  readonly serviceChargeMinor: bigint;
  readonly deliveryFeeMinor: bigint;
  readonly taxMinor: bigint;
  readonly taxLines: readonly TaxLine[];
  /** AG-03: the s.9(5) line printed instead of GST on an app order; null otherwise. */
  readonly taxNote: string | null;
  /**
   * TAX-2: some line prices included their GST. `taxLines` are then what
   * the total contains (shown under it, after the taxable value), and only
   * `taxAddedMinor` is added before the total. Null otherwise.
   */
  readonly taxInclusive: {
    readonly taxableValueMinor: bigint;
    readonly taxIncludedMinor: bigint;
    readonly taxAddedMinor: bigint;
  } | null;
  /** AG-03: "Swiggy #4521" for an app order; null otherwise. */
  readonly appOrder: string | null;
  readonly totalMinor: bigint;
  /** CQ-16 (retail): what the bill saved against the MRPs (`0n` = nothing). */
  readonly youSavedMinor?: bigint;
  readonly payments: readonly ReceiptPayment[];
  readonly paidMinor: bigint;
  readonly balanceDueMinor: bigint;
  readonly tipsMinor: bigint;
  /**
   * QA P2-1: set on one split payment's own receipt (`receiptForSplit`):
   * which share it is and the whole bill's total. Absent on the bill.
   */
  readonly splitOf?: {
    readonly mode: 'equal' | 'items';
    readonly part: number;
    readonly parts: number | null;
    readonly billTotalMinor: bigint;
  } | null;
  /**
   * RX-24: the IRP e-invoice of a B2B tax invoice (IRN, acknowledgement,
   * signed QR), printed under the totals; null until the IRN is issued.
   */
  readonly einvoice?: {
    readonly irn: string;
    readonly ackNo: string | null;
    readonly ackDate: string | null;
    readonly signedQrCode: string | null;
  } | null;
  /** RX-25: the e-way bill (number, date, validity); null until the portal issues it. */
  readonly ewayBill?: {
    readonly number: string;
    readonly date: string | null;
    readonly validUntil: string | null;
  } | null;
  /**
   * CQ-26: the loyalty points this bill earned and the balance right after;
   * null when it earned nothing (no customer, the programme off).
   */
  readonly loyalty?: { readonly pointsEarned: number; readonly pointsBalance: number } | null;
}

/** CQ-26: the bill's points line, only when it earned some. */
function receiptLoyaltyOf(
  raw: { pointsEarned: number; pointsBalance: number } | null | undefined,
): PosReceipt['loyalty'] {
  if (!raw || raw.pointsEarned <= 0) return null;
  return { pointsEarned: raw.pointsEarned, pointsBalance: raw.pointsBalance };
}

/** QA-F1 (RCP-1) HSN and rate on a tax invoice; CQ-6A the rule that set the rate. */
function receiptLineTax(l: {
  hsn?: string | null;
  taxRate?: number | null;
  taxRule?: string | null;
}): Pick<ReceiptLine, 'hsn' | 'taxRate' | 'taxRule'> {
  return {
    ...(l.hsn ? { hsn: l.hsn } : {}),
    ...(l.taxRate !== undefined && l.taxRate !== null ? { taxRate: Number(l.taxRate) } : {}),
    ...(l.taxRule ? { taxRule: l.taxRule } : {}),
  };
}

type WireReceipt = Schema<'OrderReceiptResponseDto'>['receipt'];

/** The seller block; CQ-16 adds a food business's FSSAI number. */
function receiptBusinessOf(b: WireReceipt['business']): PosReceipt['business'] {
  return {
    name: b.name,
    logo: b.logo || null,
    address: b.address || null,
    phone: b.phone || null,
    gstin: b.gstin || null,
    fssai: b.fssai || null,
  };
}

/** CQ-16: the bill's customer (name, last four phone digits), or null. */
function receiptCustomerOf(c: WireReceipt['order']['customer']): PosReceipt['customer'] {
  if (!c?.name) return null;
  return { name: c.name, ...(c.phoneLast4 && { phoneLast4: c.phoneLast4 }) };
}

/** CQ-16: the line's MRP kept at the sale, when the server sends one. */
function receiptLineMrp(
  mrp: number | undefined,
  m: (v: unknown) => bigint,
): Pick<ReceiptLine, 'mrpMinor'> {
  return mrp ? { mrpMinor: m(mrp) } : {};
}

export function parseReceipt(raw: Schema<'OrderReceiptResponseDto'>): PosReceipt {
  const r = raw.receipt;
  const currency = r.order.currency || 'INR';
  const m = (v: unknown) => minorFromApi(v, currency);
  const opt = (v: unknown) => (v === undefined || v === null ? null : m(v));
  const taxMinor = m(r.pricing.taxAmount);
  const taxLines = r.pricing.taxLines.map((t) => ({ label: t.name, amountMinor: m(t.amount) }));
  return {
    currency,
    business: receiptBusinessOf(r.business),
    customer: receiptCustomerOf(r.order.customer),
    orderId: r.order.id,
    orderNumber: r.order.orderNumber,
    dailyNumber: dailyOf(r.order.dailyNumber),
    invoiceNumber: r.order.invoiceNumber ?? null,
    invoicedAt: r.order.invoicedAt ?? null,
    suppliedAt: r.order.suppliedAt ?? null,
    invoiceBarcode: r.order.invoiceBarcode ?? null,
    documentKind: r.order.documentKind ?? null,
    dueDate: r.order.dueDate ?? null,
    gstSummary: (r.pricing.gstSummary ?? []).map((g) => ({
      rate: Number(g.rate) || 0,
      taxableValueMinor: m(g.taxableValue),
      components: g.components.map((c) => ({
        name: c.name,
        rate: Number(c.rate) || 0,
        amountMinor: m(c.amount),
      })),
    })),
    orderType: r.order.orderType,
    tableNumber: r.order.tableNumber ?? null,
    staffName: r.order.staffName ?? null,
    ...(r.order.salespeople?.length ? { salespeople: [...r.order.salespeople] } : {}),
    createdAt: r.order.createdAt,
    paymentStatus: r.order.paymentStatus,
    lines: r.lines.map((l) => ({
      name: l.name,
      quantity: l.quantity,
      unitMinor: m(l.unitPrice),
      totalMinor: m(l.totalPrice),
      // The bill's body stays English (i18n decision D1).
      details: [...l.modifiers, ...l.removals.map((x) => `No ${x}`)],
      note: l.specialInstructions || null,
      ...(l.lineDiscount ? { lineDiscountMinor: m(l.lineDiscount) } : {}),
      ...(l.promotionAmount
        ? { promotionName: l.promotionName ?? '', promotionMinor: m(l.promotionAmount) }
        : {}),
      ...receiptLineTax(l),
      ...receiptLineMrp(l.mrp, m),
      ...(() => {
        const translations = (l as { translations?: unknown }).translations;
        return translations !== undefined && translations !== null ? { translations } : {};
      })(),
    })),
    discounts: receiptDiscounts(r, m),
    subtotalMinor: m(r.pricing.subtotal),
    discountMinor: m(r.pricing.discountAmount),
    couponCode: r.pricing.couponCode || null,
    pointsDiscountMinor: m(r.pricing.pointsDiscount),
    pointsRedeemed: Math.max(0, Math.trunc(Number(r.pricing.pointsRedeemed) || 0)),
    serviceChargeMinor: m(r.pricing.serviceCharge),
    deliveryFeeMinor: m(r.pricing.deliveryFee),
    taxMinor,
    taxLines: taxLines.length
      ? taxLines
      : taxMinor !== 0n
        ? [{ label: 'GST', amountMinor: taxMinor }]
        : [],
    taxNote: r.pricing.taxNote ?? null,
    taxInclusive: r.pricing.taxInclusive
      ? {
          taxableValueMinor: m(r.pricing.taxInclusive.taxableValue),
          taxIncludedMinor: m(r.pricing.taxInclusive.taxIncluded),
          taxAddedMinor: m(r.pricing.taxInclusive.taxAdded),
        }
      : null,
    appOrder: r.order.channel
      ? aggregatorOrderLabel(r.order.channel, r.order.externalOrderId)
      : null,
    totalMinor: m(r.pricing.total),
    youSavedMinor: m(r.pricing.youSaved),
    payments: r.payments.map((p) => ({
      id: p.id,
      method: p.method,
      status: p.status,
      amountMinor: m(p.amount),
      cashReceivedMinor: opt(p.cashReceived),
      changeMinor: opt(p.change),
      tipMinor: opt(p.tipAmount),
      refundedMinor: m(p.refundedAmount),
      reference: p.transactionReference || null,
      storedValue: storedValueLeft(p, currency),
      split: p.split
        ? {
            mode: p.split.mode,
            part: p.split.part,
            parts: p.split.parts ?? null,
            lines: (p.split.lines ?? []).map((l) => ({
              name: l.name,
              quantity: l.quantity,
              amountMinor: m(l.amount),
            })),
            subtotalMinor: m(p.split.subtotal),
            discountMinor: m(p.split.discount),
            serviceChargeMinor: m(p.split.serviceCharge),
            deliveryFeeMinor: m(p.split.deliveryFee),
            taxLines: p.split.taxLines.map((t) => ({ label: t.name, amountMinor: m(t.amount) })),
            taxMinor: m(p.split.taxAmount),
            totalMinor: m(p.split.total),
            final: p.split.final,
          }
        : null,
    })),
    paidMinor: m(r.totals.netPaid),
    balanceDueMinor: m(r.totals.balanceDue),
    tipsMinor: m(r.totals.tips),
    einvoice: r.einvoice?.irn
      ? {
          irn: r.einvoice.irn,
          ackNo: r.einvoice.ackNo ?? null,
          ackDate: r.einvoice.ackDate ?? null,
          signedQrCode: r.einvoice.signedQrCode ?? null,
        }
      : null,
    ewayBill: r.ewayBill?.number
      ? {
          number: r.ewayBill.number,
          date: r.ewayBill.date ?? null,
          validUntil: r.ewayBill.validUntil ?? null,
        }
      : null,
    loyalty: receiptLoyaltyOf(r.loyalty),
  };
}

/**
 * The discount lines: the coupon by its code, a manual discount by its
 * percent. A coupon order whose stored line predates the code (or carries
 * none) still prints the coupon from `pricing.couponCode`.
 */
function receiptDiscounts(
  r: Schema<'OrderReceiptResponseDto'>['receipt'],
  m: (v: unknown) => bigint,
): { label: string; amountMinor: bigint }[] {
  const coupon = r.pricing.couponCode || null;
  const lines = r.discounts.map((d) => ({
    label: d.code
      ? `Coupon ${d.code}`
      : coupon && d.reason === 'coupon'
        ? `Coupon ${coupon}`
        : d.type === 'percentage'
          ? `Discount (${d.value}%)`
          : 'Discount',
    amountMinor: m(d.amount),
  }));
  const discount = m(r.pricing.discountAmount);
  if (coupon && lines.length === 0 && discount > 0n) {
    lines.push({ label: `Coupon ${coupon}`, amountMinor: discount });
  }
  return lines;
}

/** The kitchen ticket as the server printed it (`POST …/orders/:id/print-kot`). */
export interface PosKot {
  readonly orderNumber: string;
  readonly dailyNumber: number | null;
  readonly orderType: string;
  /** AG-03: "SWIGGY #4521" for the ticket header; null on the till's own orders. */
  readonly appHeader: string | null;
  readonly tableNumber: string | null;
  /** BE-OO-26: the table's QR PIN for the diners, when table PINs are on. */
  readonly tableQrPin: string | null;
  readonly staffName: string | null;
  readonly printedAt: string;
  readonly isReprint: boolean;
  /** CQ-2: the order's KOT round (1 = the first ticket); a later round prints "KOT - Round 2". */
  readonly round: number;
  /**
   * OFF-04: an order taken offline is called by its device label (`A12`)
   * until the server numbers it; printed large instead of the call number.
   */
  readonly callLabel?: string | null;
  /** OFF-04 (offline-write-brief §4.5): `void` prints a VOID slip. */
  readonly kind?: 'kot' | 'void';
  readonly items: readonly {
    readonly name: string;
    readonly quantity: number;
    /** CQ-20: the dish's veg (`true`) / non-veg (`false`) mark as sold; absent/null = not marked. */
    readonly veg?: boolean | null;
    /** Picks then "No …" removals, in the screen's language (the browser KOT). */
    readonly details: readonly string[];
    readonly note: string | null;
    /** The menu category: routes the line to its station's printer (TAURI-05). */
    readonly categoryId: string | null;
    /**
     * i18n PR 3: `details` taken apart, so a printer in another language
     * words the removals itself ("बिना onion"). Absent = print `details`.
     */
    readonly picks?: readonly string[];
    readonly removals?: readonly string[];
    /** PR 4's multilingual menu: `{ hi: { name }, mr: { name } }` when the server sends it. */
    readonly translations?: unknown;
  }[];
}

/** CQ-2: the ticket's round; an older server sends none, so the ticket says plain "KOT". */
function wireRound(round: unknown): number {
  return typeof round === 'number' && round >= 1 ? round : 1;
}

export function parseKot(raw: Schema<'KotPrintResponseDto'>): PosKot {
  const k = raw.kot;
  return {
    orderNumber: k.orderNumber,
    dailyNumber: dailyOf(k.dailyNumber),
    orderType: k.orderType,
    appHeader:
      k.orderSource === 'aggregator' && k.channel
        ? aggregatorOrderLabel(k.channel, k.externalOrderId).toUpperCase()
        : null,
    tableNumber: k.tableNumber ?? null,
    tableQrPin: k.tableQrPin ?? null,
    staffName: k.staffName ?? null,
    printedAt: k.reprintedAt || k.printedAt,
    isReprint: k.isReprint,
    round: wireRound(k.round),
    // The server already leaves cancelled lines out; never print one anyway.
    items: k.items
      .filter((i) => i.status !== 'cancelled')
      .map((i) => {
        const mods = isRecord(i.modifiers) ? i.modifiers : {};
        const note = typeof mods.specialInstructions === 'string' ? mods.specialInstructions : '';
        const translations = (i as { translations?: unknown }).translations;
        return {
          name: i.name,
          quantity: i.quantity,
          ...vegOf(i),
          details: orderOptionNames(mods),
          note: note || null,
          categoryId: i.categoryId || null,
          picks: orderOptionPicks(mods),
          removals: orderRemovals(mods),
          ...(translations !== undefined && translations !== null && { translations }),
        };
      }),
  };
}

// ── Line errors (`ORDER_ITEM_INVALID`) ──────────────────────────────────

export type LineErrorReason =
  | 'item_not_found'
  | 'item_unavailable'
  | 'item_price_changed'
  | 'combo_component_unavailable'
  | 'option_unknown'
  | 'option_unavailable'
  | 'option_price_changed'
  | 'option_duplicate'
  | 'group_min_selections'
  | 'group_max_selections'
  | 'price_above_mrp';

export interface LineError {
  readonly reason: LineErrorReason | string;
  readonly lineIndex: number | null;
  readonly menuItemId: string | null;
  readonly optionId: string | null;
  readonly groupId: string | null;
}

/** `details` of a 400 `ORDER_ITEM_INVALID`, or null when it isn't one. */
export function lineErrorFrom(code: string | undefined, details: unknown): LineError | null {
  if (code !== 'ORDER_ITEM_INVALID' || !isRecord(details)) return null;
  const s = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    reason: s(details.reason) ?? 'unknown',
    lineIndex: typeof details.lineIndex === 'number' ? details.lineIndex : null,
    menuItemId: s(details.menuItemId),
    optionId: s(details.optionId),
    groupId: s(details.groupId),
  };
}

/** A price moved on the menu: refetch it and re-quote, nothing for the cashier to fix. */
export function isPriceChange(e: LineError): boolean {
  return e.reason === 'item_price_changed' || e.reason === 'option_price_changed';
}

/**
 * What to tell the cashier on the line, in words (no reason codes on screen).
 * `vertical` (`@ocopus/domain` `verticalOf`) picks "menu" / "catalog" /
 * "offered"; restaurant words when omitted.
 */
export function lineErrorMessage(
  e: LineError,
  groupName?: string | null,
  vertical: Vertical = 'restaurant',
): string {
  switch (e.reason) {
    case 'item_not_found':
      return m.pos_line_item_not_found({ vertical });
    case 'item_unavailable':
      return m.pos_line_item_unavailable();
    case 'combo_component_unavailable':
      return m.pos_line_combo_unavailable();
    case 'item_price_changed':
    case 'option_price_changed':
      return m.pos_line_price_changed({ vertical });
    case 'option_unknown':
      return m.pos_line_option_unknown({ vertical });
    case 'option_unavailable':
      return m.pos_line_option_unavailable();
    case 'option_duplicate':
      return m.pos_line_option_duplicate();
    case 'group_min_selections':
      return groupName ? m.pos_line_group_min_from({ group: groupName }) : m.pos_line_group_min();
    case 'group_max_selections':
      return groupName ? m.pos_line_group_max_from({ group: groupName }) : m.pos_line_group_max();
    case 'price_above_mrp':
      return m.pos_line_price_above_mrp();
    default:
      return m.pos_line_attention();
  }
}

/**
 * QA P2-1: one split payment's own receipt, from the order's receipt: its
 * items (by item) or its share (equal), its part of the subtotal, discount,
 * service charge and each tax head, and only that payment. Not a tax
 * invoice: the bill's invoice is the whole order, issued once when it is
 * settled, so the invoice number is left off. Null when the payment isn't a
 * split share on this receipt.
 */
export function receiptForSplit(receipt: PosReceipt, paymentId: string): PosReceipt | null {
  const payment = receipt.payments.find((p) => p.id === paymentId);
  const split = payment?.split;
  if (!payment || !split) return null;
  const lines: ReceiptLine[] =
    split.mode === 'items'
      ? split.lines.map((l) => ({
          name: l.name,
          quantity: l.quantity,
          unitMinor: l.quantity > 0 ? l.amountMinor / BigInt(l.quantity) : l.amountMinor,
          totalMinor: l.amountMinor,
          details: [],
          note: null,
        }))
      : [
          {
            name: `Share ${split.part} of ${split.parts ?? split.part}`,
            quantity: 1,
            unitMinor: split.subtotalMinor,
            totalMinor: split.subtotalMinor,
            details: [],
            note: null,
          },
        ];
  return {
    ...receipt,
    invoiceNumber: null,
    invoicedAt: null,
    suppliedAt: null,
    invoiceBarcode: null,
    lines,
    discounts:
      split.discountMinor > 0n ? [{ label: 'Discount', amountMinor: split.discountMinor }] : [],
    subtotalMinor: split.subtotalMinor,
    discountMinor: split.discountMinor,
    couponCode: null,
    pointsDiscountMinor: 0n,
    pointsRedeemed: 0,
    // CQ-26: a share's receipt doesn't repeat the bill's points line.
    loyalty: null,
    // CQ-16: nor the bill's MRP saving (its lines are the share's).
    youSavedMinor: 0n,
    serviceChargeMinor: split.serviceChargeMinor,
    deliveryFeeMinor: split.deliveryFeeMinor,
    taxMinor: split.taxMinor,
    taxLines: split.taxLines,
    totalMinor: split.totalMinor,
    payments: [payment],
    paidMinor: payment.amountMinor - payment.refundedMinor,
    balanceDueMinor: 0n,
    tipsMinor: payment.tipMinor ?? 0n,
    splitOf: {
      mode: split.mode,
      part: split.part,
      parts: split.parts,
      billTotalMinor: receipt.totalMinor,
    },
  };
}

/** The split payments on a receipt, in order (QA P2-1). */
export function splitPaymentsOf(receipt: PosReceipt): ReceiptPayment[] {
  return receipt.payments.filter(
    (p) => !!p.split && (p.status === 'completed' || p.status === 'partially_refunded'),
  );
}

/** CQ-20: `{ veg }` for a marked line, else nothing (the KOT line stays as it was). */
function vegOf(line: object): { veg?: boolean } {
  const veg = lineVeg(line);
  return veg === null ? {} : { veg };
}
