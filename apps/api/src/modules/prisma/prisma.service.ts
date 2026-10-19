import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import {
  createAuditRedactionExtension,
  createImpersonationAuditExtension,
  createTenantExtension,
  tenantEnforcementEnabled,
} from 'src/lib/tenant';
import { createSessionCacheInvalidationExtension } from 'src/lib/auth/session-cache';
import { createDeviceCacheInvalidationExtension } from 'src/lib/auth/device-record-cache';
import {
  PoolProbe,
  createStatementNameGenerator,
  pgbouncerMode,
  poolProbeOptions,
  preparedStatementsEnabled,
  preparedStatementsMax,
  prismaQueryLogEnabled,
  resolvePoolConfig,
  resolvePoolMax,
  type StatementNameGenerator,
} from 'src/lib/db';

export { resolvePoolMax };

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);
  private readonly pool: Pool;
  private readonly probe: PoolProbe;
  private readonly statementNames: StatementNameGenerator | undefined;
  private readonly pgbouncer: boolean;

  constructor() {
    // Prisma 7 connects through a driver adapter (node-postgres), so the pool
    // is pg's. We build it ourselves (same `pg` instance as the adapter) to
    // set its timeouts and to read its counters in the pool probe; the
    // adapter ends it on $disconnect (`disposeExternalPool`). Settings and
    // their env overrides: src/lib/db/pg-pool.ts.
    //
    // Behind PgBouncer (perf PR 3) DATABASE_URL is the pooler and hot
    // statements are sent as named prepared statements; with no PgBouncer env
    // set, both stay as before (direct URL, unnamed statements). See
    // src/lib/db/database-urls.ts and statement-names.ts.
    const poolConfig = resolvePoolConfig();
    const pool = new Pool(poolConfig);
    const statementNames = preparedStatementsEnabled()
      ? createStatementNameGenerator({
          maxStatements: preparedStatementsMax(),
        })
      : undefined;
    const adapter = new PrismaPg(pool, {
      disposeExternalPool: true,
      ...(statementNames ? { statementNameGenerator: statementNames } : {}),
    });
    const logQueries = prismaQueryLogEnabled();

    super({
      adapter,
      log: [
        ...(logQueries
          ? [{ emit: 'event' as const, level: 'query' as const }]
          : []),
        ...(process.env.NODE_ENV === 'production'
          ? [
              { emit: 'stdout' as const, level: 'warn' as const },
              { emit: 'stdout' as const, level: 'error' as const },
            ]
          : [
              { emit: 'stdout' as const, level: 'info' as const },
              { emit: 'stdout' as const, level: 'warn' as const },
              { emit: 'stdout' as const, level: 'error' as const },
            ]),
      ],
      transactionOptions: {
        maxWait: 5000,
        timeout: 15000,
      },
    });

    this.pool = pool;
    this.statementNames = statementNames;
    this.pgbouncer = pgbouncerMode();
    this.probe = new PoolProbe(
      pool,
      this.logger,
      poolProbeOptions(poolConfig.max ?? resolvePoolMax()),
    );

    // Statement + parameter logging only on explicit request: the parameters
    // carry customer PII and formatting every query costs CPU.
    if (logQueries) {
      this.logger.warn(
        'PRISMA_LOG_QUERIES is on: every SQL statement is logged WITH its parameters (PII). Debug use only.',
      );
      (this as any).$on('query', (e: any) => {
        this.logger.debug(
          `Query: ${e.query} — Params: ${e.params} — Duration: ${e.duration}ms`,
        );
      });
    }

    // Tenant-isolation guard rail. Every model operation is scoped/checked by
    // the active TenantContext (see src/lib/tenant). Defaults to shadow mode —
    // it only *logs* would-be cross-tenant access and never changes query args
    // — until TENANT_ISOLATION_ENFORCE=true flips it to blocking. The extended
    // client proxies all PrismaClient APIs (models, $transaction, $connect,
    // lifecycle), so returning it from the constructor keeps DI + lifecycle
    // hooks intact while routing every query through the guard.
    const enforce = tenantEnforcementEnabled();
    this.logger.log(
      `Tenant isolation active (mode: ${enforce ? 'ENFORCE' : 'shadow'})`,
    );
    //
    // The session-cache extension drops cached staff sessions whenever a
    // session or user row is written (sign-out, revoke, ban, role change);
    // see src/lib/auth/session-cache.ts. Support-session writes stamp the
    // acting admin on tenant audit rows (platform-admin brief §9). Every
    // tenant audit row's `details` loses guest and staff contact details
    // (compliance PR-1, src/lib/common/utils/audit-redaction.util.ts).
    return (
      this.$extends(createTenantExtension({ enforce }))
        .$extends(createSessionCacheInvalidationExtension())
        // Device records the signature check caches (perf PR 2).
        .$extends(createDeviceCacheInvalidationExtension())
        .$extends(createImpersonationAuditExtension())
        .$extends(createAuditRedactionExtension()) as unknown as this
    );
  }

  async onModuleInit() {
    await this.$connect();
    this.probe.start();
    const o = this.pool.options;
    this.logger.log(
      `Prisma connected (pg pool: max=${o.max} min=${o.min} idle=${o.idleTimeoutMillis}ms connectTimeout=${o.connectionTimeoutMillis}ms; ${this.pgbouncer ? 'via PgBouncer (transaction pooling)' : 'direct'}; prepared statements ${this.statementNames ? 'on' : 'off'})`,
    );
  }

  async onModuleDestroy() {
    this.probe.stop();
    await this.$disconnect();
    this.logger.log('Prisma disconnected');
  }
}
