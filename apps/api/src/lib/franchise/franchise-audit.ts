import type { Prisma } from '@prisma/client';

/**
 * RX-34 (franchise-plan §4 "Audit"): one `franchise_audit_logs` row per
 * franchise mutation, written in the mutation's own transaction.
 *
 * The table is append-only at the database (`franchise_audit_logs_guard`)
 * and hash-chained per franchise a minute after commit
 * (`franchise_audit_chain_seal`, driven by `AuditChainService`), so a row is
 * never edited: a later fact is a new row.
 *
 * `details` carries ids, enums, counts and booleans only. Anything else is
 * dropped here (`franchiseAuditDetails`), so an email, a name, a phone or a
 * free-text reason can never reach the HQ activity view, which renders this
 * table through an allowlist (RX-42).
 */
export interface FranchiseAuditEntry {
  franchiseId: string;
  actorUserId: string | null;
  /** `franchise.<verb>` / `franchise.outlet_<verb>` / `franchise.member_<verb>` / `franchise.brand_<verb>`. */
  action: string;
  targetType:
    | 'franchise'
    | 'outlet'
    | 'member'
    | 'invite'
    | 'brand_catalog'
    /** RX-51: a row of the brand supplier master. */
    | 'brand_supplier';
  targetId?: string | null;
  /** The outlet touched, when one was. */
  businessId?: string | null;
  details?: Record<string, unknown>;
}

/** The slice of a Prisma client (or transaction) the writer needs. */
export type FranchiseAuditDb = {
  franchiseAuditLog: Pick<
    Prisma.TransactionClient['franchiseAuditLog'],
    'create' | 'createMany'
  >;
};

/**
 * Keys whose values are person data however they are typed: never kept
 * (`email`, `phone`, `name`/`*Name`, `address`, notes, messages, IPs, user
 * agents). A `reason` is kept only when it is code-shaped (`TOKEN`).
 */
const PERSON_KEYS =
  /^(e-?mail|.*email|phone.*|name|.*Name|address.*|notes?|message|comment|ip|ipAddress|userAgent)$/i;
/** An id-, enum- or code-shaped string: letters, digits and `_-:.` only. */
const TOKEN = /^[A-Za-z0-9_.:-]{1,80}$/;

function keepValue(v: unknown): unknown {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string') return TOKEN.test(v) ? v : undefined;
  if (Array.isArray(v)) {
    const kept = v
      .slice(0, 200)
      .map(keepValue)
      .filter((x) => x !== undefined && typeof x !== 'object');
    return kept;
  }
  return undefined;
}

/**
 * The storable part of `details`: top-level keys whose name isn't person
 * data and whose value is a token string, a number, a boolean, null, or an
 * array of those (≤ 200). Nested objects and free text are dropped.
 */
export function franchiseAuditDetails(
  details: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!details) return out;
  for (const [k, v] of Object.entries(details)) {
    if (PERSON_KEYS.test(k)) continue;
    const kept = keepValue(v);
    if (kept !== undefined) out[k] = kept;
  }
  return out;
}

function row(e: FranchiseAuditEntry) {
  return {
    franchiseId: e.franchiseId,
    actorUserId: e.actorUserId,
    action: e.action,
    targetType: e.targetType,
    targetId: e.targetId ?? null,
    businessId: e.businessId ?? null,
    details: franchiseAuditDetails(e.details) as Prisma.InputJsonObject,
  };
}

/** Write one franchise audit row (inside the caller's transaction). */
export async function recordFranchiseAudit(
  db: FranchiseAuditDb,
  entry: FranchiseAuditEntry,
): Promise<void> {
  await db.franchiseAuditLog.create({ data: row(entry), select: { id: true } });
}

/** Write several franchise audit rows in one statement. */
export async function recordFranchiseAudits(
  db: FranchiseAuditDb,
  entries: readonly FranchiseAuditEntry[],
): Promise<void> {
  if (!entries.length) return;
  await db.franchiseAuditLog.createMany({ data: entries.map(row) });
}
