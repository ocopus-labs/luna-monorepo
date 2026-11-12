/**
 * The brand seed's two brand schemes, and its month close.
 *
 * Schemes: a festive week (10 % off women's ethnic wear) that ran 24–15
 * days ago, and a 5 % bill tier over ₹5,000 running for the last 4 days and
 * on. A scheme applies at the till by its live state, so each is switched
 * on at the start of its first day (every bill quoted while one runs) and
 * the festive one off after its last; then the dates go on its own row.
 *
 * Close: the last full month inside the history, closed at every outlet
 * (RX-45 lock) after its checklist's rebuild and outbox checks are clean.
 */
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { ctxDay, onDay, type Ctx } from './context';
import { DAY_MS } from './time-shift';
import type { Wired } from './extras-wiring';

const dateOnly = (key: string) => new Date(`${key}T00:00:00Z`);

async function womenCategory(ctx: Ctx): Promise<string[]> {
  const row = await ctx.prisma.catalogCategory.findFirst({
    where: { catalog: { franchiseId: ctx.spec.franchise.id }, name: 'Women' },
    select: { id: true },
  });
  return row ? [row.id] : [];
}

async function datePromotion(
  ctx: Ctx,
  id: string,
  window: { from: string; to: string },
): Promise<void> {
  await ctx.prisma.promotion.updateMany({
    where: { id, franchiseId: ctx.spec.franchise.id },
    data: { startsOn: dateOnly(window.from), endsOn: dateOnly(window.to) },
  });
}

export function queueSchemes(ctx: Ctx, w: Wired): void {
  const fid = ctx.spec.franchise.id;
  const by = ctx.owner.id;
  const festive: { id?: string } = {};
  onDay(ctx, 24, async () => {
    const row = await w.promotions.createForFranchise(
      fid,
      {
        name: 'Festive Ethnic Week: 10% off women’s ethnic wear',
        kind: 'percent_off',
        target: { categoryIds: await womenCategory(ctx) },
        value: 10,
        stackable: false,
        active: true,
      } as never,
      by,
    );
    festive.id = row.id;
    ctx.quoteAll = true;
  });
  onDay(ctx, 14, async () => {
    if (!festive.id) return;
    await w.promotions.updateForFranchise(
      fid,
      festive.id,
      { active: false },
      by,
    );
    await datePromotion(ctx, festive.id, {
      from: ctxDay(ctx, 24),
      to: ctxDay(ctx, 15),
    });
    ctx.quoteAll = false;
  });
  onDay(ctx, 4, async () => {
    const row = await w.promotions.createForFranchise(
      fid,
      {
        name: 'Season Sale: 5% off bills over ₹5,000',
        kind: 'bill_tier',
        tiers: [{ minSubtotal: 5000, type: 'percentage', value: 5 }],
        stackable: true,
        active: true,
      } as never,
      by,
    );
    const ends = formatDateOnlyInTz(
      new Date(Date.now() + 10 * DAY_MS),
      ctx.spec.tz,
    );
    await datePromotion(ctx, row.id, { from: ctxDay(ctx, 4), to: ends });
    ctx.quoteAll = true;
  });
}

/** `YYYY-MM` of the last month that ends before today and starts in the history. */
export function lastFullMonth(ctx: Ctx): string | null {
  const first = ctxDay(ctx, ctx.spec.historyDays);
  const [y, m] = ctxDay(ctx, 0).slice(0, 7).split('-').map(Number);
  const prev =
    m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  return `${prev}-01` >= first ? prev : null;
}

/** The last full month inside the history, closed at every outlet. */
export async function closeLastMonth(ctx: Ctx, w: Wired): Promise<void> {
  const month = lastFullMonth(ctx);
  if (!month) return;
  for (const id of ctx.ids) {
    const list = await w.closes.checklist(id, month);
    const status = (key: string) =>
      list.checks.find((c) => c.key === key)?.status;
    const dirty = ['rebuild', 'outbox'].filter((k) => status(k) !== 'ok');
    if (dirty.length) {
      throw new Error(
        `month close ${month} of ${id}: ${dirty.join(', ')} not clean`,
      );
    }
    await w.closes.close(
      id,
      { month, confirmGstMissing: status('gst_returns') === 'warning' },
      { userId: ctx.owner.id },
    );
  }
  ctx.lap(`month ${month} closed at every outlet`);
}
