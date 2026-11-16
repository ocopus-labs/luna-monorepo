import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * RX-35 outlet lifecycle (franchise-plan §2.2): an outlet's brand membership
 * in its own Settings › Brand (HQ access, leave, ownership transfer), joining
 * a brand with a code (the franchisee's consent), and accepting an outlet.
 * Shapes come straight from the contract.
 */

export type OutletBrand = Schema<'OutletBrandDto'>;
export type JoinConsent = Schema<'JoinConsentDto'>;
export type OutletJoined = Schema<'OutletJoinedDto'>;
export type TransferStarted = Schema<'TransferStartedDto'>;
export type TransferConsent = Schema<'TransferConsentDto'>;
export type TransferAccepted = Schema<'TransferAcceptedDto'>;
export type HqAccessLevel = Schema<'SetHqAccessDto'>['hqAccess'];
/** ML-1: the owner's "Show history from before this store joined". */
export type OutletHistoryBody = Schema<'SetOutletHistoryDto'>;
export type AcceptJoinBody = Schema<'AcceptJoinCodeDto'>;
export type AcceptTransferBody = Schema<'AcceptTransferDto'>;

export const brandKeys = {
  outlet: (businessId: string) => ['biz', businessId, 'brand'] as const,
};

export async function fetchOutletBrand(
  client: PolicyClient,
  businessId: string,
): Promise<OutletBrand> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/brand', {
      params: { path: { businessId } },
    }),
  );
  return res.brand;
}

/** The membership a Settings › Brand change answers with. */
async function brandOf(
  call: Promise<{ data?: { brand: OutletBrand }; error?: unknown; response: Response }>,
): Promise<OutletBrand> {
  return (await unwrap(call)).brand;
}

export function setOutletHqAccess(
  client: PolicyClient,
  businessId: string,
  hqAccess: HqAccessLevel,
): Promise<OutletBrand> {
  return brandOf(
    client.api.PATCH('/api/v1/business/{businessId}/brand/hq-access', {
      params: { path: { businessId } },
      body: { hqAccess },
    }),
  );
}

/**
 * ML-1: whether the brand's HQ reads this business from its first day or only
 * from its join (the brand owner's own business; `OUTLET_HISTORY_FIXED`
 * otherwise).
 */
export function setOutletHistory(
  client: PolicyClient,
  businessId: string,
  body: OutletHistoryBody,
): Promise<OutletBrand> {
  return brandOf(
    client.api.PATCH('/api/v1/business/{businessId}/brand/history', {
      params: { path: { businessId } },
      body,
    }),
  );
}

/** Effective at once: HQ loses this outlet and the brand items go. */
export async function leaveBrand(client: PolicyClient, businessId: string): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/brand/leave', {
      params: { path: { businessId } },
    }),
  );
}

/** The code is shown once; the new owner accepts it signed in as `email`. */
export async function startOutletTransfer(
  client: PolicyClient,
  businessId: string,
  email: string,
): Promise<TransferStarted> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/brand/transfer', {
      params: { path: { businessId } },
      body: { email },
    }),
  );
  return res.transfer;
}

export async function cancelOutletTransfer(
  client: PolicyClient,
  businessId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/brand/transfer', {
      params: { path: { businessId } },
    }),
  );
}

/** What joining means; a bad code is `FRANCHISE_JOIN_CODE_INVALID`. */
export async function previewBrandJoin(client: PolicyClient, code: string): Promise<JoinConsent> {
  const res = await unwrap(client.api.POST('/api/v1/franchise/join/preview', { body: { code } }));
  return res.consent;
}

/** `STEP_UP_REQUIRED` when the owner has 2FA on and sent no code. */
export async function joinBrand(client: PolicyClient, body: AcceptJoinBody): Promise<OutletJoined> {
  const res = await unwrap(client.api.POST('/api/v1/franchise/join', { body }));
  return res.outlet;
}

export async function previewOutletTransfer(
  client: PolicyClient,
  code: string,
): Promise<TransferConsent> {
  const res = await unwrap(
    client.api.POST('/api/v1/franchise/transfers/preview', { body: { code } }),
  );
  return res.consent;
}

export async function acceptOutletTransfer(
  client: PolicyClient,
  body: AcceptTransferBody,
): Promise<TransferAccepted> {
  const res = await unwrap(client.api.POST('/api/v1/franchise/transfers/accept', { body }));
  return res.outlet;
}
