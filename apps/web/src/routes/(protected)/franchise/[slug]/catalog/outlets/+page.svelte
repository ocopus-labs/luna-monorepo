<script lang="ts">
  import {
    brandCatalogKeys,
    catalogKeys,
    fetchBrandOutlets,
    fetchCatalogItems,
    fetchOutletBrandCatalog,
    hqAdminKeys,
    invalidateCatalog,
    isBrandOwner,
    matchOutletItems,
    MAX_SHARE_ITEMS,
    matchOutletItemsOnce,
    sharePlanChanged,
    shareRefusal,
    toPresentedError,
    toSectionState,
    type CatalogItem,
    type ShareExclusion,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    DataTable,
    Field,
    Icon,
    Input,
    ListSkeleton,
    PageEmpty,
    Section,
    Select,
    createDataTable,
    toast,
    type ColumnDef,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import ShareItemsDialog from '$lib/catalog/ShareItemsDialog.svelte';
  import ShareReview from '$lib/catalog/ShareReview.svelte';
  import { toggleExclusion } from '$lib/catalog/share';
  import { hqLocked } from '$lib/hq/admin';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Catalogue › From locations (ML-5, VE-1): the brand catalogue starts
   * empty, so an owner brings in what the locations already sell. Pick a
   * location, select its own items and share them with all locations (the
   * dialog shows what is created and linked first); or link items that
   * locations sell with a brand item's codes. Owners only, while HQ is
   * writable; the server checks both again.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const writable = $derived(owner && (coverage?.writable ?? false));
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const outlets = createQuery(() => ({
    queryKey: hqAdminKeys.outlets(brand?.id ?? ''),
    queryFn: () => fetchBrandOutlets(client, brand!.id),
    enabled: !!brand && owner,
  }));
  // HQ writes a location's own catalogue only where it may (company, or a franchisee's manager access).
  const usable = $derived(
    (outlets.data ?? []).filter(
      (o) =>
        o.status === 'active' &&
        o.kind === 'store' &&
        (o.relation !== 'franchisee' || o.hqAccess === 'manager'),
    ),
  );
  let picked = $state('');
  const outletId = $derived(picked || usable[0]?.id || '');
  const outletName = $derived(usable.find((o) => o.id === outletId)?.name ?? '');

  let search = $state('');
  let q = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(value: string) {
    search = value;
    clearTimeout(timer);
    timer = setTimeout(() => (q = value.trim()), 300);
  }

  const query = $derived({ limit: 100, offset: 0, ...(q ? { q } : {}) });
  const items = createQuery(() => ({
    queryKey: catalogKeys.items(outletId, query),
    queryFn: () => fetchCatalogItems(client, outletId, query),
    enabled: !!outletId && writable,
  }));
  const brandHere = createQuery(() => ({
    queryKey: ['biz', outletId, 'catalog', 'brand-view'] as const,
    queryFn: () => fetchOutletBrandCatalog(client, outletId),
    enabled: !!outletId && writable,
  }));
  const own = $derived.by(() => {
    const brandIds = new Set(brandHere.data?.itemIds ?? []);
    return ((items.data?.items ?? []) as CatalogItem[]).filter((i) => !brandIds.has(i.id));
  });
  const section = $derived(toSectionState(items, { isEmpty: () => false }));

  const columns: ColumnDef<CatalogItem>[] = [
    {
      id: 'name',
      accessorKey: 'name',
      header: m.catalog_col_item(),
      meta: { primary: true, label: m.catalog_col_item() },
    },
    {
      id: 'code',
      header: m.import_field_style_code(),
      meta: {
        label: m.import_field_style_code(),
        cellClass: 'font-mono text-xs text-muted-foreground',
      },
      cell: ({ row }) => row.original.styleCode ?? row.original.sku ?? '',
    },
    {
      id: 'sizes',
      header: m.catalog_variants_title(),
      meta: { numeric: true, label: m.catalog_variants_title() },
      cell: ({ row }) => (row.original.variants.length ? String(row.original.variants.length) : ''),
    },
  ];
  const model = createDataTable<CatalogItem>({
    get data() {
      return own;
    },
    columns,
    getRowId: (i) => i.id,
    mode: 'client',
    features: { selection: true, sorting: true, pagination: { pageSizes: [25, 50, 100] } },
  });

  let sharing = $state<string[]>([]);
  let shareOpen = $state(false);

  // ── Match ──
  let matching = $state(false);
  let exclude = $state<ShareExclusion[]>([]);
  let linking = $state(false);
  let matchFailure = $state<string | null>(null);
  // Every match found lists the rows; the preview with the exclusions decides.
  const matches = createQuery(() => ({
    queryKey: [...brandCatalogKeys.all(brand?.id ?? ''), 'match', []] as const,
    queryFn: () => matchOutletItemsOnce(client, brand!.id, {}, 'preview'),
    enabled: !!brand && matching && writable,
    gcTime: 0,
  }));
  const matchesNow = createQuery(() => ({
    queryKey: [...brandCatalogKeys.all(brand?.id ?? ''), 'match', exclude] as const,
    queryFn: () => matchOutletItemsOnce(client, brand!.id, { exclude }, 'preview'),
    enabled: !!brand && matching && writable && exclude.length > 0,
    gcTime: 0,
  }));
  const matchView = $derived(exclude.length ? matchesNow.data : matches.data);
  const matchSection = $derived(
    toSectionState(matches, { isEmpty: (v) => v.totalLinks === 0 && v.blockers.length === 0 }),
  );
  const toLink = $derived(matchView?.totalLinks ?? 0);

  async function linkAll() {
    if (!brand) return;
    linking = true;
    matchFailure = null;
    try {
      const n = await matchOutletItems(client, brand.id, {
        exclude,
        planHash: matchView?.planHash,
      });
      toast.success(m.hq_cat_out_match_done({ count: String(n) }));
      exclude = [];
      const touched = new Set((matches.data?.links ?? []).map((l) => l.businessId));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: brandCatalogKeys.all(brand.id) }),
        ...[...touched].map((b) => invalidateCatalog(queryClient, b)),
      ]);
    } catch (e) {
      const blockers = shareRefusal(e);
      void matches.refetch();
      if (exclude.length) void matchesNow.refetch();
      matchFailure = sharePlanChanged(e)
        ? m.catalog_share_changed()
        : blockers?.length
          ? blockers.map((b) => b.message).join(' ')
          : toPresentedError(e).message;
    } finally {
      linking = false;
    }
  }
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_cat_tab_outlets(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_cat_tab_outlets()}</title
  ></svelte:head
>

{#if brand}
  {#if !writable}
    <PageEmpty kind="locked" {...hqLocked(owner, owner ? 'readonly' : 'write')} />
  {:else}
    <p class="max-w-[64ch] text-sm text-muted-foreground">{m.hq_cat_out_lead()}</p>

    <Section title={m.hq_cat_out_items_title()} level={2}>
      {#snippet actions()}
        <div class="flex flex-wrap items-end gap-3">
          <Field.Root class="w-56">
            <Field.Label>{m.hq_cat_out_outlet()}</Field.Label>
            <Select
              value={outletId}
              onValueChange={(v) => (picked = v)}
              options={usable.map((o) => ({ value: o.id, label: o.name }))}
            />
          </Field.Root>
          <Field.Root class="w-56">
            <Field.Label>{m.catalog_search_items()}</Field.Label>
            <Input
              type="search"
              value={search}
              oninput={(e) => onSearch((e.currentTarget as HTMLInputElement).value)}
            />
          </Field.Root>
        </div>
      {/snippet}
      <SectionView
        state={section}
        noun={m.hq_cat_out_items_title()}
        level={3}
        onRetry={() => items.refetch()}
        retrying={items.isFetching}
      >
        {#snippet loading()}<ListSkeleton rows={6} plain />{/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data()}
          <DataTable
            {model}
            label={m.hq_cat_out_items_label({ name: outletName })}
            status={own.length === 0 ? 'empty' : 'data'}
            rowLabel={(i) => i.name}
            selectionPlacement="toolbar"
          >
            {#snippet selectionBar({ ids, clear })}
              {#if ids.length > MAX_SHARE_ITEMS}
                <span class="text-sm text-warning-ink"
                  >{m.catalog_share_too_many({ max: String(MAX_SHARE_ITEMS) })}</span
                >
              {/if}
              <Button
                size="sm"
                disabled={ids.length > MAX_SHARE_ITEMS}
                onclick={() => {
                  sharing = [...ids];
                  shareOpen = true;
                  clear();
                }}
                data-testid="hq-share-selected"
                ><Icon name="share" size={16} />{m.catalog_share_open()}</Button
              >
            {/snippet}
            {#snippet empty()}
              <PageEmpty kind="first-run" icon="menu" title={m.hq_cat_out_none()} />
            {/snippet}
          </DataTable>
        {/snippet}
      </SectionView>
    </Section>

    <Section title={m.hq_cat_out_match_title()} description={m.hq_cat_out_match_lead()} level={2}>
      {#snippet actions()}
        {#if !matching}
          <Button variant="outline" onclick={() => (matching = true)} data-testid="hq-match-find"
            >{m.hq_cat_out_match_find()}</Button
          >
        {/if}
      {/snippet}
      {#if matching}
        <SectionView
          state={matchSection}
          noun={m.hq_cat_out_match_title()}
          level={3}
          onRetry={() => matches.refetch()}
          retrying={matches.isFetching}
        >
          {#snippet loading()}<ListSkeleton rows={4} plain />{/snippet}
          {#snippet empty()}
            <p class="text-sm text-muted-foreground">{m.hq_cat_out_match_none()}</p>
          {/snippet}
          {#snippet data()}
            {#if matches.data && matchView}
              <ShareReview
                view={matchView}
                rows={matches.data.links}
                {exclude}
                disabled={linking}
                onToggle={(e) => (exclude = toggleExclusion(exclude, e))}
              />
              {#if matchFailure}<Alert tone="destructive" class="mt-4">{matchFailure}</Alert>{/if}
              <div class="mt-4 flex justify-end">
                <Button
                  loading={linking}
                  disabled={!matchView.ok || toLink <= 0 || matchesNow.isFetching}
                  onclick={linkAll}
                  data-testid="hq-match-apply"
                  >{m.hq_cat_out_match_apply({ count: String(Math.max(toLink, 0)) })}</Button
                >
              </div>
            {/if}
          {/snippet}
        </SectionView>
      {/if}
    </Section>

    <ShareItemsDialog
      bind:open={shareOpen}
      {client}
      franchiseId={brand.id}
      businessId={outletId}
      itemIds={sharing}
    />
  {/if}
{/if}
