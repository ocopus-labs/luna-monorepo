<script lang="ts">
  import {
    campaignKeys,
    deleteSegment,
    fetchSegments,
    formatCount,
    formatDateTime,
    formatMoney,
    invalidateCampaigns,
    refreshSegment,
    toPresentedError,
    toSectionState,
    type SegmentView,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    ConfirmDialog,
    DropdownMenu,
    EmptyState,
    Icon,
    IconButton,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { campaignsPage } from '$lib/campaigns/access';
  import CampaignsHeader from '$lib/campaigns/CampaignsHeader.svelte';
  import CampaignsNotice from '$lib/campaigns/CampaignsNotice.svelte';
  import SegmentSheet from '$lib/campaigns/SegmentSheet.svelte';
  import { rulesInWords } from '$lib/campaigns/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Segments (customers-brief §5.6): one hairline table with the rules in
   * words, the member count and how many can be emailed (consent + an email),
   * both counted on the server at the last refresh. The builder is a sheet.
   */
  let { data }: PageProps = $props();
  const p = $derived(campaignsPage(data));
  const access = $derived(data.campaigns);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const list = createQuery(() => ({
    queryKey: campaignKeys.segments(p?.businessId ?? ''),
    queryFn: () => fetchSegments(client, p!.businessId),
    enabled: !!p && !!access?.segments,
  }));
  const section = $derived(toSectionState(list, { isEmpty: (d) => d.length === 0 }));
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );

  let sheetOpen = $state(false);
  let refreshing = $state<string | null>(null);
  let toDelete = $state<SegmentView | null>(null);
  let deleting = $state(false);
  let error = $state<string | null>(null);

  async function refresh(s: SegmentView) {
    if (!p || refreshing) return;
    refreshing = s.id;
    try {
      await refreshSegment(client, p.businessId, s.id);
      await invalidateCampaigns(queryClient, p.businessId);
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      refreshing = null;
    }
  }
  async function remove() {
    if (!p || !toDelete) return;
    deleting = true;
    error = null;
    try {
      await deleteSegment(client, p.businessId, toDelete.id);
      await invalidateCampaigns(queryClient, p.businessId);
      toast.success(m.campaigns_name_deleted({ name: toDelete.name }));
      toDelete = null;
    } catch (e) {
      error = toPresentedError(e).message;
      toDelete = null;
    } finally {
      deleting = false;
    }
  }
  const refreshed = (s: SegmentView) => formatDateTime(s.refreshedAt, { timeZone: p!.timezone });
  const deleteBody = $derived(
    toDelete
      ? toDelete.draftCampaigns > 0
        ? m.campaigns_seg_delete_drafts({ count: toDelete.draftCampaigns })
        : m.campaigns_seg_delete_plain()
      : '',
  );
</script>

<svelte:head
  ><title
    >{p
      ? m.campaigns_head_sub_business({
          page: m.campaigns_tab_segments(),
          business: p.businessName,
        })
      : m.campaigns_head_sub({ page: m.campaigns_tab_segments() })}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-6 pb-40 sm:pb-8">
    <CampaignsHeader page={p} {access} current="segments" lead={m.campaigns_seg_lead()}>
      {#snippet actions()}
        {#if access.segments && access.createSegment}
          <Button onclick={() => (sheetOpen = true)} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.campaigns_seg_new()}</Button
          >
        {/if}
      {/snippet}
    </CampaignsHeader>

    {#if !access.segments}
      <CampaignsNotice page={p} {access} />
    {:else}
      {#if error}<Alert tone="destructive" title={m.campaigns_seg_delete_error()}>{error}</Alert
        >{/if}
      <SectionView
        state={section}
        noun={m.campaigns_noun_segments()}
        featureLabel={m.campaigns_title()}
        {featureHref}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2] as i (i)}
              <div class="flex items-center gap-6 py-4">
                <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-64 max-md:hidden" /><Skeleton
                  class="ml-auto h-4 w-16"
                />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <EmptyState
            icon="audience"
            align="start"
            title={m.campaigns_seg_empty_title()}
            description={m.campaigns_seg_empty_body({ amount: formatMoney(2000, p.currency) })}
          >
            {#snippet actions()}
              {#if access.createSegment}
                <Button onclick={() => (sheetOpen = true)}
                  ><Icon name="plus" size={16} />{m.campaigns_seg_new()}</Button
                >
              {/if}
            {/snippet}
          </EmptyState>
        {/snippet}
        {#snippet data(d)}
          <div class="overflow-x-auto max-lg:hidden">
            <table class="w-full border-collapse text-[0.875rem]">
              <caption class="sr-only">{m.campaigns_tab_segments()}</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">{m.common_name()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium">{m.campaigns_seg_rules()}</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium"
                    >{m.campaigns_customers()}</th
                  >
                  <th scope="col" class="py-2 pr-3 text-right font-medium"
                    >{m.campaigns_seg_reachable()}</th
                  >
                  <th scope="col" class="py-2 pr-3 font-medium max-xl:hidden"
                    >{m.campaigns_seg_last_refreshed()}</th
                  >
                  <th scope="col" class="py-2"
                    ><span class="sr-only">{m.campaigns_actions()}</span></th
                  >
                </tr>
              </thead>
              <tbody class="divide-y">
                {#each d as s (s.id)}
                  <tr>
                    <td class="py-3 pr-3 font-medium text-foreground">{s.name}</td>
                    <td class="py-3 pr-3 text-muted-foreground tabular-nums"
                      >{rulesInWords(s.rules, p.currency)}</td
                    >
                    <td class="py-3 pr-3 text-right text-foreground tabular-nums"
                      >{formatCount(s.customerCount)}</td
                    >
                    <td class="py-3 pr-3 text-right text-foreground tabular-nums"
                      >{formatCount(s.emailReachableCount)}</td
                    >
                    <td
                      class="py-3 pr-3 whitespace-nowrap text-muted-foreground tabular-nums max-xl:hidden"
                      >{refreshed(s)}</td
                    >
                    <td class="py-1.5 text-right whitespace-nowrap">
                      <Button
                        variant="ghost"
                        size="sm"
                        onclick={() => refresh(s)}
                        disabled={refreshing === s.id}
                        ><Icon name="refresh" size={16} />{refreshing === s.id
                          ? m.campaigns_refreshing()
                          : m.campaigns_refresh()}</Button
                      >
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          {#snippet child({ props })}
                            <IconButton
                              {...props}
                              icon="more"
                              label={m.campaigns_more_for({ name: s.name })}
                              variant="ghost"
                            />
                          {/snippet}
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          {#if access.create}
                            <DropdownMenu.Item
                              onSelect={() => goto(`${p.tenant}/campaigns/new?segment=${s.id}`)}
                              >{m.campaigns_seg_new_campaign()}</DropdownMenu.Item
                            >
                          {/if}
                          <DropdownMenu.Item onSelect={() => (toDelete = s)}
                            >{m.common_delete()}</DropdownMenu.Item
                          >
                        </DropdownMenu.Content>
                      </DropdownMenu.Root>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <ul class="divide-y border-y lg:hidden" aria-label={m.campaigns_tab_segments()}>
            {#each d as s (s.id)}
              <li class="flex items-start justify-between gap-3 py-3">
                <span class="flex min-w-0 flex-col gap-1">
                  <span class="truncate text-[0.9375rem] font-medium text-foreground">{s.name}</span
                  >
                  <span class="text-xs text-muted-foreground"
                    >{rulesInWords(s.rules, p.currency)}</span
                  >
                  <span class="text-xs text-muted-foreground tabular-nums"
                    >{m.campaigns_seg_counts_line({
                      customers: formatCount(s.customerCount),
                      reachable: formatCount(s.emailReachableCount),
                    })}</span
                  >
                </span>
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    {#snippet child({ props })}
                      <IconButton
                        {...props}
                        icon="more"
                        label={m.campaigns_more_for({ name: s.name })}
                        variant="ghost"
                      />
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    <DropdownMenu.Item onSelect={() => refresh(s)}
                      >{m.campaigns_seg_refresh_counts()}</DropdownMenu.Item
                    >
                    {#if access.create}
                      <DropdownMenu.Item
                        onSelect={() => goto(`${p.tenant}/campaigns/new?segment=${s.id}`)}
                        >{m.campaigns_seg_new_campaign()}</DropdownMenu.Item
                      >
                    {/if}
                    {#if access.createSegment}<DropdownMenu.Item onSelect={() => (toDelete = s)}
                        >{m.common_delete()}</DropdownMenu.Item
                      >{/if}
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              </li>
            {/each}
          </ul>
        {/snippet}
      </SectionView>
    {/if}
  </div>

  {#if access.segments && access.createSegment}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="lg" onclick={() => (sheetOpen = true)}
        ><Icon name="plus" size={16} />{m.campaigns_seg_new()}</Button
      >
    </div>
    <SegmentSheet open={sheetOpen} page={p} {access} {client} onClose={() => (sheetOpen = false)} />
  {/if}
  {#if toDelete}
    <ConfirmDialog
      open={true}
      title={m.campaigns_delete_name({ name: toDelete.name })}
      description={deleteBody}
      confirmLabel={m.campaigns_seg_delete()}
      tone="destructive"
      busy={deleting}
      onConfirm={remove}
      onCancel={() => (toDelete = null)}
    />
  {/if}
{/if}
