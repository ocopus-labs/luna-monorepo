/**
 * Batched, idempotent maintenance over field-encrypted columns (compliance
 * PR-2, docs/compliance/key-rotation.md):
 *
 *  - `backfillGuestCopies`: seal the guest contact copies written before PR-2
 *    (orders, payments, deliveries, waitlist, reservations, receipt
 *    deliveries, legacy device tokens) and fill their blind indexes.
 *  - `rekeyPii`: re-encrypt every envelope not sealed with the current
 *    FIELD_ENCRYPTION_KEY (legacy un-prefixed, or an older kid), anywhere in
 *    the registered text and JSON columns, and rewrite blind indexes that are
 *    not in the current BLIND_INDEX_KEY_VERSION's format.
 *
 * Both walk each table in id order, `batch` rows at a time, and write each
 * row with one UPDATE that is conditional on every column still holding
 * exactly what was read: a row changed in between is skipped (counted as
 * `raced`) and picked up by the next run. Safe to re-run and to run while the
 * API serves. Neither ever logs a value.
 */
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import {
  blindIndex,
  decryptField,
  isCiphertextEnvelope,
  isEncryptionEnabled,
  isStaleBlindIndex,
  rekeyField,
} from './field-encryption';
import { customerPhoneIndex, normalizeCustomerEmail } from './customer-pii';
import {
  hasPlainContact,
  isPlainText,
  phoneIndexFor,
  sealContact,
  sealJson,
  sealText,
} from './contact-seal';

/** What the maintenance engine needs from a Prisma client. */
export interface SqlClient {
  $queryRaw<T = unknown>(query: Prisma.Sql): Promise<T>;
  $executeRaw(query: Prisma.Sql): Promise<number>;
}

type Row = Record<string, unknown>;
type ColumnKind = 'text' | 'json';

interface Job {
  table: string;
  columns: Record<string, ColumnKind>;
  /** The new values for the columns that change, or null for no change. */
  transform(row: Row): Row | null;
}

export interface TableReport {
  table: string;
  scanned: number;
  updated: number;
  raced: number;
  failed: number;
}

export interface MaintenanceOptions {
  batch?: number;
  dryRun?: boolean;
  /** Only these tables (by SQL name). */
  tables?: string[];
  onProgress?: (r: TableReport) => void;
}

const ident = (name: string) => Prisma.raw(`"${name.replace(/"/g, '')}"`);

const changed = (patch: Row): Row | null =>
  Object.keys(patch).length ? patch : null;

async function runJob(
  db: SqlClient,
  job: Job,
  opts: MaintenanceOptions,
): Promise<TableReport> {
  const batch = Math.max(1, opts.batch ?? 200);
  const report: TableReport = {
    table: job.table,
    scanned: 0,
    updated: 0,
    raced: 0,
    failed: 0,
  };
  const cols = Object.keys(job.columns);
  const selectCols = Prisma.join(
    cols.map((c) =>
      job.columns[c] === 'json'
        ? Prisma.sql`${ident(c)}::text AS ${ident(c)}`
        : Prisma.sql`${ident(c)}`,
    ),
  );
  let cursor = '';
  for (;;) {
    const rows = await db.$queryRaw<Row[]>(
      Prisma.sql`SELECT "id", ${selectCols} FROM ${ident(job.table)}
                 WHERE "id" > ${cursor} ORDER BY "id" ASC LIMIT ${batch}`,
    );
    if (rows.length === 0) break;
    for (const raw of rows) {
      report.scanned += 1;
      const row: Row = { id: raw.id };
      for (const c of cols) {
        const v = raw[c];
        row[c] =
          job.columns[c] === 'json' && typeof v === 'string'
            ? (JSON.parse(v) as unknown)
            : v;
      }
      let patch: Row | null;
      try {
        patch = job.transform(row);
      } catch {
        report.failed += 1;
        continue;
      }
      if (!patch) continue;
      if (opts.dryRun) {
        report.updated += 1;
        continue;
      }
      const sets = Prisma.join(
        Object.entries(patch).map(([c, v]) =>
          job.columns[c] === 'json'
            ? Prisma.sql`${ident(c)} = ${v == null ? null : JSON.stringify(v)}::jsonb`
            : Prisma.sql`${ident(c)} = ${v as string | null}`,
        ),
      );
      // Conditional on every selected column still holding what was read.
      const guards = cols.map((c) =>
        job.columns[c] === 'json'
          ? Prisma.sql`${ident(c)}::text IS NOT DISTINCT FROM ${raw[c] as string | null}`
          : Prisma.sql`${ident(c)} IS NOT DISTINCT FROM ${raw[c] as string | null}`,
      );
      try {
        const n = await db.$executeRaw(
          Prisma.sql`UPDATE ${ident(job.table)} SET ${sets}
                     WHERE "id" = ${raw.id as string} AND ${Prisma.join(guards, ' AND ')}`,
        );
        if (n === 1) report.updated += 1;
        else report.raced += 1;
      } catch {
        report.failed += 1;
      }
    }
    cursor = rows[rows.length - 1].id as string;
    opts.onProgress?.({ ...report });
    if (rows.length < batch) break;
  }
  return report;
}

async function runJobs(
  db: SqlClient,
  jobs: Job[],
  opts: MaintenanceOptions,
): Promise<TableReport[]> {
  const out: TableReport[] = [];
  for (const job of jobs) {
    if (opts.tables && !opts.tables.includes(job.table)) continue;
    out.push(await runJob(db, job, opts));
  }
  return out;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** SHA-256 lookup key of a legacy device token (as `NotificationService`). */
const tokenHash = (token: string) =>
  createHash('sha256').update(token, 'utf8').digest('hex');

/** Index for a phone column that may already be sealed (null: none). */
function indexOfPhoneColumn(value: string | null): string | null {
  if (!value) return null;
  const plain = isCiphertextEnvelope(value) ? decryptField(value) : value;
  if (!plain || isCiphertextEnvelope(plain)) return null;
  return phoneIndexFor(plain);
}

// ── Backfill ──────────────────────────────────────────────────────────────

const BACKFILL_JOBS: Job[] = [
  {
    table: 'orders',
    columns: { customer_info: 'json', delivery_address: 'text' },
    transform(row) {
      const patch: Row = {};
      if (hasPlainContact(row.customer_info)) {
        patch.customer_info = sealContact(row.customer_info);
      }
      const addr = str(row.delivery_address);
      if (isPlainText(addr)) patch.delivery_address = sealText(addr);
      return changed(patch);
    },
  },
  {
    table: 'payments',
    columns: { customer_info: 'json', billing_address: 'json' },
    transform(row) {
      const patch: Row = {};
      if (hasPlainContact(row.customer_info)) {
        patch.customer_info = sealContact(row.customer_info);
      }
      const b = row.billing_address;
      if (b != null && typeof b === 'object') {
        patch.billing_address = sealJson(b);
      }
      return changed(patch);
    },
  },
  {
    table: 'deliveries',
    columns: { customer_phone: 'text', customer_address: 'text' },
    transform(row) {
      const patch: Row = {};
      const phone = str(row.customer_phone);
      const addr = str(row.customer_address);
      if (isPlainText(phone)) patch.customer_phone = sealText(phone);
      if (isPlainText(addr)) patch.customer_address = sealText(addr);
      return changed(patch);
    },
  },
  {
    table: 'waitlist_entries',
    columns: { customer_phone: 'text', phone_index: 'text' },
    transform(row) {
      const patch: Row = {};
      const phone = str(row.customer_phone);
      if (!row.phone_index) {
        const idx = indexOfPhoneColumn(phone);
        if (idx) patch.phone_index = idx;
      }
      if (isPlainText(phone)) patch.customer_phone = sealText(phone);
      return changed(patch);
    },
  },
  {
    table: 'reservations',
    columns: {
      customer_phone: 'text',
      customer_email: 'text',
      phone_index: 'text',
    },
    transform(row) {
      const patch: Row = {};
      const phone = str(row.customer_phone);
      const email = str(row.customer_email);
      if (!row.phone_index) {
        const idx = indexOfPhoneColumn(phone);
        if (idx) patch.phone_index = idx;
      }
      if (isPlainText(phone)) patch.customer_phone = sealText(phone);
      if (isPlainText(email)) patch.customer_email = sealText(email);
      return changed(patch);
    },
  },
  {
    table: 'receipt_deliveries',
    columns: { recipient: 'text' },
    transform(row) {
      const r = str(row.recipient);
      return isPlainText(r) ? { recipient: sealText(r) } : null;
    },
  },
  {
    table: 'device_tokens',
    columns: { token: 'text', token_hash: 'text' },
    transform(row) {
      const patch: Row = {};
      const t = str(row.token);
      if (!t) return null;
      const plain = isCiphertextEnvelope(t) ? decryptField(t) : t;
      if (!row.token_hash && plain && !isCiphertextEnvelope(plain)) {
        patch.token_hash = tokenHash(plain);
      }
      if (isPlainText(t)) patch.token = sealText(t);
      return changed(patch);
    },
  },
];

/** The tables `backfillGuestCopies` works through, in order. */
export const BACKFILL_TABLES = BACKFILL_JOBS.map((j) => j.table);

/**
 * Seal every guest contact copy still in plaintext (PR-2). Requires
 * FIELD_ENCRYPTION_KEY: without it nothing could be sealed, so it refuses.
 */
export async function backfillGuestCopies(
  db: SqlClient,
  opts: MaintenanceOptions = {},
): Promise<TableReport[]> {
  if (!isEncryptionEnabled()) {
    throw new Error('FIELD_ENCRYPTION_KEY is not set; nothing can be sealed.');
  }
  return runJobs(db, BACKFILL_JOBS, opts);
}

// ── Rekey ─────────────────────────────────────────────────────────────────

/** Re-encrypt every stale envelope inside a JSON value (null: no change). */
export function rekeyJson(value: unknown): unknown {
  let touched = false;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const next = rekeyField(v);
      if (next !== null) {
        touched = true;
        return next;
      }
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: Row = {};
      for (const [k, x] of Object.entries(v as Row)) out[k] = walk(x);
      return out;
    }
    return v;
  };
  const next = walk(value);
  return touched ? next : null;
}

/** Text and JSON columns that may hold envelopes, by table. */
export const ENCRYPTED_COLUMNS: Record<string, Record<string, ColumnKind>> = {
  customers: { phone: 'text', email: 'text', tax_id: 'text', address: 'json' },
  reservations: { customer_phone: 'text', customer_email: 'text' },
  waitlist_entries: { customer_phone: 'text' },
  deliveries: { customer_phone: 'text', customer_address: 'text' },
  receipt_deliveries: { recipient: 'text' },
  orders: { customer_info: 'json', delivery_address: 'text' },
  payments: { customer_info: 'json', billing_address: 'json' },
  device_tokens: { token: 'text' },
  notification_recipients: { address_enc: 'text' },
  push_subscriptions: {
    endpoint: 'text',
    auth: 'text',
    token_ciphertext: 'text',
  },
  // CX10: guest browsers that turned updates on (all three sealed).
  guest_push_subscriptions: { endpoint: 'text', p256dh: 'text', auth: 'text' },
  subscriptions: {
    tax_id: 'text',
    billing_legal_name: 'text',
    billing_address_line1: 'text',
  },
  platform_invoices: { buyer: 'json' },
  // RX-02: supplier bank details (`{ holder, accountNumber, ifsc }` sealed as text).
  suppliers: { bank_details: 'text' },
  // RX-51: the brand supplier master's bank details (copied sealed to linked outlets).
  brand_suppliers: { bank_details: 'text' },
  agent_messages: { parts: 'json' },
  agent_tool_calls: { error_text: 'text' },
  // Gateway secrets live in the settings JSON (payment-credentials).
  businesses: { settings: 'json' },
  franchises: { settings: 'json' },
};

/** Blind-index columns and how to recompute them from the row. */
const INDEX_COLUMNS: Record<
  string,
  { column: string; from: string; compute: (plain: string) => string | null }[]
> = {
  customers: [
    {
      column: 'phone_index',
      from: 'phone',
      compute: (p) => customerPhoneIndex(p) || null,
    },
    {
      column: 'email_index',
      from: 'email',
      compute: (e) => {
        const v = normalizeCustomerEmail(e);
        return v ? blindIndex(v) || null : null;
      },
    },
  ],
  reservations: [
    { column: 'phone_index', from: 'customer_phone', compute: phoneIndexFor },
  ],
  waitlist_entries: [
    { column: 'phone_index', from: 'customer_phone', compute: phoneIndexFor },
  ],
};

const JSON_INDEX_TABLES = new Set(['orders', 'payments']);

function rekeyJobs(): Job[] {
  return Object.entries(ENCRYPTED_COLUMNS).map(([table, enc]) => {
    const indexes = INDEX_COLUMNS[table] ?? [];
    const columns: Record<string, ColumnKind> = { ...enc };
    for (const ix of indexes) columns[ix.column] = 'text';
    return {
      table,
      columns,
      transform(row) {
        const patch: Row = {};
        for (const [c, kind] of Object.entries(enc)) {
          const v = row[c];
          if (v == null) continue;
          if (kind === 'text') {
            const next = typeof v === 'string' ? rekeyField(v) : null;
            if (next !== null) patch[c] = next;
          } else {
            const next = rekeyJson(v);
            if (next !== null) patch[c] = next;
          }
        }
        for (const ix of indexes) {
          const current = str(row[ix.column]);
          if (!current || !isStaleBlindIndex(current)) continue;
          const src = str(row[ix.from]);
          const plain = src ? decryptField(src) : '';
          if (!plain || isCiphertextEnvelope(plain)) continue;
          const next = ix.compute(plain);
          if (next && next !== current) patch[ix.column] = next;
        }
        // The `phoneIndex` inside a sealed contact JSON.
        if (JSON_INDEX_TABLES.has(table)) {
          const base = (patch.customer_info ?? row.customer_info) as Row | null;
          const idx = base && str(base.phoneIndex);
          if (base && idx && isStaleBlindIndex(idx) && str(base.phone)) {
            const plain = decryptField(base.phone as string);
            const next =
              plain && !isCiphertextEnvelope(plain)
                ? phoneIndexFor(plain)
                : null;
            if (next && next !== idx) {
              patch.customer_info = { ...base, phoneIndex: next };
            }
          }
        }
        return changed(patch);
      },
    };
  });
}

/** The tables `rekeyPii` works through. */
export const REKEY_TABLES = Object.keys(ENCRYPTED_COLUMNS);

/**
 * Re-encrypt every envelope not under the current key and rewrite stale
 * blind indexes. An envelope no keyring key opens is left untouched (it is
 * reported by `PII_DECRYPT_FAILED` on read); add the missing key to
 * FIELD_ENCRYPTION_KEYS and run again.
 */
export async function rekeyPii(
  db: SqlClient,
  opts: MaintenanceOptions = {},
): Promise<TableReport[]> {
  if (!isEncryptionEnabled()) {
    throw new Error('FIELD_ENCRYPTION_KEY is not set; nothing to rekey.');
  }
  return runJobs(db, rekeyJobs(), opts);
}
