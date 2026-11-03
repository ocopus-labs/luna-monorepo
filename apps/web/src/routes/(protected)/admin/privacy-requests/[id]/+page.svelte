<script lang="ts">
  import {
    fetchPrivacyRequest,
    privacyRequestKeys,
    updatePrivacyRequest,
    type UpdatePrivacyRequestBody,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { DSR_KIND_LABELS, type DsrKind } from '@ocopus/domain/browser';
  import { Button, ErrorState, FactList, Icon, PageHeader, Section } from '@ocopus/ui';
  import { page } from '$app/state';
  import RequestActions from '$lib/privacy/RequestActions.svelte';
  import { contactFacts, contactNote, requestFacts } from '$lib/privacy/request-facts';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * One privacy request for Luna's admin (compliance PR-4; UI-4g Detail):
   * the facts and the deadline, what the person wrote on the public form
   * (reading it is audited), and the actions. Every change is a platform
   * audit row. The person shows as their kind, never as an id; a staff
   * member's account opens from the header.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const id = $derived(page.params.id ?? '');
  const back = { href: '/admin/privacy-requests', label: 'Privacy requests' };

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

<div class="flex flex-col gap-10">
  {#if section.current.status === 'loading'}
    <div class="flex flex-col gap-8">
      <PageHeader title="Privacy request" {back} />
      <FactList label="Request facts" facts={[]} loading skeleton={5} />
    </div>
  {:else if section.current.status === 'error'}
    <PageHeader title="Privacy request" {back} />
    <ErrorState
      level={2}
      title="Couldn’t load this request"
      message="{section.current.error.message} Its deadline keeps running."
      onRetry={() => detail.refetch()}
      retrying={detail.isFetching}
    />
  {:else if detail.data}
    {@const r = detail.data}
    {@const guest = !!(r.businessId ?? r.restaurantId)}
    <div class="flex flex-col gap-8">
      <PageHeader
        title={DSR_KIND_LABELS[r.kind as DsrKind] ?? r.kind}
        {back}
        description={guest
          ? 'A guest’s request: the business decides and replies; we help it answer on time.'
          : 'Luna answers this one as the data fiduciary.'}
      >
        {#snippet meta()}{r.reference}{#if r.businessName}
            · {r.businessName}{/if}{/snippet}
        {#snippet actions()}
          {#if r.subjectKind === 'staff' && r.subjectId}
            <Button variant="outline" href="/admin/users/{r.subjectId}"
              ><Icon name="profile" size={16} /> Open their account</Button
            >
          {/if}
          {#if r.businessId ?? r.restaurantId}
            <Button variant="outline" href="/admin/businesses/{r.businessId ?? r.restaurantId}"
              ><Icon name="businesses" size={16} /> Open the business</Button
            >
          {/if}
        {/snippet}
      </PageHeader>
      <FactList label="Request facts" facts={requestFacts(r, { admin: true })} />
    </div>

    {#if r.contact}
      <Section title="What they wrote" description={contactNote(r)}>
        <div class="flex flex-col gap-4">
          <FactList label="Contact details from the form" facts={contactFacts(r)} />
          {#if r.contact.message}
            <p class="max-w-prose text-sm leading-6 whitespace-pre-line">{r.contact.message}</p>
          {/if}
        </div>
      </Section>
    {/if}

    {#if r.status === 'open' || r.status === 'in_progress'}
      <Section
        title="Answer it"
        description="Close it with the outcome once the person has their answer. Closing can’t be undone here."
      >
        <RequestActions request={r} admin canEdit onUpdate={update} />
      </Section>
    {/if}
  {/if}
</div>
