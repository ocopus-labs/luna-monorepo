import { ForbiddenException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantContext } from './tenant-context';

/**
 * Models that carry a `businessId` and must never leak across tenants. Kept in
 * sync with the isolation set the schema enforces (every model here has a
 * `businessId` field, column `business_id` since FND-1b).
 */
export const TENANT_MODELS = new Set<string>([
  'Order',
  'Customer',
  'Table',
  'CatalogHead',
  'InventoryItem',
  'Expense',
  'ExpenseCategory',
  'Payment',
  'Refund',
  // ORD-4 line returns.
  'SalesReturn',
  'OrderRound',
  'SalesReturnLine',
  // ORD-5 return credit spends.
  'ReturnCreditRedemption',
  'Reservation',
  'KitchenStation',
  'CashDrawerSession',
  'AuditLog',
  'StaffFavorite',
  'LoyaltyAccount',
  'LoyaltyTransaction',
  'StockTransaction',
  'QrBlock',
  // Relational catalog (CAT-1, foundations plan §3.4): only the outlet-owned
  // rows that carry business_id. Rows keyed by catalog_id (Catalog,
  // CatalogItem, CatalogOption, …) are deliberately NOT here: a brand catalog
  // is shared by its member businesses, so injecting businessId would hide
  // it. Those are read only through CatalogScope (src/modules/catalog).
  'CatalogItemServiceStaff',
  'CatalogItemServiceResource',
  'CatalogPosTab',
  'CatalogOutletOverride',
  'CatalogBackfillLeftover',
  // CAT-8b: an outlet's adopted-item aliases (old local id → brand item).
  'CatalogItemAlias',
  // RX-01: the accounting outbox (lane E's projector input).
  'AccountingOutbox',
  // RX-28: the books (chart of accounts, journal, period lock).
  'LedgerAccount',
  'JournalEntry',
  'JournalLine',
  'LedgerPeriodLock',
  // RX-45: opening balances and month closes.
  'LedgerOpening',
  'CustomerOpeningBalance',
  'LedgerPeriodClose',
  // RX-24: e-invoice documents (IRN, signed QR) per outlet.
  'EinvoiceDocument',
  // RX-25: e-way bill documents (number, transport) per outlet.
  'EwayBillDocument',
  // RX-50: imported GSTR-2B statements and their documents per outlet.
  'Gstr2bImport',
  'Gstr2bRow',
  // RX-05: purchase bills and their lines per outlet.
  'PurchaseBill',
  'PurchaseBillLine',
  // RX-06: purchase returns (debit notes) and their lines per outlet.
  'PurchaseReturn',
  'PurchaseReturnLine',
  // RX-07: vendor payments and their allocations per outlet.
  'VendorPayment',
  'VendorPaymentAllocation',
  // RX-48: store credit wallets and gift vouchers per outlet.
  'CustomerWallet',
  'WalletEntry',
  'GiftVoucher',
  'GiftVoucherEntry',
  // RX-49: alteration tickets per outlet.
  'AlterationTicket',
  // RX-69: dues reminders, their schedule and the statement links.
  'ReceivableReminderSettings',
  'CustomerStatementLink',
  'ReceivableReminder',
  // RX-70: estimates, their number series and settings.
  'Estimate',
  'EstimateCounter',
  'EstimateSettings',
  // RX-51: a warehouse PO's branch allocation and the transfers made from it.
  'PurchaseOrderAllocation',
  'PurchaseOrderTransfer',
  // RX-16: spreadsheet import runs and saved column mappings per outlet.
  'ImportRun',
  'ImportMappingTemplate',
  'ImportImageTask',
]);

/** Operations whose `where` clause can be safely scoped by injecting businessId. */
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

/** Operations that write new rows whose `data` should carry businessId. */
export const DATA_SCOPED_OPS = new Set<string>(['create', 'createMany']);

const logger = new Logger('TenantIsolation');

export class CrossTenantAccessError extends ForbiddenException {
  constructor(model: string, operation: string) {
    super(`Cross-tenant ${operation} on ${model} is not allowed`);
  }
}

type WhereRecord = Record<string, unknown> & { businessId?: unknown };

/**
 * Result of the pure scoping decision. Kept separate from the Prisma plumbing so
 * it can be unit-tested exhaustively without a database.
 */
export type ScopeDecision =
  | { kind: 'passthrough' }
  | { kind: 'scoped'; args: unknown }
  | { kind: 'violation'; reason: string };

/**
 * Pure core: given a model/operation/args and the active businessId, decide
 * whether to pass through untouched, rewrite the args with tenant scoping, or
 * flag a cross-tenant violation. No side effects, no Prisma, no context reads —
 * everything needed is passed in.
 */
export function decideScope(
  model: string | undefined,
  operation: string,
  args: unknown,
  businessId: string | undefined,
): ScopeDecision {
  // No model (raw queries), unknown model, or no active tenant → nothing to do.
  if (!model || !TENANT_MODELS.has(model) || !businessId) {
    return { kind: 'passthrough' };
  }

  const a = (args ?? {}) as Record<string, unknown>;

  if (WHERE_SCOPED_OPS.has(operation)) {
    const where = (a.where ?? {}) as WhereRecord;
    if (where.businessId !== undefined && where.businessId !== businessId) {
      return {
        kind: 'violation',
        reason: `where.businessId=${String(where.businessId)} != context ${businessId}`,
      };
    }
    return {
      kind: 'scoped',
      args: { ...a, where: { ...where, businessId } },
    };
  }

  if (operation === 'create') {
    const data = (a.data ?? {}) as WhereRecord;
    if (data.businessId !== undefined && data.businessId !== businessId) {
      return {
        kind: 'violation',
        reason: `data.businessId=${String(data.businessId)} != context ${businessId}`,
      };
    }
    return {
      kind: 'scoped',
      args: { ...a, data: { ...data, businessId } },
    };
  }

  if (operation === 'createMany') {
    const rows = Array.isArray(a.data) ? (a.data as WhereRecord[]) : [];
    for (const row of rows) {
      if (row.businessId !== undefined && row.businessId !== businessId) {
        return {
          kind: 'violation',
          reason: `createMany row.businessId=${String(row.businessId)} != context ${businessId}`,
        };
      }
    }
    return {
      kind: 'scoped',
      args: {
        ...a,
        data: rows.map((row) => ({ ...row, businessId })),
      },
    };
  }

  // upsert / by-unique-id ops (findUnique, update, delete): the where must stay
  // a bare unique selector, so we cannot inject businessId without breaking
  // Prisma's typing. If the caller supplied a mismatched businessId we can
  // still catch it; otherwise pass through (these are covered by the service-
  // level businessId filters and are a documented follow-up for result-level
  // assertion).
  const where = (a.where ?? {}) as WhereRecord;
  if (where.businessId !== undefined && where.businessId !== businessId) {
    return {
      kind: 'violation',
      reason: `where.businessId=${String(where.businessId)} != context ${businessId}`,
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

    const businessId = TenantContext.getBusinessId();
    const decision = decideScope(model, operation, args, businessId);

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
