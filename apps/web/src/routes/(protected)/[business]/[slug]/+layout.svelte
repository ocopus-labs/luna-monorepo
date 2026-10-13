<script lang="ts">
  import { detectRuntime, disposeAgentStores, releaseBusiness } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import ApprovalAlerts from '$lib/orders/ApprovalAlerts.svelte';
  import ServiceCallAlerts from '$lib/service-calls/ServiceCallAlerts.svelte';
  import AssistantRoot from '$lib/assistant/AssistantRoot.svelte';
  import { assistantPanel } from '$lib/assistant/panel.svelte';
  import ContextOutcome from '$lib/shell/ContextOutcome.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import TenantShell from '$lib/shell/TenantShell.svelte';
  import { afterNavigate } from '$app/navigation';
  import { IS_SPA } from '$lib/platform';
  import { rememberWorkspaceAfterNavigation, seedRememberedWorkspace } from '$lib/pwa/remember';
  import { isAlertMoment } from '$lib/native/push-routing';
  import { rememberAlertsBusiness } from '$lib/pwa/device-alerts.svelte';
  import type { LayoutProps } from './$types';

  let { data, children }: LayoutProps = $props();

  // Leaving business A for B drops every A query (FND-FR-09). Socket rooms
  // and in-memory stores join this release as they land.
  const queryClient = useQueryClient();
  let previousBusinessId: string | null = null;
  $effect(() => {
    const id = data.outcome === 'ok' ? data.context.business.id : null;
    if (previousBusinessId && previousBusinessId !== id) {
      void releaseBusiness(queryClient, previousBusinessId);
      // Abort the old business's assistant streams and drop its threads (AI-FR-05).
      disposeAgentStores(previousBusinessId);
      // The panel's conversation and any handed-off question stay behind.
      assistantPanel.reset();
    }
    previousBusinessId = id;
    // Account › Notifications turns this business on first (pwa-brief §6.7).
    if (id) rememberAlertsBusiness(id);
  });

  // The installed app's /launch device cookies (pwa-brief §4.2): the server
  // set them for the page it rendered; client navigations report here.
  afterNavigate((navigation) => {
    if (IS_SPA || !navigation.to) return;
    const path = navigation.to.url.pathname;
    if (navigation.type === 'enter') seedRememberedWorkspace(path);
    else rememberWorkspaceAfterNavigation(path);
  });

  // The Android app (NAT-02): keep this device registered for alerts from
  // the business on screen; ask for permission only on a screen where order
  // alerts obviously matter (never on first launch). A lazy chunk, never
  // loaded in a browser.
  afterNavigate((navigation) => {
    if (!IS_SPA || data.outcome !== 'ok' || !navigation.to) return;
    if (detectRuntime() !== 'capacitor-android') return;
    const ctx = {
      userId: data.user.id,
      businessId: data.context.business.id,
      prompt: isAlertMoment(navigation.to.url.pathname),
    };
    void import('$lib/native/push').then((push) => push.syncNativePush(ctx)).catch(() => undefined);
  });
</script>

{#if data.outcome === 'ok'}
  {#if data.approvalAlerts}
    {#key data.context.business.id}
      <ApprovalAlerts
        businessId={data.context.business.id}
        timezone={data.context.business.timezone}
        tenant={tenantBase(data.context.business.type, data.context.business.slug)}
      />
    {/key}
  {/if}
  {#if data.serviceCalls}
    {#key data.context.business.id}
      <ServiceCallAlerts
        businessId={data.context.business.id}
        userId={data.user.id}
        access={data.serviceCalls}
      />
    {/key}
  {/if}
  {#snippet shell()}
    <TenantShell
      context={data.context}
      businesses={data.businesses}
      nav={data.nav}
      user={data.user}
      roleLabel={data.roleLabel}
      planBanner={data.planBanner}
      deletion={data.deletion}
      clock={data.clock}
      assistant={data.assistant?.allowed === true}
    >
      {@render children()}
    </TenantShell>
  {/snippet}
  {#if data.assistant?.allowed}
    {#key data.context.business.id}
      <AssistantRoot context={data.context} access={data.assistant}>
        {@render shell()}
      </AssistantRoot>
    {/key}
  {:else}
    {@render shell()}
  {/if}
{:else}
  <ContextOutcome
    outcome={data.outcome}
    message={data.message}
    businessName={'businessName' in data ? data.businessName : undefined}
    superAdmin={data.user.role === 'super_admin'}
  />
{/if}
