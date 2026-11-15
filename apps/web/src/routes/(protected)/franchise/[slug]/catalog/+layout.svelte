<script lang="ts">
  import type { Snippet } from 'svelte';
  import {
    brandCatalogKeys,
    createBrandCatalog,
    isBrandOwner,
    toSectionState,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    Field,
    Icon,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    PageTabs,
    Select,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { hqLocked, hqWriteFailure, type HqWriteFailure } from '$lib/hq/admin';
  import { CATALOG_CURRENCIES } from '$lib/hq/catalog';
  import { brandCatalogQuery } from '$lib/hq/catalog-query.svelte';
  import { hqMeta } from '$lib/hq/page';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { LayoutProps } from './$types';

  /**
   * HQ › Catalog (franchise-plan F8, RX-40; List archetype, UI-4a): the brand
   * catalog every outlet reads. List pages share the header with its tabs
   * (Items · Categories · Price policy · Publish); the item editor has its
   * own header. A brand without a catalog gets the first-run state, where an
   * owner starts one in a currency (only outlets in that currency read the
   * brand items, LOC-1).
   */
  let { data, children }: LayoutProps & { children: Snippet } = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const catalog = brandCatalogQuery(() => brand?.id ?? null);
  const section = $derived(toSectionState(catalog, { isEmpty: (d) => d === null }));
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const base = $derived(brand ? `/franchise/${encodeURIComponent(brand.slug)}/catalog` : '');
  const editor = $derived(page.url.pathname.startsWith(`${base}/items/`));
  const current = $derived(page.url.pathname.replace(/\/+$/, ''));
  const tabs = $derived(
    [
      { href: base, label: m.hq_cat_tab_items() },
      { href: `${base}/categories`, label: m.hq_cat_tab_categories() },
      // ML-5: bring in what the locations already sell (owners only).
      ...(owner
        ? [
            { href: `${base}/outlets`, label: m.hq_cat_tab_outlets() },
            { href: `${base}/import`, label: m.hq_cat_tab_import() },
          ]
        : []),
      { href: `${base}/policy`, label: m.hq_cat_tab_policy() },
      { href: `${base}/publish`, label: m.hq_cat_tab_publish() },
    ].map((t) => ({ ...t, current: current === t.href })),
  );
  const writable = $derived(owner && (coverage?.writable ?? false));

  let currency = $state<string>('INR');
  let starting = $state(false);
  let failure = $state<HqWriteFailure | null>(null);

  async function start() {
    if (!brand) return;
    starting = true;
    failure = null;
    try {
      await createBrandCatalog(client, brand.id, currency);
      toast.success(m.hq_cat_started());
      await queryClient.invalidateQueries({ queryKey: brandCatalogKeys.all(brand.id) });
    } catch (e) {
      failure = hqWriteFailure(e);
    } finally {
      starting = false;
    }
  }
</script>

{#if brand}
  {#if editor}
    {@render children()}
  {:else}
    <div class="flex flex-col gap-6">
      <PageHeader title={m.hq_cat_title()} description={m.hq_cat_lead()}>
        {#snippet meta()}
          {#each hqMeta(coverage) as part, i (i)}
            {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
          {/each}
        {/snippet}
        {#snippet actions()}
          {#if writable && catalog.data}
            <Button href="{base}/items/new" data-testid="hq-cat-new-item"
              ><Icon name="plus" /> {m.hq_cat_new_item()}</Button
            >
          {/if}
        {/snippet}
      </PageHeader>
      {#if owner && coverage && !coverage.writable}
        <PageEmpty kind="locked" {...hqLocked(owner, 'readonly')} />
      {/if}
      <SectionView
        state={section}
        noun={m.hq_noun_catalog()}
        onRetry={() => catalog.refetch()}
        retrying={catalog.isFetching}
      >
        {#snippet loading()}<ListSkeleton rows={6} plain />{/snippet}
        {#snippet empty()}
          {#if failure?.plan}
            <PageEmpty kind="locked" {...hqLocked(owner, 'write')} />
          {:else}
            <PageEmpty
              kind="first-run"
              icon="menu"
              title={m.hq_cat_none_title()}
              description={owner ? m.hq_cat_none_owner() : m.hq_cat_none_member()}
            >
              {#snippet actions()}
                {#if owner}
                  <div class="flex flex-wrap items-end gap-3">
                    <Field.Root class="w-40">
                      <Field.Label>{m.hq_cat_currency()}</Field.Label>
                      <Select
                        bind:value={currency}
                        options={CATALOG_CURRENCIES.map((c) => ({ value: c, label: c }))}
                      />
                    </Field.Root>
                    <Button onclick={start} loading={starting} data-testid="hq-cat-start"
                      >{m.hq_cat_start()}</Button
                    >
                  </div>
                {/if}
              {/snippet}
            </PageEmpty>
            {#if owner}
              <p class="-mt-4 max-w-[52ch] text-xs text-muted-foreground">
                {m.hq_cat_currency_hint()}
              </p>
            {/if}
            {#if failure && !failure.plan}<Alert tone="destructive">{failure.message}</Alert>{/if}
          {/if}
        {/snippet}
        {#snippet data()}
          <PageTabs {tabs} label={m.hq_cat_sections()} class="border-b" />
          <div class="flex flex-col gap-6">{@render children()}</div>
        {/snippet}
      </SectionView>
    </div>
  {/if}
{/if}
