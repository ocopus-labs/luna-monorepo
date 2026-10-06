import { unwrap, type paths, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import type { BusinessPalette } from '../business/palette';
import {
  parseBusinessFeatures,
  parseBusinessRecord,
  parseCatalogResult,
  parseEffectiveConsent,
  parseFranchises,
  parseIncompleteOnboarding,
  parseMenuCategories,
  parseOnboardingStatus,
  parsePaymentCredentials,
  parseTablesResult,
  parseTaxRegimes,
  parseTaxSettings,
  parseUpiSettings,
  parseUsage,
  type BusinessFeatures,
  type BusinessRecord,
  type FranchiseSummary,
  type IncompleteOnboarding,
  type MenuCategory,
  type OnboardingPatch,
  type OnboardingStatus,
  type PaymentCredential,
  type SubscriptionUsage,
  type TaxRegimeInfo,
  type TaxSettings,
  type UpiSettings,
} from './model';

/**
 * Typed calls for business setup (PRD 02 §6) and the account dashboard.
 * Paths and request bodies come from the contract. Three routes take inline
 * body types the OpenAPI export can't see (tables bulk, menu seed-template,
 * menu import); their bodies are typed here and cast at the call, a gap
 * listed for the backend (DTO classes for those bodies).
 */

export type CreateBusinessInput = Schema<'CreateBusinessDto'>;
export type UpdateBusinessInput = Schema<'UpdateBusinessDto'>;
export type BusinessSettingsInput = Schema<'UpdateBusinessSettingsDto'>;
export type TaxSettingsInput = Schema<'UpdateTaxSettingsDto'>;
export type UpiSettingsInput = Schema<'UpdateUpiSettingsDto'>;
export type ConsentInput = Schema<'RecordConsentDto'>;

export interface MenuImportRow {
  name: string;
  price: number;
  category: string;
  description?: string;
}

const biz = (businessId: string) => ({ params: { path: { businessId } } });

// ── Account ─────────────────────────────────────────────────────────────

export async function fetchIncompleteOnboarding(
  client: PolicyClient,
): Promise<IncompleteOnboarding[]> {
  return parseIncompleteOnboarding(await unwrap(client.api.GET('/api/v1/onboarding/incomplete')));
}

export async function fetchUsage(client: PolicyClient): Promise<SubscriptionUsage> {
  return parseUsage(await unwrap(client.api.GET('/api/v1/subscription/usage')));
}

export async function fetchFranchises(client: PolicyClient): Promise<FranchiseSummary[]> {
  return parseFranchises(await unwrap(client.api.GET('/api/v1/franchise')));
}

export async function fetchEffectiveConsent(
  client: PolicyClient,
): Promise<Record<string, boolean>> {
  return parseEffectiveConsent(await unwrap(client.api.GET('/api/v1/users/me/consents/effective')));
}

export async function recordConsent(client: PolicyClient, input: ConsentInput): Promise<void> {
  await unwrap(client.api.POST('/api/v1/users/consent', { body: input }));
}

// ── Business ────────────────────────────────────────────────────────────

export async function createBusiness(
  client: PolicyClient,
  input: CreateBusinessInput,
  franchiseId?: string | null,
): Promise<BusinessRecord> {
  const raw = franchiseId
    ? await unwrap(
        client.api.POST('/api/v1/franchise/{id}/businesses/create', {
          params: { path: { id: franchiseId } },
          body: input,
        }),
      )
    : await unwrap(client.api.POST('/api/v1/business', { body: input }));
  return parseBusinessRecord(raw);
}

export async function fetchBusiness(
  client: PolicyClient,
  id: string,
): Promise<{ business: BusinessRecord; role: string }> {
  const raw = await unwrap(client.api.GET('/api/v1/business/{id}', { params: { path: { id } } }));
  const role =
    raw && typeof raw === 'object' && typeof (raw as { userRole?: unknown }).userRole === 'string'
      ? (raw as { userRole: string }).userRole
      : '';
  return { business: parseBusinessRecord(raw), role };
}

export async function updateBusiness(
  client: PolicyClient,
  id: string,
  input: UpdateBusinessInput,
): Promise<BusinessRecord> {
  return parseBusinessRecord(
    await unwrap(
      client.api.PATCH('/api/v1/business/{id}', { params: { path: { id } }, body: input }),
    ),
  );
}

export async function updateBusinessLogo(
  client: PolicyClient,
  id: string,
  logo: string,
): Promise<BusinessRecord> {
  return parseBusinessRecord(
    await unwrap(
      client.api.PATCH('/api/v1/business/{id}/logo', {
        params: { path: { id } },
        body: { logo },
      }),
    ),
  );
}

export async function updateBusinessSettings(
  client: PolicyClient,
  id: string,
  input: BusinessSettingsInput,
): Promise<BusinessRecord> {
  return parseBusinessRecord(
    await unwrap(
      client.api.PATCH('/api/v1/business/{id}/settings', {
        params: { path: { id } },
        body: input,
      }),
    ),
  );
}

// ── Onboarding state ────────────────────────────────────────────────────

export async function fetchOnboarding(
  client: PolicyClient,
  businessId: string,
): Promise<OnboardingStatus> {
  return parseOnboardingStatus(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/onboarding', biz(businessId))),
  );
}

export async function patchOnboarding(
  client: PolicyClient,
  businessId: string,
  patch: OnboardingPatch,
): Promise<OnboardingStatus> {
  return parseOnboardingStatus(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/onboarding', {
        ...biz(businessId),
        body: patch,
      }),
    ),
  );
}

// ── Features ────────────────────────────────────────────────────────────

export async function fetchFeatures(
  client: PolicyClient,
  businessId: string,
): Promise<BusinessFeatures> {
  return parseBusinessFeatures(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/features', biz(businessId))),
  );
}

type FeatureKey = NonNullable<
  paths['/api/v1/business/{businessId}/features/enable']['post']['requestBody']
>['content']['application/json']['featureKey'];

export async function setFeature(
  client: PolicyClient,
  businessId: string,
  featureKey: string,
  enabled: boolean,
): Promise<readonly string[]> {
  const body = { featureKey: featureKey as FeatureKey };
  const raw = enabled
    ? await unwrap(
        client.api.POST('/api/v1/business/{businessId}/features/enable', {
          ...biz(businessId),
          body,
        }),
      )
    : await unwrap(
        client.api.POST('/api/v1/business/{businessId}/features/disable', {
          ...biz(businessId),
          body,
        }),
      );
  const list = (raw as unknown as { enabledFeatures?: unknown } | null)?.enabledFeatures;
  return Array.isArray(list) ? list.filter((f): f is string => typeof f === 'string') : [];
}

// ── Catalog ─────────────────────────────────────────────────────────────

export async function seedMenuTemplate(
  client: PolicyClient,
  businessId: string,
  template: string,
): Promise<{ items: number; categories: number }> {
  return parseCatalogResult(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/menu/seed-template', {
        ...biz(businessId),
        body: { template } as never,
      }),
    ),
  );
}

export async function importMenu(
  client: PolicyClient,
  businessId: string,
  items: MenuImportRow[],
): Promise<{ items: number; categories: number }> {
  return parseCatalogResult(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/menu/import', {
        ...biz(businessId),
        body: { items } as never,
      }),
    ),
  );
}

export async function fetchMenuCategories(
  client: PolicyClient,
  businessId: string,
): Promise<MenuCategory[]> {
  return parseMenuCategories(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/menu/categories', biz(businessId))),
  );
}

export async function createMenuCategory(
  client: PolicyClient,
  businessId: string,
  name: string,
): Promise<MenuCategory> {
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/menu/categories', {
      ...biz(businessId),
      body: { name },
    }),
  );
  const [category] = parseMenuCategories({
    categories: [(raw as unknown as { category?: unknown } | null)?.category],
  });
  if (!category) throw new TypeError('Category: missing id');
  return category;
}

export async function createMenuItem(
  client: PolicyClient,
  businessId: string,
  input: { name: string; price: number; categoryId: string },
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/menu/items', {
      ...biz(businessId),
      body: { ...input, isAvailable: true },
    }),
  );
}

// ── Tables ──────────────────────────────────────────────────────────────

export async function createTablesBulk(
  client: PolicyClient,
  businessId: string,
  input: { count: number; defaultCapacity: number },
): Promise<{ created: number }> {
  return parseTablesResult(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/tables/bulk', {
        ...biz(businessId),
        body: input as never,
      }),
    ),
  );
}

// ── Payments and tax ────────────────────────────────────────────────────

export async function fetchTaxRegimes(
  client: PolicyClient,
  businessId: string,
): Promise<TaxRegimeInfo[]> {
  return parseTaxRegimes(
    await unwrap(
      // The contract misses this route's path param (backend gap); the URL still fills it.
      client.api.GET('/api/v1/business/{businessId}/tax/regimes', biz(businessId) as never),
    ),
  );
}

export async function fetchTaxSettings(
  client: PolicyClient,
  businessId: string,
): Promise<TaxSettings> {
  return parseTaxSettings(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/tax/settings', biz(businessId))),
  );
}

export async function saveTaxSettings(
  client: PolicyClient,
  businessId: string,
  input: TaxSettingsInput,
): Promise<TaxSettings> {
  return parseTaxSettings(
    await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/tax/settings', {
        ...biz(businessId),
        body: input,
      }),
    ),
  );
}

export async function validateTaxNumber(
  client: PolicyClient,
  businessId: string,
  input: Schema<'ValidateRegistrationDto'>,
): Promise<{ valid: boolean; error: string | null }> {
  const raw = await unwrap(
    // The contract misses this route's path param (backend gap); the URL still fills it.
    client.api.POST('/api/v1/business/{businessId}/tax/validate', {
      ...biz(businessId),
      body: input,
    } as never),
  );
  const r = (raw ?? {}) as { valid?: unknown; error?: unknown };
  return { valid: r.valid === true, error: typeof r.error === 'string' ? r.error : null };
}

export async function fetchUpiSettings(
  client: PolicyClient,
  businessId: string,
): Promise<UpiSettings> {
  return parseUpiSettings(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/qr/settings', biz(businessId))),
  );
}

export async function saveUpiSettings(
  client: PolicyClient,
  businessId: string,
  input: UpiSettingsInput,
): Promise<UpiSettings> {
  return parseUpiSettings(
    await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/qr/settings', {
        ...biz(businessId),
        body: input,
      }),
    ),
  );
}

export async function fetchPaymentCredentials(
  client: PolicyClient,
  businessId: string,
): Promise<PaymentCredential[]> {
  return parsePaymentCredentials(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/payment-credentials', biz(businessId)),
    ),
  );
}

/**
 * Save the business palette (`settings.palette`). The settings DTO accepts it
 * from PR #45; until then the API's whitelist drops it, so the choice is not
 * kept (listed as blocked by the backend).
 */
export async function updateBusinessPalette(
  client: PolicyClient,
  id: string,
  palette: BusinessPalette,
): Promise<BusinessRecord> {
  return updateBusinessSettings(client, id, { palette } as BusinessSettingsInput);
}
