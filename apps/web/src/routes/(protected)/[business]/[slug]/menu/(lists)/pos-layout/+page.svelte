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
    Icon,
    IconButton,
    ReorderList,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { catalogPage } from '$lib/catalog/access';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * The POS tabs (PRD 08 CAT-FR-36): which categories and quick groups the
   * till shows, in what order. Tabs whose category or group was deleted are
   * flagged and dropped on save. With no saved layout the POS shows every
   * visible category in category order, and this page says so.
   */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
  const catalog = $derived(catalogPage(data)!);
  const access = $derived(catalog.access);
  const businessId = $derived(catalog.businessId);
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

<div class="flex min-w-0 flex-col gap-5">
  <p class="max-w-2xl text-sm text-muted-foreground">
    {m.catalog_pos_lead()}
  </p>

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
      <div class="flex flex-col divide-y border-y">
        {#each Array.from({ length: 5 }, (_, i) => i) as i (i)}
          <div class="flex h-14 items-center gap-3">
            <Skeleton class="size-9 rounded-lg" />
            <Skeleton class="h-3.5 w-40" />
            <Skeleton class="ml-auto h-6 w-16 rounded-full" />
          </div>
        {/each}
      </div>
    </div>
  {:else if entries.length === 0 && hidden.length === 0}
    <StateNotice
      icon="pos"
      title={m.catalog_pos_none_title()}
      body={m.catalog_pos_none_body()}
      href="{catalog.base}/categories?new=1"
      action={access.editCategories ? m.catalog_add_a_category() : undefined}
    />
  {:else}
    {#if isDefault}
      <p class="flex items-start gap-2 text-sm text-muted-foreground">
        <Icon name="info" class="mt-0.5 shrink-0" />
        <span>{m.catalog_pos_default()}</span>
      </p>
    {/if}
    <section aria-labelledby="pos-tabs-title" class="flex flex-col gap-2">
      <h2 id="pos-tabs-title" class="text-sm font-medium">{m.catalog_pos_on()}</h2>
      {#if entries.length === 0}
        <p class="border-y py-4 text-sm text-muted-foreground">
          {m.catalog_pos_no_tabs()}
        </p>
      {:else}
        <div class="border-y">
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
              <div class="flex min-h-14 items-center gap-3 py-1.5">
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
                {:else}
                  <Badge tone="outline"
                    >{entry.type === 'group'
                      ? m.catalog_pos_quick_group()
                      : m.catalog_col_category()}</Badge
                  >
                {/if}
                {#if access.editPosLayout}
                  <IconButton
                    icon="minus"
                    label={name ? m.catalog_pos_take_off({ name }) : m.catalog_pos_take_off_this()}
                    onclick={() => (entries = entries.filter((e) => ref(e) !== ref(entry)))}
                  />
                {/if}
              </div>
            {/snippet}
          </ReorderList>
        </div>
      {/if}
    </section>

    {#if hidden.length > 0}
      <section aria-labelledby="pos-hidden-title" class="flex flex-col gap-2 pt-4">
        <h2 id="pos-hidden-title" class="text-sm font-medium">{m.catalog_pos_not_on()}</h2>
        <ul class="divide-y border-y">
          {#each hidden as option (ref(option))}
            <li class="flex min-h-14 items-center gap-3 py-1.5">
              <span class="min-w-0 flex-1 truncate text-muted-foreground">{option.name}</span>
              <Badge tone="outline"
                >{option.type === 'group'
                  ? m.catalog_pos_quick_group()
                  : m.catalog_col_category()}</Badge
              >
              {#if access.editPosLayout}
                <IconButton
                  icon="plus"
                  label={m.catalog_pos_add_to({ name: option.name })}
                  onclick={() =>
                    (entries = [
                      ...entries,
                      {
                        id: `${option.type}-${option.referenceId}`,
                        type: option.type,
                        referenceId: option.referenceId,
                      },
                    ])}
                />
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    {#if access.editPosLayout && (changed || isDefault)}
      <div
        class="sticky bottom-24 z-20 mt-6 flex flex-wrap items-center gap-3 rounded-xl border bg-card p-2 pl-4 shadow-lg md:bottom-4"
        role="region"
        aria-label={m.catalog_pos_unsaved()}
      >
        <p class="mr-auto text-sm font-medium">
          {changed ? m.catalog_pos_changed() : m.catalog_pos_save_to_keep()}
        </p>
        {#if changed}
          <Button
            variant="ghost"
            size="sm"
            disabled={saving}
            onclick={() => (entries = savedEntries)}>{m.common_undo()}</Button
          >
        {/if}
        <Button size="sm" loading={saving} disabled={entries.length === 0} onclick={save}
          >{saving ? m.common_saving() : m.catalog_pos_save_tabs()}</Button
        >
      </div>
    {/if}
  {/if}
</div>
