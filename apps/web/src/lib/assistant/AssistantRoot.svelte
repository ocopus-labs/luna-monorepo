<script lang="ts">
  import type { Snippet } from 'svelte';
  import { page } from '$app/state';
  import {
    agentKeys,
    fetchAgentStatus,
    type AgentStatus,
    type BusinessContext,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { publicEnv } from '$lib/env';
  import { tenantBase } from '$lib/tenant/paths';
  import type { AssistantAccess } from './access';
  import { assistantPanel } from './panel.svelte';
  import { setAssistantWorkspace, storeFor, type AssistantWorkspace } from './workspace.svelte';

  /**
   * The assistant's shared state for the whole tenant shell (assistant brief
   * §5.6, PRD 15 AI-FR-05): one status query, one per-business store and the
   * connection state, used by the full page and the docked panel alike, so a
   * stream started in one keeps going in the other.
   *
   * Status is read only while something shows the assistant (the panel, the
   * assistant pages, Assistant usage), so ordinary pages make no agent call.
   * A refused role never gets here: `access.allowed` is false and nothing is
   * created (AI-FR-01).
   */
  interface Props {
    context: BusinessContext;
    access: AssistantAccess;
    children: Snippet;
  }

  let { context, access, children }: Props = $props();

  const env = publicEnv();
  const queryClient = useQueryClient();
  const client = browserStaffClient();
  const businessId = $derived(context.business.id);
  const tenant = $derived(tenantBase(context.business.type, context.business.slug));

  const onAssistantPage = $derived(
    /\/assistant(\/|$)/.test(page.url.pathname) ||
      page.url.pathname.endsWith('/settings/assistant-usage'),
  );
  const active = $derived(access.allowed && (assistantPanel.open || onAssistantPage));

  // Status is read fresh (AI-FR-02). A provider outage is re-read with
  // backoff, 10 s doubling to 60 s (§5.8).
  let providerRetries = 0;
  const status = createQuery(() => ({
    queryKey: agentKeys.status(businessId),
    queryFn: () => fetchAgentStatus(client, businessId),
    enabled: active && !!businessId,
    staleTime: 0,
    retry: false,
    refetchInterval: (query: { state: { data?: AgentStatus } }) => {
      const s = query.state.data;
      if (s && !s.ready && s.code === 'NO_PROVIDER') {
        providerRetries += 1;
        return Math.min(60_000, 10_000 * 2 ** (providerRetries - 1));
      }
      providerRetries = 0;
      return false;
    },
  }));

  // `navigator.onLine`, kept live (§5.8 offline). Node has a `navigator`
  // without `onLine`: only an explicit false is offline.
  let online = $state(typeof navigator === 'undefined' || navigator.onLine !== false);
  $effect(() => {
    const up = () => (online = true);
    const down = () => (online = false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  });

  const store = $derived(storeFor(businessId, queryClient));
  const ready = $derived(status.data?.ready ? status.data : null);

  const workspace: AssistantWorkspace = {
    get businessId() {
      return businessId;
    },
    get businessName() {
      return context.business.name;
    },
    get tenant() {
      return tenant;
    },
    get role() {
      return access.role;
    },
    get canManage() {
      return status.data?.canManage ?? access.canManage;
    },
    get enabledFeatures() {
      return access.enabledFeatures;
    },
    get timezone() {
      return ready?.locale.timezone || context.business.timezone || '';
    },
    get currency() {
      return ready?.locale.currency || context.business.currency || '';
    },
    client,
    get store() {
      return store;
    },
    get status() {
      return status.data ?? null;
    },
    get statusError() {
      return status.error ?? null;
    },
    get online() {
      return online;
    },
    supportEmail: env.PUBLIC_SUPPORT_EMAIL,
    async refreshStatus() {
      await status.refetch();
    },
    async refreshSessions() {
      await queryClient.invalidateQueries({ queryKey: [...agentKeys.all(businessId), 'sessions'] });
    },
  };
  setAssistantWorkspace(workspace);
</script>

{@render children()}
