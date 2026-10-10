import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  SEGMENT_RULE_FIELDS,
  SEGMENT_RULE_LIMITS,
  SEGMENT_STATUSES,
} from '@ocopus/domain';
import { addDaysInTz, startOfDayInTz } from 'src/lib/common/utils/date.util';
import { customerNetSpendSql } from '../customer-view';

/** Validated, AND-only segment rules (BE-CUS-40). */
export interface SegmentRules {
  minOrders?: number;
  minSpend?: number;
  lastVisitDays?: number;
  tags?: string[];
  status?: (typeof SEGMENT_STATUSES)[number];
  tierId?: string;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalid(field: string, message: string): never {
  throw new BadRequestException({
    code: 'SEGMENT_RULE_INVALID',
    message,
    details: { field },
  });
}

/**
 * The same checks as `SegmentRulesDto`, for callers that bypass it (MCP, and
 * stored rows from before the DTO was typed). Unknown fields are refused, not
 * ignored: a rule that silently does nothing widens the audience.
 */
export function normalizeSegmentRules(
  input: unknown,
  opts: { loyaltyOn: boolean },
): SegmentRules {
  if (input === null || input === undefined) return {};
  if (typeof input !== 'object' || Array.isArray(input))
    invalid('rules', 'Rules must be an object.');
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!(SEGMENT_RULE_FIELDS as readonly string[]).includes(key)) {
      invalid(key, `Unknown segment rule "${key}".`);
    }
  }
  const L = SEGMENT_RULE_LIMITS;
  const out: SegmentRules = {};
  const present = (k: string) => raw[k] !== undefined && raw[k] !== null;

  if (present('minOrders')) {
    const v = raw.minOrders;
    if (
      typeof v !== 'number' ||
      !Number.isInteger(v) ||
      v < 0 ||
      v > L.minOrdersMax
    ) {
      invalid('minOrders', 'Orders must be a whole number, 0 or more.');
    }
    out.minOrders = v;
  }
  if (present('minSpend')) {
    const v = raw.minSpend;
    if (
      typeof v !== 'number' ||
      !Number.isFinite(v) ||
      v < 0 ||
      v > L.minSpendMax ||
      Math.abs(Math.round(v * 100) - v * 100) > 1e-6
    ) {
      invalid(
        'minSpend',
        'Spend must be an amount, 0 or more, with at most 2 decimals.',
      );
    }
    out.minSpend = v;
  }
  if (present('lastVisitDays')) {
    const v = raw.lastVisitDays;
    if (
      typeof v !== 'number' ||
      !Number.isInteger(v) ||
      v < L.lastVisitDaysMin ||
      v > L.lastVisitDaysMax
    ) {
      invalid(
        'lastVisitDays',
        `Days must be between ${L.lastVisitDaysMin} and ${L.lastVisitDaysMax}.`,
      );
    }
    out.lastVisitDays = v;
  }
  if (present('tags')) {
    const v = raw.tags;
    if (
      !Array.isArray(v) ||
      v.length > L.tagsMax ||
      v.some(
        (t) => typeof t !== 'string' || !t.trim() || t.length > L.tagMaxLength,
      )
    ) {
      invalid('tags', `Tags must be up to ${L.tagsMax} non-empty names.`);
    }
    const tags = [...new Set((v as string[]).map((t) => t.trim()))];
    if (tags.length) out.tags = tags;
  }
  if (present('status')) {
    const v = raw.status;
    if (
      typeof v !== 'string' ||
      !(SEGMENT_STATUSES as readonly string[]).includes(v)
    ) {
      invalid('status', 'Status must be active or inactive.');
    }
    out.status = v as SegmentRules['status'];
  }
  if (present('tierId')) {
    const v = raw.tierId;
    if (!opts.loyaltyOn)
      invalid('tierId', 'Tier rules need loyalty turned on.');
    if (typeof v !== 'string' || !UUID_RE.test(v))
      invalid('tierId', 'Pick a loyalty tier.');
    out.tierId = v;
  }
  return out;
}

/**
 * One SQL that selects the members of a segment (`customer_id`), using the
 * shared net-of-refunds order aggregate (BE-CUS-40). Erased and merged
 * customers are never members; without a status rule only active customers
 * are. `lastVisitDays` counts whole business-time days back from today.
 *
 * `extra` adds conditions on `c` (the customers row), e.g. the campaign
 * audience's `c.status = 'active'`.
 */
export function segmentMembersSql(
  restaurantId: string,
  rules: SegmentRules,
  ctx: { timeZone: string; now: Date; extra?: Prisma.Sql },
): Prisma.Sql {
  const conds: Prisma.Sql[] = [
    Prisma.sql`c.restaurant_id = ${restaurantId}`,
    Prisma.sql`c.merged_into_id IS NULL`,
    Prisma.sql`c.erased_at IS NULL`,
    Prisma.sql`c.status = ${rules.status ?? 'active'}`,
  ];
  if (rules.tags?.length) {
    conds.push(Prisma.sql`c.tags && ${rules.tags}::text[]`);
  }
  if (rules.minOrders !== undefined && rules.minOrders > 0) {
    conds.push(Prisma.sql`COALESCE(a.visits, 0) >= ${rules.minOrders}`);
  }
  if (rules.minSpend !== undefined && rules.minSpend > 0) {
    conds.push(
      Prisma.sql`COALESCE(a.spend_net, 0) >= ${new Prisma.Decimal(rules.minSpend)}`,
    );
  }
  if (rules.lastVisitDays !== undefined) {
    const cutoff = startOfDayInTz(
      addDaysInTz(ctx.now, -rules.lastVisitDays, ctx.timeZone),
      ctx.timeZone,
    );
    conds.push(Prisma.sql`a.last_visit_at >= ${cutoff}`);
  }
  const tierJoin = rules.tierId
    ? Prisma.sql`JOIN loyalty_accounts la ON la.customer_id = c.id
        AND la.restaurant_id = ${restaurantId} AND la.tier_id = ${rules.tierId}`
    : Prisma.empty;
  if (ctx.extra) conds.push(ctx.extra);
  return Prisma.sql`
    SELECT c.id AS customer_id
    FROM customers c
    LEFT JOIN (${customerNetSpendSql(restaurantId, null)}) a ON a.customer_id = c.id
    ${tierJoin}
    WHERE ${Prisma.join(conds, ' AND ')}`;
}
