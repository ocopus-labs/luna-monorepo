import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AdminBusinessListQueryDto,
  AdminBusinessTabQueryDto,
  AdminSubscriptionListQueryDto,
  AdminUserListQueryDto,
  AdminWebhookListQueryDto,
  BUSINESS_SORT_KEYS,
  PlatformAuditListQueryDto,
  SUBSCRIPTION_SORT_KEYS,
  USER_SORT_KEYS,
  WEBHOOK_SORT_KEYS,
} from './admin-list-queries.dto';
import {
  BILLING_DRIFT_SORT_KEYS,
  BillingDriftQueryDto,
} from './admin-metrics.dto';
import {
  ANNOUNCEMENT_SORT_KEYS,
  AdminAnnouncementListQueryDto,
} from 'src/modules/announcement/dto/announcement-list-query.dto';
import {
  AdminPlatformInvoiceQueryDto,
  PLATFORM_INVOICE_SORT_KEYS,
} from 'src/modules/platform-invoice/dto/platform-invoice.dto';

/**
 * Every admin list query is an allowlist (admin-tables brief): sort keys,
 * facets and dates are validated before a service sees them, so nothing a
 * caller types reaches Prisma except as a checked parameter.
 */

type Ctor<T> = new () => T;

async function errorsFor<T extends object>(
  cls: Ctor<T>,
  query: Record<string, unknown>,
): Promise<string[]> {
  const dto = plainToInstance(cls, query);
  const errors = await validate(dto as object, { whitelist: true });
  return errors.map((e) => e.property);
}

const INJECTION = "x' OR '1'='1";

describe.each([
  ['businesses', AdminBusinessListQueryDto, BUSINESS_SORT_KEYS],
  ['users', AdminUserListQueryDto, USER_SORT_KEYS],
  ['subscriptions', AdminSubscriptionListQueryDto, SUBSCRIPTION_SORT_KEYS],
  ['webhooks', AdminWebhookListQueryDto, WEBHOOK_SORT_KEYS],
  ['drifts', BillingDriftQueryDto, BILLING_DRIFT_SORT_KEYS],
  ['announcements', AdminAnnouncementListQueryDto, ANNOUNCEMENT_SORT_KEYS],
  ['invoices', AdminPlatformInvoiceQueryDto, PLATFORM_INVOICE_SORT_KEYS],
] as const)('%s query', (_name, cls, sortKeys) => {
  const C = cls as unknown as Ctor<object>;

  it('accepts an empty query (newest first is the server default)', async () => {
    expect(await errorsFor(C, {})).toEqual([]);
  });

  it('accepts every allowlisted sort key in both directions', async () => {
    for (const key of sortKeys) {
      for (const dir of ['asc', 'desc']) {
        expect(await errorsFor(C, { sortBy: key, sortOrder: dir })).toEqual([]);
      }
    }
  });

  it('rejects other sort keys and directions', async () => {
    for (const bad of [
      'password',
      'id; drop table users',
      '__proto__',
      INJECTION,
    ]) {
      expect(await errorsFor(C, { sortBy: bad })).toContain('sortBy');
    }
    expect(await errorsFor(C, { sortOrder: 'random()' })).toContain(
      'sortOrder',
    );
  });

  it('takes IST days only (YYYY-MM-DD), not instants or free text', async () => {
    expect(
      await errorsFor(C, { from: '2026-10-01', to: '2026-10-11' }),
    ).toEqual([]);
    expect(await errorsFor(C, { from: '2026-10-01T00:00:00Z' })).toContain(
      'from',
    );
    expect(await errorsFor(C, { to: INJECTION })).toContain('to');
  });

  it('bounds search and limit', async () => {
    expect(await errorsFor(C, { search: 'x'.repeat(101) })).toContain('search');
    expect(await errorsFor(C, { limit: '500' })).toContain('limit');
    expect(await errorsFor(C, { limit: '0' })).toContain('limit');
  });
});

describe('offset lists: page and asOf', () => {
  it('coerces page and limit and requires an ISO instant for asOf', async () => {
    expect(
      await errorsFor(AdminBusinessListQueryDto, {
        page: '3',
        limit: '25',
        asOf: '2026-10-11T06:00:00.000Z',
      }),
    ).toEqual([]);
    const dto = plainToInstance(AdminBusinessListQueryDto, {
      page: '3',
      limit: '25',
    });
    expect(dto.page).toBe(3);
    expect(dto.limit).toBe(25);
    expect(
      await errorsFor(AdminBusinessListQueryDto, { asOf: 'yesterday' }),
    ).toContain('asOf');
    expect(await errorsFor(AdminBusinessListQueryDto, { page: '0' })).toContain(
      'page',
    );
  });
});

describe('facets are allowlists', () => {
  it('businesses: status, type, plan slug, billing status', async () => {
    expect(
      await errorsFor(AdminBusinessListQueryDto, {
        status: 'suspended',
        type: 'restaurant',
        plan: 'pro',
        billingStatus: 'past_due',
      }),
    ).toEqual([]);
    const bad = await errorsFor(AdminBusinessListQueryDto, {
      status: 'everything',
      type: 'casino',
      plan: INJECTION,
      billingStatus: 'canceled',
    });
    expect(bad.sort()).toEqual(['billingStatus', 'plan', 'status', 'type']);
  });

  it('users: role and the three flags', async () => {
    expect(
      await errorsFor(AdminUserListQueryDto, {
        role: 'super_admin',
        banned: 'false',
        twoFactor: 'true',
        emailVerified: 'false',
      }),
    ).toEqual([]);
    const bad = await errorsFor(AdminUserListQueryDto, {
      role: 'admin',
      banned: 'yes',
      twoFactor: '1',
      emailVerified: 'maybe',
    });
    expect(bad.sort()).toEqual([
      'banned',
      'emailVerified',
      'role',
      'twoFactor',
    ]);
  });

  it('subscriptions: status, source and id tokens', async () => {
    expect(
      await errorsFor(AdminSubscriptionListQueryDto, {
        status: 'canceled',
        source: 'comp',
        planId: 'p_pro-1',
        businessId: '0b5c3d1e-1111-4a2b-9c3d-123456789abc',
      }),
    ).toEqual([]);
    const bad = await errorsFor(AdminSubscriptionListQueryDto, {
      status: 'deleted',
      source: 'paypal',
      planId: INJECTION,
      businessId: '../../etc',
    });
    expect(bad.sort()).toEqual(['businessId', 'planId', 'source', 'status']);
  });

  it('webhooks: provider, status and a bounded event type token', async () => {
    expect(
      await errorsFor(AdminWebhookListQueryDto, {
        provider: 'dodo',
        status: 'needs_attention',
        eventType: 'subscription.renewed',
      }),
    ).toEqual([]);
    const bad = await errorsFor(AdminWebhookListQueryDto, {
      provider: 'paypal',
      status: 'lost',
      eventType: INJECTION,
    });
    expect(bad.sort()).toEqual(['eventType', 'provider', 'status']);
  });

  it('platform audit: action prefix, target type and a cursor token', async () => {
    expect(
      await errorsFor(PlatformAuditListQueryDto, {
        action: 'admin.billing',
        targetType: 'subscription',
        cursor: 'a1b2c3',
        sortOrder: 'asc',
      }),
    ).toEqual([]);
    const bad = await errorsFor(PlatformAuditListQueryDto, {
      action: 'admin.%',
      targetType: 'User Table',
      cursor: INJECTION,
    });
    expect(bad.sort()).toEqual(['action', 'cursor', 'targetType']);
  });

  it('drifts, announcements and invoices', async () => {
    expect(
      await errorsFor(BillingDriftQueryDto, { status: 'open', field: 'plan' }),
    ).toEqual([]);
    expect(
      await errorsFor(BillingDriftQueryDto, { field: 'password' }),
    ).toContain('field');
    expect(
      await errorsFor(AdminAnnouncementListQueryDto, {
        type: 'critical',
        target: 'staff',
        state: 'scheduled',
      }),
    ).toEqual([]);
    expect(
      (
        await errorsFor(AdminAnnouncementListQueryDto, {
          type: 'spam',
          state: 'deleted',
        })
      ).sort(),
    ).toEqual(['state', 'type']);
    expect(
      await errorsFor(AdminPlatformInvoiceQueryDto, {
        kind: 'credit_note',
        einvoiceStatus: 'failed',
        supplyType: 'inter',
        b2b: 'true',
        number: 'OC/2026-27/0001',
      }),
    ).toEqual([]);
    expect(
      (
        await errorsFor(AdminPlatformInvoiceQueryDto, {
          kind: 'receipt',
          b2b: 'yes',
          number: "1' --",
        })
      ).sort(),
    ).toEqual(['b2b', 'kind', 'number']);
  });

  it('business tabs: order status token only', async () => {
    expect(
      await errorsFor(AdminBusinessTabQueryDto, { status: 'completed' }),
    ).toEqual([]);
    expect(
      await errorsFor(AdminBusinessTabQueryDto, { status: INJECTION }),
    ).toContain('status');
  });
});
