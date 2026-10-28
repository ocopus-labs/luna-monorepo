import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * RX-51 central buying at the warehouse: a warehouse PO's split among
 * branches (`…/purchase-orders/:id/allocations`) and "Create transfers"
 * (`…/allocation-transfers`). Quantities are decimal strings in each line's
 * base unit; the server plans what is sent (short receipt split pro rata)
 * and creates the transfers. Back-office and online only.
 */

export type PoAllocation = Schema<'PoAllocationViewDto'>;
export type PoAllocationLine = Schema<'PoAllocationLineDto'>;
export type PoAllocationCell = Schema<'PoAllocationCellDto'>;
export type PoAllocationBranch = Schema<'PoAllocationBranchDto'>;
export type PoAllocationTransfer = Schema<'PoAllocationTransferDto'>;
export type PoAllocationEntry = Schema<'PoAllocationEntryDto'>;
export type PoAllocationRunResult = Schema<'PoAllocationRunResultDto'>;
export type PoAllocationRun = Schema<'PoAllocationRunResponseDto'>;

/** Class C (under `inventory/purchasing`): quantities only, but per branch. */
export const centralPoKeys = {
  allocation: (businessId: string, purchaseOrderId: string) =>
    ['biz', businessId, 'inventory', 'purchasing', 'allocation', purchaseOrderId] as const,
};

const path = (businessId: string, id: string) => ({ params: { path: { businessId, id } } });

export async function fetchPoAllocation(
  client: PolicyClient,
  businessId: string,
  purchaseOrderId: string,
): Promise<PoAllocation> {
  const r = await unwrap(
    client.api.GET(
      '/api/v1/business/{businessId}/purchase-orders/{id}/allocations',
      path(businessId, purchaseOrderId),
    ),
  );
  return r.allocation;
}

/** The whole allocation to save, with the edit's idempotency key. */
export interface SavePoAllocationInput {
  readonly entries: PoAllocationEntry[];
  readonly idempotencyKey: string;
}

export async function savePoAllocation(
  client: PolicyClient,
  businessId: string,
  purchaseOrderId: string,
  { entries, idempotencyKey }: SavePoAllocationInput,
): Promise<PoAllocation> {
  const r = await unwrap(
    client.api.PUT('/api/v1/business/{businessId}/purchase-orders/{id}/allocations', {
      ...path(businessId, purchaseOrderId),
      body: { entries, idempotencyKey },
    }),
  );
  return r.allocation;
}

export async function createAllocationTransfers(
  client: PolicyClient,
  businessId: string,
  purchaseOrderId: string,
  idempotencyKey: string,
): Promise<PoAllocationRun> {
  return unwrap(
    client.api.POST(
      '/api/v1/business/{businessId}/purchase-orders/{id}/allocation-transfers',
      { ...path(businessId, purchaseOrderId), body: { idempotencyKey } },
    ),
  );
}

/** A cell for a line and branch (zeros when the branch has none). */
export function allocationCell(
  line: PoAllocationLine,
  businessId: string,
): PoAllocationCell {
  return (
    line.cells.find((c) => c.businessId === businessId) ?? {
      businessId,
      allocated: '0.000',
      short: '0.000',
      onTransfer: '0.000',
      dispatched: '0.000',
      want: '0.000',
      sendNow: '0.000',
    }
  );
}

/** Σ of a cell field over a line's branches, as a number. */
export function allocationTotal(
  lines: readonly PoAllocationLine[],
  field: 'allocated' | 'onTransfer' | 'dispatched' | 'sendNow' | 'short',
): number {
  return lines.reduce(
    (s, l) => s + l.cells.reduce((t, c) => t + Number(c[field] || 0), 0),
    0,
  );
}
