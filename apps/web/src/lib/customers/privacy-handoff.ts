/**
 * The owner's privacy-request queue hands a request to the Customers screen
 * (compliance PR-4 follow-up): the link carries the request's id and kind,
 * and the matching action there (export for access, erase for erasure)
 * sends that id so the API closes the request in the same transaction.
 */
export type PrivacyHandoffKind = 'access' | 'erasure';

export interface PrivacyHandoff {
  readonly id: string;
  readonly kind: PrivacyHandoffKind;
}

export const PRIVACY_HANDOFF_PARAMS = { id: 'dsr', kind: 'dsrKind' } as const;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isKind = (v: string | null): v is PrivacyHandoffKind => v === 'access' || v === 'erasure';

/** The Customers link for a request; only access and erasure can be closed from there. */
export function customersHrefForRequest(
  tenant: string,
  request: { id: string; kind: string },
): string {
  const base = `${tenant}/customers`;
  if (!isKind(request.kind) || !ID.test(request.id)) return base;
  const q = new URLSearchParams({
    [PRIVACY_HANDOFF_PARAMS.id]: request.id,
    [PRIVACY_HANDOFF_PARAMS.kind]: request.kind,
  });
  return `${base}?${q}`;
}

export function readPrivacyHandoff(params: URLSearchParams): PrivacyHandoff | null {
  const id = params.get(PRIVACY_HANDOFF_PARAMS.id);
  const kind = params.get(PRIVACY_HANDOFF_PARAMS.kind);
  if (!id || !ID.test(id) || !isKind(kind)) return null;
  return { id, kind };
}

/** The request id an action sends: only the action that answers the request's kind. */
export function handoffRequestId(
  handoff: PrivacyHandoff | null,
  action: PrivacyHandoffKind,
): string | undefined {
  return handoff && handoff.kind === action ? handoff.id : undefined;
}
