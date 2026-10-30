/**
 * `seed:brand --verify`: does the seeded brand hold together? Read-only
 * apart from what the reports themselves record (an export's audit row on
 * the brand's own outlets).
 *
 * - books: every month of the history, at every outlet, the close
 *   checklist's rebuild check (Stock in hand = stock ledger, nothing to
 *   re-post, every entry balanced) and outbox check are clean;
 * - the closed month is locked;
 * - GST: GSTR-1 (validated against the vendored GSTN save schema v4.1) and
 *   GSTR-3B compute for this month and the last, per GSTIN;
 * - leftovers (`purgeLeftovers`): rows any table still holds for the
 *   brand's outlets, franchise and seeded people (after a purge: none).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv from 'ajv';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { PeriodCloseService } from 'src/modules/ledger/period-close.service';
import { Gstr1Service, TaxService } from 'src/modules/tax';
import { Gstr3bService } from 'src/modules/tax/gstr3b/gstr3b.service';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { DAY_MS } from './time-shift';
import type { SeedRun } from './seed';
import { outletIdOf, seededUsers, userIdOf } from './spec';

export interface MonthCheck {
  outlet: string;
  month: string;
  rebuild: string;
  outbox: string;
  stockDifference: number;
  unbalanced: number;
}

function historyMonths(run: SeedRun, now: Date): string[] {
  const days = run.spec.historyDays + 15;
  return [
    ...new Set(
      Array.from({ length: days }, (_, i) =>
        formatDateOnlyInTz(
          new Date(now.getTime() - i * DAY_MS),
          run.spec.tz,
        ).slice(0, 7),
      ),
    ),
  ].sort();
}

type Checklist = Awaited<ReturnType<PeriodCloseService['checklist']>>;
interface RebuildCheck {
  status: string;
  stockDifference?: number;
  unbalanced?: unknown[];
}

function monthCheck(
  c: Checklist,
  at: { outlet: string; month: string },
): MonthCheck {
  const rebuild = c.checks.find((x) => x.key === 'rebuild') as
    RebuildCheck | undefined;
  const outbox = c.checks.find((x) => x.key === 'outbox');
  return {
    ...at,
    rebuild: rebuild?.status ?? 'missing',
    outbox: outbox?.status ?? 'missing',
    stockDifference: Number(rebuild?.stockDifference ?? 0),
    unbalanced: rebuild?.unbalanced?.length ?? 0,
  };
}

const isClean = (r: MonthCheck) =>
  r.rebuild === 'ok' &&
  r.outbox === 'ok' &&
  r.stockDifference === 0 &&
  r.unbalanced === 0;

/** The close checklist of every outlet for every month of the history. */
export async function verifyBooks(
  prisma: PrismaService,
  run: SeedRun,
  now = new Date(),
) {
  const close = new PeriodCloseService(prisma);
  const ids = run.spec.outlets.map((o) => outletIdOf(run.spec, o.key));
  const months = historyMonths(run, now);
  const rows: MonthCheck[] = [];
  for (const [i, o] of run.spec.outlets.entries()) {
    for (const month of months) {
      rows.push(
        monthCheck(await close.checklist(ids[i], month), {
          outlet: o.key,
          month,
        }),
      );
    }
  }
  const locks = await prisma.ledgerPeriodLock.findMany({
    where: { businessId: { in: ids } },
    select: { lockedThrough: true },
  });
  return {
    clean: rows.every(isClean),
    months,
    notClean: rows.filter((r) => !isClean(r)),
    lockedThrough: [
      ...new Set(locks.map((l) => l.lockedThrough.toISOString().slice(0, 10))),
    ],
    lockedOutlets: locks.length,
  };
}

function gstr1Validator() {
  const schema = join(
    __dirname,
    '../../src/modules/tax/gstr1/schema/gstn-gstr1-save-v4.1-schema.json',
  );
  return new Ajv({
    strict: false,
    allErrors: true,
    unicodeRegExp: false,
    multipleOfPrecision: 6,
  }).compile(JSON.parse(readFileSync(schema, 'utf8')));
}

/** One store per GSTIN (the returns are per GSTIN). */
function storePerGstin(run: SeedRun): Map<string, string> {
  const byGstin = new Map<string, string>();
  for (const o of run.spec.outlets.filter((x) => x.kind === 'store')) {
    if (!byGstin.has(o.gstin))
      byGstin.set(o.gstin, outletIdOf(run.spec, o.key));
  }
  return byGstin;
}

function lastAndThisMonth(run: SeedRun, now: Date): [string, string] {
  const thisMonth = formatDateOnlyInTz(now, run.spec.tz).slice(0, 7);
  const [y, m] = thisMonth.split('-').map(Number);
  const last =
    m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  return [last, thisMonth];
}

/** GSTR-1 (schema-validated) and GSTR-3B per GSTIN, this month and last. */
export async function verifyGst(
  prisma: PrismaService,
  run: SeedRun,
  now = new Date(),
) {
  const validate = gstr1Validator();
  const gstr1 = new Gstr1Service(prisma, new TaxService(prisma));
  const gstr3b = new Gstr3bService(prisma, gstr1);
  const out: Array<Record<string, unknown>> = [];
  for (const [gstin, id] of storePerGstin(run)) {
    for (const period of lastAndThisMonth(run, now)) {
      const g1 = await gstr1.file(id, run.owner.id, period);
      const g3 = await gstr3b.summary(id, run.owner.id, period);
      const valid = !!validate(g1.file);
      out.push({
        gstin,
        period,
        gstr1Valid: valid,
        gstr1Errors: (validate.errors ?? []).slice(0, 3).map((e) => e.message),
        b2b: g1.file.b2b?.length ?? 0,
        b2cs: g1.file.b2cs?.length ?? 0,
        taxableValue: g1.summary.net.taxableValue,
        gstr3bOutwardTaxable: g3.table31.a.taxableValue,
        gstr3bItcBills: g3.outlets.reduce((a, x) => a + x.bills, 0),
      });
    }
  }
  return { ok: out.every((r) => r.gstr1Valid), returns: out };
}

/** Rows any table still holds for the seed's outlets, franchise and staff. */
export async function purgeLeftovers(
  prisma: PrismaService,
  run: Pick<SeedRun, 'spec'>,
) {
  const { spec } = run;
  const scopes: Array<{ column: string; ids: string[] }> = [
    {
      column: 'business_id',
      ids: spec.outlets.map((o) => outletIdOf(spec, o.key)),
    },
    { column: 'franchise_id', ids: [spec.franchise.id] },
    { column: 'user_id', ids: seededUsers(spec).map((u) => userIdOf(spec, u)) },
  ];
  const left: Record<string, number> = {};
  for (const { column, ids } of scopes) {
    const tables = await prisma.$queryRaw<{ table_name: string }[]>`
      SELECT c.table_name FROM information_schema.columns c
        JOIN information_schema.tables t
          ON t.table_schema = c.table_schema AND t.table_name = c.table_name
       WHERE c.table_schema = 'public' AND c.column_name = ${column}
         AND t.table_type = 'BASE TABLE'`;
    for (const { table_name } of tables) {
      if (table_name === 'platform_audit_logs') continue;
      const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM "${table_name}" WHERE ${column} = ANY($1::text[])`,
        ids,
      );
      if (n) left[`${table_name}.${column}`] = n;
    }
  }
  const ids = scopes[0].ids;
  left['businesses.id'] = await prisma.business.count({
    where: { id: { in: ids } },
  });
  left['franchises.id'] = await prisma.franchise.count({
    where: { id: spec.franchise.id },
  });
  left['users.id'] = await prisma.user.count({
    where: { id: { in: scopes[2].ids } },
  });
  // Kept on purpose (one platform-wide hash chain): ids only.
  const [{ n: platform }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM platform_audit_logs WHERE business_id = ANY($1::text[]) OR target_id = ANY($1::text[])`,
    ids,
  );
  for (const k of Object.keys(left)) if (left[k] === 0) delete left[k];
  return {
    clean: Object.keys(left).length === 0,
    left,
    platformAuditRowsKept: platform,
  };
}
