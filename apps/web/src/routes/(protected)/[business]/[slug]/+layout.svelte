<script lang="ts">
  import { releaseBusiness } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import ContextOutcome from '$lib/shell/ContextOutcome.svelte';
  import TenantShell from '$lib/shell/TenantShell.svelte';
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
    }
    previousBusinessId = id;
  });
</script>

{#if data.outcome === 'ok'}
  <TenantShell
    context={data.context}
    businesses={data.businesses}
    nav={data.nav}
    user={data.user}
    roleLabel={data.roleLabel}
    planBadge={data.planBadge}
    planNotice={data.planNotice}
    deletion={data.deletion}
  >
    {@render children()}
  </TenantShell>
{:else}
  <ContextOutcome
    outcome={data.outcome}
    message={data.message}
    businessName={'businessName' in data ? data.businessName : undefined}
    superAdmin={data.user.role === 'super_admin'}
  />
{/if}
