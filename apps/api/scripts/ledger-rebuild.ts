/**
 * RX-28: backfill and rebuild the books (journal) from the documents.
 * Support-only: owners never trigger it.
 *
 * Every order (invoiced, with a payment, or with stock rows) and every
 * expense of a business, and (RX-29) every goods receipt, posted bill, debit
 * note, vendor payment, supplier opening, dispatched transfer (either side),
 * posted stock count and stock movement without a document, is re-projected with the same `LedgerProjector` the 15 s cron uses: the
 * entries its documents should have are compared with what is posted; a
 * difference is reversed and re-posted, a match is left alone. Posted
 * entries are never edited or deleted (the journal is append-only), so the
 * script is safe to run while the API serves, safe to run twice, and is
 * also the "rebuild" after a projection fix.
 *
 * **Dry run by default**: prints what would be posted/reversed per
 * business and writes nothing. `--apply` writes.
 *
 *   pnpm --filter api exec ts-node -r tsconfig-paths/register \
 *     scripts/ledger-rebuild.ts [--business <id>] [--apply] [--verify]
 *
 * `--verify` (after `--apply`) re-runs the dry run (must find nothing to
 * post: re-projection is deterministic), checks each currency's trial
 * balance sums to zero and (RX-29) that Stock in hand equals the stock
 * ledger's Σ value in the business currency. Prints counts and ids only, never document data.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { LedgerProjector } from 'src/modules/ledger';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const only = arg('business');
  const apply = process.argv.includes('--apply');
  const verify = process.argv.includes('--verify');
  const projector = new LedgerProjector(prisma);
  let failed = 0;
  try {
    const businesses = await prisma.business.findMany({
      where: { ...(only && { id: only }) },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    console.log(
      `ledger-rebuild${apply ? '' : ' (dry run)'}: ${businesses.length} business(es)`,
    );
    for (const b of businesses) {
      const r = await projector.rebuildBusiness(b.id, { apply });
      console.log(
        `${b.id}: units=${r.units} post=${r.posted} reverse=${r.reversed} unchanged=${r.unchanged}`,
      );
      if (verify) {
        const again = await projector.rebuildBusiness(b.id, { apply: false });
        const tb = await prisma.$queryRaw<
          Array<{ currency: string; debit: string; credit: string }>
        >`
          SELECT e.currency, SUM(l.debit)::text AS debit, SUM(l.credit)::text AS credit
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = ${b.id}
          WHERE l.business_id = ${b.id}
          GROUP BY e.currency`;
        const unbalanced = tb.filter((t) => t.debit !== t.credit);
        const [stock] = await prisma.$queryRaw<
          Array<{ books: string; ledger: string }>
        >`
          SELECT
            (SELECT COALESCE(SUM(l.debit - l.credit), 0)
               FROM journal_lines l
               JOIN ledger_accounts a ON a.id = l.account_id AND a.business_id = l.business_id
               JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = l.business_id
               JOIN businesses b ON b.id = l.business_id
              WHERE l.business_id = ${b.id} AND a.code = 'inventory' AND e.currency = b.currency)::text AS books,
            (SELECT COALESCE(SUM(value), 0) FROM stock_transactions WHERE business_id = ${b.id})::text AS ledger`;
        const stockOk = !apply || Number(stock.books) === Number(stock.ledger);
        const ok =
          (!apply || (again.posted === 0 && again.reversed === 0)) &&
          unbalanced.length === 0 &&
          stockOk;
        if (!ok) failed += 1;
        console.log(
          `${b.id}: verify ${ok ? 'ok' : 'FAILED'} (pending post=${again.posted} reverse=${again.reversed}; ` +
            `trial balance ${tb.map((t) => `${t.currency} ${t.debit}/${t.credit}`).join(', ') || 'empty'}; ` +
            `stock in hand ${stock.books} vs stock ledger ${stock.ledger})`,
        );
      }
    }
  } finally {
    await prisma.$disconnect();
  }
  if (failed) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(
    `ledger-rebuild failed: ${err instanceof Error ? err.message.slice(0, 300) : 'unknown'}`,
  );
  process.exit(1);
});
