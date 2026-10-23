/**
 * In-memory stand-in for the Prisma slice platform billing touches
 * (subscriptions, plans, businesses, trial grants, usage, payments, MRR
 * ledger, webhook events, platform audit, notices). Enough of Prisma's
 * query semantics for the billing specs: equality, `in`/`not`/`gt`/`gte`/
 * `lt`/`lte`/`startsWith`, `OR`, `null`, `include` of the plan relations,
 * unique keys for `createMany({ skipDuplicates })` and the partial
 * one-live-row-per-business index, and `$transaction` that rolls back on
 * throw. `updateMany` applies its WHERE and SET as one step, as Postgres
 * does under the row lock.
 *
 * `$queryRaw` emulates the webhook claim (`INSERT … ON CONFLICT DO UPDATE
 * … WHERE … RETURNING id`); `$executeRaw` (advisory locks) is a no-op.
 */
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';

type Row = Record<string, any>;

const LIVE = ['trialing', 'active', 'past_due', 'on_hold'];

const TABLES = [
  'subscription',
  'subscriptionPlan',
  'restaurant',
  'user',
  'trialGrant',
  'usageRecord',
  'subscriptionPayment',
  'subscriptionRefund',
  'subscriptionMrrEvent',
  'webhookEvent',
  'platformAuditLog',
  'noticeDelivery',
  'auditLog',
  'businessUser',
  'businessFeatureGrant',
] as const;
type Table = (typeof TABLES)[number];

/** Unique keys per table (single or compound). */
const UNIQUES: Partial<Record<Table, string[][]>> = {
  subscription: [
    ['id'],
    ['dodoSubscriptionId'],
    ['razorpaySubscriptionId'],
    ['pendingRzpSubscriptionId'],
  ],
  subscriptionPlan: [
    ['id'],
    ['slug'],
    ['dodoProductId'],
    ['rzpPlanIdMonthly'],
    ['rzpPlanIdYearly'],
  ],
  restaurant: [['id']],
  user: [['id']],
  trialGrant: [['ownerUserId'], ['gstinKey']],
  usageRecord: [['id'], ['restaurantId', 'periodStart']],
  subscriptionPayment: [
    ['id'],
    ['dodoPaymentId'],
    ['gateway', 'gatewayPaymentId'],
  ],
  subscriptionRefund: [['id'], ['dodoRefundId']],
  // Unique per provider (BE-RZP-07).
  webhookEvent: [['id'], ['provider', 'eventId']],
  noticeDelivery: [['id'], ['noticeKey', 'userId']],
  businessFeatureGrant: [['id'], ['restaurantId', 'slug', 'source']],
};

const INCLUDES: Record<string, { table: Table; key: string }> = {
  plan: { table: 'subscriptionPlan', key: 'planId' },
  pendingPlan: { table: 'subscriptionPlan', key: 'pendingPlanId' },
  restaurant: { table: 'restaurant', key: 'restaurantId' },
};

function eqValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  if (a instanceof Date || b instanceof Date) {
    return new Date(a as any).getTime() === new Date(b as any).getTime();
  }
  return a === b;
}

function cmp(a: unknown, b: unknown): number {
  const x = a instanceof Date ? a.getTime() : (a as number);
  const y = b instanceof Date ? b.getTime() : (b as number);
  return x < y ? -1 : x > y ? 1 : 0;
}

function matchField(value: unknown, cond: unknown): boolean {
  if (cond === null) return value === null || value === undefined;
  if (cond instanceof Date || typeof cond !== 'object')
    return eqValue(value, cond);
  const c = cond as Record<string, unknown>;
  // JSON path filter: `{ path: ['k'], equals: v }` on a Json column.
  if (Array.isArray(c.path)) {
    let v: unknown = value;
    for (const key of c.path as string[]) {
      v =
        v && typeof v === 'object'
          ? (v as Record<string, unknown>)[key]
          : undefined;
    }
    const { path: _path, ...rest } = c;
    void _path;
    return matchField(v, rest);
  }
  for (const [op, arg] of Object.entries(c)) {
    switch (op) {
      case 'equals':
        if (!eqValue(value, arg)) return false;
        break;
      case 'in':
        if (!(arg as unknown[]).some((v) => eqValue(value, v))) return false;
        break;
      case 'notIn':
        if ((arg as unknown[]).some((v) => eqValue(value, v))) return false;
        break;
      case 'not':
        if (
          arg === null
            ? value === null || value === undefined
            : matchField(value, arg)
        )
          return false;
        break;
      case 'gt':
        if (value === null || value === undefined || cmp(value, arg) <= 0)
          return false;
        break;
      case 'gte':
        if (value === null || value === undefined || cmp(value, arg) < 0)
          return false;
        break;
      case 'lt':
        if (value === null || value === undefined || cmp(value, arg) >= 0)
          return false;
        break;
      case 'lte':
        if (value === null || value === undefined || cmp(value, arg) > 0)
          return false;
        break;
      case 'startsWith':
        if (typeof value !== 'string' || !value.startsWith(arg as string))
          return false;
        break;
      case 'mode':
      case 'contains':
        break;
      default:
        throw new Error(`fake-billing-db: unsupported operator ${op}`);
    }
  }
  return true;
}

export function createFakeBillingDb(seed: Partial<Record<Table, Row[]>> = {}) {
  const tables: Record<Table, Row[]> = Object.fromEntries(
    TABLES.map((t) => [t, (seed[t] ?? []).map((r) => ({ ...r }))]),
  ) as Record<Table, Row[]>;

  const db: any = { tables };

  function matches(table: Table, row: Row, where: Row | undefined): boolean {
    if (!where) return true;
    for (const [key, cond] of Object.entries(where)) {
      if (cond === undefined) continue;
      if (key === 'OR') {
        if (!(cond as Row[]).some((w) => matches(table, row, w))) return false;
        continue;
      }
      if (key === 'AND') {
        if (!(cond as Row[]).every((w) => matches(table, row, w))) return false;
        continue;
      }
      if (
        key === 'restaurantId_periodStart' ||
        key === 'noticeKey_userId' ||
        key === 'provider_eventId' ||
        key === 'gateway_gatewayPaymentId' ||
        key === 'restaurantId_slug_source'
      ) {
        if (!matches(table, row, cond as Row)) return false;
        continue;
      }
      if (
        INCLUDES[key] &&
        cond &&
        typeof cond === 'object' &&
        !(cond instanceof Date)
      ) {
        const rel = INCLUDES[key];
        const target = tables[rel.table].find((r) => r.id === row[rel.key]);
        if (!target || !matches(rel.table, target, cond as Row)) return false;
        continue;
      }
      if (!matchField(row[key], cond)) return false;
    }
    return true;
  }

  function withIncludes(row: Row, include?: Row, select?: Row): Row {
    const out: Row = { ...row };
    const rels = { ...(include ?? {}), ...(select ?? {}) };
    for (const [key, spec] of Object.entries(rels)) {
      const rel = INCLUDES[key];
      if (!rel || !spec) continue;
      const target = tables[rel.table].find((r) => r.id === row[rel.key]);
      out[key] = target ? { ...target } : null;
    }
    if (select) {
      const picked: Row = {};
      for (const k of Object.keys(select)) picked[k] = out[k];
      return picked;
    }
    return out;
  }

  function assertUnique(table: Table, row: Row, except?: Row) {
    for (const keys of UNIQUES[table] ?? []) {
      if (keys.some((k) => row[k] === null || row[k] === undefined)) continue;
      const clash = tables[table].find(
        (r) => r !== except && keys.every((k) => eqValue(r[k], row[k])),
      );
      if (clash) {
        throw new Prisma.PrismaClientKnownRequestError(
          `Unique constraint failed on ${keys.join(',')}`,
          {
            code: 'P2002',
            clientVersion: 'fake',
          },
        );
      }
    }
    if (
      table === 'subscription' &&
      row.restaurantId &&
      LIVE.includes(row.status)
    ) {
      const clash = tables.subscription.find(
        (r) =>
          r !== except &&
          r.restaurantId === row.restaurantId &&
          LIVE.includes(r.status),
      );
      if (clash) {
        throw new Prisma.PrismaClientKnownRequestError(
          'subscriptions_one_live_per_business',
          {
            code: 'P2002',
            clientVersion: 'fake',
          },
        );
      }
    }
  }

  function defaults(table: Table, data: Row): Row {
    const now = new Date();
    const base: Row = { createdAt: now, updatedAt: now };
    if (table !== 'trialGrant') base.id = randomUUID();
    if (table === 'subscription') {
      Object.assign(base, {
        status: 'active',
        source: 'free',
        billingInterval: 'month',
        currentPeriodStart: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        canceledAt: null,
        endedAt: null,
        trialStart: null,
        trialEnd: null,
        pastDueEndsAt: null,
        pendingPlanId: null,
        pendingPlanEffectiveAt: null,
        compUntil: null,
        lastEventAt: null,
        recurringAmountPaise: null,
        currency: 'INR',
        taxId: null,
        billingLegalName: null,
        billingStateCode: null,
        billingPincode: null,
        dodoSubscriptionId: null,
        dodoCustomerId: null,
        razorpaySubscriptionId: null,
        razorpayCustomerId: null,
        pendingRzpSubscriptionId: null,
        supersededBy: null,
        cancelRequestedAt: null,
        mandateMethod: null,
        mandateMasked: null,
        billingAddressLine1: null,
        billingCity: null,
        metadata: null,
        franchiseId: null,
        restaurantId: null,
      });
    }
    if (table === 'subscriptionPayment') {
      Object.assign(base, {
        taxPaise: 0,
        refundedPaise: 0,
        refundedAt: null,
        invoiceId: null,
        invoiceUrl: null,
        currency: 'INR',
      });
    }
    if (table === 'webhookEvent')
      Object.assign(base, {
        attempts: 0,
        status: 'processing',
        errorMessage: null,
        processedAt: null,
        nextAttemptAt: null,
        restaurantId: null,
        gatewaySubscriptionId: null,
        dodoSubscriptionId: null,
      });
    if (table === 'businessFeatureGrant')
      Object.assign(base, {
        expiresAt: null,
        createdBy: null,
        endedAt: null,
        endReason: null,
        endedBy: null,
      });
    if (table === 'trialGrant')
      Object.assign(base, {
        gstinKey: null,
        endedAt: null,
        endReason: null,
        restaurantId: null,
      });
    return base;
  }

  /** Resolve relation connect/disconnect and atomic increments. */
  function applyData(row: Row, data: Row) {
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined) continue;
      if (INCLUDES[key] && value && typeof value === 'object') {
        const v = value as Row;
        if (v.connect) row[INCLUDES[key].key] = v.connect.id;
        if (v.disconnect) row[INCLUDES[key].key] = null;
        continue;
      }
      if (
        value &&
        typeof value === 'object' &&
        !(value instanceof Date) &&
        'increment' in (value as Row)
      ) {
        row[key] = (row[key] ?? 0) + (value as Row).increment;
        continue;
      }
      row[key] = value;
    }
    row.updatedAt = new Date();
  }

  function model(table: Table) {
    const rows = () => tables[table];
    return {
      findUnique: jest.fn(async (args: Row) => {
        const r = rows().find((x) => matches(table, x, args.where));
        return r ? withIncludes(r, args.include, args.select) : null;
      }),
      findFirst: jest.fn(async (args: Row = {}) => {
        let list = rows().filter((x) => matches(table, x, args.where));
        list = sort(list, args.orderBy);
        const r = list[0];
        return r ? withIncludes(r, args.include, args.select) : null;
      }),
      findMany: jest.fn(async (args: Row = {}) => {
        let list = rows().filter((x) => matches(table, x, args.where));
        list = sort(list, args.orderBy);
        if (args.cursor) {
          const i = list.findIndex((r) => r.id === args.cursor.id);
          list = list.slice(i + (args.skip ?? 0));
        }
        if (args.take) list = list.slice(0, args.take);
        return list.map((r) => withIncludes(r, args.include, args.select));
      }),
      count: jest.fn(
        async (args: Row = {}) =>
          rows().filter((x) => matches(table, x, args.where)).length,
      ),
      create: jest.fn(async (args: Row) => {
        const row: Row = { ...defaults(table, args.data) };
        applyData(row, args.data);
        assertUnique(table, row);
        rows().push(row);
        return withIncludes(row, args.include, args.select);
      }),
      createMany: jest.fn(async (args: Row) => {
        let count = 0;
        for (const data of args.data as Row[]) {
          const row: Row = { ...defaults(table, data) };
          applyData(row, data);
          try {
            assertUnique(table, row);
          } catch (e) {
            if (args.skipDuplicates) continue;
            throw e;
          }
          rows().push(row);
          count++;
        }
        return { count };
      }),
      update: jest.fn(async (args: Row) => {
        const r = rows().find((x) => matches(table, x, args.where));
        if (!r) {
          throw new Prisma.PrismaClientKnownRequestError(
            'Record to update not found',
            { code: 'P2025', clientVersion: 'fake' },
          );
        }
        const next = { ...r };
        applyData(next, args.data);
        assertUnique(table, next, r);
        Object.assign(r, next);
        return withIncludes(r, args.include, args.select);
      }),
      updateMany: jest.fn(async (args: Row) => {
        const hit = rows().filter((x) => matches(table, x, args.where));
        for (const r of hit) {
          const next = { ...r };
          applyData(next, args.data);
          assertUnique(table, next, r);
          Object.assign(r, next);
        }
        return { count: hit.length };
      }),
      // `UPDATE … RETURNING`: the same one-step WHERE + SET as updateMany.
      updateManyAndReturn: jest.fn(async (args: Row) => {
        const hit = rows().filter((x) => matches(table, x, args.where));
        for (const r of hit) {
          const next = { ...r };
          applyData(next, args.data);
          assertUnique(table, next, r);
          Object.assign(r, next);
        }
        return hit.map((r) => withIncludes(r, undefined, args.select));
      }),
      upsert: jest.fn(async (args: Row) => {
        const r = rows().find((x) => matches(table, x, args.where));
        if (r) {
          applyData(r, args.update);
          return { ...r };
        }
        const row: Row = { ...defaults(table, args.create) };
        applyData(row, args.create);
        assertUnique(table, row);
        rows().push(row);
        return { ...row };
      }),
      delete: jest.fn(async (args: Row) => {
        const i = rows().findIndex((x) => matches(table, x, args.where));
        const [r] = rows().splice(i, 1);
        return r;
      }),
    };
  }

  function sort(list: Row[], orderBy: Row | Row[] | undefined): Row[] {
    if (!orderBy) return [...list];
    const keys = (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap((o) =>
      Object.entries(o),
    );
    return [...list].sort((a, b) => {
      for (const [k, dir] of keys) {
        const c = cmp(a[k], b[k]);
        if (c !== 0) return dir === 'desc' ? -c : c;
      }
      return 0;
    });
  }

  for (const t of TABLES) db[t] = model(t);

  db.$executeRaw = jest.fn(async () => 0);

  /**
   * The webhook claims: Dodo's (`BillingWebhookService.claim`, insert or
   * reclaim) and Razorpay billing's store (`RzpBillingWebhookService.store`,
   * insert or nothing), both keyed `(provider, event_id)`.
   */
  db.$queryRaw = jest.fn(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (!sql.includes('INSERT INTO "webhook_events"')) {
        throw new Error('fake-billing-db: unsupported $queryRaw');
      }
      if (sql.includes('DO NOTHING')) {
        if (db.failNextStore) {
          db.failNextStore = false;
          throw new Error('connection refused');
        }
        const [
          provider,
          type,
          eventId,
          payload,
          eventAt,
          subId,
          restaurantId,
          now,
        ] = values as any[];
        const clash = tables.webhookEvent.find(
          (r) => r.provider === provider && r.eventId === eventId,
        );
        if (clash) return [];
        const row: Row = {
          ...defaults('webhookEvent', {}),
          provider,
          eventType: type,
          eventId,
          payload: JSON.parse(payload),
          status: 'pending',
          attempts: 0,
          eventTimestamp: eventAt,
          gatewaySubscriptionId: subId,
          restaurantId,
          createdAt: now,
          updatedAt: now,
        };
        tables.webhookEvent.push(row);
        return [{ id: row.id }];
      }
      const [type, eventId, payload, eventAt, subId, , now, , , staleBefore] =
        values as any[];
      const existing = tables.webhookEvent.find(
        (r) => r.provider === 'dodo' && r.eventId === eventId,
      );
      if (!existing) {
        const row: Row = {
          ...defaults('webhookEvent', {}),
          provider: 'dodo',
          eventType: type,
          eventId,
          payload: JSON.parse(payload),
          status: 'processing',
          attempts: 1,
          eventTimestamp: eventAt,
          dodoSubscriptionId: subId,
          gatewaySubscriptionId: subId,
          createdAt: now,
          updatedAt: now,
        };
        tables.webhookEvent.push(row);
        return [{ id: row.id }];
      }
      const reclaim =
        existing.status === 'failed' ||
        (existing.status === 'processing' &&
          cmp(existing.updatedAt, staleBefore) < 0);
      if (!reclaim) return [];
      existing.status = 'processing';
      existing.attempts += 1;
      existing.updatedAt = now;
      return [{ id: existing.id }];
    },
  );

  db.$transaction = jest.fn(async (arg: unknown) => {
    if (Array.isArray(arg)) return Promise.all(arg);
    // Shallow row copies are enough: writes replace field values, never
    // mutate them in place.
    const before = Object.fromEntries(
      TABLES.map((t) => [t, tables[t].map((r) => ({ ...r }))]),
    ) as Record<Table, Row[]>;
    try {
      return await (arg as (tx: unknown) => Promise<unknown>)(db);
    } catch (e) {
      for (const t of TABLES) {
        tables[t].length = 0;
        tables[t].push(...before[t]);
      }
      throw e;
    }
  });

  return db as {
    tables: Record<Table, Row[]>;
    [model: string]: any;
  };
}

export const PLANS = {
  free: {
    id: 'plan-free',
    slug: 'free',
    name: 'FREE',
    displayName: 'Free',
    priceMonthly: new Prisma.Decimal(0),
    maxTeamMembers: 2,
    maxOrdersPerMonth: 100,
    maxLocations: 1,
    dodoProductId: null,
    status: 'active',
    isPublic: true,
    sortOrder: 0,
    currency: 'INR',
    features: {},
  },
  pro: {
    id: 'plan-pro',
    slug: 'pro',
    name: 'PRO',
    displayName: 'Pro',
    priceMonthly: new Prisma.Decimal(2499),
    maxTeamMembers: 15,
    maxOrdersPerMonth: -1,
    maxLocations: 5,
    dodoProductId: 'pdt_pro',
    status: 'active',
    isPublic: true,
    sortOrder: 1,
    currency: 'INR',
    features: {},
  },
  enterprise: {
    id: 'plan-ent',
    slug: 'enterprise',
    name: 'ENTERPRISE',
    displayName: 'Enterprise',
    priceMonthly: new Prisma.Decimal(8499),
    maxTeamMembers: -1,
    maxOrdersPerMonth: -1,
    maxLocations: -1,
    dodoProductId: 'pdt_ent',
    status: 'active',
    isPublic: true,
    sortOrder: 2,
    currency: 'INR',
    features: {},
  },
};

export function seedBusiness(
  id = 'biz-1',
  ownerId = 'u-owner',
  extra: Row = {},
): Row {
  return {
    id,
    ownerId,
    name: `Biz ${id}`,
    slug: id,
    type: 'restaurant',
    status: 'active',
    enabledFeatures: ['pos', 'orders'],
    featureGraceExpiresAt: null,
    settings: {},
    address: {},
    createdAt: new Date('2026-01-01'),
    ...extra,
  };
}
