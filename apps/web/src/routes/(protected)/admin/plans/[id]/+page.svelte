<script lang="ts">
  import { adminConsoleKeys, fetchAdminPlan } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { ErrorState, Icon, Skeleton } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import PlanEditor from '$lib/admin/PlanEditor.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /** pa09 Plan editor for an existing plan (D22). */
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

<div class="flex flex-col">
  <a
    href="/admin/plans"
    class="mb-4 inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    ><Icon name="arrow-left" size={16} /> Plans</a
  >
  {#if section.current.status === 'loading'}
    <div class="flex flex-col gap-4" aria-busy="true" aria-label="Loading the plan">
      <Skeleton class="h-9 w-56" /><Skeleton class="h-4 w-72" />
      {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-20 w-full" />{/each}
    </div>
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load this plan"
      message={section.current.error.message}
      onRetry={() => plan.refetch()}
      retrying={plan.isFetching}
    />
  {:else if plan.data}
    <PageHeader title={plan.data.displayName} class="pb-2 sm:pb-2" />
    {#key plan.data.id + plan.data.updatedAt}
      <PlanEditor {client} plan={plan.data} />
    {/key}
  {/if}
</div>
