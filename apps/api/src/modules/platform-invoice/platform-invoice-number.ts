import type { Prisma } from '@prisma/client';
import { formatPlatformNumber, platformFinancialYear } from 'src/lib/billing';

export type PlatformSeries = 'invoice' | 'credit_note';

export interface AllocatedNumber {
  number: string;
  financialYear: string;
  sequence: number;
}

/**
 * The next number in a series for the IST financial year of `issuedAt`
 * (BE-INV-05). One statement: the INSERT creates the year's counter at 1, or
 * the conflict branch bumps it, and RETURNING hands back the value this
 * transaction now holds a row lock on. A concurrent issuer waits on that lock
 * until we commit (it then reads our value + 1) or roll back (it reuses ours),
 * so the series is consecutive with no gaps and no duplicates. Must run
 * inside the transaction that writes the document.
 */
export async function allocatePlatformNumber(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  series: PlatformSeries,
  prefix: string,
  issuedAt: Date,
): Promise<AllocatedNumber> {
  const financialYear = platformFinancialYear(issuedAt);
  const rows = await tx.$queryRaw<Array<{ last_number: number }>>`
    INSERT INTO "platform_invoice_counters" ("series", "financial_year", "last_number", "updated_at")
    VALUES (${series}, ${financialYear}, 1, NOW())
    ON CONFLICT ("series", "financial_year")
    DO UPDATE SET "last_number" = "platform_invoice_counters"."last_number" + 1,
                  "updated_at" = NOW()
    RETURNING "last_number"`;
  const sequence = Number(rows[0]?.last_number);
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new Error('Invoice counter returned no number');
  }
  return {
    number: formatPlatformNumber(prefix, financialYear, sequence),
    financialYear,
    sequence,
  };
}
