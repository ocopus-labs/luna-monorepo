import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma';

/** Rows sealed per call of the SQL sealer: one short transaction each. */
export const SEAL_BATCH = 1000;
/** Businesses with unsealed rows taken per tick; the rest wait a minute. */
const BUSINESSES_PER_TICK = 500;
/** Batches per business per tick, so one huge tenant can't starve the rest. */
const MAX_BATCHES_PER_CHAIN = 20;

export type AuditChainBreak =
  | 'sequence_gap'
  | 'prev_hash_mismatch'
  | 'hash_mismatch'
  | 'partial_seal'
  | 'head_mismatch';

export interface AuditChainReport {
  /** `business:<id>`, `franchise:<id>` (RX-34) or `platform`. */
  chain: string;
  ok: boolean;
  /** Sealed rows walked. */
  checked: number;
  /** Rows not sealed yet (written in the last minute or so). */
  unsealed: number;
  lastSeq: number;
  /** The first row that doesn't fit the chain, when one doesn't. */
  firstBrokenId: string | null;
  reason: AuditChainBreak | null;
  verifiedAt: string;
}

interface VerifyRow {
  checked: bigint | number;
  unsealed: bigint | number;
  last_seq: bigint | number;
  first_broken_id: string | null;
  broken_reason: string | null;
}

/**
 * The audit-log hash chain (compliance PR-6,
 * docs/compliance/audit-log-integrity.md). The hashing, sealing and
 * verifying live in SQL (migration `20261126100000_breach_readiness`), so
 * there is one canonical serialisation and the production `app` role needs
 * no UPDATE on the audit tables. This service only drives it:
 *
 * - every minute it seals the rows written since the last tick (never on
 *   the insert path, so no order or payment transaction waits on a chain);
 * - hourly it logs each chain head that moved, a PII-free line the log
 *   store keeps for 180 days+ (an external anchor: rewriting a whole chain
 *   in the database can't rewrite those lines);
 * - on demand (admin) it verifies a chain and names the first broken row.
 */
@Injectable()
export class AuditChainService {
  private readonly logger = new Logger(AuditChainService.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  @CronLock('audit:chain-seal', { ttlMs: 5 * 60_000 })
  async sealPending(): Promise<{
    businesses: number;
    franchises: number;
    rows: number;
  }> {
    const pending = await this.prisma.$queryRaw<{ business_id: string }[]>`
      SELECT DISTINCT "business_id" FROM "audit_logs"
      WHERE "hash" IS NULL
      LIMIT ${BUSINESSES_PER_TICK}`;
    let rows = 0;
    for (const { business_id } of pending) {
      rows += await this.sealBusiness(business_id);
    }
    // RX-34: one chain per franchise over franchise_audit_logs.
    const franchises = await this.prisma.$queryRaw<{ franchise_id: string }[]>`
      SELECT DISTINCT "franchise_id" FROM "franchise_audit_logs"
      WHERE "hash" IS NULL
      LIMIT ${BUSINESSES_PER_TICK}`;
    for (const { franchise_id } of franchises) {
      rows += await this.sealFranchise(franchise_id);
    }
    rows += await this.sealPlatform();
    return {
      businesses: pending.length,
      franchises: franchises.length,
      rows,
    };
  }

  /** Seal one franchise's unsealed audit rows (bounded); rows sealed. */
  async sealFranchise(
    franchiseId: string,
    maxBatches = MAX_BATCHES_PER_CHAIN,
  ): Promise<number> {
    let total = 0;
    for (let i = 0; i < maxBatches; i++) {
      const [{ n }] = await this.prisma.$queryRaw<{ n: number }[]>`
        SELECT franchise_audit_chain_seal(${franchiseId}, ${SEAL_BATCH}::int) AS n`;
      total += Number(n);
      if (Number(n) < SEAL_BATCH) break;
    }
    return total;
  }

  /** Seal one business's unsealed rows (bounded); returns rows sealed. */
  async sealBusiness(
    businessId: string,
    maxBatches = MAX_BATCHES_PER_CHAIN,
  ): Promise<number> {
    let total = 0;
    for (let i = 0; i < maxBatches; i++) {
      const [{ n }] = await this.prisma.$queryRaw<{ n: number }[]>`
        SELECT audit_chain_seal(${businessId}, ${SEAL_BATCH}::int) AS n`;
      total += Number(n);
      if (Number(n) < SEAL_BATCH) break;
    }
    return total;
  }

  async sealPlatform(maxBatches = MAX_BATCHES_PER_CHAIN): Promise<number> {
    let total = 0;
    for (let i = 0; i < maxBatches; i++) {
      const [{ n }] = await this.prisma.$queryRaw<{ n: number }[]>`
        SELECT platform_audit_chain_seal(${SEAL_BATCH}::int) AS n`;
      total += Number(n);
      if (Number(n) < SEAL_BATCH) break;
    }
    return total;
  }

  /**
   * Hourly anchor: one log line per chain head that moved in the last hour
   * (plus a margin). Ids and hashes only.
   */
  @Cron(CronExpression.EVERY_HOUR)
  @CronLock('audit:chain-anchor', { ttlMs: 10 * 60_000 })
  async logAnchors(now: Date = new Date()): Promise<number> {
    const since = new Date(now.getTime() - 65 * 60_000);
    const heads = await this.prisma.auditChainHead.findMany({
      where: { updatedAt: { gte: since } },
      select: { chainKey: true, lastSeq: true, lastHash: true },
      orderBy: { chainKey: 'asc' },
    });
    for (const h of heads) {
      this.logger.log(
        `audit chain anchor ${h.chainKey} seq=${h.lastSeq.toString()} hash=${h.lastHash}`,
      );
    }
    return heads.length;
  }

  /** Seal what's pending for the business, then walk its whole chain. */
  async verifyBusiness(businessId: string): Promise<AuditChainReport> {
    await this.sealBusiness(businessId);
    const [row] = await this.prisma.$queryRaw<VerifyRow[]>`
      SELECT * FROM audit_chain_verify(${businessId})`;
    return this.report(`business:${businessId}`, row);
  }

  /** RX-34: seal what's pending for the franchise, then walk its chain. */
  async verifyFranchise(franchiseId: string): Promise<AuditChainReport> {
    await this.sealFranchise(franchiseId);
    const [row] = await this.prisma.$queryRaw<VerifyRow[]>`
      SELECT * FROM franchise_audit_chain_verify(${franchiseId})`;
    return this.report(`franchise:${franchiseId}`, row);
  }

  async verifyPlatform(): Promise<AuditChainReport> {
    await this.sealPlatform();
    const [row] = await this.prisma.$queryRaw<VerifyRow[]>`
      SELECT * FROM platform_audit_chain_verify()`;
    return this.report('platform', row);
  }

  private report(chain: string, row: VerifyRow): AuditChainReport {
    const reason = (row?.broken_reason ?? null) as AuditChainBreak | null;
    const out: AuditChainReport = {
      chain,
      ok: !reason,
      checked: Number(row?.checked ?? 0),
      unsealed: Number(row?.unsealed ?? 0),
      lastSeq: Number(row?.last_seq ?? 0),
      firstBrokenId: row?.first_broken_id ?? null,
      reason,
      verifiedAt: new Date().toISOString(),
    };
    if (!out.ok) {
      // An integrity failure is a security event (runbook §2, sev2 until
      // explained): loud in the log, ids only.
      this.logger.error(
        `audit chain BROKEN ${chain} at ${out.firstBrokenId} (${out.reason}) after ${out.checked} rows`,
      );
    }
    return out;
  }
}
