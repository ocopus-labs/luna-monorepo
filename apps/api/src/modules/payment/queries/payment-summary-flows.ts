import { Prisma } from '@prisma/client';
import {
  NON_MONEY_PAYMENT_METHODS,
  ORDER_PAYMENT_METHODS,
  RECEIVED_PAYMENT_STATUSES,
  isNonMoneyMethod,
} from '@ocopus/domain';
import type { PaymentMethod } from '../interfaces';
import { toMinorUnits } from '../payment-summary';
import type { PaymentQueryDeps } from './queries.types';

/**
 * UI-4d — where the period's money came from and how it was paid, for the
 * Payments page: money received (the summary's `gross` rule: completed,
 * partly or fully refunded since; never return credit or on account; never
 * a UPI payment marked not received) grouped by the order's sales channel
 * and the payment method, with the UPI still to verify (a till took it
 * offline on a static QR) as its own figure. Cash basis like the rest of the
 * summary: the window is the payment's own time, not the invoice's tax
 * point (nothing here is a sale or a GST figure). One currency, the
 * business's. Reads only; scoped by `business_id` on both tables.
 */

/** The order channels a payment can come through. */
export const PAYMENT_CHANNELS = [
  'counter',
  'dine_in',
  'takeaway',
  'delivery',
  'table_qr',
  'online',
  'apps',
  'appointment',
  'service',
  'other',
] as const;
export type PaymentChannel = (typeof PAYMENT_CHANNELS)[number];

export interface PaymentFlowScope {
  businessId: string;
  window: { gte: Date; lt: Date };
  currency: string;
}

/** One grouped row of the statement. */
export interface PaymentFlowRow {
  source: string | null;
  type: string | null;
  method: string;
  unverified: boolean;
  count: number;
  amount: Prisma.Decimal | string | number | null;
}

export interface PaymentChannelFlow {
  channel: PaymentChannel;
  method: PaymentMethod;
  count: number;
  /** Money received, major units. */
  amount: number;
  /** Of `amount`: UPI taken offline that nobody has checked yet. */
  toVerify: number;
}

export interface PaymentFlows {
  byChannel: PaymentChannelFlow[];
  toVerify: { count: number; amount: number };
}

/** The order's channel: how it came in (QR, online, apps) else its type. */
export function channelOf(
  source: string | null,
  type: string | null,
): PaymentChannel {
  if (source === 'customer_qr') return 'table_qr';
  if (source === 'online') return 'online';
  if (source === 'aggregator') return 'apps';
  if (source === 'appointment') return 'appointment';
  const t = type ?? '';
  return (PAYMENT_CHANNELS as readonly string[]).includes(t)
    ? (t as PaymentChannel)
    : 'other';
}

const methodOf = (method: string): PaymentMethod =>
  (ORDER_PAYMENT_METHODS as readonly string[]).includes(method)
    ? (method as PaymentMethod)
    : 'other';

/** The statement: money received in the window, by channel, method and UPI state. */
export function paymentFlowSql(s: PaymentFlowScope): Prisma.Sql {
  return Prisma.sql`
    SELECT o.order_source AS source, o.order_type AS type, p.method,
           (p.method = 'upi' AND p.verification IS NOT DISTINCT FROM 'unverified') AS unverified,
           COUNT(*)::int AS count, COALESCE(SUM(p.amount), 0) AS amount
      FROM payments p
      JOIN orders o ON o.id = p.order_id AND o.business_id = p.business_id
     WHERE p.business_id = ${s.businessId}
       AND p.deleted_at IS NULL
       AND p.created_at >= ${s.window.gte} AND p.created_at < ${s.window.lt}
       AND p.currency = ${s.currency}
       AND p.status IN (${Prisma.join([...RECEIVED_PAYMENT_STATUSES])})
       AND p.method NOT IN (${Prisma.join([...NON_MONEY_PAYMENT_METHODS])})
       AND p.verification IS DISTINCT FROM 'disputed'
     GROUP BY 1, 2, 3, 4`;
}

/** Fold the grouped rows (pure; minor units inside, major units out). */
export function foldPaymentFlows(
  rows: readonly PaymentFlowRow[],
): PaymentFlows {
  const cells = new Map<
    string,
    {
      channel: PaymentChannel;
      method: PaymentMethod;
      count: number;
      minor: number;
      verify: number;
    }
  >();
  let verifyCount = 0;
  let verifyMinor = 0;
  for (const r of rows) {
    // The gross fold's own rule (it also covers the refund-only methods), so
    // the channel split can never count a row gross leaves out.
    if (isNonMoneyMethod(r.method)) continue;
    const channel = channelOf(r.source, r.type);
    const method = methodOf(r.method);
    const key = `${channel}|${method}`;
    const cell = cells.get(key) ?? {
      channel,
      method,
      count: 0,
      minor: 0,
      verify: 0,
    };
    const minor = toMinorUnits(r.amount);
    cell.count += r.count;
    cell.minor += minor;
    if (r.unverified) {
      cell.verify += minor;
      verifyCount += r.count;
      verifyMinor += minor;
    }
    cells.set(key, cell);
  }
  const byChannel = [...cells.values()]
    .filter((c) => c.count > 0)
    .sort(
      (a, b) =>
        b.minor - a.minor ||
        a.channel.localeCompare(b.channel) ||
        a.method.localeCompare(b.method),
    )
    .map((c) => ({
      channel: c.channel,
      method: c.method,
      count: c.count,
      amount: c.minor / 100,
      toVerify: c.verify / 100,
    }));
  return {
    byChannel,
    toVerify: { count: verifyCount, amount: verifyMinor / 100 },
  };
}

/** Run the statement for one summary window. */
export async function paymentFlows(
  deps: PaymentQueryDeps,
  scope: PaymentFlowScope,
): Promise<PaymentFlows> {
  const rows = await deps.prisma.$queryRaw<PaymentFlowRow[]>(
    paymentFlowSql(scope),
  );
  return foldPaymentFlows(rows);
}
