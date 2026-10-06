import { unwrap, type Schema } from '@ocopus/contract';
import type { ConsentType } from '@ocopus/domain';
import type { PolicyClient } from '../http/clients';
import { parseEffectiveConsent, parseFranchises } from '../onboarding/model';
import {
  parseAccountUsage,
  parseChangePlan,
  parseConsentHistory,
  parseDeletionStatus,
  parsePlans,
  parsePreferences,
  parseProfile,
  parseSubscription,
  parseUrl,
  toEffectiveConsent,
  type AccountProfile,
  type AccountUsage,
  type ChangePlanResult,
  type ConsentRecord,
  type DeletionStatus,
  type EffectiveConsent,
  type NotificationPreferences,
  type Plan,
  type Subscription,
  type UserPreferences,
} from './model';

/**
 * Calls for the account area (`/dashboard/*`). Paths and request bodies come
 * from the contract; responses the contract doesn't type yet go through the
 * parsers in `./model` (the adapters for the account-area API batch).
 */

/**
 * What the account-area API batch adds, as switches the screens read. Each
 * is `false` on `dev` today; flipping one (after `pnpm contract:generate`)
 * is the whole switch.
 */
export const ACCOUNT_API = {
  /** BE-CAT-02 `POST /uploads/images`: the photo control renders (AUTH-FR-23). */
  photoUpload: false,
  /** BE-36 display preferences: language/time zone/date format render (AUTH-FR-24). */
  displayPreferences: false,
} as const;

// ── Profile and deletion ────────────────────────────────────────────────

export async function fetchProfile(client: PolicyClient): Promise<AccountProfile> {
  return parseProfile(await unwrap(client.api.GET('/api/v1/users/profile')));
}

/** `DELETE /users/me` (202). Never Better Auth `delete-user` (FE-11). */
export async function requestAccountDeletion(client: PolicyClient): Promise<DeletionStatus> {
  return parseDeletionStatus(await unwrap(client.api.DELETE('/api/v1/users/me')), true);
}

export async function cancelAccountDeletion(client: PolicyClient): Promise<DeletionStatus> {
  return parseDeletionStatus(
    await unwrap(client.api.POST('/api/v1/users/me/cancel-deletion')),
    false,
  );
}

/** `POST /users/me/export`: the export document, to be saved as JSON (AUTH-FR-28). */
export async function exportAccountData(client: PolicyClient): Promise<unknown> {
  const raw = await unwrap(client.api.POST('/api/v1/users/me/export'));
  return raw && typeof raw === 'object' && 'data' in raw ? (raw as { data: unknown }).data : raw;
}

/** The franchises the user belongs to, with `ownerId` for the deletion pre-check. */
export async function fetchFranchiseOwnership(
  client: PolicyClient,
): Promise<{ id: string; name: string; slug: string; status: string; ownerId: string | null }[]> {
  const raw = await unwrap(client.api.GET('/api/v1/franchise'));
  const owners = new Map<string, string | null>();
  if (
    raw &&
    typeof raw === 'object' &&
    Array.isArray((raw as { franchises?: unknown }).franchises)
  ) {
    for (const f of (raw as { franchises: unknown[] }).franchises) {
      if (f && typeof f === 'object' && typeof (f as { id?: unknown }).id === 'string') {
        const ownerId = (f as { ownerId?: unknown }).ownerId;
        owners.set((f as { id: string }).id, typeof ownerId === 'string' ? ownerId : null);
      }
    }
  }
  return parseFranchises(raw).map((f) => ({
    id: f.id,
    name: f.name,
    slug: f.slug,
    status: f.status,
    ownerId: owners.get(f.id) ?? null,
  }));
}

/**
 * Upload a prepared profile photo and return its HTTPS URL, to be saved with
 * Better Auth `update-user` (AUTH-FR-23). Adapter for BE-CAT-02
 * `POST /uploads/images` (`purpose: 'avatar'`); until that route is in the
 * contract `ACCOUNT_API.photoUpload` is off and nothing calls this.
 */
export async function uploadProfileImage(_client: PolicyClient, _image: Blob): Promise<string> {
  throw new Error('Photo upload is not available yet');
}

// ── Preferences and consent ─────────────────────────────────────────────

export async function fetchPreferences(client: PolicyClient): Promise<UserPreferences> {
  return parsePreferences(await unwrap(client.api.GET('/api/v1/users/me/preferences')));
}

export async function updateNotificationPreferences(
  client: PolicyClient,
  patch: Partial<NotificationPreferences>,
): Promise<UserPreferences> {
  const body: Schema<'UpdatePreferencesDto'> = patch;
  return parsePreferences(await unwrap(client.api.PATCH('/api/v1/users/me/preferences', { body })));
}

export async function fetchConsentHistory(client: PolicyClient): Promise<ConsentRecord[]> {
  return parseConsentHistory(await unwrap(client.api.GET('/api/v1/users/me/consents')));
}

export async function fetchConsentState(client: PolicyClient): Promise<EffectiveConsent> {
  return toEffectiveConsent(
    parseEffectiveConsent(await unwrap(client.api.GET('/api/v1/users/me/consents/effective'))),
  );
}

export async function grantConsent(
  client: PolicyClient,
  type: ConsentType,
  version: string,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/users/consent', {
      body: { consents: [{ type, granted: true }], version },
    }),
  );
}

export async function revokeConsent(client: PolicyClient, type: ConsentType): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/users/consent/{type}/revoke', { params: { path: { type } } }),
  );
}

// ── Subscription and billing ────────────────────────────────────────────

export async function fetchSubscription(client: PolicyClient): Promise<Subscription> {
  return parseSubscription(await unwrap(client.api.GET('/api/v1/subscription/me')));
}

export async function fetchPlans(client: PolicyClient): Promise<Plan[]> {
  return parsePlans(await unwrap(client.api.GET('/api/v1/subscription/plans')));
}

export async function fetchAccountUsage(client: PolicyClient): Promise<AccountUsage> {
  return parseAccountUsage(await unwrap(client.api.GET('/api/v1/subscription/usage')));
}

/**
 * `POST /subscription/checkout` without a `returnUrl`: the API's default is
 * `/dashboard/subscriptions/result` on the frontend origin (BIL-FR-10).
 */
export async function startCheckout(client: PolicyClient, planSlug: string): Promise<string> {
  const url = parseUrl(
    await unwrap(client.api.POST('/api/v1/subscription/checkout', { body: { planSlug } })),
    'checkoutUrl',
  );
  if (!url) throw new Error('Checkout returned no URL');
  return url;
}

export async function changePlan(
  client: PolicyClient,
  planSlug: string,
): Promise<ChangePlanResult> {
  return parseChangePlan(
    await unwrap(client.api.POST('/api/v1/subscription/change-plan', { body: { planSlug } })),
  );
}

/** Cancel at the end of the period (IDT-06). */
export async function cancelSubscription(client: PolicyClient): Promise<void> {
  await unwrap(client.api.POST('/api/v1/subscription/cancel'));
}

/** Undo a scheduled cancellation. */
export async function resumeSubscription(client: PolicyClient): Promise<void> {
  await unwrap(client.api.POST('/api/v1/subscription/resume'));
}

/** The provider's customer portal (invoices, payment method). */
export async function fetchPortalUrl(client: PolicyClient): Promise<string> {
  const url = parseUrl(await unwrap(client.api.POST('/api/v1/subscription/portal')), 'url');
  if (!url) throw new Error('The billing portal returned no link');
  return url;
}
