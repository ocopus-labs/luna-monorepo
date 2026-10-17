import { Prisma } from '@prisma/client';
import { redactAuditDetails } from 'src/lib/common/utils/audit-redaction.util';

function redactRow<T>(data: T): T {
  if (!data || typeof data !== 'object') return data;
  const row = data as Record<string, unknown>;
  if (!('details' in row)) return data;
  return { ...row, details: redactAuditDetails(row.details) } as T;
}

type Query = (args: never) => Promise<unknown>;
type Op = (p: {
  args: Record<string, unknown>;
  query: Query;
}) => Promise<unknown>;

/**
 * The `auditLog` query handlers, exported for the spec. Every write that
 * carries `details` (create, createMany, update, updateMany, upsert) goes
 * through `redactAuditDetails`.
 */
export const auditRedactionHandlers: Record<
  'create' | 'createMany' | 'update' | 'updateMany' | 'upsert',
  Op
> = {
  create: ({ args, query }) =>
    query({ ...args, data: redactRow(args.data) } as never),
  createMany: ({ args, query }) =>
    query({
      ...args,
      data: Array.isArray(args.data)
        ? args.data.map((d: unknown) => redactRow(d))
        : redactRow(args.data),
    } as never),
  update: ({ args, query }) =>
    query({ ...args, data: redactRow(args.data) } as never),
  updateMany: ({ args, query }) =>
    query({ ...args, data: redactRow(args.data) } as never),
  upsert: ({ args, query }) =>
    query({
      ...args,
      create: redactRow(args.create),
      update: redactRow(args.update),
    } as never),
};

/**
 * Every tenant audit write goes through `redactAuditDetails`, whichever
 * service writes it, so a guest's or a staff member's name, phone, email or
 * address never lands in `audit_logs.details` (compliance PR-1). Interactive
 * transactions opened on the extended client inherit it.
 */
export function createAuditRedactionExtension() {
  return Prisma.defineExtension({
    name: 'audit-redaction',
    query: {
      auditLog: auditRedactionHandlers as never,
    },
  });
}
