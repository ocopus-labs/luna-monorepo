/**
 * CX1 (consumer-pages-plan v2 §5.3): which existing businesses and tables
 * collide with the guest host's own path words. **Read-only**: it reports
 * and changes nothing.
 *
 *   1. businesses  whose slug is a reserved business slug
 *                  (`RESERVED_BUSINESS_SLUGS`: account, track, admin, …).
 *                  New businesses can't get one any more; an existing one
 *                  keeps working at the long `/order-online/<slug>` form,
 *                  because `toGuestPath` only hands out a short link that
 *                  maps straight back.
 *   2. tables      whose number is a guest page word (`GUEST_BUSINESS_PAGES`:
 *                  menu, checkout, account, …). New tables can't take one
 *                  (`TABLE_NUMBER_RESERVED`); an existing one keeps its long
 *                  `/order/<slug>/<table>` link.
 *
 * Prints slugs, table numbers and counts only; never ids, names, contact
 * details or secrets. Exit code 0 either way (it is a report, not a gate).
 *
 *   TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' pnpm --filter api exec \
 *     ts-node -r tsconfig-paths/register --transpile-only \
 *     scripts/report-reserved-slugs.ts
 *
 * Run on dev, test and production before CX2/CX3 ship the new page words.
 */
import 'reflect-metadata';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { GUEST_BUSINESS_PAGES, RESERVED_BUSINESS_SLUGS } from '@ocopus/domain';

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const slugs = RESERVED_BUSINESS_SLUGS.map((s) => s.toLowerCase());
    const businesses = await prisma.$queryRaw<
      { slug: string; status: string | null }[]
    >`
      SELECT slug, status FROM restaurants
      WHERE lower(slug) = ANY(${slugs}::text[])
      ORDER BY slug`;
    const pages = GUEST_BUSINESS_PAGES.map((s) => s.toLowerCase());
    const tables = await prisma.$queryRaw<
      { slug: string; table_number: string }[]
    >`
      SELECT r.slug, t.table_number FROM tables t
      JOIN restaurants r ON r.id = t.restaurant_id
      WHERE lower(trim(t.table_number)) = ANY(${pages}::text[])
      ORDER BY r.slug, t.table_number`;

    console.log(
      `Businesses with a reserved slug: ${businesses.length}` +
        (businesses.length
          ? ' (they keep the long /order-online/<slug> link)'
          : ''),
    );
    for (const b of businesses) {
      console.log(
        `  ${b.slug}${b.status && b.status !== 'active' ? ` [${b.status}]` : ''}`,
      );
    }
    console.log(
      `Tables numbered like a guest page: ${tables.length}` +
        (tables.length
          ? ' (they keep the long /order/<slug>/<table> link)'
          : ''),
    );
    for (const t of tables) console.log(`  ${t.slug} / ${t.table_number}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'report failed');
  process.exitCode = 1;
});
