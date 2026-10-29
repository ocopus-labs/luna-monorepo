// CH-7: the merged bill: the source's lines join the target's, re-priced
// under both orders' schemes, with both trails and the target's status.
import type { UserId } from '@ocopus/domain';
import { carryPriceInclusion, pricingPromotionRules } from '@ocopus/domain';
import type { OrderAuditEntry, OrderItem, OrderPricing } from '../interfaces';
import type {
  AddedItemsStatus,
  MergePair,
  MergedBill,
  MergeOrdersInput,
  OrderTableOpsDeps,
} from '../interfaces/order-table-ops.interface';

type BillDeps = Pick<
  OrderTableOpsDeps,
  'repriceFrom' | 'statusAfterAddingItems' | 'deriveOrderStatus'
>;

const live = (items: OrderItem[]) =>
  items.filter((i) => i.status !== 'cancelled');

/**
 * RX-21: the merged bill is priced under both orders' schemes (each was
 * running when its lines were rung up), the target's first.
 */
function priceMergedBill(
  pair: MergePair,
  mergedItems: OrderItem[],
  deps: BillDeps,
): OrderPricing {
  const targetPricing = pair.target.pricing as unknown as OrderPricing;
  const mergedRules = [
    ...pricingPromotionRules(targetPricing),
    ...pricingPromotionRules(pair.source.pricing as unknown as OrderPricing),
  ].filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i);
  return deps.repriceFrom(
    mergedRules.length > 0
      ? { ...targetPricing, promotionRules: mergedRules }
      : targetPricing,
    live(mergedItems),
  );
}

/** Both orders' trails: merged in, merged out. */
function pushMergeTrails(
  pair: MergePair,
  bill: Pick<MergedBill, 'sourceItems' | 'now'>,
  staffId: UserId,
): { targetAudit: OrderAuditEntry[]; sourceAudit: OrderAuditEntry[] } {
  const { target, source } = pair;
  const targetAudit = target.auditTrail as unknown as OrderAuditEntry[];
  const sourceAudit = source.auditTrail as unknown as OrderAuditEntry[];
  targetAudit.push({
    action: 'order.merged_in',
    performedBy: staffId,
    performedAt: bill.now,
    details: {
      sourceOrderId: source.id,
      sourceOrderNumber: source.orderNumber,
      itemsMerged: bill.sourceItems.length,
    },
  });
  sourceAudit.push({
    action: 'order.merged_out',
    performedBy: staffId,
    performedAt: bill.now,
    details: {
      targetOrderId: target.id,
      targetOrderNumber: target.orderNumber,
    },
  });
  return { targetAudit, sourceAudit };
}

/**
 * A `ready` target (only ready-to-serve lines) taking kitchen lines goes
 * back to the kitchen, as add-items does.
 */
function targetStatusAfterMerge(
  pair: MergePair,
  items: Pick<MergedBill, 'sourceItems' | 'mergedItems'>,
  deps: BillDeps,
): AddedItemsStatus | null {
  const { target } = pair;
  return deps.statusAfterAddingItems(
    target,
    live(items.sourceItems),
    items.mergedItems,
    (all, current) => deps.deriveOrderStatus(all, current, target.orderType),
  );
}

export function buildMergedBill(
  pair: MergePair,
  input: MergeOrdersInput,
  deps: BillDeps,
): MergedBill {
  const { target, source } = pair;
  const now = new Date().toISOString();
  // TAX-2: a moved line keeps what its price meant (inclusive or not).
  const sourceItems = carryPriceInclusion(
    source.items as unknown as OrderItem[],
    (source.pricing as unknown as OrderPricing | null)?.taxContext,
    (target.pricing as unknown as OrderPricing | null)?.taxContext,
  );
  const targetItems = target.items as unknown as OrderItem[];
  const mergedItems = [...targetItems, ...sourceItems];
  const pricing = priceMergedBill(pair, mergedItems, deps);
  const trails = pushMergeTrails(
    pair,
    { sourceItems, now },
    input.actor.userId,
  );
  const moved = targetStatusAfterMerge(
    pair,
    { sourceItems, mergedItems },
    deps,
  );
  if (moved) {
    trails.targetAudit.push({
      action: `order.auto_status_${moved.status}`,
      performedBy: 'system',
      performedAt: now,
      details: { trigger: 'merge', previousStatus: target.status },
    });
  }
  return { sourceItems, mergedItems, pricing, ...trails, moved, now };
}
