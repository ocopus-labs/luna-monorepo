import { Prisma } from '@prisma/client';

/**
 * CQ-21 (V-35): which items a restock alert counts. An item at zero that
 * never had stock coming in (no ledger row with a positive quantity: no
 * receipt, opening count, transfer in or upward adjustment) was never
 * stocked: a size the shop doesn't carry yet, not one that ran out. The
 * "Low stock" alerts (home, daily summary) leave those out; the Stock page's
 * Out tab still lists every item at zero.
 *
 * Both forms scope the ledger by the item only; the caller's query already
 * scopes the items to one business.
 */

/** Prisma `where` part: on hand, or stocked at some point. */
export const EVER_STOCKED_WHERE: Prisma.InventoryItemWhereInput = {
  OR: [
    { stockBase: { not: 0 } },
    { stockTransactions: { some: { qtyBase: { gt: 0 } } } },
  ],
};

/** The same test as SQL against an unaliased `inventory_items` row. */
export const EVER_STOCKED_SQL = Prisma.sql`(
  "inventory_items"."stock_base" <> 0 OR EXISTS (
    SELECT 1 FROM "stock_transactions" t
    WHERE t."inventory_item_id" = "inventory_items"."id" AND t."qty_base" > 0
  )
)`;
