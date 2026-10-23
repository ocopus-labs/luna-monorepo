import {
  GRANDFATHER_ACTOR,
  addMonths,
  applyBusinessPlan,
  planBusiness,
  runGrandfather,
  settingsSignals,
  type BusinessSnapshot,
  type GrandfatherPrisma,
  type UsageSignals,
} from './grandfather-v3';

const NOW = new Date('2026-10-24T06:00:00.000Z');
const IN_90 = new Date(NOW.getTime() + 90 * 86_400_000);

const NO_SIGNALS: UsageSignals = {
  onlineOrdering: false,
  reviews: false,
  onlineBookings: false,
  guestTheme: false,
  activeDevices: 0,
  recentClockIns: false,
  nonCsvAccountingExport: false,
  lanHub: false,
  autoReorderRules: false,
};

function snap(
  over: Omit<Partial<BusinessSnapshot>, 'signals'> & {
    signals?: Partial<UsageSignals>;
  } = {},
): BusinessSnapshot {
  return {
    id: 'biz-1',
    slug: 'apla-adda',
    type: 'restaurant',
    enabledFeatures: [
      'pos',
      'orders',
      'customers',
      'analytics',
      'menu',
      'tables',
      'team',
      'reservations',
      'inventory',
    ],
    baseTier: 'FREE',
    liveGrants: [],
    grantRows: [],
    ...over,
    signals: { ...NO_SIGNALS, ...over.signals },
  };
}

const opts = (compIds: string[] = []) => ({
  now: NOW,
  compIds: new Set(compIds),
});

describe('settingsSignals', () => {
  it('reads nothing from empty settings', () => {
    expect(settingsSignals({})).toEqual({
      onlineOrdering: false,
      onlineBookings: false,
      guestTheme: false,
      publicReviews: false,
    });
    expect(settingsSignals(null).onlineOrdering).toBe(false);
  });

  it('online ordering: ordering.onlineOrdering.enabled === true only', () => {
    expect(
      settingsSignals({ ordering: { onlineOrdering: { enabled: true } } })
        .onlineOrdering,
    ).toBe(true);
    expect(
      settingsSignals({ ordering: { onlineOrdering: { enabled: false } } })
        .onlineOrdering,
    ).toBe(false);
    expect(
      settingsSignals({ ordering: { onlineOrdering: { enabled: 'yes' } } })
        .onlineOrdering,
    ).toBe(false);
  });

  it('online bookings: any saved settings object', () => {
    expect(
      settingsSignals({ onlineBooking: { enabled: false } }).onlineBookings,
    ).toBe(true);
    expect(settingsSignals({ onlineBooking: null }).onlineBookings).toBe(false);
  });

  it('guest theme: theme, announcement, featured row or menu link; not identity fields', () => {
    expect(
      settingsSignals({ storefront: { theme: { font: 'serif' } } }).guestTheme,
    ).toBe(true);
    expect(
      settingsSignals({ storefront: { theme: { mode: 'dark' } } }).guestTheme,
    ).toBe(true);
    expect(
      settingsSignals({
        storefront: { announcement: { text: 'Diwali menu is here' } },
      }).guestTheme,
    ).toBe(true);
    // Identity only (about, contact): not a theme.
    expect(
      settingsSignals({
        storefront: { about: 'Since 1990', contactVisibility: { phone: true } },
      }).guestTheme,
    ).toBe(false);
  });

  it('public reviews page switched on counts as reviews', () => {
    expect(
      settingsSignals({ storefront: { reviews: { public: true } } })
        .publicReviews,
    ).toBe(true);
  });
});

describe('removed: device tier grants (decision 2026-10-24)', () => {
  it('the module no longer offers tierForDevices', async () => {
    const mod = await import('./grandfather-v3');
    expect(mod).not.toHaveProperty('tierForDevices');
  });
});

describe('addMonths', () => {
  it('adds calendar months and clamps to the month end', () => {
    expect(addMonths(new Date('2026-10-24T06:00:00Z'), 6).toISOString()).toBe(
      '2027-04-24T06:00:00.000Z',
    );
    expect(addMonths(new Date('2026-08-31T00:00:00Z'), 6).toISOString()).toBe(
      '2027-02-28T00:00:00.000Z',
    );
  });
});

describe('planBusiness: usage signals', () => {
  it.each([
    ['onlineOrdering', 'online-ordering'],
    ['reviews', 'reviews'],
    ['onlineBookings', 'online-bookings'],
    ['guestTheme', 'guest-page-themes'],
  ] as const)(
    'a Free business using %s gets a 90-day grandfather grant for %s',
    (signal, slug) => {
      const p = planBusiness(snap({ signals: { [signal]: true } }), opts());
      expect(p.grants).toEqual([
        { slug, source: 'grandfather', expiresAt: IN_90, because: signal },
      ]);
    },
  );

  it.each([
    ['recentClockIns', 'attendance', 'STARTER'],
    ['nonCsvAccountingExport', 'accounting-integrations', 'GROWTH'],
    ['lanHub', 'lan-hub', 'GROWTH'],
    ['autoReorderRules', 'inventory-automation', 'GROWTH'],
  ] as const)('%s on %s-or-below gets %s', (signal, slug, tier) => {
    const p = planBusiness(
      snap({ baseTier: tier, signals: { [signal]: true } }),
      opts(),
    );
    expect(p.grants.map((g) => g.slug)).toEqual([slug]);
  });

  it('nothing when the plan already covers the feature', () => {
    const p = planBusiness(
      snap({
        baseTier: 'GROWTH',
        signals: { onlineOrdering: true, recentClockIns: true },
      }),
      opts(),
    );
    expect(p.grants).toEqual([]);
    expect(p.skipped).toEqual([
      { slug: 'online-ordering', reason: 'covered' },
      { slug: 'attendance', reason: 'covered' },
    ]);
  });

  it('nothing for features nobody is using', () => {
    expect(planBusiness(snap(), opts()).grants).toEqual([]);
  });

  it('a live feature grant already covers it', () => {
    const p = planBusiness(
      snap({ liveGrants: ['reviews'], signals: { reviews: true } }),
      opts(),
    );
    expect(p.grants).toEqual([]);
    expect(p.skipped).toEqual([{ slug: 'reviews', reason: 'covered' }]);
  });

  it('a type that does not offer a channel gets no grant for it', () => {
    const p = planBusiness(
      snap({
        type: 'salon',
        enabledFeatures: ['pos', 'orders'],
        signals: { onlineOrdering: true },
      }),
      opts(),
    );
    expect(p.grants).toEqual([]);
    expect(p.skipped).toEqual([
      { slug: 'online-ordering', reason: 'not-offered' },
    ]);
  });
});

describe('planBusiness: devices (report only, decision 2026-10-24)', () => {
  it('2 devices on Free: no tier grant, reported as over the limit; features in use still get rows', () => {
    const p = planBusiness(
      snap({
        signals: { activeDevices: 2, onlineOrdering: true, reviews: true },
      }),
      opts(),
    );
    expect(p.grants).toEqual([
      {
        slug: 'online-ordering',
        source: 'grandfather',
        expiresAt: IN_90,
        because: 'onlineOrdering',
      },
      {
        slug: 'reviews',
        source: 'grandfather',
        expiresAt: IN_90,
        because: 'reviews',
      },
    ]);
    expect(p.grants.some((g) => g.slug.startsWith('tier:'))).toBe(false);
    expect(p.devicesOverLimit).toEqual({ used: 2, limit: 1 });
    expect(p.skipped).toEqual([]);
  });

  it('5 devices on Starter: no grant, over the limit of 3', () => {
    const p = planBusiness(
      snap({ baseTier: 'STARTER', signals: { activeDevices: 5 } }),
      opts(),
    );
    expect(p.grants).toEqual([]);
    expect(p.devicesOverLimit).toEqual({ used: 5, limit: 3 });
  });

  it('within the limit (or Growth and up): nothing to report', () => {
    for (const s of [
      snap({ signals: { activeDevices: 1 } }),
      snap({ baseTier: 'STARTER', signals: { activeDevices: 3 } }),
      snap({ baseTier: 'GROWTH', signals: { activeDevices: 40 } }),
    ]) {
      const p = planBusiness(s, opts());
      expect(p.grants).toEqual([]);
      expect(p.devicesOverLimit).toBeNull();
    }
  });

  it("a comp's tier covers the devices it allows", () => {
    const p = planBusiness(
      snap({ signals: { activeDevices: 6 } }),
      opts(['biz-1']),
    );
    expect(p.devicesOverLimit).toBeNull();
  });
});

describe('planBusiness: trials (decision 2026-10-24)', () => {
  it('a trial gets no grandfather grant: the trial ending is when it picks a plan', () => {
    const p = planBusiness(
      snap({
        trial: true,
        signals: {
          onlineOrdering: true,
          reviews: true,
          guestTheme: true,
          recentClockIns: true,
          activeDevices: 2,
        },
      }),
      opts(),
    );
    expect(p.grants).toEqual([]);
    expect(p.skipped).toEqual(
      expect.arrayContaining([
        { slug: 'online-ordering', reason: 'trial' },
        { slug: 'reviews', reason: 'trial' },
        { slug: 'guest-page-themes', reason: 'trial' },
        { slug: 'attendance', reason: 'trial' },
      ]),
    );
    // Over-limit devices are still reported.
    expect(p.devicesOverLimit).toEqual({ used: 2, limit: 1 });
    // The channel toggles still go on, so an upgrade lights them up.
    expect(p.enable).toEqual(
      expect.arrayContaining(['online-ordering', 'reviews']),
    );
  });

  it('an operator comp still applies to a business on a trial', () => {
    const p = planBusiness(
      snap({ trial: true, signals: { reviews: true } }),
      opts(['biz-1']),
    );
    expect(p.grants.map((g) => `${g.slug}|${g.source}`)).toEqual([
      'tier:PRO|comp',
    ]);
  });
});

describe('planBusiness: comp precedence', () => {
  it('a comped business gets tier:PRO for 6 months and no grandfather grant Pro covers', () => {
    const p = planBusiness(
      snap({
        signals: {
          activeDevices: 6,
          onlineOrdering: true,
          lanHub: true,
          nonCsvAccountingExport: true,
          recentClockIns: true,
        },
      }),
      opts(['biz-1']),
    );
    expect(p.grants).toEqual([
      {
        slug: 'tier:PRO',
        source: 'comp',
        expiresAt: new Date('2027-04-24T06:00:00.000Z'),
        because: 'comp',
      },
    ]);
    expect(p.skipped.every((s) => s.reason === 'covered')).toBe(true);
    expect(p.devicesOverLimit).toBeNull();
  });

  it('only the listed businesses are comped', () => {
    const p = planBusiness(
      snap({ signals: { reviews: true } }),
      opts(['someone-else']),
    );
    expect(p.grants.map((g) => g.source)).toEqual(['grandfather']);
  });
});

describe('planBusiness: idempotency', () => {
  it('an existing row (even ended) for (slug, source) is never inserted again', () => {
    const p = planBusiness(
      snap({
        signals: { reviews: true },
        grantRows: [
          { slug: 'reviews', source: 'grandfather' },
          { slug: 'tier:PRO', source: 'comp' },
        ],
      }),
      opts(['biz-1']),
    );
    expect(p.grants).toEqual([]);
    expect(p.skipped).toEqual(
      expect.arrayContaining([
        { slug: 'tier:PRO', reason: 'exists' },
        { slug: 'reviews', reason: 'exists' },
      ]),
    );
  });
});

describe('planBusiness: enabledFeatures backfill', () => {
  it('switches on the guest channels the business was running', () => {
    const p = planBusiness(
      snap({
        signals: { onlineOrdering: true, reviews: true, onlineBookings: true },
      }),
      opts(),
    );
    expect(p.enable).toEqual(['online-ordering', 'reviews', 'online-bookings']);
  });

  it('leaves channels already on, and those not in use, alone', () => {
    const p = planBusiness(
      snap({
        enabledFeatures: [
          'pos',
          'orders',
          'customers',
          'analytics',
          'menu',
          'online-ordering',
        ],
        signals: { onlineOrdering: true },
      }),
      opts(),
    );
    expect(p.enable).toEqual([]);
  });

  it('skips a channel whose dependency is off (bookings need reservations)', () => {
    const p = planBusiness(
      snap({
        enabledFeatures: ['pos', 'orders', 'customers', 'analytics', 'menu'],
        signals: { onlineBookings: true },
      }),
      opts(),
    );
    expect(p.enable).toEqual([]);
    expect(p.enableSkipped).toEqual([
      { slug: 'online-bookings', reason: 'dependency-off' },
    ]);
  });

  it('never for a type that does not offer the channel', () => {
    const p = planBusiness(
      snap({
        type: 'salon',
        enabledFeatures: ['pos', 'orders'],
        signals: { reviews: true },
      }),
      opts(),
    );
    expect(p.enable).toEqual([]);
  });

  it('can be turned off', () => {
    const p = planBusiness(snap({ signals: { onlineOrdering: true } }), {
      ...opts(),
      enableChannels: false,
    });
    expect(p.enable).toEqual([]);
  });
});

type UniqueArgs = {
  where: { restaurantId_slug_source: { slug: string; source: string } };
};
type CreateArgs = {
  data: { restaurantId: string; slug: string; source: string; expiresAt: Date };
};

// ── apply ────────────────────────────────────────────────────────────

function fakeTx(
  existing: Array<{ slug: string; source: string }> = [],
  enabled: string[] = ['menu'],
) {
  const rows = [...existing];
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([]),
    businessFeatureGrant: {
      findUnique: jest.fn(({ where }: UniqueArgs) => {
        const k = where.restaurantId_slug_source;
        return rows.find((r) => r.slug === k.slug && r.source === k.source)
          ? { id: 'x' }
          : null;
      }),
      create: jest.fn(({ data }: CreateArgs) => {
        rows.push({ slug: data.slug, source: data.source });
        return { id: `g-${rows.length}`, ...data };
      }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({ enabledFeatures: enabled }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  } as unknown as GrandfatherPrisma;
  return { tx, prisma, rows };
}

describe('applyBusinessPlan', () => {
  const plan = planBusiness(
    snap({
      signals: { reviews: true, recentClockIns: true, onlineOrdering: true },
    }),
    opts(),
  );

  it('inserts each grant scoped to the business, under its billing lock, with audit rows', async () => {
    const { tx, prisma } = fakeTx();
    const r = await applyBusinessPlan(prisma, plan);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(r.inserted.map((g) => g.slug)).toEqual([
      'online-ordering',
      'reviews',
      'attendance',
    ]);
    for (const call of tx.businessFeatureGrant.create.mock.calls) {
      expect(call[0].data).toMatchObject({
        restaurantId: 'biz-1',
        source: 'grandfather',
        createdBy: GRANDFATHER_ACTOR,
        expiresAt: IN_90,
      });
    }
    expect(tx.auditLog.create).toHaveBeenCalledTimes(4); // 3 grants + 1 feature enable
    for (const call of tx.auditLog.create.mock.calls as Array<
      [{ data: { restaurantId: string; userId: string | null } }]
    >) {
      expect(call[0].data.restaurantId).toBe('biz-1');
      expect(call[0].data.userId).toBeNull();
    }
    expect(tx.platformAuditLog.create).toHaveBeenCalledTimes(3);
    expect(tx.restaurant.update).toHaveBeenCalledWith({
      where: { id: 'biz-1' },
      data: { enabledFeatures: ['menu', 'online-ordering', 'reviews'] },
    });
    expect(r.enabled).toEqual(['online-ordering', 'reviews']);
  });

  it('re-checks inside the lock: a row that appeared meanwhile is skipped', async () => {
    const { tx, prisma } = fakeTx(
      [{ slug: 'reviews', source: 'grandfather' }],
      ['menu', 'online-ordering', 'reviews'],
    );
    const r = await applyBusinessPlan(prisma, plan);
    expect(r.inserted.map((g) => g.slug)).toEqual([
      'online-ordering',
      'attendance',
    ]);
    expect(r.enabled).toEqual([]);
    expect(tx.restaurant.update).not.toHaveBeenCalled();
  });
});

describe('runGrandfather', () => {
  function fakeDb() {
    const grants: Array<{
      restaurantId: string;
      slug: string;
      source: string;
      expiresAt: Date | null;
      endedAt: Date | null;
    }> = [];
    const restaurants = [
      {
        id: 'biz-1',
        slug: 'apla-adda',
        type: 'restaurant',
        enabledFeatures: ['pos', 'orders', 'customers', 'analytics', 'menu'],
        settings: { ordering: { onlineOrdering: { enabled: true } } },
      },
    ];
    const count = (ids: string[]) =>
      ids.map((id) => ({ restaurantId: id, _count: { _all: 1 } }));
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([]),
      restaurant: {
        findMany: jest.fn().mockResolvedValue(restaurants),
        findUnique: jest.fn(() => ({
          enabledFeatures: restaurants[0].enabledFeatures,
        })),
        update: jest.fn(({ data }: { data: { enabledFeatures: string[] } }) => {
          restaurants[0].enabledFeatures = data.enabledFeatures;
        }),
      },
      businessReview: {
        groupBy: jest.fn().mockResolvedValue(count(['biz-1'])),
      },
      menuItemReview: { groupBy: jest.fn().mockResolvedValue([]) },
      device: { groupBy: jest.fn().mockResolvedValue([]) },
      staffShift: { groupBy: jest.fn().mockResolvedValue([]) },
      accountingExport: { groupBy: jest.fn().mockResolvedValue([]) },
      autoReorderRule: { groupBy: jest.fn().mockResolvedValue([]) },
      subscription: { findMany: jest.fn().mockResolvedValue([]) },
      subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
      businessFeatureGrant: {
        findMany: jest.fn(() => Promise.resolve(grants.map((g) => ({ ...g })))),
        findUnique: jest.fn(({ where }: UniqueArgs) => {
          const k = where.restaurantId_slug_source;
          return grants.find((g) => g.slug === k.slug && g.source === k.source)
            ? { id: 'x' }
            : null;
        }),
        create: jest.fn(({ data }: CreateArgs) => {
          grants.push({ ...data, endedAt: null });
          return { id: `g-${grants.length}`, ...data };
        }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      ...tx,
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    } as unknown as GrandfatherPrisma;
    return { prisma, tx, grants, restaurants };
  }

  it('dry run writes nothing and reports what it would do', async () => {
    const { prisma, tx } = fakeDb();
    const r = await runGrandfather(prisma, {
      apply: false,
      compIds: ['nope'],
      now: NOW,
    });
    expect(r.dryRun).toBe(true);
    expect(r.grantCounts).toEqual({
      'online-ordering|grandfather': 1,
      'reviews|grandfather': 1,
    });
    expect(r.enableCounts).toEqual({ 'online-ordering': 1, reviews: 1 });
    expect(r.unknownCompIds).toEqual(['nope']);
    expect(tx.businessFeatureGrant.create).not.toHaveBeenCalled();
    expect(tx.restaurant.update).not.toHaveBeenCalled();
  });

  it('apply, then apply again: the second run inserts nothing', async () => {
    const { prisma } = fakeDb();
    const after = jest.fn().mockResolvedValue(undefined);
    const first = await runGrandfather(prisma, {
      apply: true,
      compIds: [],
      now: NOW,
      afterCommit: after,
    });
    expect(first.inserted).toBe(2);
    expect(first.enabled).toBe(2);
    expect(after).toHaveBeenCalledWith('biz-1');
    const second = await runGrandfather(prisma, {
      apply: true,
      compIds: [],
      now: NOW,
      afterCommit: after,
    });
    expect(second.inserted).toBe(0);
    expect(second.enabled).toBe(0);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('dry run lists businesses over the device limit (report only, no grant)', async () => {
    const { prisma, tx } = fakeDb();
    tx.device.groupBy.mockResolvedValue([
      { restaurantId: 'biz-1', _count: { _all: 3 } },
    ]);
    const r = await runGrandfather(prisma, {
      apply: false,
      compIds: [],
      now: NOW,
    });
    expect(r.devicesOverLimit).toEqual([
      { businessId: 'biz-1', used: 3, limit: 1 },
    ]);
    expect(Object.keys(r.grantCounts).some((k) => k.startsWith('tier:'))).toBe(
      false,
    );
  });

  it('a trial gets no grandfather grants (decision 2026-10-24)', async () => {
    const { prisma, tx } = fakeDb();
    tx.subscription.findMany.mockResolvedValue([
      {
        id: 's1',
        status: 'trialing',
        source: 'trial',
        trialEnd: new Date(NOW.getTime() + 5 * 86_400_000),
        plan: {
          id: 'p',
          slug: 'pro',
          displayName: 'Pro',
          maxTeamMembers: -1,
          maxOrdersPerMonth: -1,
          aiMessagesPerPeriod: 0,
          aiTrialMessages: 0,
        },
        pendingPlan: null,
      },
    ]);
    const r = await runGrandfather(prisma, {
      apply: false,
      compIds: [],
      now: NOW,
    });
    expect(r.perBusiness[0].baseTier).toBe('FREE');
    expect(r.grantCounts).toEqual({});
    expect(r.perBusiness[0].skipped).toEqual(
      expect.arrayContaining([{ slug: 'reviews', reason: 'trial' }]),
    );
  });
});
