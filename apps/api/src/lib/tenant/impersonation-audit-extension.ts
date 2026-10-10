import { Prisma } from '@prisma/client';
import { TenantContext } from './tenant-context';

/**
 * Tenant audit rows written during an allowed support-session write carry
 * the acting admin in `details.impersonatorId` (platform-admin brief §9,
 * D16), whichever service writes them: the business's own audit log then
 * shows the change was made by support. The id is set on the request's
 * tenant scope by `ImpersonationGuard`; outside one this is a no-op.
 */
export function withImpersonator<T>(data: T): T {
  const impersonatorId = TenantContext.get()?.impersonatorId;
  if (!impersonatorId || !data || typeof data !== 'object') return data;
  const row = data as Record<string, unknown>;
  const details =
    row.details &&
    typeof row.details === 'object' &&
    !Array.isArray(row.details)
      ? (row.details as Record<string, unknown>)
      : row.details === undefined || row.details === null
        ? {}
        : { value: row.details };
  return { ...row, details: { ...details, impersonatorId } } as T;
}

export function createImpersonationAuditExtension() {
  return Prisma.defineExtension({
    name: 'impersonation-audit',
    query: {
      auditLog: {
        async create({ args, query }) {
          return query({ ...args, data: withImpersonator(args.data) });
        },
        async createMany({ args, query }) {
          const data = Array.isArray(args.data)
            ? args.data.map((d) => withImpersonator(d))
            : withImpersonator(args.data);
          return query({ ...args, data });
        },
      },
    },
  });
}
