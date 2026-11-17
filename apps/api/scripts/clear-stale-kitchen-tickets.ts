/**
 * CQ-23 (CE-4): one-time clear of stale kitchen tickets.
 *
 * Before CQ-23 a paid takeaway never closed by itself, so kitchen screens
 * kept every counter sale from days ago ("6 tickets, oldest 9 h 55 min").
 * This marks each stale ticket **kitchen done**, exactly what the KDS
 * Complete does (`PATCH …/status {status:'serving'}`): every live line is
 * served, `timestamps.servingAt` is stamped, the order's trail and the audit
 * log get a row (`order.serving`, `details.trigger = 'stale_kitchen_clear'`).
 * It never closes, cancels or refunds anything and touches no money, stock or
 * table (`serving` never frees a table; QA P0-1). A paid takeaway it leaves
 * at `serving` is then closed by the API's settled-order sweep through the
 * normal locked settle-close (loyalty, audit, everything), within a minute.
 * An unpaid one stays open on the till with its bill (#234).
 *
 * Stale = an accepted open order of a kitchen-flow type (not counter or
 * service), `active`/`preparing`/`ready`, created before the cutoff, with a
 * kitchen line (not ready to serve) still not served: what the kitchen screen
 * shows. Each order is re-checked under its row lock, so a ticket the kitchen
 * finished meanwhile is skipped. Idempotent: a cleared ticket is `serving`.
 *
 * **Dry run by default**: prints counts per business slug and per
 * type/payment, changes nothing. `--apply` writes. Prints slugs and counts
 * only; never ids, names or contact details. The last line is a JSON summary.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' pnpm --filter api exec \
 *     ts-node -r tsconfig-paths/register --transpile-only \
 *     scripts/clear-stale-kitchen-tickets.ts [--hours 12 | --before <ISO>] [--business <slug>] [--apply]
 */
import 'reflect-metadata';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { DIRECT_FLOW_ORDER_TYPES } from '@ocopus/domain';

const STALE_STATUSES = ['active', 'preparing', 'ready'];
const TRIGGER = 'stale_kitchen_clear';
const REASON = 'CQ-23: stale kitchen ticket cleared (kitchen done)';

interface Line {
  status?: string;
  readyToServe?: boolean | null;
}

const onBoard = (l: Line) =>
  l.readyToServe !== true && l.status !== 'cancelled' && l.status !== 'served';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function cutoffOf(now: Date): Date {
  const before = arg('before');
  if (before) {
    const at = new Date(before);
    if (!Number.isFinite(at.getTime()))
      throw new Error('--before must be an ISO time');
    return at;
  }
  const hours = Number(arg('hours') ?? 12);
  if (!Number.isFinite(hours) || hours < 1)
    throw new Error('--hours must be 1 or more');
  return new Date(now.getTime() - hours * 3_600_000);
}

interface Candidate {
  id: string;
  business_id: string;
  slug: string;
  order_type: string | null;
  payment_status: string;
}

async function candidates(
  prisma: PrismaClient,
  cutoff: Date,
  slug: string | undefined,
): Promise<Candidate[]> {
  return prisma.$queryRaw<Candidate[]>`
    SELECT o.id, o.business_id, b.slug, o.order_type, o.payment_status
    FROM orders o JOIN businesses b ON b.id = o.business_id
    WHERE o.deleted_at IS NULL
      AND o.status = ANY(${STALE_STATUSES}::text[])
      AND (o.order_type IS NULL OR o.order_type <> ALL(${[...DIRECT_FLOW_ORDER_TYPES]}::text[]))
      AND o.created_at < ${cutoff}
      ${slug ? Prisma.sql`AND b.slug = ${slug}` : Prisma.empty}
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) li
        WHERE COALESCE((li->>'readyToServe')::boolean, false) = false
          AND COALESCE(li->>'status', 'pending') NOT IN ('cancelled', 'served'))
    ORDER BY b.slug, o.created_at`;
}

interface LockedTicket {
  status: string;
  orderNumber: string;
  createdAt: Date;
  items: unknown;
  timestamps: unknown;
  auditTrail: unknown;
}

/** Still a stale ticket under the lock (the kitchen may have finished it meanwhile). */
function stillStale(
  order: LockedTicket | null,
  cutoff: Date,
): order is LockedTicket {
  if (!order || !STALE_STATUSES.includes(order.status)) return false;
  if (order.createdAt >= cutoff) return false;
  return linesOf(order).some(onBoard);
}

const linesOf = (order: LockedTicket): Line[] =>
  (Array.isArray(order.items) ? order.items : []) as Line[];

/** What kitchen done writes, as the KDS Complete (`status-apply.ts` moveLines/stampDone). */
function kitchenDoneData(order: LockedTicket, now: string) {
  const served = linesOf(order).map((l) =>
    l.status === 'cancelled' ? l : { ...l, status: 'served' },
  );
  const trail: unknown[] = Array.isArray(order.auditTrail)
    ? [...(order.auditTrail as unknown[])]
    : [];
  trail.push({
    action: 'order.status_serving',
    performedBy: 'system',
    performedAt: now,
    details: { reason: REASON, previousStatus: order.status, trigger: TRIGGER },
  });
  return {
    status: 'serving',
    items: served as unknown as Prisma.InputJsonValue,
    timestamps: {
      ...((order.timestamps ?? {}) as Record<string, unknown>),
      servingAt: now,
    } as Prisma.InputJsonValue,
    auditTrail: trail as Prisma.InputJsonValue[],
  };
}

/** Kitchen done on one order, under its row lock; false when it no longer qualifies. */
async function clearOne(
  prisma: PrismaClient,
  c: Candidate,
  cutoff: Date,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM orders WHERE id = ${c.id} AND business_id = ${c.business_id} FOR UPDATE`;
    const order = await tx.order.findFirst({
      where: { id: c.id, businessId: c.business_id, deletedAt: null },
      select: {
        status: true,
        orderNumber: true,
        createdAt: true,
        items: true,
        timestamps: true,
        auditTrail: true,
      },
    });
    if (!stillStale(order, cutoff)) return false;
    await tx.order.updateMany({
      where: { id: c.id, businessId: c.business_id },
      data: kitchenDoneData(order, new Date().toISOString()),
    });
    await tx.auditLog.create({
      data: {
        businessId: c.business_id,
        userId: null,
        action: 'order.serving',
        resource: 'order',
        resourceId: c.id,
        details: {
          orderNumber: order.orderNumber,
          reason: REASON,
          trigger: TRIGGER,
          previousStatus: order.status,
        },
      },
    });
    return true;
  });
}

function tally(
  rows: Candidate[],
  key: (r: Candidate) => string,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[key(r)] = (out[key(r)] ?? 0) + 1;
  return out;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const now = new Date();
  const cutoff = cutoffOf(now);
  const slug = arg('business');
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const rows = await candidates(prisma, cutoff, slug);
    console.log(
      `${apply ? 'APPLY' : 'DRY RUN'}: ${rows.length} stale kitchen ticket(s) created before ${cutoff.toISOString()}`,
    );
    const bySlug = tally(rows, (r) => r.slug);
    for (const [s, n] of Object.entries(bySlug)) console.log(`  ${s}: ${n}`);
    const byKind = tally(
      rows,
      (r) => `${r.order_type ?? '-'}/${r.payment_status}`,
    );
    console.log('by type/payment:');
    for (const [k, n] of Object.entries(byKind).sort())
      console.log(`  ${k}: ${n}`);
    let cleared = 0;
    let skipped = 0;
    if (apply) {
      for (const r of rows) {
        if (await clearOne(prisma, r, cutoff)) cleared += 1;
        else skipped += 1;
      }
      console.log(
        `cleared: ${cleared}, skipped (changed meanwhile): ${skipped}`,
      );
    } else {
      console.log('Nothing written. Run again with --apply to clear these.');
    }
    console.log(
      JSON.stringify({
        mode: apply ? 'apply' : 'dry-run',
        cutoff: cutoff.toISOString(),
        candidates: rows.length,
        businesses: Object.keys(bySlug).length,
        cleared,
        skipped,
      }),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    'failed:',
    error instanceof Error ? error.message : 'unknown error',
  );
  process.exit(1);
});
