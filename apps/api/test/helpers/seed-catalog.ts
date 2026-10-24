import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { explodeMenu } from 'src/modules/catalog';
import {
  insertRowSet,
  type RawDb,
} from 'src/modules/catalog/catalog-rows.store';

/**
 * CAT-7a: the catalog rows are the only source of truth, so a real-DB spec
 * that starts from a menu blob stores it as rows (exploded exactly as the
 * CAT-2 backfill did) behind a head whose rows are current. It replaces the
 * old fixtures that wrote the JSON column and then ran `catalog:backfill`.
 * Creates the business's head (revision `revision`, default 1) and its own
 * catalog; refuses a business that already has either. No price book: specs
 * that need one call `recordMenuRevision` themselves. Returns the head id
 * and the catalog id.
 */
export async function seedCatalogFromBlob(
  prisma: PrismaClient,
  businessId: string,
  blob: unknown,
  opts: { revision?: number; now?: string } = {},
): Promise<{ headId: string; catalogId: string; revision: number }> {
  const revision = opts.revision ?? 1;
  const headId = randomUUID();
  const catalogId = randomUUID();
  const now = opts.now ?? new Date().toISOString();
  await prisma.$transaction(
    async (tx) => {
      const db = tx as unknown as RawDb;
      const staff = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM business_users WHERE business_id = ${businessId}`;
      const resources = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM resources WHERE business_id = ${businessId}`;
      const ex = explodeMenu(blob, {
        businessId,
        catalogId,
        head: { revision, menuVersion: 1 },
        now,
        knownStaffIds: new Set(staff.map((r) => r.id)),
        knownResourceIds: new Set(resources.map((r) => r.id)),
      });
      if (ex.blocked) throw new Error('seedCatalogFromBlob: blocked menu blob');
      await tx.$executeRaw`
        INSERT INTO catalogs (id, business_id, updated_at)
        VALUES (${catalogId}, ${businessId}, (now() AT TIME ZONE 'UTC'))`;
      await tx.$executeRaw`
        INSERT INTO menu_items (id, business_id, menu_version, revision, rows_revision, catalog_id, updated_at)
        VALUES (${headId}, ${businessId}, 1.0, ${revision}, ${revision}, ${catalogId},
                (now() AT TIME ZONE 'UTC'))`;
      await insertRowSet(db, businessId, catalogId, ex.rows);
    },
    { timeout: 60_000 },
  );
  return { headId, catalogId, revision };
}
