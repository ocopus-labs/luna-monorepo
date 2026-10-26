<script lang="ts">
  import {
    countKeys,
    fetchCounts,
    fetchInventorySettings,
    formatDate,
    inventoryKeys,
    signedMoneyLabel,
    toSectionState,
    type StockCountSummary,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Badge, Button, EmptyState, Icon, Skeleton, cn, type BadgeTone } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import { categoryLabel } from '$lib/inventory/format';
  import { countStatusLabel, countTypeLabel } from '$lib/inventory/labels';
  import InventoryHeader from '$lib/inventory/InventoryHeader.svelte';
  import StartCountDialog from '$lib/inventory/StartCountDialog.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Counts (inventory-brief §5.4): every count with its type, scope, who
   * started it, status, the lines outside tolerance and (cost roles) the
   * posted variance. Managers start one here; a row opens it.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const PAGE_SIZE = 25;
  const pageNo = $derived(Math.max(1, Number(page.url.searchParams.get('page')) || 1));
  const filters = $derived({ limit: PAGE_SIZE, offset: (pageNo - 1) * PAGE_SIZE });

  const counts = createQuery(() => ({
    queryKey: countKeys.list(p?.businessId ?? '', filters),
    queryFn: () => fetchCounts(client, p!.businessId, filters),
    enabled: !!p && !!access?.counts,
    refetchOnWindowFocus: true,
  }));
  const settings = createQuery(() => ({
    queryKey: inventoryKeys.settings(p?.businessId ?? ''),
    queryFn: () => fetchInventorySettings(client, p!.businessId),
    enabled: !!p && !!access?.startCount,
  }));
  const section = $derived(toSectionState(counts, { isEmpty: (d) => d.counts.length === 0 }));
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );
  let starting = $state(false);

  const STATUS_TONE: Record<string, BadgeTone> = {
    counting: 'info',
    submitted: 'warning',
    posted: 'success',
    cancelled: 'neutral',
  };
  function scopeOf(c: StockCountSummary): string {
    if (c.type === 'full') return m.inv_counts_every_item();
    const parts: string[] = [];
    if (c.scope.categories?.length) parts.push(c.scope.categories.map(categoryLabel).join(', '));
    if (c.scope.notCountedDays)
      parts.push(m.inv_counts_not_counted_in({ days: c.scope.notCountedDays }));
    if (c.scope.itemIds?.length) parts.push(m.inv_items_plural({ count: c.scope.itemIds.length }));
    if (c.scope.styleIds?.length)
      parts.push(m.inv_counts_styles({ count: c.scope.styleIds.length }));
    return parts.join(' · ') || m.inv_items_count({ count: c.lineCount });
  }
  const day = (iso: string) => formatDate(iso, { timeZone: p?.timezone });
  const open = (c: StockCountSummary) => goto(`${p!.tenant}/inventory/counts/${c.id}`);
  const total = $derived(counts.data?.total ?? 0);
</script>

<svelte:head
  ><title>{m.inv_tab_counts()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.counts}
  <InventoryHeader
    page={p}
    {access}
    current="counts"
    title={m.inv_tab_counts()}
    lead={m.inv_counts_lead_short()}
  />
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="inventory" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled'
        ? m.inv_off_title()
        : m.inv_counts_forbidden_title()}
      body={access.reason === 'feature_disabled'
        ? m.inv_counts_off_body()
        : m.inv_counts_forbidden_body({ business: p.businessName })}
      href={featureHref}
      action={m.inv_open_features()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <InventoryHeader page={p} {access} current="counts" lead={m.inv_counts_lead()}>
      {#snippet actions()}
        {#if access.startCount}
          <Button onclick={() => (starting = true)} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.inv_start_count()}</Button
          >
        {/if}
      {/snippet}
    </InventoryHeader>

    <SectionView
      state={section}
      noun={m.inv_noun_counts()}
      featureLabel={m.inv_title()}
      {featureHref}
      onRetry={() => counts.refetch()}
      retrying={counts.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-40 max-md:hidden" /><Skeleton
                class="ml-auto h-5 w-20 rounded-full"
              /><Skeleton class="h-4 w-20 max-md:hidden" />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          icon="inventory"
          align="start"
          title={m.inv_counts_empty_title()}
          description={m.inv_counts_empty_desc()}
        >
          {#snippet actions()}
            {#if access.startCount}
              <Button onclick={() => (starting = true)}
                ><Icon name="plus" size={16} />{m.inv_start_count()}</Button
              >
            {/if}
          {/snippet}
        </EmptyState>
      {/snippet}
      {#snippet data(d)}
        <div class="overflow-x-auto max-md:hidden">
          <table
            class={cn('w-full border-collapse text-[0.875rem]', counts.isFetching && 'opacity-70')}
          >
            <caption class="sr-only">{m.inv_stock_counts()}</caption>
            <thead>
              <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                <th scope="col" class="py-2 pr-3 font-medium">{m.inv_move_count_variance()}</th>
                <th scope="col" class="py-2 pr-3 font-medium">{m.inv_scope()}</th>
                <th scope="col" class="py-2 pr-3 font-medium max-lg:hidden">{m.inv_started()}</th>
                <th scope="col" class="py-2 pr-3 font-medium">{m.inv_status()}</th>
                <th scope="col" class="py-2 pr-3 text-right font-medium">{m.inv_outside()}</th>
                {#if access.seeCost}
                  <th scope="col" class="py-2 pr-3 text-right font-medium"
                    >{m.inv_tab_variance()}</th
                  >
                {/if}
                <th scope="col" class="py-2 text-right font-medium max-lg:hidden"
                  >{m.inv_count_status_posted()}</th
                >
              </tr>
            </thead>
            <tbody class="divide-y">
              {#each d.counts as c (c.id)}
                <tr class="transition-colors hover:bg-muted/50">
                  <td class="py-1.5 pr-3">
                    <Button
                      variant="ghost"
                      href={`${p.tenant}/inventory/counts/${c.id}`}
                      class="h-auto min-h-11 flex-col items-start justify-center gap-0 px-2 py-1.5 text-left font-medium text-foreground"
                    >
                      <span>{m.inv_count_number({ number: c.number })}</span>
                      <span class="text-xs font-normal text-muted-foreground"
                        >{c.blind
                          ? m.inv_count_type_blind({ type: countTypeLabel(c.type) })
                          : countTypeLabel(c.type)}</span
                      >
                    </Button>
                  </td>
                  <td class="max-w-64 py-3 pr-3 text-muted-foreground">
                    <span class="line-clamp-2">{scopeOf(c)}</span>
                  </td>
                  <td class="py-3 pr-3 text-muted-foreground max-lg:hidden">
                    {day(c.startedAt)} · {c.startedBy}
                  </td>
                  <td class="py-3 pr-3">
                    <Badge tone={STATUS_TONE[c.status]}>{countStatusLabel(c.status)}</Badge>
                    {#if c.status === 'counting'}
                      <span class="ml-1 text-xs text-muted-foreground tabular-nums"
                        >{m.inv_count_of({ counted: c.countedCount, total: c.lineCount })}</span
                      >
                    {/if}
                  </td>
                  <td class="py-3 pr-3 text-right tabular-nums">
                    {#if c.outsideCount === null}
                      <span class="text-muted-foreground">—</span>
                    {:else}
                      <span
                        class={c.outsideCount > 0
                          ? 'font-medium text-foreground'
                          : 'text-muted-foreground'}>{c.outsideCount}</span
                      >
                    {/if}
                  </td>
                  {#if access.seeCost}
                    <td class="py-3 pr-3 text-right font-medium text-foreground tabular-nums">
                      {#if c.varianceValue}{signedMoneyLabel(
                          c.varianceValue,
                          p.currency,
                        )}{:else}<span class="font-normal text-muted-foreground">—</span>{/if}
                    </td>
                  {/if}
                  <td class="py-3 text-right text-muted-foreground tabular-nums max-lg:hidden">
                    {c.postedAt ? day(c.postedAt) : '—'}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <ul class="divide-y border-y md:hidden" aria-label={m.inv_stock_counts()}>
          {#each d.counts as c (c.id)}
            <li>
              <Button
                variant="ghost"
                class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                onclick={() => open(c)}
              >
                <span class="flex min-w-0 flex-col gap-1">
                  <span class="text-[0.9375rem] font-medium text-foreground">
                    {m.inv_count_number({ number: c.number })} · {countTypeLabel(c.type)}
                  </span>
                  <span class="truncate text-xs text-muted-foreground">
                    {scopeOf(c)} · {day(c.startedAt)}
                  </span>
                </span>
                <span class="flex shrink-0 flex-col items-end gap-1">
                  <Badge tone={STATUS_TONE[c.status]}>{countStatusLabel(c.status)}</Badge>
                  {#if access.seeCost && c.varianceValue}
                    <span class="text-sm text-foreground tabular-nums"
                      >{signedMoneyLabel(c.varianceValue, p.currency)}</span
                    >
                  {/if}
                </span>
              </Button>
            </li>
          {/each}
        </ul>
        {#if total > PAGE_SIZE}
          <nav
            class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
            aria-label={m.inv_pages()}
          >
            <span class="tabular-nums" role="status">{m.inv_page_n({ page: pageNo })}</span>
            <span class="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={pageNo <= 1}
                href={`?page=${pageNo - 1}`}
                ><Icon name="chevron-left" size={16} />{m.inv_previous()}</Button
              >
              <Button
                variant="outline"
                size="sm"
                disabled={pageNo * PAGE_SIZE >= total}
                href={`?page=${pageNo + 1}`}
                >{m.inv_next()}<Icon name="chevron-right" size={16} /></Button
              >
            </span>
          </nav>
        {/if}
      {/snippet}
    </SectionView>
  </div>

  {#if access.startCount}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="touch" onclick={() => (starting = true)}
        ><Icon name="plus" size={16} />{m.inv_start_count()}</Button
      >
    </div>
    <StartCountDialog
      bind:open={starting}
      businessId={p.businessId}
      tenant={p.tenant}
      {client}
      blindDefault={settings.data?.blindCountsForStaff ?? true}
    />
  {/if}
{/if}
