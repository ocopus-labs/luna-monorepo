import { unwrap, type paths, type Schema } from '@ocopus/contract';
import type { ApiKeyCatalogue } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import {
  parseApiKeyActivity,
  parseApiKeyCatalogue,
  parseApiKeyList,
  parseApiKeys,
  parseFeatureChange,
  parseFeaturesView,
  parseGrantable,
  parseLoyaltyProgramme,
  parseMaskedCredentials,
  parseOnlineStoreSettings,
  parsePaymentsReadiness,
  parseQrOrderingSettings,
  parseSettingsBusiness,
  parseStationRows,
  parseTaxSettingsView,
  parseTypeChangePreview,
  parseUnassignedCategories,
  parseUpiSettingsView,
  type ApiKeyActivityItem,
  type ApiKeyList,
  type ApiKeyRow,
  type FeatureChange,
  type FeaturesView,
  type Grantable,
  type LoyaltyProgramme,
  type MaskedCredential,
  type OnlineStoreSettings,
  type PaymentsReadinessView,
  type QrOrderingSettings,
  type SettingsBusiness,
  type StationRow,
  type TaxSettingsView,
  type TypeChangePreview,
  type UpiSettingsView,
} from './model';

/**
 * Typed calls for the tenant settings area (PRD 16 §6). Every save of a
 * versioned section carries the version it loaded (`expectedVersion`), so a
 * concurrent save elsewhere is a 409 `SETTINGS_CONFLICT`, never a silent
 * overwrite (BE-SET-02).
 */

const biz = (businessId: string) => ({ params: { path: { businessId } } });

export type IdentityInput = Pick<
  Schema<'UpdateBusinessDto'>,
  'name' | 'description' | 'address' | 'contact' | 'expectedVersion' | 'fssaiNumber'
>;
export type BusinessSettingsPatch = Schema<'UpdateBusinessSettingsDto'>;
export type TaxSettingsPatch = Schema<'UpdateTaxSettingsDto'>;
export type UpiSettingsPatch = Schema<'UpdateUpiSettingsDto'>;
export type QrOrderingPatch = Schema<'UpdateOrderingSettingsDto'>;
export type OnlineStorePatch = Schema<'UpdateOnlineOrderingSettingsDto'>;
export type LoyaltyPatch = Schema<'UpdateLoyaltySettingsDto'>;
export type CredentialPatch = Schema<'UpdateCredentialDto'>;
export type StationInput = Schema<'CreateStationDto'>;
export type StationPatch = Schema<'UpdateStationDto'>;
export type ApiKeyInput = Schema<'CreateApiKeyDto'>;
export type OnlineAppsPatch = Schema<'UpdateAggregatorSettingsDto'>;
/** Settings › Online apps (AG-05): the server's view, used as is. */
export type OnlineAppsSettings = Schema<'AggregatorSettingsResponseDto'>;

/** The query keys of the settings area (`biz:<id>:settings-…`). */
export const settingsKeys = {
  business: (businessId: string) => ['biz', businessId, 'settings-business'] as const,
  tax: (businessId: string) => ['biz', businessId, 'settings-tax'] as const,
  regimes: (businessId: string) => ['biz', businessId, 'settings-tax-regimes'] as const,
  upi: (businessId: string) => ['biz', businessId, 'settings-upi'] as const,
  qrOrdering: (businessId: string) => ['biz', businessId, 'settings-qr-ordering'] as const,
  onlineStore: (businessId: string) => ['biz', businessId, 'settings-online-store'] as const,
  loyalty: (businessId: string) => ['biz', businessId, 'settings-loyalty'] as const,
  onlineApps: (businessId: string) => ['biz', businessId, 'settings-online-apps'] as const,
  credentials: (businessId: string) => ['biz', businessId, 'settings-credentials'] as const,
  readiness: (businessId: string) => ['biz', businessId, 'payments-readiness'] as const,
  features: (businessId: string) => ['biz', businessId, 'settings-features'] as const,
  stations: (businessId: string) => ['biz', businessId, 'settings-stations'] as const,
  unassigned: (businessId: string) => ['biz', businessId, 'settings-unassigned'] as const,
  categories: (businessId: string) => ['biz', businessId, 'settings-categories'] as const,
  apiKeys: (businessId: string) => ['biz', businessId, 'settings-api-keys'] as const,
  grantable: (businessId: string) => ['biz', businessId, 'settings-api-keys-grantable'] as const,
  apiKeyCatalogue: (businessId: string) =>
    ['biz', businessId, 'settings-api-keys-catalogue'] as const,
  apiKeyActivity: (businessId: string) =>
    ['biz', businessId, 'settings-api-keys-activity'] as const,
} as const;

// ── General ─────────────────────────────────────────────────────────────

export async function fetchSettingsBusiness(
  client: PolicyClient,
  businessId: string,
): Promise<SettingsBusiness> {
  return parseSettingsBusiness(
    await unwrap(client.api.GET('/api/v1/business/{businessId}', biz(businessId))),
  );
}

export async function saveIdentity(
  client: PolicyClient,
  businessId: string,
  input: IdentityInput,
): Promise<SettingsBusiness> {
  return parseSettingsBusiness(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}', { ...biz(businessId), body: input }),
    ),
  );
}

export async function saveBusinessSettings(
  client: PolicyClient,
  businessId: string,
  patch: BusinessSettingsPatch,
): Promise<SettingsBusiness> {
  return parseSettingsBusiness(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/settings', {
        ...biz(businessId),
        body: patch,
      }),
    ),
  );
}

export async function saveLogo(
  client: PolicyClient,
  businessId: string,
  logo: string,
): Promise<SettingsBusiness> {
  return parseSettingsBusiness(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/logo', {
        ...biz(businessId),
        body: { logo },
      }),
    ),
  );
}

// ── Tax ─────────────────────────────────────────────────────────────────

export async function fetchTaxSettingsView(
  client: PolicyClient,
  businessId: string,
): Promise<TaxSettingsView> {
  return parseTaxSettingsView(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/tax/settings', biz(businessId))),
  );
}

export async function saveTaxSettingsView(
  client: PolicyClient,
  businessId: string,
  patch: TaxSettingsPatch,
): Promise<TaxSettingsView> {
  return parseTaxSettingsView(
    await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/tax/settings', {
        ...biz(businessId),
        body: patch,
      }),
    ),
  );
}

// ── Online apps (Swiggy, Zomato; AG-05) ─────────────────────────────────

/**
 * Which delivery apps the till offers, each operator's GSTIN (GSTR-1 Table
 * 14(b)) and a commission % for estimates. Every member reads it (the POS
 * "Online app" sheet); MANAGER and above save it.
 */
export async function fetchOnlineApps(
  client: PolicyClient,
  businessId: string,
): Promise<OnlineAppsSettings> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/settings/aggregators', biz(businessId)),
  );
}

export async function saveOnlineApps(
  client: PolicyClient,
  businessId: string,
  patch: OnlineAppsPatch,
): Promise<OnlineAppsSettings> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/settings/aggregators', {
      ...biz(businessId),
      body: patch,
    }),
  );
}

// ── UPI and QR ordering ─────────────────────────────────────────────────

export async function fetchUpiSettingsView(
  client: PolicyClient,
  businessId: string,
): Promise<UpiSettingsView> {
  return parseUpiSettingsView(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/qr/settings', biz(businessId))),
  );
}

export async function saveUpiSettingsView(
  client: PolicyClient,
  businessId: string,
  patch: UpiSettingsPatch,
): Promise<UpiSettingsView> {
  return parseUpiSettingsView(
    await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/qr/settings', {
        ...biz(businessId),
        body: patch,
      }),
    ),
  );
}

/** A ₹1.00 test QR for the UPI section (a data URL drawn by the API). */
export async function fetchUpiTestQr(client: PolicyClient, businessId: string): Promise<string> {
  const raw = (await unwrap(
    client.api.POST('/api/v1/business/{businessId}/qr/payment', {
      ...biz(businessId),
      body: { amount: 1, transactionNote: 'Test QR' },
    }),
  )) as unknown as { qr?: { dataUrl?: unknown }; dataUrl?: unknown } | null;
  const url = raw?.qr?.dataUrl ?? raw?.dataUrl;
  return typeof url === 'string' ? url : '';
}

export async function fetchQrOrdering(
  client: PolicyClient,
  businessId: string,
): Promise<QrOrderingSettings> {
  return parseQrOrderingSettings(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/ordering/settings', biz(businessId)),
    ),
  );
}

export async function saveQrOrdering(
  client: PolicyClient,
  businessId: string,
  patch: QrOrderingPatch,
): Promise<QrOrderingSettings & { readonly qrCodesCreated: number }> {
  const raw = await unwrap(
    client.api.PUT('/api/v1/business/{businessId}/ordering/settings', {
      ...biz(businessId),
      body: patch,
    }),
  );
  // CQ-22 (R-17): saving with QR ordering on creates the tables' missing codes.
  const created = (raw as { qrCodesCreated?: unknown }).qrCodesCreated;
  return {
    ...parseQrOrderingSettings(raw),
    qrCodesCreated: typeof created === 'number' && created > 0 ? created : 0,
  };
}

// ── Online store ────────────────────────────────────────────────────────

export async function fetchOnlineStore(
  client: PolicyClient,
  businessId: string,
): Promise<OnlineStoreSettings> {
  return parseOnlineStoreSettings(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/online-ordering/settings', biz(businessId)),
    ),
  );
}

export async function saveOnlineStore(
  client: PolicyClient,
  businessId: string,
  patch: OnlineStorePatch,
): Promise<OnlineStoreSettings> {
  return parseOnlineStoreSettings(
    await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/online-ordering/settings', {
        ...biz(businessId),
        body: patch,
      }),
    ),
  );
}

// ── Loyalty ─────────────────────────────────────────────────────────────

export async function fetchLoyaltyProgramme(
  client: PolicyClient,
  businessId: string,
): Promise<LoyaltyProgramme> {
  return parseLoyaltyProgramme(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/loyalty/settings', biz(businessId))),
  );
}

export async function saveLoyaltyProgramme(
  client: PolicyClient,
  businessId: string,
  patch: LoyaltyPatch,
): Promise<LoyaltyProgramme> {
  return parseLoyaltyProgramme(
    await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/loyalty/settings', {
        ...biz(businessId),
        body: patch,
      }),
    ),
  );
}

// ── Payments ────────────────────────────────────────────────────────────

export async function fetchPaymentsReadiness(
  client: PolicyClient,
  businessId: string,
): Promise<PaymentsReadinessView> {
  return parsePaymentsReadiness(
    await unwrap(
      client.api.GET(
        '/api/v1/business/{businessId}/payment-credentials/readiness',
        biz(businessId),
      ),
    ),
  );
}

export async function fetchMaskedCredentials(
  client: PolicyClient,
  businessId: string,
): Promise<MaskedCredential[]> {
  return parseMaskedCredentials(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/payment-credentials', biz(businessId)),
    ),
  );
}

export async function saveCredential(
  client: PolicyClient,
  businessId: string,
  provider: 'razorpay' | 'stripe',
  patch: CredentialPatch,
): Promise<void> {
  await unwrap(
    client.api.PUT('/api/v1/business/{businessId}/payment-credentials/{provider}', {
      params: { path: { businessId, provider } },
      body: patch,
    }),
  );
}

export async function deleteCredential(
  client: PolicyClient,
  businessId: string,
  provider: 'razorpay' | 'stripe',
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/payment-credentials/{provider}', {
      params: { path: { businessId, provider } },
    }),
  );
}

export async function verifyCredential(
  client: PolicyClient,
  businessId: string,
  provider: 'razorpay' | 'stripe',
): Promise<{ success: boolean; error: string | null }> {
  const raw = (await unwrap(
    client.api.POST('/api/v1/business/{businessId}/payment-credentials/{provider}/verify', {
      params: { path: { businessId, provider } },
    }),
  )) as unknown as { success?: unknown; error?: unknown } | null;
  return {
    success: raw?.success === true,
    error: typeof raw?.error === 'string' ? raw.error : null,
  };
}

// ── Features ────────────────────────────────────────────────────────────

type FeatureKey = NonNullable<
  paths['/api/v1/business/{businessId}/features/enable']['post']['requestBody']
>['content']['application/json']['featureKey'];

export async function fetchFeaturesView(
  client: PolicyClient,
  businessId: string,
): Promise<FeaturesView> {
  return parseFeaturesView(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/features', biz(businessId))),
  );
}

export async function toggleFeature(
  client: PolicyClient,
  businessId: string,
  featureKey: string,
  enable: boolean,
): Promise<FeatureChange> {
  const body = { featureKey: featureKey as FeatureKey };
  const raw = enable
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
  return parseFeatureChange(raw);
}

export async function swapFeatures(
  client: PolicyClient,
  businessId: string,
  disable: string,
  enable: string,
): Promise<FeatureChange> {
  return parseFeatureChange(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/features/swap', {
        ...biz(businessId),
        body: { disable, enable },
      }),
    ),
  );
}

type NewType = NonNullable<
  paths['/api/v1/business/{businessId}/features/preview-type-change']['post']['requestBody']
>['content']['application/json']['newType'];

export async function previewTypeChange(
  client: PolicyClient,
  businessId: string,
  newType: string,
): Promise<TypeChangePreview> {
  return parseTypeChangePreview(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/features/preview-type-change', {
        ...biz(businessId),
        body: { newType: newType as NewType },
      }),
    ),
  );
}

export async function changeBusinessType(
  client: PolicyClient,
  businessId: string,
  type: string,
): Promise<SettingsBusiness> {
  return parseSettingsBusiness(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}', {
        ...biz(businessId),
        body: { type: type as Schema<'UpdateBusinessDto'>['type'] },
      }),
    ),
  );
}

// ── Kitchen stations (KOT routing) ──────────────────────────────────────

export async function fetchStationRows(
  client: PolicyClient,
  businessId: string,
): Promise<StationRow[]> {
  return parseStationRows(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/kitchen-stations', {
        params: { path: { businessId }, query: { includeInactive: 'true' } },
      }),
    ),
  );
}

export async function fetchUnassignedCategories(
  client: PolicyClient,
  businessId: string,
): Promise<{ id: string; name: string }[]> {
  return parseUnassignedCategories(
    await unwrap(
      client.api.GET(
        '/api/v1/business/{businessId}/kitchen-stations/unassigned-categories',
        biz(businessId),
      ),
    ),
  );
}

export async function createStation(
  client: PolicyClient,
  businessId: string,
  input: StationInput,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/kitchen-stations', {
      ...biz(businessId),
      body: input,
    }),
  );
}

export async function updateStation(
  client: PolicyClient,
  businessId: string,
  stationId: string,
  patch: StationPatch,
): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/kitchen-stations/{stationId}', {
      params: { path: { businessId, stationId } },
      body: patch,
    }),
  );
}

/**
 * Route a category to one station, or to none (`null`): the category form's
 * station picker. The server moves it off any other station in the same write.
 */
export async function routeCategoryToStation(
  client: PolicyClient,
  businessId: string,
  categoryId: string,
  stationId: string | null,
): Promise<void> {
  await unwrap(
    client.api.PUT('/api/v1/business/{businessId}/kitchen-stations/routes/{categoryId}', {
      params: { path: { businessId, categoryId } },
      body: { stationId },
    }),
  );
}

export async function deactivateStation(
  client: PolicyClient,
  businessId: string,
  stationId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/kitchen-stations/{stationId}', {
      params: { path: { businessId, stationId } },
    }),
  );
}

// ── API keys ────────────────────────────────────────────────────────────

export async function fetchApiKeys(client: PolicyClient, businessId: string): Promise<ApiKeyList> {
  return parseApiKeyList(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/api-keys', biz(businessId))),
  );
}

/** Scope and permission labels, read/write flags and limits (BE-KEY-10). */
export async function fetchApiKeyCatalogue(
  client: PolicyClient,
  businessId: string,
): Promise<ApiKeyCatalogue> {
  const raw = (await unwrap(
    client.api.GET('/api/v1/business/{businessId}/api-keys/catalogue', biz(businessId)),
  )) as unknown;
  return parseApiKeyCatalogue(raw);
}

/** The last 20 key lifecycle rows (BE-KEY-12). */
export async function fetchApiKeyActivity(
  client: PolicyClient,
  businessId: string,
): Promise<ApiKeyActivityItem[]> {
  return parseApiKeyActivity(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/api-keys/activity', biz(businessId)),
    ),
  );
}

/** Give a key an expiry (or bring it forward), BE-KEY-14. */
export async function setApiKeyExpiry(
  client: PolicyClient,
  businessId: string,
  keyId: string,
  expiresAt: string,
): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/api-keys/{keyId}/expiry', {
      params: { path: { businessId, keyId } },
      body: { expiresAt },
    }),
  );
}

export async function fetchGrantable(client: PolicyClient, businessId: string): Promise<Grantable> {
  return parseGrantable(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/api-keys/grantable', biz(businessId)),
    ),
  );
}

/** The raw key exists only in this response; keep it in memory until the dialog closes. */
export async function createApiKey(
  client: PolicyClient,
  businessId: string,
  input: ApiKeyInput,
): Promise<{ key: string; apiKey: ApiKeyRow | null }> {
  const raw = (await unwrap(
    client.api.POST('/api/v1/business/{businessId}/api-keys', {
      ...biz(businessId),
      body: input,
    }),
  )) as unknown as { key?: unknown; apiKey?: unknown } | null;
  return {
    key: typeof raw?.key === 'string' ? raw.key : '',
    apiKey: parseApiKeys([raw?.apiKey])[0] ?? null,
  };
}

export async function rotateApiKey(
  client: PolicyClient,
  businessId: string,
  keyId: string,
): Promise<{ key: string }> {
  const raw = (await unwrap(
    client.api.POST('/api/v1/business/{businessId}/api-keys/{keyId}/rotate', {
      params: { path: { businessId, keyId } },
    }),
  )) as unknown as { key?: unknown } | null;
  return { key: typeof raw?.key === 'string' ? raw.key : '' };
}

export async function revokeApiKey(
  client: PolicyClient,
  businessId: string,
  keyId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/api-keys/{keyId}', {
      params: { path: { businessId, keyId } },
    }),
  );
}

/**
 * The MCP endpoint for a given API origin (`/mcp` sits under the global
 * `api/v1` prefix). `origin` empty = same origin as the page.
 */
export function mcpEndpointUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/api/v1/mcp`;
}
