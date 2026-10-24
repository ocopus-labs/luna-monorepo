/**
 * CAT-7a rollback tool (foundations plan §3.8, docs/catalog/README.md
 * "Rollback"): rebuild every business's menu JSON from its catalog rows, the
 * way the CAT-3 … CAT-8b writer kept its compat copy (the business's OWN
 * catalog rows assembled, row versions included, no brand rows, no outlet
 * overrides), so a pre-CAT-7a build can run again.
 *
 * The rows are the source of truth; since CAT-7a nothing writes the JSON,
 * so after a rollback it is stale until this has run. It writes whichever
 * column exists: `categories` (after rollback.sql renamed it back) or
 * `categories_retired` (CAT-7a applied; a rehearsal, or refreshing the
 * archive before CAT-7b). Nothing else on the head moves (no revision bump,
 * no change feed): the rows, and so every read and price book, are
 * unchanged.
 *
 *   pnpm --filter api catalog:reproject --db pos_test                 # dry run (default)
 *   pnpm --filter api catalog:reproject --db pos_test --apply
 *   pnpm --filter api catalog:reproject --db pos_test --apply --business=<id>[,<id>]
 *
 * Dry run: read-only, counts the heads whose JSON differs from the rows.
 * `--apply`: per business one transaction behind the head-row lock
 * (`FOR UPDATE`, as every catalog writer takes it): read the own rows,
 * write the JSON, read it back and compare (rollback on any difference).
 * DATABASE_URL only, never printed; `--db` must name its database. Prints
 * ids and counts, never menu content. Exit 1 on any failure.
 */
import { Prisma } from '@prisma/client';
import {
  assembleMenu,
  menuDataOf,
  stableStringify,
  type RawDb,
} from 'src/modules/catalog';
import {
  headInfo,
  loadHeads,
  loadWritableCatalogRows,
} from 'src/modules/catalog/catalog-rows.store';
import { businessIds, connect, fail, has } from './catalog-script-db';

/** The two names the JSON column can have; anything else is refused. */
const COLUMNS = ['categories', 'categories_retired'] as const;
type JsonColumn = (typeof COLUMNS)[number];

async function jsonColumn(db: RawDb): Promise<JsonColumn> {
  const rows = await db.$queryRaw<{ name: string }[]>`
    SELECT column_name AS name FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'menu_items'
       AND column_name = ANY(${[...COLUMNS]}::text[])`;
  const found = rows.map((r) => r.name);
  if (found.length !== 1) {
    throw new Error(
      `expected exactly one of ${COLUMNS.join(' / ')} on menu_items, found ${found.length}`,
    );
  }
  return found[0] as JsonColumn;
}

/** The JSON the rows say, as the pre-CAT-7a writer stored it. */
async function projection(tx: RawDb, businessId: string, lock: boolean) {
  // The head-row lock on --apply; a dry run is a READ ONLY transaction.
  const [head] = await loadHeads(tx, businessId, { forUpdate: lock });
  if (!head) return null;
  const rows = await loadWritableCatalogRows(tx, businessId, headInfo(head));
  return { head, json: menuDataOf(assembleMenu(rows)) };
}

async function main() {
  const only = businessIds();
  const apply = has('apply');
  const { prisma, database } = connect();
  let failed = 0;
  try {
    const column = await jsonColumn(prisma);
    const col = Prisma.raw(`"${column}"`);
    const ids = (
      only?.length
        ? await prisma.$queryRaw<{ id: string }[]>`
            SELECT DISTINCT business_id AS id FROM menu_items
             WHERE business_id = ANY(${only}::text[]) ORDER BY 1`
        : await prisma.$queryRaw<{ id: string }[]>`
            SELECT DISTINCT business_id AS id FROM menu_items ORDER BY 1`
    ).map((r) => r.id);
    let differ = 0;
    let written = 0;
    for (const businessId of ids) {
      try {
        const out = await prisma.$transaction(
          async (tx) => {
            if (!apply) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
            const p = await projection(tx, businessId, apply);
            if (!p) return 'none' as const;
            const want = stableStringify(p.json);
            const [cur] = await tx.$queryRaw<{ json: unknown }[]>(
              Prisma.sql`SELECT ${col} AS json FROM menu_items WHERE id = ${p.head.id} AND business_id = ${businessId}`,
            );
            if (stableStringify(cur?.json ?? null) === want)
              return 'same' as const;
            if (!apply) return 'differs' as const;
            await tx.$executeRaw(
              Prisma.sql`UPDATE menu_items SET ${col} = ${JSON.stringify(p.json)}::jsonb
                          WHERE id = ${p.head.id} AND business_id = ${businessId}`,
            );
            const [back] = await tx.$queryRaw<{ json: unknown }[]>(
              Prisma.sql`SELECT ${col} AS json FROM menu_items WHERE id = ${p.head.id} AND business_id = ${businessId}`,
            );
            if (stableStringify(back?.json ?? null) !== want) {
              throw new Error('JSON read back differs from the rows');
            }
            return 'written' as const;
          },
          { timeout: 120_000, maxWait: 20_000 },
        );
        if (out === 'differs') differ++;
        if (out === 'written') written++;
      } catch (e) {
        failed++;
        // The error's name and first message line only (never SQL
        // parameters or menu content).
        const why =
          e instanceof Error
            ? `${e.name}: ${e.message.trim().split('\n')[0].slice(0, 200)}`
            : 'error';
        console.error(`  ${businessId}: failed (${why})`);
      }
    }
    console.log(`catalog-reproject on ${database} (column ${column})`);
    console.log(`mode: ${apply ? 'apply' : 'dry-run'}`);
    console.log(`businesses: ${ids.length}`);
    if (apply) console.log(`written: ${written} (the rest already equal)`);
    else console.log(`would write: ${differ} (the rest already equal)`);
    console.log(`failed: ${failed}`);
    console.log(failed ? 'REPROJECT FAILED' : 'REPROJECT OK');
    if (failed) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(fail);
