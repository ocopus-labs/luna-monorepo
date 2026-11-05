import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import {
  canConvertEstimate,
  effectiveEstimateStatus,
  priceChange,
  type EstimateLineChange,
} from '@ocopus/domain';
import { AuditLogService } from 'src/lib/common';
import { openText } from 'src/lib/crypto';
import { roundMoney } from 'src/lib/payments/order-payment.util';
import { OrderService, type QuoteOrderResult } from 'src/modules/order';
import type {
  ConvertEstimateDto,
  EstimateConvertLineDto,
  EstimateConvertPreviewDto,
  EstimateConvertResponseDto,
  EstimateLineDto,
} from './dto/estimate.dto';
import {
  quoteRequest,
  totalsOf,
  type StoredEstimateLine,
} from './estimate-pricing';
import {
  dateKey,
  pricingOf,
  type EstimateActor,
  type EstimateRow,
} from './estimate-present';
import { EstimateService, statusInvalid } from './estimate.service';

/** A catalog line the catalog no longer sells (gone, unavailable, variant gone). */
const UNSELLABLE = new Set([
  'item_not_found',
  'item_unavailable',
  'variant_unknown',
  'variant_unavailable',
  'variant_required',
  'combo_component_unavailable',
]);

interface ItemInvalid {
  code?: string;
  details?: { reason?: string; lineIndex?: number };
}

function itemInvalidOf(error: unknown): ItemInvalid['details'] | null {
  if (!(error instanceof BadRequestException)) return null;
  const body = error.getResponse() as ItemInvalid;
  return body?.code === 'ORDER_ITEM_INVALID' ? (body.details ?? {}) : null;
}

/** The line a quote refused because the catalog no longer sells it, else null. */
function unsellableIndex(error: unknown): number | null {
  const details = itemInvalidOf(error);
  const reason = details?.reason;
  if (!reason || !UNSELLABLE.has(reason)) return null;
  return typeof details.lineIndex === 'number' ? details.lineIndex : null;
}

type BillDiscount = { type: 'percentage' | 'fixed'; value: number };

/**
 * The bill discount the order takes. A percentage stays as it is. A fixed
 * amount is the estimate's: when typed lines are left off, the order gets
 * the catalog lines' share of it (by their value on the estimate), never
 * the whole amount on fewer goods.
 */
export function orderDiscount(
  row: Pick<EstimateRow, 'discount' | 'pricing'>,
): BillDiscount | null {
  const d = row.discount as BillDiscount | null;
  if (!d || d.type !== 'fixed') return d;
  const lines = pricingOf(row).lines;
  const net = (l: EstimateLineDto) =>
    Number(l.amount) - Number(l.discountAmount);
  const all = lines.reduce((s, l) => s + net(l), 0);
  const catalog = lines
    .filter((l) => l.kind === 'catalog')
    .reduce((s, l) => s + net(l), 0);
  if (!(all > 0) || catalog >= all) return d;
  const value = roundMoney((d.value * catalog) / all);
  return value > 0 ? { type: 'fixed', value } : null;
}

/** The catalog lines that can still be sold, quoted today. */
interface TodayQuote {
  /** Index into the estimate's lines → the quote's line. */
  priced: Map<number, QuoteOrderResult['lines'][number]>;
  unavailable: Set<number>;
  result: QuoteOrderResult | null;
  /** The estimate line index of each quoted item, in order. */
  order: number[];
}

/**
 * RX-70: turning an estimate into a normal order. The order is priced from
 * today's catalog by `createOrder` itself (never from the estimate's
 * stored figures); the preview shows each line's price then and now, and
 * conversion refuses (409 `ESTIMATE_REPRICED`) when today's total isn't the
 * one the manager confirmed. The estimate is claimed inside the order's
 * transaction (`CreateOrderOptions.estimateId`), so two conversions make
 * one order. The order then follows the normal flow (stock as any till
 * sale, GST and books when a payment settles and invoices it).
 */
@Injectable()
export class EstimateConvertService {
  constructor(
    private readonly estimates: EstimateService,
    private readonly orders: OrderService,
    private readonly audit: AuditLogService,
  ) {}

  /** Quote the still-sellable catalog lines, dropping the unsellable ones. */
  private async quoteToday(
    businessId: string,
    actor: EstimateActor,
    row: EstimateRow,
  ): Promise<TodayQuote> {
    const stored = row.lines as unknown as StoredEstimateLine[];
    const unavailable = new Set<number>();
    const discount = orderDiscount(row);
    for (let attempt = 0; attempt <= stored.length; attempt += 1) {
      const order = stored
        .map((l, i) => ({ l, i }))
        .filter(({ l, i }) => l.kind === 'catalog' && !unavailable.has(i))
        .map(({ i }) => i);
      if (order.length === 0) {
        return { priced: new Map(), unavailable, result: null, order };
      }
      const quote = quoteRequest(
        order.map((i) => stored[i]),
        discount,
        row.customerId,
      );
      try {
        const result = await this.orders.quoteOrder(businessId, quote.dto, {
          userId: actor.userId,
          role: actor.role,
        });
        const priced = new Map(order.map((i, at) => [i, result.lines[at]]));
        return { priced, unavailable, result, order };
      } catch (error) {
        const at = unsellableIndex(error);
        if (at === null) throw error;
        unavailable.add(order[at]);
      }
    }
    throw new ConflictException({
      code: 'ESTIMATE_NOTHING_TO_CONVERT',
      message: 'None of these items can be sold today.',
    });
  }

  private lineOf(
    before: EstimateLineDto,
    stored: StoredEstimateLine,
    today: TodayQuote,
  ): EstimateConvertLineDto {
    const base = {
      lineIndex: before.lineIndex,
      name: before.name,
      quantity: before.quantity,
      before: before.amount,
      beforeUnit: before.unitPrice,
    };
    if (stored.kind === 'manual') {
      return { ...base, change: 'manual', now: null, nowUnit: null };
    }
    const q = today.priced.get(before.lineIndex);
    if (!q) return { ...base, change: 'unavailable', now: null, nowUnit: null };
    const nowUnit = roundMoney(q.basePrice + q.modifierUnitPrice);
    const change: EstimateLineChange = priceChange(before.unitPrice, nowUnit);
    return {
      ...base,
      change,
      now: roundMoney(q.totalPrice).toFixed(2),
      nowUnit: nowUnit.toFixed(2),
    };
  }

  private async previewOf(
    businessId: string,
    actor: EstimateActor,
    row: EstimateRow,
  ) {
    if (!canConvertEstimate(row.status)) {
      throw statusInvalid(
        row.status,
        'converted',
        `A ${row.status} estimate can’t be converted.`,
      );
    }
    const stored = row.lines as unknown as StoredEstimateLine[];
    const pricing = pricingOf(row);
    const today = await this.quoteToday(businessId, actor, row);
    const lines = pricing.lines.map((l) =>
      this.lineOf(l, stored[l.lineIndex], today),
    );
    const todayLines: EstimateLineDto[] = lines
      .filter((l) => l.now !== null)
      .map((l) => ({
        ...pricing.lines[l.lineIndex],
        amount: l.now,
        unitPrice: l.nowUnit,
      }));
    const totals = today.result
      ? totalsOf(today.result.pricing, todayLines)
      : null;
    return { row, stored, today, lines, totals };
  }

  async preview(
    businessId: string,
    actor: EstimateActor,
    id: string,
  ): Promise<EstimateConvertPreviewDto> {
    const row = await this.estimates.owned(businessId, actor, id);
    const p = await this.previewOf(businessId, actor, row);
    const todayKey = await this.estimates.today(businessId);
    const pricing = pricingOf(row);
    return {
      currency: row.currency,
      lines: p.lines,
      estimateTotal: Number(row.total).toFixed(2),
      orderTotal: p.totals?.total ?? '0.00',
      totals: p.totals ?? pricing.totals,
      manualLines: p.lines.filter((l) => l.change === 'manual').length,
      unavailableLines: p.lines.filter((l) => l.change === 'unavailable')
        .length,
      changed:
        p.lines.some((l) => l.change !== 'same') ||
        p.totals?.total !== pricing.totals.total,
      expired:
        effectiveEstimateStatus(
          row.status,
          dateKey(row.validUntil),
          todayKey,
        ) === 'expired',
    };
  }

  /** The customer on the order: the estimate's, or the walk-in's name only. */
  private customerOf(row: EstimateRow) {
    if (row.customerId) return { customerId: row.customerId };
    const name = openText(row.walkInName);
    return name ? { customerInfo: { name } } : {};
  }

  /** Refused before any order is made: typed lines, nothing left, a new total. */
  private assertConvertible(
    p: Awaited<ReturnType<EstimateConvertService['previewOf']>>,
    dto: ConvertEstimateDto,
  ): asserts p is typeof p & { totals: NonNullable<typeof p.totals> } {
    if (p.stored.some((l) => l.kind === 'manual') && !dto.dropManualLines) {
      throw new ConflictException({
        code: 'ESTIMATE_MANUAL_LINES',
        message:
          'Typed lines aren’t on the catalog, so they can’t go on the order. Leave them off, or add them to the catalog first.',
      });
    }
    if (!p.today.result || p.today.order.length === 0 || !p.totals) {
      throw new ConflictException({
        code: 'ESTIMATE_NOTHING_TO_CONVERT',
        message: 'None of these items can be sold today.',
      });
    }
    if (
      Math.round(dto.expectedTotal * 100) !==
      Math.round(Number(p.totals.total) * 100)
    ) {
      throw new ConflictException({
        code: 'ESTIMATE_REPRICED',
        message:
          'Prices changed since you checked. Look at the new total and confirm again.',
        details: { total: p.totals.total },
      });
    }
  }

  /** The order's lines: today's server price, the estimate's quantities and discounts. */
  private orderItems(
    p: Awaited<ReturnType<EstimateConvertService['previewOf']>>,
    dto: ConvertEstimateDto,
  ) {
    return p.today.order.map((i) => {
      const s = p.stored[i];
      const q = p.today.priced.get(i);
      return {
        menuItemId: q.menuItemId,
        name: q.name,
        quantity: s.quantity,
        // Today's price, as the server just priced it: `createOrder` checks it
        // against the catalog again inside its own pricing.
        basePrice: q.basePrice,
        ...(s.variantId && { variantId: s.variantId }),
        ...(s.discount && { discount: s.discount }),
        ...(dto.stockOverride && { stockOverride: true }),
      };
    });
  }

  async convert(
    businessId: string,
    actor: EstimateActor,
    id: string,
    dto: ConvertEstimateDto,
  ): Promise<EstimateConvertResponseDto> {
    const row = await this.estimates.owned(businessId, actor, id);
    const p = await this.previewOf(businessId, actor, row);
    this.assertConvertible(p, dto);
    const discount = orderDiscount(row);
    const created = await this.orders.createOrder(
      businessId,
      actor.userId,
      actor.name,
      {
        // A counter sale where the counter takes open bills (no kitchen,
        // the direct flow, paid when the customer pays; the payment
        // invoices it, as any sale), else takeaway.
        orderType: await this.estimates.conversionOrderType(businessId),
        items: this.orderItems(p, dto),
        ...this.customerOf(row),
        ...(discount && { discount }),
        idempotencyKey: `estimate:${row.id}`,
      },
      actor.context,
      {
        orderChannel: 'estimate',
        estimateId: row.id,
        // The claim refuses an estimate edited meanwhile, or an order total
        // that isn't the one confirmed (both roll the order back).
        estimateClaim: {
          updatedAt: row.updatedAt,
          total: Number(p.totals.total),
        },
      },
    );
    const { order } = created;
    const estimate = await this.estimates.get(businessId, actor, id);
    // A replay (the same key) is only this conversion's own order.
    if (created.idempotentReplay && estimate.convertedOrderId !== order.id) {
      throw new ConflictException({
        code: 'ESTIMATE_ALREADY_CONVERTED',
        message:
          'This estimate was converted or changed meanwhile. Reload it and try again.',
      });
    }
    if (!created.idempotentReplay) {
      await this.audit.create(
        businessId,
        actor.userId,
        'estimate.converted',
        'estimate',
        row.id,
        {
          number: row.number,
          orderId: order.id,
          orderNumber: order.orderNumber,
          estimateTotal: Number(row.total).toFixed(2),
          orderTotal: p.totals.total,
          droppedLines: p.lines.filter((l) => l.now === null).length,
        },
        actor.context,
      );
    }
    return { orderId: order.id, orderNumber: order.orderNumber, estimate };
  }
}
