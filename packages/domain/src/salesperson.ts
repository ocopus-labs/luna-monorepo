/**
 * RX-20 (retail-plan R10): the salesperson on a sale. Orders store a team
 * member's user id only (`orders.sales_staff_id`, `items[].soldBy`); the
 * receipt and the till show the first name.
 */

/** The first word of a person's name, or `'Staff'` when there is none. */
export function firstNameOf(name: string | null | undefined): string {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? '';
  return first || 'Staff';
}

/**
 * Everyone who sold something on an order, the order's salesperson first:
 * distinct user ids from `salesStaffId` and each live line's `soldBy`.
 */
export function salespeopleOf(order: {
  salesStaffId?: string | null;
  items?: ReadonlyArray<{ soldBy?: unknown; status?: unknown }> | null;
}): string[] {
  const out: string[] = [];
  const add = (id: unknown) => {
    if (typeof id === 'string' && id !== '' && !out.includes(id)) out.push(id);
  };
  add(order.salesStaffId);
  for (const i of order.items ?? []) if (i.status !== 'cancelled') add(i.soldBy);
  return out;
}
