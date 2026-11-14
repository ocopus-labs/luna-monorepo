// RX-08 acceptance (retail-erp-plan §6 Lane S), against a REAL database
// (pos_test) and the booted retail pack:
//
// - a warehouse is created only through the franchise path, with only the
//   warehouse features, and `business_kind` refuses anything but
//   store/warehouse (CHECK);
// - every guest route for its slug answers 404 BUSINESS_NOT_FOUND (the body a
//   missing slug gets); its privacy notice still answers; a store's guest
//   page still answers;
// - its owner's capability set has no till, orders, payments, drawer,
//   customers or tables; stock and catalog stay;
// - `AppModule.forPacks(['retail'])` boots with the guest guard registered.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/warehouse-kind.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');
process.env.BETTER_AUTH_SECRET ??= randomBytes(32).toString('hex');
process.env.CUSTOMER_AUTH_SECRET ??= randomBytes(32).toString('hex');
process.env.AUTH_BASE_URL ??= 'http://localhost:3341';
process.env.CUSTOMER_AUTH_BASE_URL ??= 'http://localhost:3341';
process.env.MAIL_DELIVERY = 'off';
process.env.BULLMQ_PREFIX = `rx08-${process.pid}`;

import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { isStoreOnlyRoute, uiCapabilities } from '@ocopus/domain';
import { AppModule } from 'src/app.module';
import {
  GLOBAL_PREFIX,
  GLOBAL_PREFIX_OPTIONS,
} from 'src/lib/common/utils/global-prefix';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { BusinessService } from 'src/modules/business/business.service';
import { CapabilitiesService } from 'src/modules/capabilities/capabilities.service';
import { isGuestSlugRoute } from 'src/lib/common/guards/guest-store.guard';
import { purgeBusinesses } from './helpers/golden-cleanup';
import { coverOutlets } from './helpers/franchise-coverage';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { FeatureAccessGuard } from 'src/lib/common/guards/feature-access.guard';
import { loadBusinessAccessState } from 'src/lib/common/utils/access-cache.util';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('RX-08 warehouse business kind on pos_test', () => {
  jest.setTimeout(180_000);
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const franchiseId = randomUUID();
  const created: string[] = [];
  let warehouse = { id: '', slug: '' };
  let store = { id: '', slug: '' };

  const dto = (name: string, businessKind?: string) => ({
    name,
    type: 'retail',
    ...(businessKind && { businessKind }),
    address: {
      street: '1 Link Rd',
      city: 'Mumbai',
      state: 'MH',
      country: 'IN',
    },
    contact: { email: `rx08-${run}@example.test`, phone: '9999999999' },
    settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forPacks(['retail'])],
    }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    app.setGlobalPrefix(GLOBAL_PREFIX, GLOBAL_PREFIX_OPTIONS);
    await app.init();
    prisma = app.get(PrismaService);

    await prisma.user.create({
      data: { id: ownerId, email: `rx08-${run}@example.test`, name: 'Owner' },
    });
    await prisma.franchise.create({
      data: {
        id: franchiseId,
        name: `Trendz ${run}`,
        slug: `trendz-${run}`,
        ownerId,
      },
    });
    const businesses = app.get(BusinessService);
    const w = await businesses.create(
      dto(`Trendz DC ${run}`, 'warehouse') as never,
      ownerId,
      { franchiseId },
    );
    warehouse = { id: w.id, slug: w.slug };
    created.push(w.id);
    const s = await businesses.create(
      dto(`Trendz Andheri ${run}`) as never,
      ownerId,
      { franchiseId },
    );
    store = { id: s.id, slug: s.slug };
    created.push(s.id);
  });

  afterAll(async () => {
    if (prisma) {
      await purgeBusinesses(prisma, created);
      await prisma.franchise.deleteMany({ where: { id: franchiseId } });
      await prisma.user.deleteMany({ where: { id: ownerId } });
    }
    await app?.close();
  });

  it('stores the kind and only warehouse features', async () => {
    const row = await prisma.business.findUniqueOrThrow({
      where: { id: warehouse.id },
      select: { businessKind: true, enabledFeatures: true, franchiseId: true },
    });
    expect(row.businessKind).toBe('warehouse');
    expect(row.franchiseId).toBe(franchiseId);
    expect([...row.enabledFeatures].sort()).toEqual(
      ['analytics', 'inventory', 'menu'].sort(),
    );
    const s = await prisma.business.findUniqueOrThrow({
      where: { id: store.id },
      select: { businessKind: true },
    });
    expect(s.businessKind).toBe('store');
  });

  it('refuses a warehouse outside a franchise', async () => {
    await expect(
      app
        .get(BusinessService)
        .create(dto(`Loose DC ${run}`, 'warehouse') as never, ownerId),
    ).rejects.toMatchObject({
      response: { code: 'WAREHOUSE_NEEDS_FRANCHISE' },
    });
  });

  // ML-3: HQ › Outlets "Add a warehouse" posts to
  // `POST /franchise/:id/businesses/create` with `businessKind: 'warehouse'`;
  // this is that call's service, against the database.
  it('HQ creates a warehouse through the franchise path (ML-3)', async () => {
    await prisma.franchiseUser.create({
      data: {
        franchiseId,
        userId: ownerId,
        role: 'franchise_owner',
        status: 'active',
      },
    });
    // HQ writes need a covered outlet (RX-36), as for any new outlet.
    await coverOutlets(prisma, [store.id]);
    const w = await app
      .get(FranchiseService)
      .createBusiness(
        franchiseId,
        dto(`Trendz DC2 ${run}`, 'warehouse') as never,
        ownerId,
      );
    created.push(w.id);
    const row = await prisma.business.findUniqueOrThrow({
      where: { id: w.id },
      select: { businessKind: true, franchiseId: true, enabledFeatures: true },
    });
    expect(row.businessKind).toBe('warehouse');
    expect(row.franchiseId).toBe(franchiseId);
    expect(row.enabledFeatures).not.toContain('pos');
    const audit = await prisma.franchiseAuditLog.findFirst({
      where: {
        franchiseId,
        businessId: w.id,
        action: 'franchise.outlet_created',
      },
      select: { details: true },
    });
    expect(audit?.details).toMatchObject({ businessKind: 'warehouse' });
    // Its guest pages are closed like any warehouse's.
    const res = await request(app.getHttpServer()).get(
      `/api/v1/order-online/${w.slug}/menu`,
    );
    expect(res.status).toBe(404);
  });

  it('the column refuses an unknown kind (CHECK)', async () => {
    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE businesses SET business_kind = 'depot' WHERE id = $1`,
        store.id,
      ),
    ).rejects.toThrow(/businesses_business_kind_check/);
  });

  it.each([
    (slug: string) => `/api/v1/public/business/${slug}/home`,
    (slug: string) => `/api/v1/public/business/${slug}/menu`,
    (slug: string) => `/api/v1/public/order/${slug}`,
    (slug: string) => `/api/v1/public/order/${slug}/menu`,
    (slug: string) => `/api/v1/order-online/${slug}/menu`,
    (slug: string) => `/api/v1/order-online/${slug}/config`,
    (slug: string) => `/api/v1/public/business/${slug}/reviews`,
  ])('guest route %# answers 404 for the warehouse', async (path) => {
    const res = await request(app.getHttpServer()).get(path(warehouse.slug));
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'BUSINESS_NOT_FOUND' });
  });

  it('the warehouse answers exactly like a missing slug', async () => {
    const server = app.getHttpServer();
    const a = await request(server).get(
      `/api/v1/public/business/${warehouse.slug}/home`,
    );
    const b = await request(server).get(
      `/api/v1/public/business/nobody-${run}/home`,
    );
    expect(a.status).toBe(b.status);
    expect(a.body.code).toBe(b.body.code);
    expect(a.body.message).toBe(b.body.message);
  });

  it("keeps the warehouse's privacy notice and a store's guest page", async () => {
    const server = app.getHttpServer();
    const privacy = await request(server).get(
      `/api/v1/public/business/${warehouse.slug}/privacy`,
    );
    expect(privacy.status).toBe(200);
    const home = await request(server).get(
      `/api/v1/public/business/${store.slug}/home`,
    );
    expect(home.status).toBe(200);
  });

  it("the warehouse owner's capabilities have no selling surface", async () => {
    const set = await app
      .get(CapabilitiesService)
      .forUser(ownerId, warehouse.id);
    expect(set).not.toBeNull();
    const caps = uiCapabilities(set!);
    for (const id of [
      'nav.pos',
      'nav.orders',
      'nav.payments',
      'nav.cash-drawer',
      'nav.customers',
      'nav.tables',
      'pos.sell',
    ]) {
      expect(caps.allowed(id as never)).toBe(false);
    }
    expect(caps.allowed('nav.menu' as never)).toBe(true);
    const storeSet = await app
      .get(CapabilitiesService)
      .forUser(ownerId, store.id);
    expect(uiCapabilities(storeSet!).allowed('nav.orders' as never)).toBe(true);
  });

  it('Express hands the guards the route templates they match on', () => {
    // FeatureAccessGuard and GuestStoreGuard read `req.route.path`; this is
    // what the booted app registers for it (Express 5 router layers).
    const express = app.getHttpAdapter().getInstance() as {
      router: {
        stack: { route?: { path: string; methods: Record<string, boolean> } }[];
      };
    };
    const routes = express.router.stack
      .filter((l) => l.route)
      .map((l) => ({ path: l.route!.path, methods: l.route!.methods }));
    const has = (method: string, path: string) =>
      routes.some((r) => r.path === path && r.methods[method]);
    for (const [method, path] of [
      ['post', '/api/v1/business/:businessId/orders'],
      ['post', '/api/v1/business/:businessId/payments'],
      ['post', '/api/v1/business/:businessId/cash-drawer/open'],
    ] as const) {
      expect(has(method, path)).toBe(true);
      expect(isStoreOnlyRoute(path)).toBe(true);
    }
    expect(has('get', '/api/v1/public/business/:slug/home')).toBe(true);
    expect(isGuestSlugRoute('/api/v1/public/business/:slug/home')).toBe(true);
    const stock = routes.find(
      (r) => r.path === '/api/v1/business/:businessId/inventory',
    );
    expect(stock && isStoreOnlyRoute(stock.path)).toBe(false);
  });

  it('the guard, fed the access state loaded from the database, refuses selling writes', async () => {
    // Real state from pos_test (not a hand-built one): the businessKind
    // column must reach the cached access state the guard reads.
    const mem = new Map<string, unknown>();
    const cache = {
      get: async <T>(k: string) => mem.get(k) as T | undefined,
      set: async (k: string, v: unknown) => {
        mem.set(k, v);
      },
    };
    const guard = new FeatureAccessGuard(app.get(Reflector));
    const run = async (businessId: string, method: string, path: string) => {
      const state = await loadBusinessAccessState(
        cache as never,
        prisma as never,
        businessId,
      );
      const req = {
        method,
        route: { path },
        businessUser: { role: 'restaurant_owner', business: state },
      };
      const ctx = {
        getType: () => 'http',
        getHandler: () => () => undefined,
        getClass: () => class {},
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext;
      return guard.canActivate(ctx).then(
        () => 'allowed',
        (e: { getResponse?: () => { code?: string } }) =>
          e.getResponse?.().code ?? 'error',
      );
    };
    for (const path of [
      '/api/v1/business/:businessId/orders',
      '/api/v1/business/:businessId/payments',
      '/api/v1/business/:businessId/cash-drawer/open',
      '/api/v1/business/:businessId/sync/commands',
    ]) {
      expect(await run(warehouse.id, 'POST', path)).toBe('WAREHOUSE_NO_SALES');
    }
    expect(
      await run(warehouse.id, 'POST', '/api/v1/business/:businessId/inventory'),
    ).toBe('allowed');
    expect(
      await run(store.id, 'POST', '/api/v1/business/:businessId/orders'),
    ).toBe('allowed');
  });

  it('refuses the public order board at a warehouse', async () => {
    await expect(
      app
        .get(BusinessService)
        .updateSettings(
          warehouse.id,
          { display: { publicBoard: true } } as never,
          ownerId,
        ),
    ).rejects.toMatchObject({ response: { code: 'WAREHOUSE_NO_SALES' } });
    const res = await request(app.getHttpServer()).get(
      `/api/v1/display/${warehouse.slug}/queue`,
    );
    expect(res.status).toBe(404);
  });
});
