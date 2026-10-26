import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  compactFinancialYear,
  registeredGstinOf,
  seriesPrefixKey,
} from '@ocopus/domain';
import { TenantContext } from 'src/lib/tenant';

/**
 * GSTIN registry and series guard (RX-23, retail-erp-plan §6 lane D).
 *
 * A GSTIN is one registration, so every outlet on it shares one set of
 * document series: Rule 46(b) (invoices), 53 (credit and debit notes) and 55
 * (delivery challans) want each number unique per financial year across the
 * whole registration, not per outlet. Every series a business prints starts
 * with its compact invoice prefix (`INV2627/000001`, `/C`, `/D`, `/T`), so two
 * outlets on one GSTIN with the same prefix would issue the same numbers.
 *
 * The registry is the business's own Settings › Tax GSTIN
 * (`registeredGstinOf`, normalised), read from the settings JSON: the set of
 * candidate outlets is small (one owner's or one company's), so no column or
 * index is needed.
 */

/** An outlet on the same GSTIN that the acting business may be compared with. */
export interface SameGstinBusiness {
  id: string;
  name: string;
  ownerId: string;
  settings: unknown;
}

type BusinessReader = Pick<Prisma.TransactionClient, 'business'>;

/**
 * The other businesses registered under `gstin` (default: the acting
 * business's own) that belong to the same owner, or to the same franchise
 * company when both are company-owned outlets (`franchiseRelation`
 * `company`). A different owner's outlets are never returned, whatever GSTIN
 * they typed, and a franchisee (a separate legal entity, so never the same
 * PAN) is grouped only with its own owner's franchisee outlets in that
 * franchise: they must not be visible or affect this business. The report
 * script `scripts/report-gstin-series.ts` applies the same rule.
 *
 * Follow-up: switch the franchise half to lane B's `hqScope` (RX-34) once it
 * lands; this is the minimal owner/company-scoped version.
 */
export async function sameGstinBusinesses(
  client: BusinessReader,
  businessId: string,
  gstin?: string | null,
): Promise<SameGstinBusiness[]> {
  const acting = await client.business.findUnique({
    where: { id: businessId },
    select: {
      ownerId: true,
      franchiseId: true,
      franchiseRelation: true,
      settings: true,
    },
  });
  if (!acting) return [];
  const target = gstin ?? registeredGstinOf(acting.settings);
  if (!target) return [];

  // Same owner, same side of a franchise: a franchisee outlet is a separate
  // legal entity, so it is compared only with the same owner's franchisee
  // outlets in that franchise, never with company or own outlets, even if
  // one person is recorded as the owner of both.
  const scope: Prisma.BusinessWhereInput[] = [
    acting.franchiseRelation === 'franchisee'
      ? {
          ownerId: acting.ownerId,
          franchiseId: acting.franchiseId,
          franchiseRelation: 'franchisee',
        }
      : {
          ownerId: acting.ownerId,
          OR: [
            { franchiseRelation: null },
            { franchiseRelation: { not: 'franchisee' } },
          ],
        },
  ];
  if (acting.franchiseId && acting.franchiseRelation === 'company') {
    scope.push({
      franchiseId: acting.franchiseId,
      franchiseRelation: 'company',
    });
  }
  const candidates = await client.business.findMany({
    where: { id: { not: businessId }, OR: scope },
    select: { id: true, name: true, ownerId: true, settings: true },
    orderBy: { createdAt: 'asc' },
  });
  return candidates.filter((b) => registeredGstinOf(b.settings) === target);
}

/**
 * The columns that hold issued series numbers, by series. Lane A (debit
 * notes, RX-06) and lane S (delivery challans, RX-09) add their number
 * columns here when they ship, so the guard sees those series too.
 */
export const SERIES_DOCUMENT_COLUMNS = [
  { series: 'invoice', table: 'orders', column: 'invoice_number' },
  { series: 'credit_note', table: 'refunds', column: 'credit_note_number' },
  // RX-09: Rule 55 delivery challans of same-GSTIN transfers (issued by the
  // source outlet, `business_id`).
  {
    series: 'delivery_challan',
    table: 'stock_transfers',
    column: 'challan_number',
  },
  // RX-06: debit notes of purchase returns (issued by the returning outlet).
  {
    series: 'debit_note',
    table: 'purchase_returns',
    column: 'debit_note_number',
  },
  // RX-11: tax invoices of inter-GSTIN transfers, and the credit notes for
  // their short pieces (the source's `credit_note` series).
  {
    series: 'transfer_invoice',
    table: 'stock_transfers',
    column: 'invoice_number',
  },
  {
    series: 'credit_note',
    table: 'stock_transfers',
    column: 'credit_note_number',
  },
] as const;

function likeEscape(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export interface SeriesPrefixCheck {
  businessId: string;
  /** Who is saving: decides whether the clashing outlet may be named. */
  userId: string;
  /** The acting business's GSTIN after the save (normalised). */
  gstin: string;
  /** The invoice prefix after the save (stored form). */
  prefix: string | null | undefined;
  /** The FY the business is numbering in now (`2026-27`). */
  financialYear: string;
}

/**
 * Refuse (409 `SERIES_PREFIX_TAKEN`) a tax-settings save that would give this
 * business the same series prefix as another outlet on its GSTIN in this FY:
 * either that outlet's current prefix, or one it has already issued an
 * invoice or credit note under this FY (a prefix changed mid-year still owns
 * the numbers it printed). Run inside the save transaction; it takes a
 * transaction lock per GSTIN, so two outlets saving at once can't both take
 * the same prefix.
 *
 * Only `sameGstinBusinesses` outlets are compared, so nothing about another
 * owner's business can reach the error. The clashing outlet is named only to
 * a caller who owns it or is an active member of it.
 */
export async function assertSeriesPrefixFree(
  tx: Pick<
    Prisma.TransactionClient,
    'business' | 'businessUser' | '$executeRaw' | '$queryRaw'
  >,
  input: SeriesPrefixCheck,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`gstin-series:${input.gstin}`}))`;
  const siblings = await sameGstinBusinesses(tx, input.businessId, input.gstin);
  if (siblings.length === 0) return;

  const key = seriesPrefixKey(input.prefix);
  let clash = siblings.find(
    (b) => seriesPrefixKey(prefixOf(b.settings)) === key,
  );
  if (!clash) {
    const issuedBy = await issuedUnderPrefix(
      tx,
      siblings.map((b) => b.id),
      key,
      input.prefix,
      input.financialYear,
    );
    clash = siblings.find((b) => b.id === issuedBy);
  }
  if (!clash) return;

  const visible =
    clash.ownerId === input.userId ||
    (await tx.businessUser.findFirst({
      where: {
        userId: input.userId,
        businessId: clash.id,
        status: 'active',
      },
      select: { id: true },
    })) !== null;
  throw new ConflictException({
    code: 'SERIES_PREFIX_TAKEN',
    message: visible
      ? `${clash.name} already uses the invoice prefix ${key} on this GSTIN in ${input.financialYear}. Pick a different prefix so invoice, credit note, debit note and challan numbers stay unique.`
      : `Another outlet on this GSTIN already uses the invoice prefix ${key} in ${input.financialYear}. Pick a different prefix so invoice, credit note, debit note and challan numbers stay unique.`,
    details: {
      prefix: key,
      financialYear: input.financialYear,
      ...(visible ? { outlet: clash.name } : {}),
    },
  });
}

function prefixOf(settings: unknown): string | null {
  const tax =
    settings && typeof settings === 'object'
      ? (settings as { tax?: { invoicePrefix?: unknown } }).tax
      : undefined;
  return typeof tax?.invoicePrefix === 'string' ? tax.invoicePrefix : null;
}

/**
 * The first of `businessIds` that has issued a number this FY that starts
 * with the compact head `{key}{fy4}/` (any series) or, for invoices, the
 * legacy head `{prefix}/{fy}/`. Compared without case. Explicitly scoped to
 * those ids (raw SQL, so the tenant extension doesn't apply; the ids come
 * from `sameGstinBusinesses` only).
 */
async function issuedUnderPrefix(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  businessIds: string[],
  key: string,
  rawPrefix: string | null | undefined,
  financialYear: string,
): Promise<string | null> {
  const heads = [`${key}${compactFinancialYear(financialYear)}/`];
  const legacy = (rawPrefix ?? '').trim();
  if (legacy) heads.push(`${legacy}/${financialYear}/`);
  const patterns = heads.map((h) => `${likeEscape(h.toUpperCase())}%`);
  return TenantContext.runCrossTenant(async () => {
    for (const source of SERIES_DOCUMENT_COLUMNS) {
      const rows = await tx.$queryRaw<Array<{ business_id: string }>>(
        Prisma.sql`SELECT business_id FROM ${Prisma.raw(`"${source.table}"`)}
          WHERE business_id = ANY(${businessIds}::text[])
            AND upper(${Prisma.raw(`"${source.column}"`)}) LIKE ANY(${patterns}::text[])
          LIMIT 1`,
      );
      if (rows[0]) return rows[0].business_id;
    }
    return null;
  });
}
