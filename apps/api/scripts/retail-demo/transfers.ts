/**
 * Moving stock through `TransferService` (request → approve → dispatch →
 * receive): delivery challans on one GSTIN, branch transfer invoices
 * between GSTINs (RX-11), a received transfer with one damaged and one short
 * line, store to store, one in transit, one request awaiting the source.
 */
import { sizeWeight, type Rng } from './data';
import {
  actor,
  atTime,
  chunk,
  ctxDay,
  oid,
  outletOf,
  onDay,
  stockByVariant,
  type Ctx,
  type StoreState,
  type Variant,
} from './context';
import { istAt } from './time-shift';
import { depth } from './purchasing';
import type { DemoOutlet, LaterTransfer } from './spec';

export interface TransferPlan {
  from: DemoOutlet;
  to: DemoOutlet;
  lines: Array<{ v: Variant; qty: number }>;
  key: string;
  stage: LaterTransfer['stage'];
  note?: string;
}

const managerOf = (ctx: Ctx, o: DemoOutlet) =>
  actor(ctx, ctx.spec.outletTeam(o).manager, 'manager');

export async function transfer(ctx: Ctx, t: TransferPlan): Promise<void> {
  const { svc } = ctx;
  const src = oid(ctx, t.from.key);
  const dst = oid(ctx, t.to.key);
  const { transfer: row } = await svc.transfers.create(
    dst,
    {
      fromBusinessId: src,
      toBusinessId: dst,
      lines: t.lines.map((l) => ({
        catalogItemId: l.v.itemId,
        variantId: l.v.id,
        qty: l.qty,
      })),
      note: t.note,
      idempotencyKey: `${t.key}-req`,
    },
    managerOf(ctx, t.to),
  );
  if (t.stage === 'requested') return;
  const srcMgr = managerOf(ctx, t.from);
  await svc.transfers.approve(
    src,
    row.id,
    { idempotencyKey: `${t.key}-ap` },
    srcMgr,
  );
  await svc.transfers.dispatch(
    src,
    row.id,
    { idempotencyKey: `${t.key}-dis` },
    srcMgr,
  );
  if (t.stage === 'in_transit') return;
  await receiveTransfer(ctx, {
    to: t.to,
    id: row.id,
    key: t.key,
    discrepancy: t.stage === 'discrepancy',
  });
}

/** A received line: on a discrepancy the first is damaged, the second short. */
function receivedLine(discrepancy: boolean) {
  return (l: { id: string; qtySent: unknown }, i: number) => {
    const qty = Number(l.qtySent);
    if (discrepancy && i === 0) {
      return { lineId: l.id, qtyReceived: qty - 1, qtyDamaged: 1 };
    }
    if (discrepancy && i === 1) return { lineId: l.id, qtyReceived: qty - 1 };
    return { lineId: l.id, qtyReceived: qty };
  };
}

/** Receive what was sent and close the transfer. */
export async function receiveTransfer(
  ctx: Ctx,
  t: { to: DemoOutlet; id: string; key: string; discrepancy: boolean },
): Promise<void> {
  const dst = oid(ctx, t.to.key);
  const sent = (await ctx.svc.transfers.get(dst, t.id, 'manager')).lines;
  await ctx.svc.transfers.receive(
    dst,
    t.id,
    {
      idempotencyKey: `${t.key}-rcv`,
      close: true,
      lines: sent
        .map(receivedLine(t.discrepancy))
        .filter((x) => x.qtyReceived > 0 || (x.qtyDamaged ?? 0) > 0),
    },
    managerOf(ctx, t.to),
  );
}

/** The DC's opening stock to every store it supplies. */
export async function seedInitialTransfers(
  ctx: Ctx,
  variants: Variant[],
  r: Rng,
): Promise<void> {
  const { spec } = ctx;
  const day = ctxDay(ctx, spec.historyDays + 6);
  // What the DC holds, less two of each kept back for later top-ups.
  const left = await stockByVariant(ctx.prisma, oid(ctx, ctx.dc.key));
  const stores = ctx.stores.filter((o) => !spec.directBuy.includes(o.key));
  const share = (store: DemoOutlet) => (v: Variant) => {
    const want = Math.max(
      1,
      Math.round(
        3.4 * depth(ctx) * sizeWeight(v.size) * store.weight + r.next() * 0.6,
      ),
    );
    const qty = Math.min(want, Math.max(0, (left.get(v.id) ?? 0) - 2));
    left.set(v.id, (left.get(v.id) ?? 0) - qty);
    return { v, qty };
  };
  await atTime(ctx, istAt(day, 10), async () => {
    for (const store of stores) {
      const lines = variants.map(share(store)).filter((l) => l.qty > 0);
      for (const [i, part] of chunk(lines, 200).entries()) {
        await transfer(ctx, {
          from: ctx.dc,
          to: store,
          lines: part,
          key: `${spec.prefix}-open-${store.key}-${i}`,
          stage: 'received',
          note: 'Season opening stock',
        });
      }
    }
  });
}

/** What a store should hold of a variant after a top-up (by size curve). */
const shelf = (ctx: Ctx, store: DemoOutlet, v: Variant) =>
  Math.max(1, Math.round(3 * depth(ctx) * sizeWeight(v.size) * store.weight));

/** One store's top-up from the DC: what it's short of, as far as the DC has. */
async function topUp(
  ctx: Ctx,
  store: StoreState,
  dc: { stock: Map<string, number>; variants: Variant[]; daysAgo: number },
): Promise<void> {
  const lines = dc.variants
    .map((v) => {
      const short = shelf(ctx, store.outlet, v) - (store.stock.get(v.id) ?? 0);
      const qty = Math.min(short, Math.floor((dc.stock.get(v.id) ?? 0) - 2));
      return { v, qty };
    })
    .filter((l) => l.qty > 0);
  for (const l of lines)
    dc.stock.set(l.v.id, (dc.stock.get(l.v.id) ?? 0) - l.qty);
  for (const [i, part] of chunk(lines, 200).entries()) {
    await transfer(ctx, {
      from: ctx.dc,
      to: store.outlet,
      lines: part,
      key: `${ctx.spec.prefix}-repl-${store.outlet.key}-${dc.daysAgo}-${i}`,
      stage: 'received',
      note: 'Weekly replenishment from the DC',
    });
  }
  store.stock = await stockByVariant(ctx.prisma, store.id);
}

/** The DC tops every store it supplies up, every `replenishEveryDays`. */
export function queueReplenishment(ctx: Ctx, variants: Variant[]): void {
  const every = ctx.spec.replenishEveryDays;
  if (!every) return;
  for (let d = ctx.spec.historyDays - every; d >= 1; d -= every) {
    onDay(ctx, d, async () => {
      const stock = await stockByVariant(ctx.prisma, oid(ctx, ctx.dc.key));
      const stores = (ctx.states ?? []).filter(
        (st) => !ctx.spec.directBuy.includes(st.outlet.key),
      );
      for (const st of stores)
        await topUp(ctx, st, { stock, variants, daysAgo: d });
    });
  }
}

/** The lines of a later transfer, capped at what the source still holds. */
async function laterLines(
  ctx: Ctx,
  t: LaterTransfer,
  variants: Variant[],
): Promise<Array<{ v: Variant; qty: number }>> {
  const onHand = await stockByVariant(ctx.prisma, oid(ctx, t.from));
  const sized = (v: Variant) =>
    !t.sizes || (v.size !== undefined && t.sizes.includes(v.size));
  return variants
    .filter((v) => ctx.spec.styles[v.styleIdx].id === t.styleId && sized(v))
    .map((v) => ({
      v,
      qty: Math.min(t.qty, Math.floor(onHand.get(v.id) ?? 0)),
    }))
    .filter((l) => l.qty > 0);
}

export async function seedLaterTransfers(
  ctx: Ctx,
  variants: Variant[],
): Promise<void> {
  for (const t of ctx.spec.laterTransfers) {
    const lines = await laterLines(ctx, t, variants);
    if (!lines.length) continue;
    const run = () =>
      transfer(ctx, {
        from: outletOf(ctx, t.from),
        to: outletOf(ctx, t.to),
        lines,
        key: t.key,
        stage: t.stage,
        note: t.note,
      });
    if (!t.at) {
      await run();
      continue;
    }
    const day = ctxDay(ctx, t.at.daysAgo);
    await atTime(ctx, istAt(day, t.at.hh, t.at.mm ?? 0), run);
  }
}
