import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { LIVE_STATUSES, billingConfig } from 'src/lib/billing';
import { FROZEN_PLAN_FIELDS } from './admin.service';
import {
  type Where,
  type Data,
  type Row,
  CTX,
  dec,
  makeService,
  argOf,
  dataOf,
  order,
  expectHttp,
  platformRow,
  quietLogs,
} from './admin-characterization.harness-spec';

/** CH-4a characterisation (see admin-characterization.harness-spec.ts). */

quietLogs();

const basic = (over: Row = {}): Row => ({
  id: 'plan-basic',
  name: 'BASIC',
  slug: 'basic',
  displayName: 'Basic',
  description: null,
  priceMonthly: dec(499),
  priceYearly: null,
  currency: 'INR',
  dodoProductId: null,
  maxTeamMembers: 5,
  maxOrdersPerMonth: -1,
  maxDevices: 1,
  campaignEmailsPerPeriod: 0,
  includedCreditsPaise: 0,
  aiMessagesPerPeriod: 0,
  aiTrialMessages: 0,
  features: {},
  isPublic: true,
  sortOrder: 1,
  status: 'active',
  version: 1,
  supersedesPlanId: null,
  ...over,
});

const withDecimalPrice = (row: Row): Row =>
  row.priceMonthly === undefined
    ? row
    : { ...row, priceMonthly: dec(row.priceMonthly as number) };

/** A service whose plan lookups find `plan` by id and `taken` names/slugs. */
function planService(plan: Row = basic(), taken: string[] = []) {
  const h = makeService();
  h.prisma.subscriptionPlan.findUnique.mockImplementation(
    ({ where }: Where) => {
      const key = (where.id ?? where.name ?? where.slug) as string;
      return Promise.resolve(
        key === plan.id || taken.includes(key) ? plan : null,
      );
    },
  );
  h.tx.subscriptionPlan.update.mockImplementation(({ data }: Data) =>
    Promise.resolve({ ...plan, ...withDecimalPrice(data) }),
  );
  h.tx.subscriptionPlan.create.mockImplementation(({ data }: Data) =>
    Promise.resolve({
      id: 'plan-new',
      ...withDecimalPrice(data),
      _count: { subscriptions: 0 },
    }),
  );
  return h;
}

const newPlanDto = (over: Row = {}) =>
  ({
    name: 'STARTER',
    slug: 'starter',
    displayName: 'Starter',
    priceMonthly: 499,
    maxTeamMembers: 5,
    maxOrdersPerMonth: -1,
    ...over,
  }) as never;

const yearlyMessage = (max: string) =>
  `A yearly price must be above zero and at most ${max} (twelve months).`;

// ── 7. createPlan ────────────────────────────────────────────────────────

describe('createPlan', () => {
  it.each([
    ['STARTER', 'A plan with name "STARTER" already exists'],
    ['starter', 'A plan with slug "starter" already exists'],
  ])('refuses a duplicate (%s)', async (taken, message) => {
    const h = planService(basic(), [taken]);
    await expectHttp(h.svc.createPlan(newPlanDto(), CTX), BadRequestException, {
      message,
    });
    expect(h.tx.subscriptionPlan.create).not.toHaveBeenCalled();
  });

  it('treats empty description, product and currency as unset (`||`)', async () => {
    const h = planService();
    await h.svc.createPlan(
      newPlanDto({ description: '', dodoProductId: '', currency: '' }),
      CTX,
    );
    expect(dataOf(h.tx.subscriptionPlan.create)).toMatchObject({
      description: null,
      dodoProductId: null,
      currency: 'INR',
    });
    expect(h.gateway.describeProduct).not.toHaveBeenCalled();
  });

  it.each([
    [100, 1300, yearlyMessage('1200.00')],
    [100, 0, yearlyMessage('1200.00')],
    [0, 10, 'A plan with no monthly price can’t have a yearly price.'],
  ])(
    'monthly %d with yearly %d is PLAN_YEARLY_PRICE_INVALID',
    async (priceMonthly, priceYearly, message) => {
      const h = planService();
      await expectHttp(
        h.svc.createPlan(newPlanDto({ priceMonthly, priceYearly }), CTX),
        BadRequestException,
        {
          code: 'PLAN_YEARLY_PRICE_INVALID',
          message,
          details: { field: 'priceYearly' },
        },
      );
    },
  );

  it('fills defaults and skips the Dodo check without a product', async () => {
    const h = planService();
    await h.svc.createPlan(newPlanDto(), CTX);
    expect(h.tx.subscriptionPlan.create).toHaveBeenCalledWith({
      data: {
        name: 'STARTER',
        slug: 'starter',
        displayName: 'Starter',
        description: null,
        priceMonthly: 499,
        priceYearly: null,
        currency: 'INR',
        maxTeamMembers: 5,
        maxOrdersPerMonth: -1,
        maxDevices: -1,
        campaignEmailsPerPeriod: 0,
        includedCreditsPaise: 0,
        aiMessagesPerPeriod: 0,
        aiTrialMessages: 0,
        features: {},
        dodoProductId: null,
        isPublic: true,
        sortOrder: 0,
      },
      include: { _count: { select: { subscriptions: true } } },
    });
    expect(h.gateway.describeProduct).not.toHaveBeenCalled();
    expect(h.prisma.subscriptionPlan.findFirst).not.toHaveBeenCalled();
  });

  it('audits the created plan with priceMonthly as a 2dp string', async () => {
    const h = planService();
    const plan = (await h.svc.createPlan(newPlanDto(), CTX)) as Row;
    expect(plan.id).toBe('plan-new');
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.plan.create',
        targetType: 'plan',
        targetId: 'plan-new',
        after: {
          slug: 'starter',
          priceMonthly: '499.00',
          currency: 'INR',
          maxTeamMembers: 5,
          maxOrdersPerMonth: -1,
          maxDevices: -1,
          campaignEmailsPerPeriod: 0,
          includedCreditsPaise: 0,
          aiMessagesPerPeriod: 0,
          aiTrialMessages: 0,
          isPublic: true,
        },
      }),
    );
  });

  it('checks a given Dodo product before creating', async () => {
    const h = planService();
    await h.svc.createPlan(newPlanDto({ dodoProductId: 'pdt_x' }), CTX);
    expect(h.prisma.subscriptionPlan.findFirst).toHaveBeenCalledWith({
      where: { dodoProductId: 'pdt_x' },
      select: { slug: true },
    });
    expect(h.gateway.describeProduct).toHaveBeenCalledWith('pdt_x');
    expect(order(h.gateway.describeProduct)).toBeLessThan(
      order(h.tx.subscriptionPlan.create),
    );
  });
});

// ── 8. updatePlan ────────────────────────────────────────────────────────

describe('updatePlan', () => {
  it('throws NotFound for a missing plan', async () => {
    const h = planService();
    await expectHttp(h.svc.updatePlan('plan-x', {}, CTX), NotFoundException, {
      message: 'Plan with ID plan-x not found',
    });
  });

  it('updates only the dto keys that are defined', async () => {
    const h = planService();
    await h.svc.updatePlan(
      'plan-basic',
      {
        displayName: 'Basic 2',
        features: { kds: true },
        isPublic: false,
        description: undefined,
      },
      CTX,
    );
    expect(h.tx.subscriptionPlan.update).toHaveBeenCalledWith({
      where: { id: 'plan-basic' },
      data: {
        displayName: 'Basic 2',
        features: { kds: true },
        isPublic: false,
      },
      include: { _count: { select: { subscriptions: true } } },
    });
  });

  it('audits the full before/after shape', async () => {
    const h = planService();
    await h.svc.updatePlan(
      'plan-basic',
      { maxTeamMembers: 8, isPublic: false, sortOrder: undefined },
      CTX,
    );
    const limits = {
      slug: 'basic',
      priceMonthly: '499.00',
      currency: 'INR',
      dodoProductId: null,
      maxOrdersPerMonth: -1,
      maxDevices: 1,
      campaignEmailsPerPeriod: 0,
      includedCreditsPaise: 0,
      aiMessagesPerPeriod: 0,
      aiTrialMessages: 0,
    };
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.plan.update',
        targetType: 'plan',
        targetId: 'plan-basic',
        before: { ...limits, maxTeamMembers: 5, isPublic: true },
        after: {
          ...limits,
          updatedFields: ['maxTeamMembers', 'isPublic'],
          maxTeamMembers: 8,
          isPublic: false,
        },
      }),
    );
  });

  it('checks name/slug uniqueness only when they change', async () => {
    const h = planService(basic(), ['BASIC', 'basic']);
    await h.svc.updatePlan(
      'plan-basic',
      { name: 'BASIC', slug: 'basic', displayName: 'B' },
      CTX,
    );
    expect(h.prisma.subscriptionPlan.findUnique).toHaveBeenCalledTimes(1);
  });

  // CH-4c: behaviour change. Uniqueness was checked after the Dodo product
  // lookup; now every local check runs first and Dodo is never asked about
  // an edit that would be refused anyway.
  it.each([
    [{ name: 'PRO' }, 'A plan with name "PRO" already exists'],
    [{ slug: 'pro' }, 'A plan with slug "pro" already exists'],
  ])(
    'CH-4c: a taken name/slug is refused before Dodo is called: %o',
    async (rename, message) => {
      const h = planService(basic({ dodoProductId: 'pdt_basic' }), [
        'PRO',
        'pro',
      ]);
      await expectHttp(
        h.svc.updatePlan('plan-basic', { ...rename, priceMonthly: 599 }, CTX),
        BadRequestException,
        { message },
      );
      expect(h.gateway.describeProduct).not.toHaveBeenCalled();
      expect(h.prisma.subscriptionPlan.findFirst).not.toHaveBeenCalled();
      expect(h.tx.subscriptionPlan.update).not.toHaveBeenCalled();
    },
  );

  it('CH-4c: a frozen price is refused without a Dodo call', async () => {
    const h = planService(basic({ dodoProductId: 'pdt_basic' }));
    h.prisma.subscription.count.mockResolvedValue(2);
    await expect(
      h.svc.updatePlan('plan-basic', { priceMonthly: 599 }, CTX),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(h.gateway.describeProduct).not.toHaveBeenCalled();
  });

  it('CH-4c: the Dodo product check runs after the name/slug checks', async () => {
    const h = planService(basic({ dodoProductId: 'pdt_basic' }));
    await h.svc.updatePlan(
      'plan-basic',
      { name: 'BASIC2', priceMonthly: 599 },
      CTX,
    );
    const nameLookup = (
      h.prisma.subscriptionPlan.findUnique.mock.calls as Where[][]
    ).findIndex(([a]) => a.where.name === 'BASIC2');
    expect(nameLookup).toBeGreaterThan(-1);
    expect(
      order(h.prisma.subscriptionPlan.findUnique, nameLookup),
    ).toBeLessThan(order(h.gateway.describeProduct));
  });

  it.each([
    [{ name: 'PRO' }, 'A plan with name "PRO" already exists'],
    [{ slug: 'pro' }, 'A plan with slug "pro" already exists'],
  ])('refuses a changed name/slug that is taken: %o', async (dto, message) => {
    const h = planService(basic(), ['PRO', 'pro']);
    await expectHttp(
      h.svc.updatePlan('plan-basic', dto, CTX),
      BadRequestException,
      { message },
    );
    expect(h.tx.subscriptionPlan.update).not.toHaveBeenCalled();
  });

  it.each([
    ['dto yearly vs stored monthly', basic(), { priceYearly: 6000 }, '5988.00'],
    [
      'dto monthly vs stored yearly',
      basic({ priceYearly: dec(4000) }),
      { priceMonthly: 100 },
      '1200.00',
    ],
  ])('yearly check uses stored values: %s', async (_l, plan, dto, max) => {
    const h = planService(plan);
    await expectHttp(
      h.svc.updatePlan('plan-basic', dto, CTX),
      BadRequestException,
      { code: 'PLAN_YEARLY_PRICE_INVALID', message: yearlyMessage(max) },
    );
  });

  it.each([
    [
      'no price/product/currency change',
      'pdt_basic',
      { displayName: 'B' },
      null,
    ],
    ['a price change', 'pdt_basic', { priceMonthly: 599 }, 'pdt_basic'],
    ['a currency change', 'pdt_basic', { currency: 'USD' }, 'pdt_basic'],
    ['a new product', null, { dodoProductId: 'pdt_new' }, 'pdt_new'],
    ['a price change with no product', null, { priceMonthly: 599 }, null],
  ])(
    'Dodo re-check on %s',
    async (_label, storedProduct, dto, checked: string | null) => {
      const h = planService(basic({ dodoProductId: storedProduct }));
      h.gateway.describeProduct.mockResolvedValue({
        recurring: true,
        interval: 'month',
        currency: null,
        pricePaise: null,
      });
      await h.svc.updatePlan('plan-basic', dto, CTX);
      if (checked === null) {
        expect(h.gateway.describeProduct).not.toHaveBeenCalled();
        return;
      }
      expect(h.gateway.describeProduct).toHaveBeenCalledWith(checked);
      expect(h.prisma.subscriptionPlan.findFirst).toHaveBeenCalledWith({
        where: { dodoProductId: checked, id: { not: 'plan-basic' } },
        select: { slug: true },
      });
    },
  );
});

// ── 9. validateDodoProduct (through createPlan / updatePlan / version) ──

const product = (over: Row = {}) => ({
  recurring: true,
  interval: 'month',
  currency: 'INR',
  pricePaise: 49900,
  ...over,
});

function createWithProduct(info: unknown) {
  const h = planService();
  if (info instanceof Error) h.gateway.describeProduct.mockRejectedValue(info);
  else h.gateway.describeProduct.mockResolvedValue(info);
  const run = h.svc.createPlan(newPlanDto({ dodoProductId: 'pdt_x' }), CTX);
  return { h, run };
}

describe('validateDodoProduct', () => {
  it('refuses a product another plan uses, naming its slug', async () => {
    const h = planService();
    h.prisma.subscriptionPlan.findFirst.mockResolvedValue({ slug: 'pro' });
    await expectHttp(
      h.svc.createPlan(newPlanDto({ dodoProductId: 'pdt_x' }), CTX),
      BadRequestException,
      {
        code: 'PLAN_PRODUCT_INVALID',
        message: "That Dodo product is already used by the plan 'pro'.",
        details: { field: 'dodoProductId' },
      },
    );
    expect(h.gateway.describeProduct).not.toHaveBeenCalled();
  });

  it('a provider error is BILLING_PROVIDER_ERROR and nothing is saved', async () => {
    const { h, run } = createWithProduct(new Error('timeout'));
    await expectHttp(run, BadGatewayException, {
      code: 'BILLING_PROVIDER_ERROR',
      message:
        "Dodo couldn't be reached to check the product. Nothing was saved.",
    });
    expect(h.tx.subscriptionPlan.create).not.toHaveBeenCalled();
  });

  it('an unknown product is PLAN_PRODUCT_INVALID', async () => {
    const { run } = createWithProduct(null);
    await expectHttp(run, BadRequestException, {
      code: 'PLAN_PRODUCT_INVALID',
      message:
        "Dodo has no product with that id. Check it in Dodo's dashboard.",
      details: { field: 'dodoProductId' },
    });
  });

  it.each([
    [
      { recurring: false },
      'recurring',
      'That Dodo product is not a subscription product.',
    ],
    [
      { interval: 'year' },
      'interval',
      'That Dodo product doesn’t bill once a month. A plan’s product must bill monthly; yearly isn’t sold yet.',
    ],
    [
      { interval: null },
      'interval',
      'That Dodo product doesn’t bill once a month. A plan’s product must bill monthly; yearly isn’t sold yet.',
    ],
    [
      { currency: 'USD' },
      'currency',
      'That Dodo product is priced in USD, not INR.',
    ],
    [
      { pricePaise: 59900 },
      'price',
      'That Dodo product charges 599.00 a month, not 499.00. Make them match.',
    ],
  ])('mismatch %o → %s', async (over, mismatch, message) => {
    const { h, run } = createWithProduct(product(over));
    await expectHttp(run, BadRequestException, {
      code: 'PLAN_PRODUCT_INVALID',
      message,
      details: { field: 'dodoProductId', mismatch },
    });
    expect(h.tx.subscriptionPlan.create).not.toHaveBeenCalled();
  });

  it.each([
    ['lower-case currency', { currency: 'inr' }],
    ['no reported price', { pricePaise: null }],
    ['no reported currency', { currency: null }],
  ])('accepts %s', async (_label, over) => {
    const { h, run } = createWithProduct(product(over));
    await run;
    expect(h.tx.subscriptionPlan.create).toHaveBeenCalledTimes(1);
  });

  it('createPlanVersion checks the new product the same way', async () => {
    const h = planService();
    h.prisma.subscriptionPlan.findFirst.mockResolvedValue({ slug: 'pro' });
    await expectHttp(
      h.svc.createPlanVersion(
        'plan-basic',
        { dodoProductId: 'pdt_v2', reason: 'price rise' },
        CTX,
      ),
      BadRequestException,
      { code: 'PLAN_PRODUCT_INVALID' },
    );
    expect(argOf(h.prisma.subscriptionPlan.findFirst)).toEqual({
      where: { dodoProductId: 'pdt_v2' },
      select: { slug: true },
    });
    expect(h.tx.subscriptionPlan.create).not.toHaveBeenCalled();
  });
});

// ── 10. archivePlan ──────────────────────────────────────────────────────

describe('archivePlan', () => {
  it('throws NotFound for a missing plan', async () => {
    await expectHttp(
      planService().svc.archivePlan('plan-x', CTX),
      NotFoundException,
      { message: 'Plan with ID plan-x not found' },
    );
  });

  // CH-4c: the audit row and the result carry the live/scheduled counts.
  it.each([
    ['basic', 'active', 'archived'],
    ['basic', 'archived', 'active'],
    ['free', 'archived', 'active'],
  ])('%s: %s → %s, audited', async (slug, status, next) => {
    const h = planService(basic({ slug, status }));
    const row = (await h.svc.archivePlan('plan-basic', CTX)) as Row;
    expect(row).toMatchObject({
      status: next,
      liveSubscribers: 0,
      scheduledSubscribers: 0,
    });
    expect(h.tx.subscriptionPlan.update).toHaveBeenCalledWith({
      where: { id: 'plan-basic' },
      data: { status: next },
      include: { _count: { select: { subscriptions: true } } },
    });
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.plan.archive_toggle',
        targetType: 'plan',
        targetId: 'plan-basic',
        before: { status },
        after: { status: next, liveSubscribers: 0, scheduledSubscribers: 0 },
      }),
    );
  });

  // CH-4c: archiving with subscribers is allowed and keeps serving them
  // (PRD 18 ADM-FR-24, §9 case 8). Their rows are not touched.
  it('CH-4c: archives a plan with live and scheduled subscribers, keeping them on it', async () => {
    const h = planService(basic());
    h.prisma.subscription.count.mockImplementation(
      ({ where }: { where: Row }) =>
        Promise.resolve(where.planId ? 4 : where.pendingPlanId ? 1 : 0),
    );
    const row = (await h.svc.archivePlan('plan-basic', CTX)) as Row;
    expect(row).toMatchObject({
      status: 'archived',
      liveSubscribers: 4,
      scheduledSubscribers: 1,
    });
    expect(h.prisma.subscription.count).toHaveBeenCalledWith({
      where: {
        planId: 'plan-basic',
        status: { in: [...LIVE_STATUSES] },
      },
    });
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.plan.archive_toggle',
        targetType: 'plan',
        targetId: 'plan-basic',
        before: { status: 'active' },
        after: {
          status: 'archived',
          liveSubscribers: 4,
          scheduledSubscribers: 1,
        },
      }),
    );
    expect(h.tx.subscriptionPlan.update).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['free', 'The Free plan can’t be archived.'],
    [
      billingConfig().trialPlanSlug,
      'The trial plan can’t be archived while trials start on it.',
    ],
  ])('refuses to archive %s (PLAN_PROTECTED)', async (slug, message) => {
    const h = planService(basic({ slug }));
    await expectHttp(h.svc.archivePlan('plan-basic', CTX), ConflictException, {
      code: 'PLAN_PROTECTED',
      message,
    });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
});

// ── 11. getAllPlans / getPlanDetail ──────────────────────────────────────

describe('getAllPlans', () => {
  it('adds live/scheduled counts and the frozen flag', async () => {
    const h = makeService();
    h.prisma.subscriptionPlan.findMany.mockResolvedValue([
      { id: 'p1' },
      { id: 'p2' },
      { id: 'p3' },
    ]);
    h.prisma.subscription.groupBy.mockImplementation(
      ({ by }: { by: string[] }) =>
        Promise.resolve(
          by[0] === 'planId'
            ? [{ planId: 'p1', _count: { _all: 2 } }]
            : [{ pendingPlanId: 'p2', _count: { _all: 1 } }],
        ),
    );
    await expect(h.svc.getAllPlans()).resolves.toEqual([
      { id: 'p1', liveSubscribers: 2, scheduledSubscribers: 0, frozen: true },
      { id: 'p2', liveSubscribers: 0, scheduledSubscribers: 1, frozen: true },
      { id: 'p3', liveSubscribers: 0, scheduledSubscribers: 0, frozen: false },
    ]);
    expect(h.prisma.subscriptionPlan.findMany).toHaveBeenCalledWith({
      orderBy: [{ sortOrder: 'asc' }, { version: 'asc' }],
      include: { _count: { select: { subscriptions: true } } },
    });
  });
});

const planRef = (id: string, version: number) => ({
  id,
  slug: `basic-${id}`,
  displayName: 'Basic',
  version,
});

function detailService(plan: Row | null, counts: Record<string, number>) {
  const h = makeService();
  h.prisma.subscriptionPlan.findUnique.mockImplementation(({ where }: Where) =>
    Promise.resolve(where.id === 'plan-v1' ? planRef('plan-v1', 1) : plan),
  );
  h.prisma.subscriptionPlan.findFirst.mockResolvedValue(planRef('plan-v3', 3));
  h.prisma.subscription.count.mockImplementation(({ where }: Where) => {
    const key = where.pendingPlanId
      ? 'scheduled'
      : where.status === 'trialing'
        ? 'trialing'
        : where.status
          ? 'live'
          : 'total';
    return Promise.resolve(counts[key] ?? 0);
  });
  return h;
}

describe('getPlanDetail', () => {
  it('throws NotFound for a missing plan', async () => {
    await expectHttp(
      detailService(null, {}).svc.getPlanDetail('plan-x'),
      NotFoundException,
      { message: 'Plan with ID plan-x not found' },
    );
  });

  it('adds counts, frozen fields and the version chain', async () => {
    const h = detailService(
      { id: 'plan-v2', supersedesPlanId: 'plan-v1' },
      { live: 3, trialing: 2, scheduled: 1, total: 9 },
    );
    await expect(h.svc.getPlanDetail('plan-v2')).resolves.toEqual({
      id: 'plan-v2',
      supersedesPlanId: 'plan-v1',
      activeSubscribers: 3,
      liveSubscribers: 3,
      trialingSubscribers: 2,
      scheduledSubscribers: 1,
      totalSubscribers: 9,
      frozen: true,
      frozenFields: [...FROZEN_PLAN_FIELDS],
      supersedes: planRef('plan-v1', 1),
      supersededBy: planRef('plan-v3', 3),
    });
    expect(h.prisma.subscriptionPlan.findFirst).toHaveBeenCalledWith({
      where: { supersedesPlanId: 'plan-v2' },
      orderBy: { version: 'desc' },
      select: { id: true, slug: true, displayName: true, version: true },
    });
  });

  it('a first version with no subscribers: no supersedes lookup, not frozen', async () => {
    const h = detailService({ id: 'plan-v2', supersedesPlanId: null }, {});
    const detail = (await h.svc.getPlanDetail('plan-v2')) as Row;
    expect(detail).toMatchObject({ supersedes: null, frozen: false });
    expect(h.prisma.subscriptionPlan.findUnique).toHaveBeenCalledTimes(1);
  });
});

// ── 12. getOverview ──────────────────────────────────────────────────────
