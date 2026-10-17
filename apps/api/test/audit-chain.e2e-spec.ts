// Compliance PR-6 acceptance, against a REAL database (pos_test): the audit
// log hash chain, its append-only guard and the RESTRICT business FK.
//
// - Tampering a row (as someone with the database's owner powers would, past
//   the guard) makes verifyAuditChain name that row; deleting one names the
//   row after the gap; deleting the newest shows as a head mismatch.
// - A business can't be hard-deleted while it has audit rows in term, and
//   the app can't UPDATE, DELETE or TRUNCATE audit rows.
// - The retention purge (rows older than a year) moves the chain's anchor
//   and the chain still verifies.
// - The MCP intent outcome is a new row, not an edit (the old UPDATE would
//   now be refused).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/audit-chain.e2e-spec.ts
import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditChainService } from 'src/modules/audit-integrity';
import { McpContextFactory } from 'src/modules/mcp/mcp-context.factory';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const YEAR = 365 * 24 * 60 * 60 * 1000;

d('audit log integrity (compliance PR-6) on pos_test', () => {
  let prisma: PrismaService;
  let chain: AuditChainService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const ids: string[] = [];

  /** Run statements with the guard lifted, as a DB owner could. */
  const asOwner = (sql: string, ...params: unknown[]) =>
    prisma.$transaction([
      prisma.$queryRaw`SELECT set_config('luna.audit_maintenance', 'on', true)`,
      prisma.$executeRawUnsafe(sql, ...params),
    ]);

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    chain = new AuditChainService(prisma);
    await prisma.user.create({
      data: { id: ownerId, email: `chain-${run}@example.test`, name: 'Owner' },
    });
    await prisma.restaurant.create({
      data: {
        id: businessId,
        name: `Chain ${run}`,
        slug: `chain-${run}`,
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
      },
    });
    // Ten rows, a few in parallel (concurrent writers in one business).
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        prisma.auditLog
          .create({
            data: {
              restaurantId: businessId,
              userId: ownerId,
              action: 'order.create',
              resource: 'order',
              resourceId: `o-${i}`,
              details: { orderNumber: i, total: '100.00' },
              // A forged seal on insert is cleared by the guard.
              hash: 'forged',
              chainSeq: 999,
            },
            select: { id: true },
          })
          .then((r) => ids.push(r.id)),
      ),
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    await deleteTestAuditRows(prisma, [businessId]);
    await prisma.restaurant.deleteMany({ where: { id: businessId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  const ordered = () =>
    prisma.auditLog.findMany({
      where: { restaurantId: businessId },
      orderBy: { chainSeq: 'asc' },
      select: { id: true, chainSeq: true },
    });

  it('clears chain values on insert and seals rows afterwards', async () => {
    const before = await prisma.auditLog.findMany({
      where: { restaurantId: businessId },
      select: { hash: true, chainSeq: true },
    });
    expect(before.every((r) => r.hash === null && r.chainSeq === null)).toBe(
      true,
    );
    expect(await chain.sealBusiness(businessId)).toBe(10);
    const rows = await ordered();
    expect(rows.map((r) => Number(r.chainSeq))).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
  });

  it('verifies an intact chain', async () => {
    const report = await chain.verifyBusiness(businessId);
    expect(report).toMatchObject({
      ok: true,
      checked: 10,
      unsealed: 0,
      lastSeq: 10,
      firstBrokenId: null,
      reason: null,
    });
  });

  it('refuses UPDATE, in-term DELETE and TRUNCATE from the app', async () => {
    const [first] = await ordered();
    await expect(
      prisma.auditLog.update({
        where: { id: first.id },
        data: { action: 'order.void' },
      }),
    ).rejects.toThrow(/AUDIT_APPEND_ONLY/);
    await expect(
      prisma.auditLog.delete({ where: { id: first.id } }),
    ).rejects.toThrow(/AUDIT_IN_TERM/);
    await expect(
      prisma.$executeRawUnsafe('TRUNCATE "audit_logs"'),
    ).rejects.toThrow(/AUDIT_APPEND_ONLY/);
  });

  it('a business with audit rows in term cannot be hard-deleted', async () => {
    await expect(
      prisma.restaurant.delete({ where: { id: businessId } }),
    ).rejects.toThrow();
    expect(await prisma.restaurant.count({ where: { id: businessId } })).toBe(
      1,
    );
    expect(
      await prisma.auditLog.count({ where: { restaurantId: businessId } }),
    ).toBe(10);
  });

  it('names the first tampered row (hash_mismatch)', async () => {
    const rows = await ordered();
    const victim = rows[4];
    await asOwner(
      `UPDATE "audit_logs" SET "details" = jsonb_set("details", '{total}', '"1.00"') WHERE "id" = $1`,
      victim.id,
    );
    const report = await chain.verifyBusiness(businessId);
    expect(report.ok).toBe(false);
    expect(report.firstBrokenId).toBe(victim.id);
    expect(report.reason).toBe('hash_mismatch');
    expect(report.checked).toBe(4);
    // Put it back: the chain verifies again.
    await asOwner(
      `UPDATE "audit_logs" SET "details" = jsonb_set("details", '{total}', '"100.00"') WHERE "id" = $1`,
      victim.id,
    );
    expect((await chain.verifyBusiness(businessId)).ok).toBe(true);
  });

  it('names the row after a deleted one (sequence_gap) and a deleted tail', async () => {
    const rows = await ordered();
    const snapshot = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
      `SELECT * FROM "audit_logs" WHERE "id" = ANY($1::text[])`,
      [rows[2].id, rows[9].id],
    );
    await asOwner(`DELETE FROM "audit_logs" WHERE "id" = $1`, rows[2].id);
    let report = await chain.verifyBusiness(businessId);
    expect(report).toMatchObject({
      ok: false,
      firstBrokenId: rows[3].id,
      reason: 'sequence_gap',
    });

    // Restore it, then drop the newest row: the head no longer matches.
    const restore = async (r: Record<string, unknown>) =>
      asOwner(
        `INSERT INTO "audit_logs" ("id","restaurant_id","user_id","action","resource","resource_id","details","ip_address","user_agent","created_at","chain_seq","prev_hash","hash")
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13)`,
        r.id,
        r.restaurant_id,
        r.user_id,
        r.action,
        r.resource,
        r.resource_id,
        JSON.stringify(r.details),
        r.ip_address,
        r.user_agent,
        r.created_at,
        r.chain_seq,
        r.prev_hash,
        r.hash,
      );
    await restore(snapshot.find((r) => r.id === rows[2].id) ?? {});
    expect((await chain.verifyBusiness(businessId)).ok).toBe(true);

    await asOwner(`DELETE FROM "audit_logs" WHERE "id" = $1`, rows[9].id);
    report = await chain.verifyBusiness(businessId);
    expect(report).toMatchObject({
      ok: false,
      firstBrokenId: rows[8].id,
      reason: 'head_mismatch',
    });
    await restore(snapshot.find((r) => r.id === rows[9].id) ?? {});
    expect((await chain.verifyBusiness(businessId)).ok).toBe(true);
  });

  it('the retention purge removes rows past a year and the chain restarts at its anchor', async () => {
    const rows = await ordered();
    // Age the two oldest rows past the term (as if written two years ago).
    // Changing created_at changes their hash, so re-seal from scratch first:
    // clear the chain, age, seal again.
    await asOwner(
      `UPDATE "audit_logs" SET "chain_seq" = NULL, "prev_hash" = NULL, "hash" = NULL WHERE "restaurant_id" = $1`,
      businessId,
    );
    await asOwner(
      `DELETE FROM "audit_chain_heads" WHERE "chain_key" = $1`,
      `business:${businessId}`,
    );
    const old = new Date(Date.now() - 2 * YEAR);
    await asOwner(
      `UPDATE "audit_logs" SET "created_at" = $2 WHERE "id" = ANY($1::text[])`,
      [rows[0].id, rows[1].id],
      old,
    );
    expect(await chain.sealBusiness(businessId)).toBe(10);
    expect((await chain.verifyBusiness(businessId)).ok).toBe(true);

    const aged = await prisma.auditLog.findMany({
      where: {
        restaurantId: businessId,
        createdAt: { lt: new Date(Date.now() - YEAR) },
      },
      select: { id: true },
    });
    expect(aged).toHaveLength(2);
    // A purge cut-off inside the term fails whole (the guard refuses it).
    await expect(
      prisma.$queryRaw`SELECT audit_chain_purge(${businessId}, ${new Date()}::timestamp)`,
    ).rejects.toThrow(/AUDIT_IN_TERM/);
    // The retention purge: the chain prefix older than a year, no
    // maintenance flag needed.
    const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT audit_chain_purge(${businessId}, ${new Date(Date.now() - YEAR)}::timestamp) AS n`;
    expect(Number(n)).toBe(2);
    expect(
      await prisma.auditLog.count({
        where: { id: { in: aged.map((a) => a.id) } },
      }),
    ).toBe(0);
    const head = await prisma.auditChainHead.findUniqueOrThrow({
      where: { chainKey: `business:${businessId}` },
    });
    expect(Number(head.anchorSeq)).toBe(2);
    const report = await chain.verifyBusiness(businessId);
    expect(report).toMatchObject({ ok: true, checked: 8, lastSeq: 10 });
  });

  it('records an MCP intent outcome as a new row (the intent is never edited)', async () => {
    // Only the audit methods are exercised: build it without its 40 services.
    const factory = Object.create(
      McpContextFactory.prototype,
    ) as McpContextFactory;
    Object.assign(factory, {
      prisma,
      logger: new Logger('McpContextFactory'),
    });
    const intentId = await factory.recordIntent({
      context: {
        businessId,
        userId: ownerId,
        scopes: [],
        permissions: [],
        source: 'mcp',
      } as never,
      toolName: 'orders.void',
      toolCallId: `call-${run}`,
    });
    await factory.completeIntent(intentId, {
      status: 'completed',
      durationMs: 12,
    });
    const intent = await prisma.auditLog.findUniqueOrThrow({
      where: { id: intentId },
    });
    expect((intent.details as Record<string, unknown>).status).toBe(
      'attempted',
    );
    const outcome = await prisma.auditLog.findFirstOrThrow({
      where: {
        restaurantId: businessId,
        action: 'assistant.tool_intent.outcome',
      },
    });
    expect(outcome.details).toMatchObject({
      intentId: String(intentId),
      tool: 'orders.void',
      status: 'completed',
      durationMs: 12,
    });
    expect((await chain.verifyBusiness(businessId)).ok).toBe(true);
  });

  it('the platform chain verifies', async () => {
    const report = await chain.verifyPlatform();
    expect(report.ok).toBe(true);
    expect(report.unsealed).toBe(0);
  });
});
