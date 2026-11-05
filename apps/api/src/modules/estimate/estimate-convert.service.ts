import { ConflictException, Injectable } from '@nestjs/common';
import { canConvertEstimate, effectiveEstimateStatus } from '@ocopus/domain';
import { AuditLogService } from 'src/lib/common';
import { openText } from 'src/lib/crypto';
import { OrderService } from 'src/modules/order';
import type {
  ConvertEstimateDto,
  EstimateConvertLineDto,
  EstimateConvertPreviewDto,
  EstimateConvertResponseDto,
  EstimateTotalsDto,
} from './dto/estimate.dto';
import {
  assertConvertible,
  convertChanged,
  convertLineOf,
  orderDiscount,
  orderItemsOf,
  todayLinesOf,
  unsellableIndex,
  type TodayQuote,
} from './estimate-convert-core';
import {
  quoteRequest,
  totalsOf,
  type StoredEstimateLine,
} from './estimate-pricing';
import {
  dateKey,
  pricingOf,
  type BusinessKey,
  type EstimateActor,
  type EstimateKey,
  type EstimateRow,
} from './estimate-present';
import { EstimateService, statusInvalid } from './estimate.service';

export { orderDiscount } from './estimate-convert-core';

const countOf = (
  lines: readonly EstimateConvertLineDto[],
  change: EstimateConvertLineDto['change'],
) => lines.filter((l) => l.change === change).length;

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
    businessId: BusinessKey,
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

  private async previewOf(
    businessId: BusinessKey,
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
      convertLineOf(l, stored[l.lineIndex], today),
    );
    const totals: EstimateTotalsDto | null = today.result
      ? totalsOf(today.result.pricing, todayLinesOf(lines, pricing.lines))
      : null;
    return { row, stored, today, lines, totals };
  }

  async preview(
    businessId: BusinessKey,
    actor: EstimateActor,
    id: EstimateKey,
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
      manualLines: countOf(p.lines, 'manual'),
      unavailableLines: countOf(p.lines, 'unavailable'),
      changed: convertChanged(p.lines, p.totals, pricing.totals),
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

  async convert(
    businessId: BusinessKey,
    actor: EstimateActor,
    id: EstimateKey,
    dto: ConvertEstimateDto,
  ): Promise<EstimateConvertResponseDto> {
    const row = await this.estimates.owned(businessId, actor, id);
    const p = await this.previewOf(businessId, actor, row);
    const totals = assertConvertible(p, dto);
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
        items: orderItemsOf(p, dto),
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
          total: Number(totals.total),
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
          orderTotal: totals.total,
          droppedLines: p.lines.filter((l) => l.now === null).length,
        },
        actor.context,
      );
    }
    return { orderId: order.id, orderNumber: order.orderNumber, estimate };
  }
}
