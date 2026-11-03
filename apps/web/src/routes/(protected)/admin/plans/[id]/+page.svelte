<script lang="ts">
  import { adminConsoleKeys, fetchAdminPlan } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { ErrorState, FormSkeleton, PageHeader } from '@ocopus/ui';
  import { page } from '$app/state';
  import PlanEditor from '$lib/admin/PlanEditor.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /** pa09 Plan editor for an existing plan (D22; UI-4g Settings form). */
  const env = publicEnv();
  const client = browserStaffClient();
  const id = $derived(page.params.id ?? '');
  const plan = createQuery(() => ({
    queryKey: adminConsoleKeys.plan(id),
    queryFn: () => fetchAdminPlan(client, id),
    staleTime: 0,
  }));
  const section = sectionState(
    () => plan,
    () => ({ isEmpty: () => false }),
  );
</script>

<svelte:head
  ><title>{plan.data?.displayName ?? 'Plan'} · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head
>

<div class="flex flex-col gap-8">
  {#if section.current.status === 'loading'}
    <PageHeader title="Plan" back={{ href: '/admin/plans', label: 'Plans' }} />
    <FormSkeleton rows={6} />
  {:else if section.current.status === 'error'}
    <PageHeader title="Plan" back={{ href: '/admin/plans', label: 'Plans' }} />
    <ErrorState
      level={2}
      title="Couldn’t load this plan"
      message="{section.current.error.message} Its subscribers are not affected."
      onRetry={() => plan.refetch()}
      retrying={plan.isFetching}
    />
  {:else if plan.data}
    {#key plan.data.id + plan.data.updatedAt}
      <PlanEditor {client} plan={plan.data} />
    {/key}
  {/if}
</div>
