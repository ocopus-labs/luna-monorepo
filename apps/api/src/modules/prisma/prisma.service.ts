import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import {
  createImpersonationAuditExtension,
  createTenantExtension,
  tenantEnforcementEnabled,
} from 'src/lib/tenant';
import { createSessionCacheInvalidationExtension } from 'src/lib/auth/session-cache';

/**
 * pg pool size per process (`DATABASE_POOL_MAX`, default 20). Keep
 * processes x pool below Postgres `max_connections`, leaving headroom for
 * migrations, psql and a deploy's old+new overlap, or put PgBouncer in front.
 */
export function resolvePoolMax(raw = process.env.DATABASE_POOL_MAX): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 20;
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    // Prisma 7 connects through a driver adapter (node-postgres), so the pool
    // is pg's: the old `connection_limit=20&pool_timeout=30` URL parameters
    // become `max` and `connectionTimeoutMillis` (which in pg also covers
    // waiting for a free pooled connection).
    const adapter = new PrismaPg({
      connectionString: process.env.DATABASE_URL ?? '',
      max: resolvePoolMax(),
      connectionTimeoutMillis: 30_000,
    });

    super({
      adapter,
      log:
        process.env.NODE_ENV === 'production'
          ? ['error', 'warn']
          : [
              { emit: 'event', level: 'query' },
              { emit: 'stdout', level: 'info' },
              { emit: 'stdout', level: 'warn' },
              { emit: 'stdout', level: 'error' },
            ],
      transactionOptions: {
        maxWait: 5000,
        timeout: 15000,
      },
    });

    if (process.env.NODE_ENV !== 'production') {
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
    // acting admin on tenant audit rows (platform-admin brief §9).
    return this.$extends(createTenantExtension({ enforce }))
      .$extends(createSessionCacheInvalidationExtension())
      .$extends(createImpersonationAuditExtension()) as unknown as this;
  }

  async onModuleInit() {
    await this.$connect();
    this.logger.log(`Prisma connected (pg pool: max=${resolvePoolMax()})`);
  }

  async onModuleDestroy() {
    await this.$disconnect();
    this.logger.log('Prisma disconnected');
  }
}
