import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * RX-51 HQ › Suppliers: the brand's supplier master. Linking a brand
 * supplier into an outlet creates (or adopts) that outlet's own supplier,
 * which keeps its own payables; HQ edits are copied to every linked outlet.
 * Reads for any HQ member; writes for the franchise owner (the API checks).
 */

export type BrandSupplier = Schema<'BrandSupplierDto'>;
export type BrandSupplierLink = Schema<'BrandSupplierLinkDto'>;
export type BrandSupplierOutlet = Schema<'BrandSupplierOutletDto'>;
export type BrandSupplierList = Schema<'BrandSupplierListResponseDto'>;
export type BrandSupplierResult = Schema<'BrandSupplierResponseDto'>;
export type BrandSupplierOutletResult = Schema<'BrandSupplierOutletResultDto'>;
export type CreateBrandSupplierInput = Schema<'CreateBrandSupplierDto'>;
export type UpdateBrandSupplierInput = Schema<'UpdateBrandSupplierDto'>;

export interface BrandSupplierFilters {
  readonly q?: string;
  readonly status?: 'active' | 'inactive';
}

/** Under `franchise:<id>` (class C, memory only). */
export const brandSupplierKeys = {
  all: (franchiseId: string) => ['franchise', franchiseId, 'suppliers'] as const,
  list: (franchiseId: string, filters: BrandSupplierFilters = {}) =>
    ['franchise', franchiseId, 'suppliers', filters] as const,
};

const fp = (franchiseId: string) => ({ params: { path: { franchiseId } } });
const fpi = (franchiseId: string, id: string) => ({ params: { path: { franchiseId, id } } });

export async function fetchBrandSuppliers(
  client: PolicyClient,
  franchiseId: string,
  filters: BrandSupplierFilters = {},
): Promise<BrandSupplierList> {
  return unwrap(
    client.api.GET('/api/v1/franchise/{franchiseId}/suppliers', {
      params: {
        path: { franchiseId },
        query: {
          ...(filters.q ? { q: filters.q } : {}),
          ...(filters.status ? { status: filters.status } : {}),
          limit: '100',
        },
      },
    }),
  );
}

export async function createBrandSupplier(
  client: PolicyClient,
  franchiseId: string,
  body: CreateBrandSupplierInput,
): Promise<BrandSupplier> {
  const r = await unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/suppliers', { ...fp(franchiseId), body }),
  );
  return r.supplier;
}

export async function updateBrandSupplier(
  client: PolicyClient,
  franchiseId: string,
  id: string,
  body: UpdateBrandSupplierInput,
): Promise<BrandSupplierResult> {
  return unwrap(
    client.api.PATCH('/api/v1/franchise/{franchiseId}/suppliers/{id}', {
      ...fpi(franchiseId, id),
      body,
    }),
  );
}

export async function linkBrandSupplier(
  client: PolicyClient,
  franchiseId: string,
  id: string,
  businessIds: string[],
): Promise<BrandSupplierResult> {
  return unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/suppliers/{id}/links', {
      ...fpi(franchiseId, id),
      body: { businessIds },
    }),
  );
}

/** Delete a brand supplier; linked outlet suppliers stay as the outlets' own. */
export async function deleteBrandSupplier(
  client: PolicyClient,
  franchiseId: string,
  id: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/franchise/{franchiseId}/suppliers/{id}', fpi(franchiseId, id)),
  );
}

export async function unlinkBrandSupplier(
  client: PolicyClient,
  franchiseId: string,
  id: string,
  outletId: string,
): Promise<BrandSupplierOutletResult> {
  return unwrap(
    client.api.DELETE('/api/v1/franchise/{franchiseId}/suppliers/{id}/links/{outletId}', {
      params: { path: { franchiseId, id, outletId } },
    }),
  );
}
