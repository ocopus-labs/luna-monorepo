<script lang="ts">
  import {
    catalogKeys,
    fetchCatalogCategories,
    fetchPosLayout,
    fetchQuickGroups,
    invalidateCatalog,
    savePosLayout,
    toPresentedError,
    type PosTab,
    type PosTabType,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    ErrorState,
    FormFooter,
    Icon,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    ReorderList,
    SettingsGroup,
    toast,
  } from '@ocopus/ui';
  import { catalogPage, readOnlyReason } from '$lib/catalog/access';
  import CatalogTabs from '$lib/catalog/CatalogTabs.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * The POS tabs (PRD 08 CAT-FR-36): which categories and quick groups the
   * till shows, in what order. Tabs whose category or group was deleted are
   * flagged and dropped on save. With no saved layout the POS shows every
   * visible category in category order, and this page says so.
   *
   * UI-4b: a Settings-form page on the shared parts: two `SettingsGroup`s
   * (on the POS, in order / not on the POS), the sticky `FormFooter` for
   * Save, `ListSkeleton` while loading, `PageEmpty` with nothing to show.
   * Only quick groups carry a chip (a category is the normal case), and
   * Remove / Add are labelled buttons.
   */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
  const catalog = $derived(catalogPage(data)!);
  const access = $derived(catalog.access);
  const businessId = $derived(catalog.businessId);
  const readOnly = $derived(readOnlyReason(access, vertical));
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  // UI-0: `ready` reads the three states behind each other (`&&`), and
  // TanStack's tracked results only notify on properties already read, so a
  // query that resolved before it was read never woke the page and the
  // skeleton stayed for good. These three notify on every change.
  const NOTIFY_ALL = { notifyOnChangeProps: 'all' as const };
  const layout = createQuery(() => ({
    queryKey: catalogKeys.posLayout(businessId),
    queryFn: () => fetchPosLayout(client, businessId),
    ...NOTIFY_ALL,
  }));
  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(businessId),
    queryFn: () => fetchCatalogCategories(client, businessId),
    ...NOTIFY_ALL,
  }));
  const groups = createQuery(() => ({
    queryKey: catalogKeys.quickGroups(businessId),
    queryFn: () => fetchQuickGroups(client, businessId),
    ...NOTIFY_ALL,
  }));

  interface Entry {
    id: string;
    type: PosTabType;
    referenceId: string;
  }
  const names = $derived(
    new Map<string, string>([
      ...(categories.data ?? []).map((c) => [`category:${c.id}`, c.name] as const),
      ...(groups.data ?? []).map((g) => [`group:${g.id}`, g.name] as const),
    ]),
  );
  const ref = (e: { type: PosTabType; referenceId: string }) => `${e.type}:${e.referenceId}`;
  const ready = $derived(layout.isSuccess && categories.isSuccess && groups.isSuccess);
  const failed = $derived(layout.isError || categories.isError || groups.isError);

  // Saved tabs, or — with no layout yet — the default the POS uses.
  const savedEntries = $derived.by((): Entry[] => {
    if (!ready) return [];
    const saved = layout.data ?? [];
    if (saved.length > 0) return saved.map((t: PosTab) => ({ ...t }));
    return (categories.data ?? [])
      .filter((c) => c.isActive)
      .map((c) => ({ id: `category-${c.id}`, type: 'category' as const, referenceId: c.id }));
  });
  const isDefault = $derived(ready && (layout.data ?? []).length === 0);
  let entries = $derived(savedEntries);
  const changed = $derived(entries.map(ref).join() !== savedEntries.map(ref).join());
  const hidden = $derived(
    ready
      ? [
          ...(categories.data ?? []).map((c) => ({
            type: 'category' as const,
            referenceId: c.id,
            name: c.name,
          })),
          ...(groups.data ?? []).map((g) => ({
            type: 'group' as const,
            referenceId: g.id,
            name: g.name,
          })),
        ].filter((x) => !entries.some((e) => ref(e) === ref(x)))
      : [],
  );
  let saving = $state(false);

  async function save() {
    if (entries.length === 0) return; // The footer says why (at least one tab).
    saving = true;
    try {
      const tabs = entries
        .filter((e) => names.has(ref(e)))
        .map((e) => ({ id: e.id, type: e.type, referenceId: e.referenceId }));
      const saved = await savePosLayout(client, businessId, tabs);
      queryClient.setQueryData(
        catalogKeys.posLayout(businessId),
        saved.length ? saved : tabs.map((t, i) => ({ ...t, sortOrder: i })),
      );
      await invalidateCatalog(queryClient, businessId);
      toast.success(m.catalog_pos_saved());
    } catch (failure) {
      toast.error(m.catalog_pos_save_failed(), {
        description: toPresentedError(failure).message,
      });
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head
  ><title
    >{m.catalog_head({
      vertical,
      page: m.catalog_tab_pos_layout(),
      business: catalog.businessName,
    })}</title
  ></svelte:head
>

<div class="flex min-w-0 flex-col gap-8">
  <PageHeader title={m.catalog_tab_pos_layout()} description={readOnly ?? m.catalog_pos_lead()}>
    {#snippet tabs()}<CatalogTabs {catalog} />{/snippet}
  </PageHeader>

  {#if failed}
    <ErrorState
      level={2}
      title={m.catalog_pos_load_failed()}
      message={toPresentedError(layout.error ?? categories.error ?? groups.error).message}
      onRetry={() => {
        void layout.refetch();
        void categories.refetch();
        void groups.refetch();
      }}
      class="items-start text-left"
    />
  {:else if !ready}
    <div aria-busy="true">
      <span class="sr-only">{m.catalog_pos_loading()}</span>
      <ListSkeleton rows={5} plain />
    </div>
  {:else if entries.length === 0 && hidden.length === 0}
    <PageEmpty
      kind="first-run"
      icon="pos"
      title={m.catalog_pos_none_title()}
      description={m.catalog_pos_none_body()}
      action={access.editCategories
        ? {
            label: m.catalog_add_a_category(),
            href: `${catalog.base}/categories?new=1`,
            icon: 'plus',
          }
        : null}
    />
  {:else}
    <SettingsGroup
      id="pos-tabs"
      title={m.catalog_pos_on()}
      description={isDefault ? m.catalog_pos_default() : m.catalog_layout_on_desc()}
    >
      {#if entries.length === 0}
        <p class="py-4 text-sm text-muted-foreground">{m.catalog_pos_no_tabs()}</p>
      {:else}
        <ReorderList
          items={entries}
          key={(e) => ref(e)}
          label={(e) => names.get(ref(e)) ?? m.catalog_pos_deleted_tab()}
          onReorder={(next) => (entries = next)}
          listLabel={m.catalog_pos_list_label()}
          disabled={!access.editPosLayout || saving}
          class="divide-y"
        >
          {#snippet row({ item: entry, index, handle })}
            {@const name = names.get(ref(entry))}
            <div class="flex min-h-14 items-center gap-3 py-1.5" data-pos-tab={name ?? ''}>
              {#if access.editPosLayout}{@render handle()}{/if}
              <span class="w-6 text-right text-sm text-muted-foreground tabular-nums"
                >{index + 1}</span
              >
              <span
                class="min-w-0 flex-1 truncate font-medium {name
                  ? ''
                  : 'text-muted-foreground line-through'}">{name ?? m.catalog_deleted()}</span
              >
              {#if !name}
                <Badge tone="warning">{m.catalog_pos_removed_on_save()}</Badge>
              {:else if entry.type === 'group'}
                <Badge tone="outline">{m.catalog_pos_quick_group()}</Badge>
              {/if}
              {#if access.editPosLayout}
                <Button
                  variant="ghost"
                  class="text-muted-foreground"
                  aria-label={name
                    ? m.catalog_pos_take_off({ name })
                    : m.catalog_pos_take_off_this()}
                  onclick={() => (entries = entries.filter((e) => ref(e) !== ref(entry)))}
                  ><Icon name="close" size={16} />{m.catalog_layout_remove()}</Button
                >
              {/if}
            </div>
          {/snippet}
        </ReorderList>
      {/if}
    </SettingsGroup>

    {#if hidden.length > 0}
      <SettingsGroup
        id="pos-hidden"
        title={m.catalog_pos_not_on()}
        description={m.catalog_layout_off_desc()}
      >
        {#each hidden as option (ref(option))}
          <div class="flex min-h-14 items-center gap-3 py-1.5">
            <span class="min-w-0 flex-1 truncate text-muted-foreground">{option.name}</span>
            {#if option.type === 'group'}
              <Badge tone="outline">{m.catalog_pos_quick_group()}</Badge>
            {/if}
            {#if access.editPosLayout}
              <Button
                variant="ghost"
                aria-label={m.catalog_pos_add_to({ name: option.name })}
                onclick={() =>
                  (entries = [
                    ...entries,
                    {
                      id: `${option.type}-${option.referenceId}`,
                      type: option.type,
                      referenceId: option.referenceId,
                    },
                  ])}><Icon name="plus" size={16} />{m.catalog_layout_add()}</Button
              >
            {/if}
          </div>
        {/each}
      </SettingsGroup>
    {/if}

    {#if access.editPosLayout && (changed || isDefault)}
      <FormFooter
        changes={changed || isDefault ? 1 : 0}
        {saving}
        error={entries.length === 0 ? m.catalog_layout_need_one() : null}
        onSave={save}
        onDiscard={() => (entries = savedEntries)}
        class="max-md:bottom-[calc(4.5rem+env(safe-area-inset-bottom))]"
      >
        {#snippet summary()}{#if !changed}{m.catalog_pos_save_to_keep()}{/if}{/snippet}
      </FormFooter>
    {/if}
  {/if}
</div>
