import { ForbiddenException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantContext } from './tenant-context';

/**
 * Models that carry a `restaurantId` and must never leak across tenants. Kept in
 * sync with the isolation set the schema enforces (every model here has a
 * `restaurantId` column).
 */
export const TENANT_MODELS = new Set<string>([
  'Order',
  'Customer',
  'Table',
  'MenuItem',
  'InventoryItem',
  'Expense',
  'ExpenseCategory',
  'Payment',
  'Refund',
  'Reservation',
  'KitchenStation',
  'CashDrawerSession',
  'AuditLog',
  'StaffFavorite',
  'LoyaltyAccount',
  'LoyaltyTransaction',
  'StockTransaction',
]);

/** Operations whose `where` clause can be safely scoped by injecting restaurantId. */
export const WHERE_SCOPED_OPS = new Set<string>([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'count',
  'aggregate',
  'groupBy',
  'updateMany',
  'deleteMany',
]);

/** Operations that write new rows whose `data` should carry restaurantId. */
export const DATA_SCOPED_OPS = new Set<string>(['create', 'createMany']);

const logger = new Logger('TenantIsolation');

export class CrossTenantAccessError extends ForbiddenException {
  constructor(model: string, operation: string) {
    super(`Cross-tenant ${operation} on ${model} is not allowed`);
  }
}

type WhereRecord = Record<string, unknown> & { restaurantId?: unknown };

/**
 * Result of the pure scoping decision. Kept separate from the Prisma plumbing so
 * it can be unit-tested exhaustively without a database.
 */
export type ScopeDecision =
  | { kind: 'passthrough' }
  | { kind: 'scoped'; args: unknown }
  | { kind: 'violation'; reason: string };

/**
 * Pure core: given a model/operation/args and the active restaurantId, decide
 * whether to pass through untouched, rewrite the args with tenant scoping, or
 * flag a cross-tenant violation. No side effects, no Prisma, no context reads —
 * everything needed is passed in.
 */
export function decideScope(
  model: string | undefined,
  operation: string,
  args: unknown,
  restaurantId: string | undefined,
): ScopeDecision {
  // No model (raw queries), unknown model, or no active tenant → nothing to do.
  if (!model || !TENANT_MODELS.has(model) || !restaurantId) {
    return { kind: 'passthrough' };
  }

  const a = (args ?? {}) as Record<string, unknown>;

  if (WHERE_SCOPED_OPS.has(operation)) {
    const where = (a.where ?? {}) as WhereRecord;
    if (
      where.restaurantId !== undefined &&
      where.restaurantId !== restaurantId
    ) {
      return {
        kind: 'violation',
        reason: `where.restaurantId=${String(where.restaurantId)} != context ${restaurantId}`,
      };
    }
    return {
      kind: 'scoped',
      args: { ...a, where: { ...where, restaurantId } },
    };
  }

  if (operation === 'create') {
    const data = (a.data ?? {}) as WhereRecord;
    if (data.restaurantId !== undefined && data.restaurantId !== restaurantId) {
      return {
        kind: 'violation',
        reason: `data.restaurantId=${String(data.restaurantId)} != context ${restaurantId}`,
      };
    }
    return {
      kind: 'scoped',
      args: { ...a, data: { ...data, restaurantId } },
    };
  }

  if (operation === 'createMany') {
    const rows = Array.isArray(a.data) ? (a.data as WhereRecord[]) : [];
    for (const row of rows) {
      if (row.restaurantId !== undefined && row.restaurantId !== restaurantId) {
        return {
          kind: 'violation',
          reason: `createMany row.restaurantId=${String(row.restaurantId)} != context ${restaurantId}`,
        };
      }
    }
    return {
      kind: 'scoped',
      args: {
        ...a,
        data: rows.map((row) => ({ ...row, restaurantId })),
      },
    };
  }

  // upsert / by-unique-id ops (findUnique, update, delete): the where must stay
  // a bare unique selector, so we cannot inject restaurantId without breaking
  // Prisma's typing. If the caller supplied a mismatched restaurantId we can
  // still catch it; otherwise pass through (these are covered by the service-
  // level restaurantId filters and are a documented follow-up for result-level
  // assertion).
  const where = (a.where ?? {}) as WhereRecord;
  if (where.restaurantId !== undefined && where.restaurantId !== restaurantId) {
    return {
      kind: 'violation',
      reason: `where.restaurantId=${String(where.restaurantId)} != context ${restaurantId}`,
    };
  }
  return { kind: 'passthrough' };
}

/** Shape of the Prisma `$allOperations` hook argument we depend on. */
export interface AllOperationsArgs {
  model?: string;
  operation: string;
  args: unknown;
  query: (args: unknown) => Promise<unknown>;
}

/**
 * The core operation handler: applies {@link decideScope} to a single model
 * operation using the active {@link TenantContext}. Exported directly so it can
 * be unit-tested without reaching into Prisma's extension internals; also wired
 * into the real client by {@link createTenantExtension}.
 *
 * @param enforce  When true, violations throw and scoped args are applied. When
 *                 false (shadow mode, the safe default), violations are logged
 *                 but the original query runs unchanged — so the layer can be
 *                 deployed and observed in production before it is allowed to
 *                 change behaviour.
 */
export function makeAllOperationsHandler(enforce: boolean) {
  return async function handle({
    model,
    operation,
    args,
    query,
  }: AllOperationsArgs): Promise<unknown> {
    // Explicit cross-tenant scope (admin/auth/webhooks) → never scope.
    if (TenantContext.isCrossTenant()) {
      return query(args);
    }

    const restaurantId = TenantContext.getRestaurantId();
    const decision = decideScope(model, operation, args, restaurantId);

    switch (decision.kind) {
      case 'passthrough':
        return query(args);

      case 'scoped':
        return query(enforce ? decision.args : args);

      case 'violation':
        if (enforce) {
          logger.error(
            `BLOCKED cross-tenant ${operation} on ${model}: ${decision.reason}`,
          );
          throw new CrossTenantAccessError(model as string, operation);
        }
        logger.warn(
          `SHADOW cross-tenant ${operation} on ${model}: ${decision.reason} (would block if enforcement enabled)`,
        );
        return query(args);
    }
  };
}

/**
 * Build the Prisma client extension that applies {@link decideScope} to every
 * model operation using the active {@link TenantContext}.
 */
export function createTenantExtension(options: { enforce: boolean }) {
  const handle = makeAllOperationsHandler(options.enforce);
  return Prisma.defineExtension({
    name: 'tenant-isolation',
    query: {
      $allModels: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async $allOperations(params: any) {
          return handle(params);
        },
      },
    },
  });
}

/** Whether hard enforcement is enabled (default: shadow/log-only). */
export function tenantEnforcementEnabled(): boolean {
  return process.env.TENANT_ISOLATION_ENFORCE === 'true';
}
