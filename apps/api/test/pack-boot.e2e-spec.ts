// BND-3 (foundations plan §6): each vertical pack boots on its own.
//
// Boots `AppModule.forPacks(packs)` for core alone (`[]`, platform +
// commerce) and core plus each pack, with Nest's testing module and a real
// database and Redis, then hits `/health` and core routes, and checks the
// pack's own routes are there (and the other packs' are not).
//
// Zero boundary-lint violations don't prove a pack boots alone (packwerk's
// lesson): Nest resolves the module graph at runtime, so this boot is the
// proof. It also lists which pack modules the module graph still drags in
// transitively when their pack is off (`KNOWN_LEAKS`): a ratchet, so a new
// leak fails here, and removing one fails until the table is shrunk.
//
// Opt-in, and it refuses any database but pos_test (CI: the `pack-boot` job's
// throwaway `pos_test` service database):
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/pack-boot.e2e-spec.ts
import { randomBytes } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');
process.env.BETTER_AUTH_SECRET ??= randomBytes(32).toString('hex');
process.env.CUSTOMER_AUTH_SECRET ??= randomBytes(32).toString('hex');
process.env.AUTH_BASE_URL ??= 'http://localhost:3144';
process.env.CUSTOMER_AUTH_BASE_URL ??= 'http://localhost:3144';
process.env.MAIL_DELIVERY = 'off';
// Own BullMQ key prefix: never take jobs of another API on the same Redis.
process.env.BULLMQ_PREFIX = `pack-boot-${process.pid}`;

import { Test } from '@nestjs/testing';
import type { INestApplication, Type } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { AppModule } from 'src/app.module';
import { ALL_PACKS, PACK_MODULES, type PackName } from 'src/app-packs';
import {
  GLOBAL_PREFIX,
  GLOBAL_PREFIX_OPTIONS,
} from 'src/lib/common/utils/global-prefix';
import { CUSTOMER_AUTH_INSTANCE } from 'src/modules/customer-auth';
import { DeviceService } from 'src/modules/device';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const BOOTS: { name: string; packs: PackName[] }[] = [
  { name: '[] (core only)', packs: [] },
  { name: "['restaurant']", packs: ['restaurant'] },
  { name: "['salon']", packs: ['salon'] },
  { name: "['retail']", packs: ['retail'] },
];

/**
 * Pack modules still loaded when their pack is off, because a core module (or
 * another pack's) imports them, measured 2026-10-25 on origin/dev after ORD-2
 * (#289). Each is a coupling to invert behind a port/hook, as ORD-2 did for
 * order -> table/delivery. A ratchet: the test fails if a new module leaks,
 * and fails when one stops leaking until it is removed here.
 *
 * What drags them in (Nest `imports`, see .dependency-cruiser-known-violations
 * `core-imports-pack`):
 * - `McpModule` (platform) imports Delivery, KitchenStation, Qr, Reservation,
 *   Table and Waitlist: `McpContextFactory` injects one service of each for
 *   the assistant's tools (204 tools reach them through `McpContext`).
 *   Fix: a pack-registered tool provider (multi-provider token), so each pack
 *   contributes its own tools and services.
 * - `CustomerOrderModule` (commerce) imports Qr (`QrService.getUpiSettings` /
 *   `generatePaymentQr`: the UPI part of QrService is commerce and belongs in
 *   payment) and Delivery (`DeliveryZoneService`, delivery-record,
 *   zone-charge, tracking rules for online checkout).
 * - `OnlineBookingModule` (salon pack) imports Reservation: online bookings
 *   are `Reservation` rows (`pack-salon-imports-other-pack` in the baseline).
 *
 * `PACK_BOOT_STRICT=1` ignores this table (CI's allowed-failure step), so the
 * job shows what still blocks a clean `[]` boot.
 */
const RESTAURANT_LEAKS = [
  'DeliveryModule',
  'KitchenStationModule',
  'QrModule',
  'ReservationModule',
  'TableModule',
  'WaitlistModule',
];
const KNOWN_LEAKS: Record<string, string[]> =
  process.env.PACK_BOOT_STRICT === '1'
    ? {}
    : {
        '[] (core only)': RESTAURANT_LEAKS,
        "['restaurant']": [],
        "['salon']": RESTAURANT_LEAKS,
        "['retail']": RESTAURANT_LEAKS,
      };
const leaks = (name: string): string[] => KNOWN_LEAKS[name] ?? [];

/** Every module class in the booted container. */
function loadedModules(app: INestApplication<App>): Set<Type> {
  const container = app.get(ModulesContainer);
  return new Set([...container.values()].map((m) => m.metatype));
}

d('pack boot (BND-3)', () => {
  jest.setTimeout(180_000);

  describe.each(BOOTS)('AppModule.forPacks($name)', ({ name, packs }) => {
    let app: INestApplication<App>;
    const has = (pack: PackName) => packs.includes(pack);

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule.forPacks(packs)],
      }).compile();
      app = moduleRef.createNestApplication({ bodyParser: false });
      app.setGlobalPrefix(GLOBAL_PREFIX, GLOBAL_PREFIX_OPTIONS);
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
    });

    it('resolves what main.ts looks up at boot', () => {
      expect(app.get(DeviceService)).toBeDefined();
      expect(app.get(BetterAuthService)).toBeDefined();
      expect(app.get(CUSTOMER_AUTH_INSTANCE)).toBeDefined();
    });

    it('GET /health/live and /health answer 200', async () => {
      const server = app.getHttpServer();
      await request(server).get('/health/live').expect(200);
      const ready = await request(server).get('/health');
      expect(ready.status).toBe(200);
      const body = ready.body as { info?: { database?: { status?: string } } };
      expect(body.info?.database?.status).toBe('up');
    });

    it('core routes: public plans 200, guarded orders 401', async () => {
      const server = app.getHttpServer();
      const plans = await request(server).get('/api/v1/subscription/plans');
      expect(plans.status).toBe(200);
      // Mounted and behind the global guards (404 would mean not mounted).
      await request(server)
        .get('/api/v1/business/00000000-0000-0000-0000-000000000000/orders')
        .expect(401);
    });

    it('pack routes are mounted only with their pack', async () => {
      const server = app.getHttpServer();
      const biz = '/api/v1/business/00000000-0000-0000-0000-000000000000';
      const tables = await request(server).get(`${biz}/tables`);
      // A leaked TableModule mounts its controller too (see KNOWN_LEAKS).
      const tablesOn = has('restaurant') || leaks(name).includes('TableModule');
      expect(tables.status).toBe(tablesOn ? 401 : 404);
      const appointments = await request(server).get(`${biz}/appointments`);
      expect(appointments.status).toBe(has('salon') ? 401 : 404);
    });

    it('loads no module of a pack that is off, except KNOWN_LEAKS', () => {
      const loaded = loadedModules(app);
      const off = ALL_PACKS.filter((p) => !has(p));
      const leaked = off
        .flatMap((p) => PACK_MODULES[p])
        .filter((m) => loaded.has(m))
        .map((m) => m.name)
        .sort();
      expect(leaked).toEqual([...leaks(name)].sort());
    });
  });
});
