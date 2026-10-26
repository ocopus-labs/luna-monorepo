import type { Prisma } from '@prisma/client';
import {
  activePromotions,
  type PromotionKind,
  type PromotionRule,
  type PromotionTarget,
  type PromotionTier,
  type ScheduledPromotionRule,
} from '@ocopus/domain';

/**
 * RX-21: schemes as pricing reads them, from `promotions` rows.
 *
 * A business's schemes are its own rows (`business_id`) plus its brand's
 * (`franchise_id`) when the outlet sells from the brand catalog (its catalog
 * head points at the brand's catalog). `promotions` is not a tenant model
 * (brand rows are shared), so every read here names the business explicitly.
 * Archived and switched-off schemes never price.
 */

/** The row fields pricing needs. */
export const PROMOTION_RULE_SELECT = {
  id: true,
  name: true,
  kind: true,
  rule: true,
  stackable: true,
  priority: true,
  startsOn: true,
  endsOn: true,
  days: true,
  fromTime: true,
  toTime: true,
} as const satisfies Prisma.PromotionSelect;

export type PromotionRuleRow = Prisma.PromotionGetPayload<{
  select: typeof PROMOTION_RULE_SELECT;
}>;

type Loose = Record<string, unknown>;
const isObj = (v: unknown): v is Loose =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};
const ids = (v: unknown): string[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === 'string' && x !== '');
  return out.length ? out : undefined;
};
const day = (d: Date | null): string | null =>
  d ? d.toISOString().slice(0, 10) : null;

/** The `rule` JSON's target, or undefined for "every line". */
export function targetOf(raw: unknown): PromotionTarget | undefined {
  if (!isObj(raw)) return undefined;
  const t: PromotionTarget = {
    ...(ids(raw.categoryIds) && { categoryIds: ids(raw.categoryIds) }),
    ...(ids(raw.menuItemIds) && { menuItemIds: ids(raw.menuItemIds) }),
    ...(ids(raw.variantIds) && { variantIds: ids(raw.variantIds) }),
  };
  return Object.keys(t).length ? t : undefined;
}

/** A row as a scheduled rule (window included). */
export function promotionRuleOf(row: PromotionRuleRow): ScheduledPromotionRule {
  const r: Loose = isObj(row.rule) ? row.rule : {};
  const tiers = Array.isArray(r.tiers)
    ? r.tiers.filter(isObj).map((t): PromotionTier => ({
        minSubtotal: num(t.minSubtotal) ?? 0,
        type: t.type === 'fixed' ? 'fixed' : 'percentage',
        value: num(t.value) ?? 0,
      }))
    : undefined;
  const target = targetOf(r.target);
  const figure = (k: string) =>
    num(r[k]) !== undefined ? { [k]: num(r[k]) } : {};
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as PromotionKind,
    ...(target && { target }),
    ...figure('value'),
    ...figure('buyQty'),
    ...figure('getQty'),
    ...figure('getPercent'),
    ...figure('bundleQty'),
    ...figure('bundlePrice'),
    ...(tiers?.length && { tiers }),
    ...(row.stackable && { stackable: true }),
    ...(row.priority !== 0 && { priority: row.priority }),
    ...(row.startsOn && { startsOn: day(row.startsOn) }),
    ...(row.endsOn && { endsOn: day(row.endsOn) }),
    ...(row.days.length > 0 && { days: [...row.days] }),
    ...(row.fromTime && { fromTime: row.fromTime }),
    ...(row.toTime && { toTime: row.toTime }),
  };
}

/** Where a business's live schemes are: its own and its brand catalog's. */
export function businessPromotionsWhere(
  businessId: string,
): Prisma.PromotionWhereInput {
  return {
    archivedAt: null,
    active: true,
    OR: [
      { businessId },
      { franchise: { catalog: { heads: { some: { businessId } } } } },
    ],
  };
}

type PromotionReader = {
  promotion: Pick<Prisma.TransactionClient['promotion'], 'findMany'>;
};

/** Every live scheme of a business (own + brand), oldest first, windows included. */
export async function loadBusinessPromotions(
  prisma: PromotionReader,
  businessId: string,
): Promise<ScheduledPromotionRule[]> {
  const rows = await prisma.promotion.findMany({
    where: businessPromotionsWhere(businessId),
    select: PROMOTION_RULE_SELECT,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 400,
  });
  return rows.map(promotionRuleOf);
}

/**
 * The UTC offset (minutes) of `timeZone` at `at` (IST = 330). An unknown
 * zone reads as Asia/Kolkata, the platform default.
 */
export function utcOffsetMinutes(
  timeZone: string | null | undefined,
  at: Date = new Date(),
): number {
  const read = (zone: string): number => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    }).formatToParts(at);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const local = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
    );
    return Math.round((local - Math.floor(at.getTime() / 1000) * 1000) / 60000);
  };
  try {
    return read(timeZone || 'Asia/Kolkata');
  } catch {
    return read('Asia/Kolkata');
  }
}

/**
 * The business's schemes running at `at` (its own time zone), as pricing
 * rules. One read.
 */
export async function runningPromotions(
  prisma: PromotionReader,
  businessId: string,
  timeZone: string | null | undefined,
  at: Date,
): Promise<PromotionRule[]> {
  const rules = await loadBusinessPromotions(prisma, businessId);
  if (rules.length === 0) return [];
  return activePromotions(rules, at, utcOffsetMinutes(timeZone, at));
}
