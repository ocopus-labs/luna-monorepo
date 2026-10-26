<script lang="ts">
  import {
    fetchHqStock,
    hqKeys,
    hqStockByFrom,
    toPresentedError,
    isBrandOwner,
    toSectionState,
    type HqStockRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Button, EmptyState, Field, Input, SegmentedControl, Switch, toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqStockSkeleton from '$lib/hq/HqStockSkeleton.svelte';
  import HqStockHealth from '$lib/hq/HqStockHealth.svelte';
  import HqStockView from '$lib/hq/HqStockView.svelte';
  import NotCoveredList from '$lib/hq/NotCoveredList.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ stock (RX-37 `hq/stock`, retail-erp-plan RX-38): the brand's styles
   * (or every SKU) × outlet, on hand and in transit, warehouses marked, with
   * each outlet's stock value at cost per currency. Keyset pages of 50; the
   * view, the variant split and the search are in the URL.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const client = browserStaffClient();
  const env = publicEnv();
  const PAGE = 50;

  const by = $derived(hqStockByFrom(page.url.searchParams.get('by')));
  const variants = $derived(by === 'style' && page.url.searchParams.get('variants') === '1');
  const q = $derived((page.url.searchParams.get('q') ?? '').trim());
  let search = $state(page.url.searchParams.get('q') ?? '');

  const first = createQuery(() => ({
    queryKey: hqKeys.stock(brand?.id ?? '', by, variants, q),
    queryFn: () => fetchHqStock(client, brand!.id, { by, variants, q, limit: PAGE }),
    enabled: !!brand,
    gcTime: 60_000,
  }));

  // Later pages, appended; dropped when the first page changes.
  let more = $state<HqStockRow[]>([]);
  let cursor = $state<string | null>(null);
  let loadingMore = $state(false);
  // Bumped whenever the first page changes (brand, view, search), so a page
  // still in flight from the old query is dropped instead of appended.
  let generation = 0;
  $effect(() => {
    const d = first.data;
    generation += 1;
    more = [];
    cursor = d?.nextCursor ?? null;
    loadingMore = false;
  });
  const rows = $derived([...(first.data?.rows ?? []), ...more]);

  const section = $derived(
    toSectionState(first, {
      isEmpty: (d) => d.rows.length === 0 && d.outlets.length === 0 && d.notCovered.length === 0,
    }),
  );

  async function loadMore() {
    if (!brand || !cursor || loadingMore) return;
    const started = generation;
    loadingMore = true;
    try {
      const next = await fetchHqStock(client, brand.id, {
        by,
        variants,
        q,
        after: cursor,
        limit: PAGE,
      });
      if (started !== generation) return;
      more = [...more, ...next.rows];
      cursor = next.nextCursor;
    } catch (e) {
      if (started !== generation) return;
      toast.error(m.hq_stock_more_failed(), { description: toPresentedError(e).message });
    } finally {
      if (started === generation) loadingMore = false;
    }
  }

  function setParams(set: Record<string, string | null>) {
    const next = new URL(page.url);
    for (const [k, v] of Object.entries(set)) {
      if (v === null || v === '') next.searchParams.delete(k);
      else next.searchParams.set(k, v);
    }
    void goto(next, { replaceState: true, keepFocus: true, noScroll: true });
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(value: string) {
    search = value;
    clearTimeout(timer);
    timer = setTimeout(() => setParams({ q: value.trim() || null }), 300);
  }
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_stock(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_stock()}</title
  ></svelte:head
>

{#if brand}
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_stock_title()} lead={m.hq_stock_lead()} />
  {#if coverage}<CoverageHeader {coverage} owner={isBrandOwner(brand.role)} />{/if}

  <!-- RX-43: out of stock, low and over the outlets' own reorder levels. -->
  <HqStockHealth franchiseId={brand.id} />

  <!-- The grid's own heading, so its filters aren't read under Stock health. -->
  <h2 class="-mb-2 text-[0.9375rem] font-semibold text-foreground">
    {m.hq_stock_items_table()}
  </h2>

  <div class="flex flex-wrap items-end gap-x-6 gap-y-4">
    <SegmentedControl
      value={by}
      options={[
        { value: 'style', label: m.hq_stock_by_style() },
        { value: 'sku', label: m.hq_stock_by_sku() },
      ]}
      onValueChange={(v) => setParams({ by: v === 'sku' ? 'sku' : null, variants: null })}
      aria-label={m.hq_stock_view_label()}
    />
    <Field.Root class="w-full sm:w-72">
      <Field.Label>{m.hq_stock_search_label()}</Field.Label>
      <Input
        type="search"
        value={search}
        oninput={(e: Event) => onSearch((e.currentTarget as HTMLInputElement).value)}
        placeholder={m.hq_stock_search_placeholder()}
        maxlength={100}
      />
    </Field.Root>
    {#if by === 'style'}
      <Field.Root orientation="horizontal" class="min-h-11 items-center">
        <Switch
          checked={variants}
          onCheckedChange={(v: boolean) => setParams({ variants: v ? '1' : null })}
        />
        <Field.Label>{m.hq_stock_variants()}</Field.Label>
      </Field.Root>
    {/if}
  </div>

  <SectionView
    state={section}
    noun={m.hq_noun_stock()}
    onRetry={() => first.refetch()}
    retrying={first.isFetching}
  >
    {#snippet loading()}<HqStockSkeleton />{/snippet}
    {#snippet empty()}
      <EmptyState align="start" icon="inventory" title={m.hq_no_outlets_title()} />
    {/snippet}
    {#snippet data(d)}
      <div class="flex flex-col gap-8">
        {#if by === 'style' && !d.brandCatalog}
          <p class="text-sm text-muted-foreground">{m.hq_stock_no_brand_catalog()}</p>
        {/if}
        {#if rows.length === 0}
          <HqStockView data={d} rows={[]} showItems={false} />
          <EmptyState
            align="start"
            icon="inventory"
            title={q ? m.hq_stock_no_match({ q }) : m.hq_stock_empty()}
          />
        {:else}
          <HqStockView data={d} {rows} />
        {/if}
        <p class="sr-only" role="status">
          {rows.length > 0 ? m.hq_stock_rows_shown({ count: String(rows.length) }) : ''}
        </p>
        {#if cursor}
          <Button variant="outline" class="self-start" loading={loadingMore} onclick={loadMore}
            >{m.hq_stock_load_more()}</Button
          >
        {/if}
        <NotCoveredList outlets={d.notCovered} />
      </div>
    {/snippet}
  </SectionView>
{/if}
