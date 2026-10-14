import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

/**
 * OFF-02a: the capture side. The AFTER triggers of migration
 * `20261116100000_change_feed` write one `change_log` row per written row, in
 * the writer's transaction, and the `restaurants` trigger keeps the tax
 * inputs history. Runs against Postgres when `CHANGE_FEED_DB_TEST=1` (use
 * pos_test); it creates a throwaway user and business and deletes them.
 */

const dbDescribe =
  process.env.CHANGE_FEED_DB_TEST === '1' && process.env.DATABASE_URL
    ? describe
    : describe.skip;

interface LogRow {
  entity: string;
  entity_id: string;
  op: string;
  version: bigint;
}

dbDescribe('change_log triggers (Postgres)', () => {
  let prisma: PrismaClient;
  const userId = `t-user-${randomUUID()}`;
  const bizId = `t-biz-${randomUUID()}`;

  /** Rows written for the business since `mark` (a change_log id). */
  const since = async (mark: bigint) =>
    prisma.$queryRaw<LogRow[]>`
      SELECT "entity", "entity_id", "op", "version" FROM "change_log"
      WHERE "restaurant_id" = ${bizId} AND "id" > ${mark} ORDER BY "id"`;
  const mark = async () => {
    const [r] = await prisma.$queryRaw<{ m: bigint | null }[]>`
      SELECT max("id") AS "m" FROM "change_log"`;
    return r?.m ?? 0n;
  };
  const taxRows = async () => {
    const [r] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS "n" FROM "tax_settings_history" WHERE "restaurant_id" = ${bizId}`;
    return r.n;
  };

  beforeAll(async () => {
    prisma = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: process.env.DATABASE_URL ?? '',
        max: 3,
      }),
    });
    await prisma.$executeRaw`
      INSERT INTO "users" ("id", "email", "updated_at")
      VALUES (${userId}, ${`${userId}@example.test`}, now())`;
    await prisma.$executeRaw`
      INSERT INTO "restaurants" ("id", "name", "slug", "address", "contact", "owner_id",
        "business_info", "settings", "updated_at")
      VALUES (${bizId}, 'Trigger test', ${bizId}, '{"country":"IN"}', '{}', ${userId},
        '{}', '{"versions":{"tax":1},"taxRate":"5","tax":{"regime":"gst","registrationNumber":"29ABCDE1234F1Z5","legalName":"Ravi Kumar"}}', now())`;
  });

  afterAll(async () => {
    // Also proves a business delete cascades through the triggers (no FK on
    // change_log to trip over).
    await prisma.$executeRaw`DELETE FROM "restaurants" WHERE "id" = ${bizId}`;
    await prisma.$executeRaw`DELETE FROM "users" WHERE "id" = ${userId}`;
    await prisma.$executeRaw`DELETE FROM "change_log" WHERE "restaurant_id" = ${bizId}`;
    await prisma.$disconnect();
  });

  it('orders: insert, update and delete each write one row; a rollback writes none', async () => {
    const m = await mark();
    const id = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO "orders" ("id", "order_number", "restaurant_id", "order_type", "customer_info",
        "items", "pricing", "timestamps", "updated_at", "staff_id", "staff_name")
      VALUES (${id}, ${`T-${id}`}, ${bizId}, 'takeaway', '{}', '[]', '{}', '{}', now(), ${userId}, 'x')`;
    await prisma.$executeRaw`UPDATE "orders" SET "status" = 'completed', "updated_at" = now() WHERE "id" = ${id}`;
    await prisma
      .$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE "orders" SET "updated_at" = now() WHERE "id" = ${id}`;
        throw new Error('rollback');
      })
      .catch(() => undefined);
    await prisma.$executeRaw`DELETE FROM "orders" WHERE "id" = ${id}`;
    const rows = await since(m);
    expect(rows.map((r) => [r.entity, r.entity_id, r.op])).toEqual([
      ['order', id, 'upsert'],
      ['order', id, 'upsert'],
      ['order', id, 'delete'],
    ]);
    expect(rows.every((r) => r.version > 0n)).toBe(true);
  });

  it('tables and floor areas (version = layout_version)', async () => {
    const m = await mark();
    const area = randomUUID();
    const table = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO "floor_areas" ("id", "restaurant_id", "name", "layout_version", "updated_at")
      VALUES (${area}, ${bizId}, 'Main', 3, now())`;
    await prisma.$executeRaw`
      INSERT INTO "tables" ("id", "restaurant_id", "table_number", "display_name", "capacity",
        "position", "settings", "updated_at")
      VALUES (${table}, ${bizId}, ${`T${table.slice(0, 4)}`}, 'T1', 4, '{}', '{}', now())`;
    await prisma.$executeRaw`UPDATE "floor_areas" SET "layout_version" = 4 WHERE "id" = ${area}`;
    await prisma.$executeRaw`DELETE FROM "tables" WHERE "id" = ${table}`;
    const rows = await since(m);
    expect(
      rows.map((r) => [r.entity, r.entity_id, r.op, Number(r.version)]),
    ).toEqual([
      ['floor', area, 'upsert', 3],
      ['table', table, 'upsert', expect.any(Number)],
      ['floor', area, 'upsert', 4],
      ['table', table, 'delete', expect.any(Number)],
    ]);
  });

  it('stock states: entity id is "<item>:<option>", the dish itself has an empty option', async () => {
    const m = await mark();
    await prisma.$executeRaw`
      INSERT INTO "catalog_stock_state" ("restaurant_id", "menu_item_id", "option_id", "portions", "state", "updated_at")
      VALUES (${bizId}, 'dish-1', '', 3, 'low', now()), (${bizId}, 'dish-1', 'opt-2', 0, 'out', now())`;
    await prisma.$executeRaw`
      DELETE FROM "catalog_stock_state" WHERE "restaurant_id" = ${bizId} AND "option_id" = 'opt-2'`;
    const rows = await since(m);
    expect(rows.map((r) => [r.entity, r.entity_id, r.op])).toEqual([
      ['stock', 'dish-1:', 'upsert'],
      ['stock', 'dish-1:opt-2', 'upsert'],
      ['stock', 'dish-1:opt-2', 'delete'],
    ]);
  });

  it('members: role/status/permissions changes are logged, a commission edit is not', async () => {
    const m = await mark();
    const bu = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO "business_users" ("id", "restaurant_id", "user_id", "role", "updated_at")
      VALUES (${bu}, ${bizId}, ${userId}, 'staff', now())`;
    await prisma.$executeRaw`UPDATE "business_users" SET "commission_type" = 'flat', "commission_value" = 10 WHERE "id" = ${bu}`;
    await prisma.$executeRaw`UPDATE "business_users" SET "role" = 'manager' WHERE "id" = ${bu}`;
    await prisma.$executeRaw`UPDATE "business_users" SET "permissions" = ARRAY['operations:read'] WHERE "id" = ${bu}`;
    await prisma.$executeRaw`UPDATE "business_users" SET "status" = 'removed' WHERE "id" = ${bu}`;
    await prisma.$executeRaw`DELETE FROM "business_users" WHERE "id" = ${bu}`;
    const rows = await since(m);
    expect(rows.map((r) => [r.entity, r.entity_id, r.op])).toEqual([
      ['member', userId, 'upsert'],
      ['member', userId, 'upsert'],
      ['member', userId, 'upsert'],
      ['member', userId, 'upsert'],
      ['member', userId, 'delete'],
    ]);
  });

  it('settings: one row per moved section; a save without a bump is one "*" row', async () => {
    const m = await mark();
    await prisma.$executeRaw`
      UPDATE "restaurants" SET "settings" = "settings"
        || '{"versions":{"tax":1,"identity":2,"paymentMethods":5}}'::jsonb
      WHERE "id" = ${bizId}`;
    await prisma.$executeRaw`
      UPDATE "restaurants" SET "settings" = "settings" || '{"display":{"x":1}}'::jsonb
      WHERE "id" = ${bizId}`;
    const rows = await since(m);
    expect(
      rows.map((r) => [r.entity, r.entity_id, Number(r.version)]).sort(),
    ).toEqual(
      [
        ['settings', 'identity', 2],
        ['settings', 'paymentMethods', 5],
        ['settings', '*', expect.any(Number)],
      ].sort(),
    );
  });

  it('tax history: every tax input writes a row, identity edits and unrelated saves do not, and no GSTIN or legal name is copied', async () => {
    const start = await taxRows();
    // Unrelated settings save.
    await prisma.$executeRaw`
      UPDATE "restaurants" SET "settings" = "settings" || '{"display":{"y":2}}'::jsonb WHERE "id" = ${bizId}`;
    // Identity-only edits inside the tax section.
    await prisma.$executeRaw`
      UPDATE "restaurants" SET "settings" = jsonb_set("settings", '{tax,legalName}', '"Ravi K"') WHERE "id" = ${bizId}`;
    await prisma.$executeRaw`
      UPDATE "restaurants" SET "settings" = jsonb_set("settings", '{tax,registrationNumber}', '"29ABCDE1234F1Z6"') WHERE "id" = ${bizId}`;
    expect(await taxRows()).toBe(start);

    await prisma.$executeRaw`
      UPDATE "restaurants" SET "settings" = jsonb_set("settings", '{tax,regime}', '"vat"') WHERE "id" = ${bizId}`;
    await prisma.$executeRaw`
      UPDATE "restaurants" SET "settings" = jsonb_set("settings", '{taxRate}', '"12"') WHERE "id" = ${bizId}`;
    await prisma.$executeRaw`
      UPDATE "restaurants" SET "settings" = "settings" || '{"serviceCharge":{"enabled":true,"rate":10}}'::jsonb WHERE "id" = ${bizId}`;
    await prisma.$executeRaw`UPDATE "restaurants" SET "currency" = 'USD' WHERE "id" = ${bizId}`;
    await prisma.$executeRaw`UPDATE "restaurants" SET "address" = '{"country":"US"}' WHERE "id" = ${bizId}`;
    await prisma.$executeRaw`UPDATE "restaurants" SET "type" = 'retail' WHERE "id" = ${bizId}`;
    expect(await taxRows()).toBe(start + 6);

    const [latest] = await prisma.$queryRaw<
      { settings: Record<string, unknown> }[]
    >`
      SELECT "settings" FROM "tax_settings_history" WHERE "restaurant_id" = ${bizId}
      ORDER BY "id" DESC LIMIT 1`;
    expect(latest.settings).toMatchObject({
      tax: { regime: 'vat' },
      taxRate: '12',
      serviceCharge: { enabled: true, rate: 10 },
      currency: 'USD',
      country: 'US',
      type: 'retail',
    });
    const all = await prisma.$queryRaw<{ s: string }[]>`
      SELECT "settings"::text AS "s" FROM "tax_settings_history" WHERE "restaurant_id" = ${bizId}`;
    for (const r of all) {
      expect(r.s).not.toContain('29ABCDE');
      expect(r.s).not.toContain('Ravi');
    }
  });
});
