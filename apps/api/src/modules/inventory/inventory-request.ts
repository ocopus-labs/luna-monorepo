import type { Request } from 'express';

/** The request the inventory controllers read: the guard-resolved member. */
export type InventoryRequest = Request & {
  businessUser?: { role?: string | null };
};
