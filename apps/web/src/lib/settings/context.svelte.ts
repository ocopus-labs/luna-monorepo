import { getContext, setContext } from 'svelte';
import {
  fetchOnlineStore,
  fetchPaymentsReadiness,
  fetchSettingsBusiness,
  fetchTaxSettingsView,
  settingsKeys,
  type BusinessContext,
  type PolicyClient,
} from '@ocopus/client-core';
import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
import { invalidate } from '$app/navigation';
import { browserStaffClient } from '$lib/session/staff';
import { tenantBase } from '$lib/tenant/paths';
import type { SettingsAccess } from './access';

/**
 * Shared state of the settings area: who the business is, what the caller may
 * do, and the reads more than one section needs (the business row, tax,
 * payments readiness, the online store), each its own uncached query so a
 * save elsewhere is reflected without a reload (SET-FR-17).
 */
export interface SettingsWorkspace {
  readonly businessId: string;
  readonly slug: string;
  readonly type: string;
  /** RX-08: `store` or `warehouse` (a warehouse is offered fewer features). */
  readonly businessKind: string;
  readonly name: string;
  /** The caller's role here (owner-only controls). */
  readonly role: string;
  readonly timezone: string;
  readonly currency: string;
  /** `/{type}/{slug}` */
  readonly tenant: string;
  /** `/{type}/{slug}/settings` */
  readonly base: string;
  readonly access: SettingsAccess;
  readonly client: PolicyClient;
  readonly queryClient: ReturnType<typeof useQueryClient>;
  /** Reload the shell's business context (name, logo, palette, features in the nav). */
  refreshContext(): Promise<void>;
}

const KEY = Symbol('settings-workspace');

export function createSettingsWorkspace(
  context: () => BusinessContext,
  access: () => SettingsAccess,
): SettingsWorkspace {
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const ws: SettingsWorkspace = {
    get businessId() {
      return context().business.id;
    },
    get slug() {
      return context().business.slug;
    },
    get type() {
      return context().business.type;
    },
    get businessKind() {
      return context().business.businessKind ?? 'store';
    },
    get name() {
      return context().business.name;
    },
    get role() {
      return context().role;
    },
    get timezone() {
      return context().business.timezone;
    },
    get currency() {
      return context().business.currency;
    },
    get tenant() {
      return tenantBase(context().business.type, context().business.slug);
    },
    get base() {
      return `${tenantBase(context().business.type, context().business.slug)}/settings`;
    },
    get access() {
      return access();
    },
    client,
    queryClient,
    async refreshContext() {
      await invalidate(`app:business-context:${context().business.slug}`);
    },
  };
  setContext(KEY, ws);
  return ws;
}

export function settingsWorkspace(): SettingsWorkspace {
  return getContext<SettingsWorkspace>(KEY);
}

// ── Shared queries (call inside a component) ─────────────────────────────

export function businessQuery(ws: SettingsWorkspace) {
  return createQuery(() => ({
    queryKey: settingsKeys.business(ws.businessId),
    queryFn: () => fetchSettingsBusiness(ws.client, ws.businessId),
    staleTime: 0,
  }));
}

export function taxQuery(ws: SettingsWorkspace, enabled: () => boolean = () => ws.access.taxRead) {
  return createQuery(() => ({
    queryKey: settingsKeys.tax(ws.businessId),
    queryFn: () => fetchTaxSettingsView(ws.client, ws.businessId),
    staleTime: 0,
    enabled: enabled(),
  }));
}

export function readinessQuery(ws: SettingsWorkspace) {
  return createQuery(() => ({
    queryKey: settingsKeys.readiness(ws.businessId),
    queryFn: () => fetchPaymentsReadiness(ws.client, ws.businessId),
    staleTime: 0,
    enabled: ws.access.readiness,
  }));
}

export function onlineStoreQuery(ws: SettingsWorkspace) {
  return createQuery(() => ({
    queryKey: settingsKeys.onlineStore(ws.businessId),
    queryFn: () => fetchOnlineStore(ws.client, ws.businessId),
    staleTime: 0,
    enabled: ws.access.sections['online-ordering'].read,
  }));
}
