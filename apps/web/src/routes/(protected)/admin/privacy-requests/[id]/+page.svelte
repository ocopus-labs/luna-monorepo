<script lang="ts">
  import {
    fetchPrivacyRequest,
    privacyRequestKeys,
    updatePrivacyRequest,
    type UpdatePrivacyRequestBody,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { DSR_KIND_LABELS, type DsrKind } from '@ocopus/domain/browser';
  import { Button, ErrorState, Icon, Skeleton } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import PrivacyRequestPanel from '$lib/privacy/PrivacyRequestPanel.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * One privacy request for Luna's admin (compliance PR-4): the facts, the
   * deadline, what the person wrote on the public form (reading it is
   * audited), and the actions. Every change is a platform audit row.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const id = $derived(page.params.id ?? '');

  const detail = createQuery(() => ({
    queryKey: privacyRequestKeys.adminDetail(id),
    queryFn: () => fetchPrivacyRequest(client, id),
    enabled: !!id,
    staleTime: 10_000,
  }));
  const section = sectionState(
    () => detail,
    () => ({ isEmpty: () => false }),
  );

  async function update(body: UpdatePrivacyRequestBody) {
    const next = await updatePrivacyRequest(client, id, body);
    queryClient.setQueryData(privacyRequestKeys.adminDetail(id), next);
    await queryClient.invalidateQueries({ queryKey: ['privacy-requests', 'admin', 'list'] });
    return next;
  }
</script>

<svelte:head><title>Privacy request · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-6">
  <div>
    <Button variant="ghost" size="sm" href="/admin/privacy-requests" class="-ml-2">
      <Icon name="arrow-left" size={16} /> Privacy requests
    </Button>
  </div>

  {#if section.current.status === 'loading'}
    <div class="flex max-w-2xl flex-col gap-4" aria-busy="true" aria-label="Loading the request">
      <Skeleton class="h-8 w-64" />
      <div
        class="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-3 sm:grid-cols-[9rem_minmax(0,1fr)]"
      >
        {#each Array.from({ length: 8 }, (_, i) => i) as i (i)}
          <Skeleton class="h-4 w-20" /><Skeleton class="h-4 {i % 3 === 0 ? 'w-40' : 'w-28'}" />
        {/each}
      </div>
    </div>
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load this request"
      message={section.current.error.message}
      onRetry={() => detail.refetch()}
      retrying={detail.isFetching}
    />
  {:else if detail.data}
    {@const r = detail.data}
    <PageHeader
      title={DSR_KIND_LABELS[r.kind as DsrKind] ?? r.kind}
      lead={(r.businessId ?? r.restaurantId)
        ? 'A guest’s request: the restaurant decides and replies; we help it answer on time.'
        : 'Luna answers this one as the data fiduciary.'}
    />
    <div class="max-w-2xl">
      <PrivacyRequestPanel request={r} admin canEdit onUpdate={update} />
    </div>
  {/if}
</div>
