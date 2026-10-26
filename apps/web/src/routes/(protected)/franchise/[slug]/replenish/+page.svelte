<script lang="ts">
  import {
    fetchHqReplenishment,
    isBrandOwner,
    replenishmentKeys,
    toSectionState,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Badge, EmptyState, Skeleton } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import NotCoveredList from '$lib/hq/NotCoveredList.svelte';
  import { problemLabel, qtyText } from '$lib/inventory/replenishment';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Replenish (RX-47 `hq/replenishment`): what each covered outlet
   * needs now and where it comes from (its warehouse or a supplier), from
   * the outlets' own reorder rules. Read-only and quantities only: each
   * outlet's manager confirms its drafts in Inventory › Reorder.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const client = browserStaffClient();
  const env = publicEnv();

  const query = createQuery(() => ({
    queryKey: replenishmentKeys.hq(brand?.id ?? '', null),
    queryFn: () => fetchHqReplenishment(client, brand!.id),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(query, {
      isEmpty: (d) => d.outlets.length === 0 && d.notCovered.length === 0,
    }),
  );
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_replenish(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_replenish()}</title
  ></svelte:head
>

{#if brand}
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_ro_title()} lead={m.hq_ro_lead()} />
  {#if coverage}<CoverageHeader {coverage} owner={isBrandOwner(brand.role)} />{/if}

  <SectionView
    state={section}
    noun={m.hq_ro_noun()}
    onRetry={() => query.refetch()}
    retrying={query.isFetching}
  >
    {#snippet loading()}
      <div class="flex flex-col gap-8">
        {#each [0, 1, 2] as i (i)}
          <div class="flex flex-col gap-3">
            <Skeleton class="h-5 w-40" />
            <div class="divide-y border-y">
              {#each [0, 1] as j (j)}
                <div class="flex items-center gap-4 py-3">
                  <Skeleton class="h-4 w-48" /><Skeleton class="ml-auto h-4 w-16" />
                </div>
              {/each}
            </div>
          </div>
        {/each}
      </div>
    {/snippet}
    {#snippet empty()}
      <EmptyState align="start" icon="inventory" title={m.hq_no_outlets_title()} />
    {/snippet}
    {#snippet data(d)}
      <div class="flex flex-col gap-10">
        {#each d.outlets as o (o.businessId)}
          <section
            aria-labelledby={`ro-${o.businessId}`}
            class="flex flex-col gap-3"
            data-outlet={o.businessId}
          >
            <div class="flex flex-wrap items-baseline justify-between gap-3">
              <h2 id={`ro-${o.businessId}`} class="text-[0.9375rem] font-semibold text-foreground">
                {o.name}
                {#if o.kind === 'warehouse'}<Badge tone="info" class="ml-2"
                    >{m.hq_ro_warehouse()}</Badge
                  >{/if}
              </h2>
              <span class="text-[0.8125rem] text-muted-foreground tabular-nums">
                {o.state === 'off'
                  ? m.hq_ro_off()
                  : o.needCount === 0
                    ? m.hq_ro_none()
                    : m.hq_ro_counts({
                        count: o.needCount,
                        warehouse: o.fromWarehouse,
                        supplier: o.fromSupplier,
                      })}
              </span>
            </div>
            {#if o.lines.length > 0}
              <ul class="divide-y border-y text-sm">
                {#each o.lines as l (l.inventoryItemId)}
                  {@const problem = problemLabel(l.problem)}
                  <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
                    <span class="flex min-w-0 flex-col">
                      <span class="truncate font-medium text-foreground">{l.name}</span>
                      <span class="truncate text-xs text-muted-foreground tabular-nums">
                        {m.inv_ro_on_hand({ qty: qtyText(l.onHand, l.displayUnit) })} · {l.source ===
                        'warehouse'
                          ? (l.warehouse?.name ?? m.inv_ro_source_warehouse())
                          : (l.supplier?.name ?? m.inv_ro_no_supplier())}
                      </span>
                      {#if problem}<span class="text-xs text-warning-soft-foreground"
                          >{problem}</span
                        >{/if}
                    </span>
                    <span class="font-medium text-foreground tabular-nums"
                      >{qtyText(l.suggestedQty, l.displayUnit)}</span
                    >
                  </li>
                {/each}
              </ul>
              {#if o.truncated}
                <p class="text-[0.8125rem] text-muted-foreground">{m.hq_ro_more()}</p>
              {/if}
            {/if}
          </section>
        {/each}
        <p class="text-[0.8125rem] text-muted-foreground">{m.hq_ro_note()}</p>
        <NotCoveredList outlets={d.notCovered} />
      </div>
    {/snippet}
  </SectionView>
{/if}
