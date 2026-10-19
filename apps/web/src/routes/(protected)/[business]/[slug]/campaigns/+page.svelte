<script lang="ts">
  import {
    campaignKeys,
    fetchCampaigns,
    formatCount,
    formatDate,
    toSectionState,
    type CampaignView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Badge, Button, EmptyState, Icon, Skeleton, cn } from '@ocopus/ui';
  import { campaignsPage } from '$lib/campaigns/access';
  import CampaignsHeader from '$lib/campaigns/CampaignsHeader.svelte';
  import CampaignsNotice from '$lib/campaigns/CampaignsNotice.svelte';
  import { campaignStatus, statusDetail } from '$lib/campaigns/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Campaigns (customers-brief §5.7): one hairline table, newest first. The
   * status is a word with its colour ("Scheduled · 12 Nov, 18:00", "Sending
   * · 140 / 412"); Sent and Failed are counts from recipient rows. Opens are
   * not tracked at launch, so there is no Opened column.
   */
  let { data }: PageProps = $props();
  const p = $derived(campaignsPage(data));
  const access = $derived(data.campaigns);
  const client = browserStaffClient();

  const list = createQuery(() => ({
    queryKey: campaignKeys.list(p?.businessId ?? ''),
    queryFn: () => fetchCampaigns(client, p!.businessId),
    enabled: !!p && !!access?.read,
    refetchOnWindowFocus: true,
    // Keep a sending campaign's progress moving on the list too.
    refetchInterval: (q: { state: { data?: { campaigns: CampaignView[] } } }) =>
      q.state.data?.campaigns.some((c) => c.status === 'sending') ? 10_000 : false,
  }));
  const section = $derived(toSectionState(list, { isEmpty: (d) => d.campaigns.length === 0 }));
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );

  const href = (c: CampaignView) => `${p!.tenant}/campaigns/${c.id}`;
  const audience = (c: CampaignView) =>
    c.segmentDeleted
      ? m.campaigns_seg_deleted()
      : c.segment
        ? c.segment.name
        : m.campaigns_all_customers();
  const when = (c: CampaignView) => {
    const at = c.sentAt ?? c.sendStartedAt ?? c.scheduledAt ?? c.createdAt;
    return formatDate(at, { timeZone: p!.timezone });
  };
  const sent = (c: CampaignView) => (c.sendStartedAt ? formatCount(c.figures.sent) : '—');
  const failed = (c: CampaignView) => (c.sendStartedAt ? formatCount(c.figures.failed) : '—');
</script>

<svelte:head
  ><title
    >{p
      ? m.campaigns_head({ page: m.campaigns_title(), business: p.businessName })
      : m.campaigns_title()}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-6 pb-40 sm:pb-8">
    <CampaignsHeader page={p} {access} current="campaigns" lead={m.campaigns_list_lead()}>
      {#snippet actions()}
        {#if access.read && access.create}
          <Button href={`${p.tenant}/campaigns/new`} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.campaigns_new()}</Button
          >
        {/if}
      {/snippet}
    </CampaignsHeader>

    {#if !access.read}
      <CampaignsNotice page={p} {access} />
    {:else}
      {#if access.graceReadOnly}
        <Alert tone="warning" title={m.campaigns_read_only_title()}>
          {m.campaigns_read_only_body()}
        </Alert>
      {/if}
      <SectionView
        state={section}
        noun={m.campaigns_noun_campaigns()}
        featureLabel={m.campaigns_title()}
        {featureHref}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3] as i (i)}
              <div class="flex items-center gap-6 py-4">
                <Skeleton class="h-4 w-48" /><Skeleton class="h-4 w-28 max-md:hidden" /><Skeleton
                  class="h-6 w-24 rounded-full"
                /><Skeleton class="ml-auto h-4 w-12 max-md:hidden" />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <EmptyState
            icon="campaigns"
            align="start"
            title={m.campaigns_empty_title()}
            description={m.campaigns_empty_body()}
          >
            {#snippet actions()}
              {#if access.create}
                <Button href={`${p.tenant}/campaigns/new`}
                  ><Icon name="plus" size={16} />{m.campaigns_new()}</Button
                >
              {/if}
            {/snippet}
          </EmptyState>
        {/snippet}
        {#snippet data(d)}
          <div class="overflow-x-auto max-md:hidden">
            <table
              class={cn('w-full border-collapse text-[0.875rem]', list.isFetching && 'opacity-90')}
            >
              <caption class="sr-only">{m.campaigns_list_caption()}</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">{m.common_name()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium">{m.campaigns_audience()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium">{m.campaigns_seg_rule_status()}</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium"
                    >{m.campaigns_status_sent()}</th
                  >
                  <th scope="col" class="py-2 pr-3 text-right font-medium"
                    >{m.campaigns_status_failed()}</th
                  >
                  <th scope="col" class="py-2 text-right font-medium">{m.campaigns_date()}</th>
                </tr>
              </thead>
              <tbody class="divide-y">
                {#each d.campaigns as c (c.id)}
                  {@const s = campaignStatus(c.status)}
                  {@const detail = statusDetail(c, p.timezone)}
                  <tr class="transition-colors hover:bg-muted/50">
                    <td class="py-1.5 pr-3">
                      <Button
                        variant="ghost"
                        href={href(c)}
                        class="-ml-2 h-auto min-h-11 flex-col items-start justify-center gap-0 px-2 py-1.5 text-left font-medium text-foreground"
                      >
                        <span class="max-w-72 truncate">{c.name}</span>
                        {#if c.subject}
                          <span class="max-w-72 truncate text-xs font-normal text-muted-foreground"
                            >{c.subject}</span
                          >
                        {/if}
                      </Button>
                    </td>
                    <td class="py-3 pr-3 text-muted-foreground">{audience(c)}</td>
                    <td class="py-3 pr-3">
                      <span class="flex flex-wrap items-center gap-2">
                        <Badge tone={s.tone}>{s.label}</Badge>
                        {#if detail}<span class="text-xs text-muted-foreground tabular-nums"
                            >{detail}</span
                          >{/if}
                      </span>
                    </td>
                    <td class="py-3 pr-3 text-right text-foreground tabular-nums">{sent(c)}</td>
                    <td
                      class={cn(
                        'py-3 pr-3 text-right tabular-nums',
                        c.figures.failed > 0 ? 'text-foreground' : 'text-muted-foreground',
                      )}>{failed(c)}</td
                    >
                    <td class="py-3 text-right whitespace-nowrap text-muted-foreground tabular-nums"
                      >{when(c)}</td
                    >
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <ul class="divide-y border-y md:hidden" aria-label={m.campaigns_title()}>
            {#each d.campaigns as c (c.id)}
              {@const s = campaignStatus(c.status)}
              <li>
                <Button
                  variant="ghost"
                  href={href(c)}
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{c.name}</span
                    >
                    <span class="truncate text-xs text-muted-foreground"
                      >{audience(c)} · {when(c)}</span
                    >
                  </span>
                  <span class="flex shrink-0 flex-col items-end gap-1">
                    <Badge tone={s.tone}>{s.label}</Badge>
                    {#if c.sendStartedAt}
                      <span class="text-xs text-muted-foreground tabular-nums"
                        >{m.campaigns_count_sent({ count: formatCount(c.figures.sent) })}</span
                      >
                    {/if}
                  </span>
                </Button>
              </li>
            {/each}
          </ul>
        {/snippet}
      </SectionView>
    {/if}
  </div>

  {#if access.read && access.create}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="lg" href={`${p.tenant}/campaigns/new`}
        ><Icon name="plus" size={16} />{m.campaigns_new()}</Button
      >
    </div>
  {/if}
{/if}
