import { Prisma } from '@prisma/client';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import {
  HQ_TRANSIT_AGEING_BUCKETS,
  type HqOutletLinkDto,
  type HqTransferCurrencyDto,
  type HqTransferOutletDto,
  type HqTransferRowDto,
  type HqTransferState,
  type HqTransferSummaryDto,
  type HqTransitAgeingBucket,
  type HqTransitAgeingDto,
  type HqOversightOutletDto,
} from './dto/hq-oversight.dto';

/**
 * RX-43 — the pure half of HQ transfer oversight: one pass over the brand's
 * transfer headers (what `HqOversightService.transfers` read through
 * `hqScope`) into the summary, the in-transit ageing, per-outlet counts and
 * the list. No I/O, so the parity with each outlet's own transfer list is
 * unit-testable.
 *
 * A transfer counts for an outlet's side only when that outlet is in the
 * caller's reportable scope and the transfer started after it joined the
 * franchise (`dispatched_at`, else `created_at`, ≥ `joined_at`: the RX-37
 * in-transit rule). Values are the source's cost, in the source's currency.
 */

const DEC = (v: Prisma.Decimal.Value | null | undefined) =>
  new Prisma.Decimal(v ?? 0);
const m2 = (d: Prisma.Decimal) =>
  d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2);

const REQUESTED = new Set(['requested', 'approved']);
const IN_TRANSIT = new Set(['in_transit', 'partially_received']);

/** One transfer header as read (raw SQL row). */
export interface HqTransferDbRow {
  id: string;
  business_id: string;
  to_business_id: string;
  status: string;
  document_kind: string;
  challan_number: string | null;
  invoice_number: string | null;
  created_at: Date;
  dispatched_at: Date | null;
  closed_at: Date | null;
  value_sent: Prisma.Decimal | string | null;
  value_received: Prisma.Decimal | string | null;
  value_short: Prisma.Decimal | string | null;
  value_excess: Prisma.Decimal | string | null;
  value_damaged: Prisma.Decimal | string | null;
  /** Σ lines (sent − received − damaged, ≥ 0) × dispatched unit cost. */
  remaining_value: Prisma.Decimal | string | null;
  /** Closed with a short, excess or damaged quantity on some line. */
  discrepancy: boolean;
  line_count: number;
}

/** An outlet of the caller's reportable scope, as the aggregation needs it. */
export interface HqTransferOutletCtx extends HqOversightOutletDto {
  timeZone: string;
  /** ML-1: HQ reads nothing at the outlet before this. */
  visibleFrom: Date;
  /** Start of the received/discrepancy window on its clock. */
  since: Date;
}

/** Any party to a listed transfer (in scope or not): name only + its clock. */
export interface HqTransferParty {
  name: string;
  kind: string;
  currency: string;
  timeZone: string;
}

export function transitAgeingBucket(days: number): HqTransitAgeingBucket {
  if (days <= 2) return 'd0_2';
  if (days <= 7) return 'd3_7';
  if (days <= 14) return 'd8_14';
  return 'd15_plus';
}

/** Whole calendar days from `from` to `to` (`YYYY-MM-DD`). */
function calendarDays(from: string, to: string): number {
  const at = (k: string) =>
    Date.UTC(
      Number(k.slice(0, 4)),
      Number(k.slice(5, 7)) - 1,
      Number(k.slice(8, 10)),
    );
  return Math.round((at(to) - at(from)) / 86_400_000);
}

interface Classified {
  row: HqTransferDbRow;
  src: HqTransferOutletCtx | null;
  dst: HqTransferOutletCtx | null;
  requested: boolean;
  inTransit: boolean;
  /** Closed inside the window of a counted side. */
  received: boolean;
  days: number | null;
  currency: string;
}

export interface HqTransfersAggregate {
  summary: HqTransferSummaryDto;
  currencies: HqTransferCurrencyDto[];
  outlets: HqTransferOutletDto[];
  transfers: HqTransferRowDto[];
  total: number;
}

export function aggregateHqTransfers(input: {
  rows: readonly HqTransferDbRow[];
  outlets: readonly HqTransferOutletCtx[];
  parties: ReadonlyMap<string, HqTransferParty>;
  money: boolean;
  now: Date;
  state: HqTransferState;
  limit: number;
  offset: number;
}): HqTransfersAggregate {
  const { money, now } = input;
  const byId = new Map(input.outlets.map((o) => [o.businessId, o]));
  const counted = (id: string, row: HqTransferDbRow) => {
    const o = byId.get(id);
    if (!o) return null;
    const anchor = row.dispatched_at ?? row.created_at;
    return anchor >= o.visibleFrom ? o : null;
  };

  const items: Classified[] = [];
  for (const row of input.rows) {
    const src = counted(row.business_id, row);
    const dst = counted(row.to_business_id, row);
    if (!src && !dst) continue;
    const requested = REQUESTED.has(row.status);
    const inTransit = IN_TRANSIT.has(row.status);
    const received =
      row.status === 'received' &&
      !!row.closed_at &&
      ((!!dst && row.closed_at >= dst.since) ||
        (!!src && row.closed_at >= src.since));
    if (!requested && !inTransit && !received) continue;
    let days: number | null = null;
    if (inTransit && row.dispatched_at) {
      const tz =
        dst?.timeZone ??
        input.parties.get(row.to_business_id)?.timeZone ??
        'UTC';
      days = Math.max(
        0,
        calendarDays(
          formatDateOnlyInTz(row.dispatched_at, tz),
          formatDateOnlyInTz(now, tz),
        ),
      );
    }
    const currency =
      src?.currency ?? input.parties.get(row.business_id)?.currency ?? 'INR';
    items.push({
      row,
      src,
      dst,
      requested,
      inTransit,
      received,
      days,
      currency,
    });
  }

  // ── Per outlet ──────────────────────────────────────────────────────
  const outlets: HqTransferOutletDto[] = input.outlets.map((o) => {
    let requested = 0;
    let awaitingDispatch = 0;
    let inTransitIn = 0;
    let inTransitOut = 0;
    let inValue = DEC(0);
    let outValue = DEC(0);
    let oldest: number | null = null;
    let received = 0;
    let discrepancies = 0;
    let receivedValue = DEC(0);
    let short = DEC(0);
    let excess = DEC(0);
    let damaged = DEC(0);
    for (const it of items) {
      const isSrc = it.src?.businessId === o.businessId;
      const isDst = it.dst?.businessId === o.businessId;
      if (!isSrc && !isDst) continue;
      const r = it.row;
      // Values are the source's cost in the source's currency: an outlet's
      // row adds only those in its own currency (the per-currency totals
      // below carry every transfer).
      const add = (sum: Prisma.Decimal, v: Prisma.Decimal.Value | null) =>
        it.currency === o.currency ? sum.plus(DEC(v)) : sum;
      if (r.status === 'requested') requested += 1;
      if (r.status === 'approved' && isSrc) awaitingDispatch += 1;
      if (it.inTransit && isDst) {
        inTransitIn += 1;
        inValue = add(inValue, r.remaining_value);
        if (it.days !== null && (oldest === null || it.days > oldest)) {
          oldest = it.days;
        }
      }
      if (it.inTransit && isSrc) {
        inTransitOut += 1;
        outValue = add(outValue, r.remaining_value);
      }
      if (
        isDst &&
        r.status === 'received' &&
        r.closed_at &&
        r.closed_at >= o.since
      ) {
        received += 1;
        receivedValue = add(receivedValue, r.value_received);
        if (r.discrepancy) discrepancies += 1;
        short = add(short, r.value_short);
        excess = add(excess, r.value_excess);
        damaged = add(damaged, r.value_damaged);
      }
    }
    const v = (d: Prisma.Decimal) => (money ? m2(d) : null);
    return {
      businessId: o.businessId,
      name: o.name,
      kind: o.kind,
      currency: o.currency,
      coverage: o.coverage,
      graceUntil: o.graceUntil,
      link: o.link,
      requested,
      awaitingDispatch,
      inTransitIn,
      inTransitInValue: v(inValue),
      inTransitOut,
      inTransitOutValue: v(outValue),
      oldestInTransitDays: oldest,
      received,
      receivedValue: v(receivedValue),
      discrepancies,
      shortValue: v(short),
      excessValue: v(excess),
      damagedValue: v(damaged),
    };
  });

  // ── Summary and per currency (each transfer once) ───────────────────
  const ageCount = new Map<HqTransitAgeingBucket, number>();
  const cur = new Map<
    string,
    {
      inTransit: number;
      value: Prisma.Decimal;
      age: Map<HqTransitAgeingBucket, { n: number; v: Prisma.Decimal }>;
      received: Prisma.Decimal;
      short: Prisma.Decimal;
      excess: Prisma.Decimal;
      damaged: Prisma.Decimal;
    }
  >();
  const curOf = (c: string) => {
    let e = cur.get(c);
    if (!e) {
      e = {
        inTransit: 0,
        value: DEC(0),
        age: new Map(),
        received: DEC(0),
        short: DEC(0),
        excess: DEC(0),
        damaged: DEC(0),
      };
      cur.set(c, e);
    }
    return e;
  };
  const summary = { requested: 0, inTransit: 0, received: 0, discrepancies: 0 };
  for (const it of items) {
    const r = it.row;
    if (it.requested) summary.requested += 1;
    if (it.inTransit) {
      summary.inTransit += 1;
      const b = transitAgeingBucket(it.days ?? 0);
      ageCount.set(b, (ageCount.get(b) ?? 0) + 1);
      const e = curOf(it.currency);
      e.inTransit += 1;
      e.value = e.value.plus(DEC(r.remaining_value));
      const a = e.age.get(b) ?? { n: 0, v: DEC(0) };
      a.n += 1;
      a.v = a.v.plus(DEC(r.remaining_value));
      e.age.set(b, a);
    }
    if (it.received) {
      summary.received += 1;
      if (r.discrepancy) summary.discrepancies += 1;
      const e = curOf(it.currency);
      e.received = e.received.plus(DEC(r.value_received));
      e.short = e.short.plus(DEC(r.value_short));
      e.excess = e.excess.plus(DEC(r.value_excess));
      e.damaged = e.damaged.plus(DEC(r.value_damaged));
    }
  }
  const ageing: HqTransitAgeingDto[] = HQ_TRANSIT_AGEING_BUCKETS.map(
    (bucket) => ({
      bucket,
      count: ageCount.get(bucket) ?? 0,
      value: null,
    }),
  );
  const currencies: HqTransferCurrencyDto[] = money
    ? [...cur.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, e]) => ({
          currency,
          inTransit: e.inTransit,
          inTransitValue: m2(e.value),
          ageing: HQ_TRANSIT_AGEING_BUCKETS.map((bucket) => ({
            bucket,
            count: e.age.get(bucket)?.n ?? 0,
            value: m2(e.age.get(bucket)?.v ?? DEC(0)),
          })),
          receivedValue: m2(e.received),
          shortValue: m2(e.short),
          excessValue: m2(e.excess),
          damagedValue: m2(e.damaged),
        }))
    : [];

  // ── The list ────────────────────────────────────────────────────────
  const inList = (it: Classified): boolean => {
    switch (input.state) {
      case 'requested':
        return it.requested;
      case 'in_transit':
        return it.inTransit;
      case 'received':
        return it.received;
      case 'discrepancy':
        return it.received && it.row.discrepancy;
      default:
        return it.requested || it.inTransit;
    }
  };
  const listed = items.filter(inList);
  const closedList =
    input.state === 'received' || input.state === 'discrepancy';
  listed.sort((a, b) => {
    if (closedList) {
      const d =
        (b.row.closed_at?.getTime() ?? 0) - (a.row.closed_at?.getTime() ?? 0);
      return d || a.row.id.localeCompare(b.row.id);
    }
    const at = (x: Classified) =>
      (x.row.dispatched_at ?? x.row.created_at).getTime();
    return at(a) - at(b) || a.row.id.localeCompare(b.row.id);
  });
  const party = (id: string) => {
    const o = byId.get(id);
    const p = input.parties.get(id);
    return {
      businessId: id,
      name: o?.name ?? p?.name ?? '',
      kind: o?.kind ?? p?.kind ?? 'store',
    };
  };
  const linkOf = (o: HqTransferOutletCtx | null): HqOutletLinkDto | null =>
    o?.link ?? null;
  const transfers = listed
    .slice(input.offset, input.offset + input.limit)
    .map((it): HqTransferRowDto => {
      const r = it.row;
      const v = (x: Prisma.Decimal.Value | null) => (money ? m2(DEC(x)) : null);
      const openAt = it.requested
        ? (linkOf(it.src) ?? linkOf(it.dst))
        : (linkOf(it.dst) ?? linkOf(it.src));
      return {
        id: r.id,
        status: r.status,
        from: party(r.business_id),
        to: party(r.to_business_id),
        documentKind: r.document_kind,
        documentNumber:
          r.document_kind === 'invoice'
            ? (r.invoice_number ?? null)
            : (r.challan_number ?? null),
        createdAt: r.created_at.toISOString(),
        dispatchedAt: r.dispatched_at?.toISOString() ?? null,
        closedAt: r.closed_at?.toISOString() ?? null,
        daysInTransit: it.days,
        ageing: it.days === null ? null : transitAgeingBucket(it.days),
        lineCount: Number(r.line_count),
        discrepancy: r.status === 'received' && r.discrepancy,
        currency: it.currency,
        valueSent: it.requested ? null : v(r.value_sent),
        valueInTransit: it.inTransit ? v(r.remaining_value) : null,
        valueShort: it.received ? v(r.value_short) : null,
        valueExcess: it.received ? v(r.value_excess) : null,
        valueDamaged: it.received ? v(r.value_damaged) : null,
        openAt,
      };
    });

  return {
    summary: { ...summary, ageing },
    currencies,
    outlets,
    transfers,
    total: listed.length,
  };
}
