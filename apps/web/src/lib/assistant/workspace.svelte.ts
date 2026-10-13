import { getContext, setContext } from 'svelte';
import type { QueryClient } from '@tanstack/svelte-query';
import {
  agentKeys,
  agentStoreFor,
  invalidateBusiness,
  type AgentStatus,
  type AgentStore,
  type PolicyClient,
} from '@ocopus/client-core';
import { browserStaffClient } from '$lib/session/staff';
import { apiFetch } from '$lib/session/transport';
import { publicEnv } from '$lib/env';

/**
 * What every assistant screen shares (PRD 15 AI-FR-05): the business, the
 * per-business `AgentStore` (one thread per session, outliving routes), the
 * status, and the connection state. Set by the assistant layout.
 */
export interface AssistantWorkspace {
  readonly businessId: string;
  readonly businessName: string;
  readonly tenant: string;
  readonly role: string;
  readonly canManage: boolean;
  readonly enabledFeatures: readonly string[];
  /** Business timezone and currency, from status `locale` once read (AI-FR-07). */
  readonly timezone: string;
  readonly currency: string;
  readonly client: PolicyClient;
  readonly store: AgentStore;
  readonly status: AgentStatus | null;
  readonly statusError: unknown;
  readonly online: boolean;
  readonly supportEmail: string;
  refreshStatus(): Promise<void>;
  refreshSessions(): Promise<void>;
}

// A string, not a Symbol: a hot-reloaded copy of this module must find the
// workspace the shell set with the old one.
const KEY = 'ocopus:assistant-workspace';

export function setAssistantWorkspace(ws: AssistantWorkspace): void {
  setContext(KEY, ws);
}

export function assistantWorkspace(): AssistantWorkspace {
  const ws = getContext<AssistantWorkspace | undefined>(KEY);
  if (!ws) throw new Error('assistantWorkspace() outside the assistant layout');
  return ws;
}

/** The business's store; after a turn, status and the list refresh, and a write refreshes other screens. */
export function storeFor(businessId: string, queryClient: QueryClient): AgentStore {
  return agentStoreFor({
    client: browserStaffClient(),
    // The SPA's bearer transport when it has no cookie (TAURI-02).
    http: { baseUrl: publicEnv().PUBLIC_API_BASE, fetch: apiFetch() },
    businessId,
    onUnauthorized: () => window.location.reload(),
    onTurnEnd: ({ wroteData }) => {
      void queryClient.invalidateQueries({ queryKey: agentKeys.all(businessId) });
      if (wroteData) void invalidateBusiness(queryClient, businessId);
    },
  });
}
