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
 * What the account-area API batch (PR #48) added, as switches the screens
 * read. Both are live in the contract; turning one off hides its controls
 * again (capability `backed:false`, PRD 00 §4).
 */
export const ACCOUNT_API = {
  /** BE-CAT-02 `POST /uploads/images`: the photo control renders (AUTH-FR-23). */
  photoUpload: true,
  /** BE-36 display preferences: time zone and date/time format render (AUTH-FR-24). */
  displayPreferences: true,
} as const;

// ── Profile and deletion ────────────────────────────────────────────────

export async function fetchProfile(client: PolicyClient): Promise<AccountProfile> {
  return parseProfile(await unwrap(client.api.GET('/api/v1/users/me')));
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
  return (await unwrap(client.api.POST('/api/v1/users/me/export'))).data;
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
 * Upload a prepared profile photo (BE-CAT-02 `POST /uploads/images`,
 * `purpose: 'avatar'`) and return its HTTPS URL, to be saved with Better
 * Auth `update-user` (AUTH-FR-23). The server checks type and size again
 * (`IMAGE_TOO_LARGE`, `IMAGE_TYPE_NOT_ALLOWED`).
 */
export async function uploadProfileImage(client: PolicyClient, image: Blob): Promise<string> {
  const form = new FormData();
  form.append('file', image, image.type === 'image/webp' ? 'avatar.webp' : 'avatar');
  form.append('purpose', 'avatar');
  const result = await unwrap(
    client.api.POST('/api/v1/uploads/images', {
      body: form as unknown as Schema<'UploadImageDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
  if (!result.url) throw new Error('The upload returned no URL');
  return result.url;
}

/** Display preferences (BE-36): time zone, date and time format. */
export async function updateDisplayPreferences(
  client: PolicyClient,
  patch: Pick<
    Schema<'UpdatePreferencesDto'>,
    'timezone' | 'dateFormat' | 'timeFormat' | 'language'
  >,
): Promise<UserPreferences> {
  return parsePreferences(
    await unwrap(client.api.PATCH('/api/v1/users/me/preferences', { body: patch })),
  );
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
// The account-scoped routes below answer 410 ENDPOINT_RETIRED: plans are per
// business (platform-admin brief §3.9). Use `src/billing` instead; these
// stay only until apps/web stops importing them.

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
  const { checkoutUrl } = await unwrap(
    client.api.POST('/api/v1/subscription/checkout', { body: { planSlug } } as never),
  );
  if (!checkoutUrl) throw new Error('Checkout returned no URL');
  return checkoutUrl;
}

export async function changePlan(
  client: PolicyClient,
  planSlug: string,
): Promise<ChangePlanResult> {
  return parseChangePlan(
    await unwrap(
      client.api.POST('/api/v1/subscription/change-plan', { body: { planSlug } } as never),
    ),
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
  const { url } = await unwrap(client.api.POST('/api/v1/subscription/portal'));
  if (!url) throw new Error('The billing portal returned no link');
  return url;
}
