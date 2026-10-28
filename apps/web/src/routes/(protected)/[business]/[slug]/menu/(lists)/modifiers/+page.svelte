<script lang="ts">
  import {
    catalogKeys,
    deleteModifierGroup,
    fetchModifierGroups,
    formatMoney,
    invalidateCatalog,
    toSectionState,
    type ModifierGroup,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    actionsColumn,
    createDataTable,
    renderSnippet,
    toast,
    type ColumnDef,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { catalogPage, readOnlyReason } from '$lib/catalog/access';
  import CatalogTabs from '$lib/catalog/CatalogTabs.svelte';
  import ModifierGroupSheet from '$lib/catalog/ModifierGroupSheet.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * The modifier-group library (PRD 08 CAT-FR-33/34): shared choice sets
   * linked to items, on the shared data table in client mode (a short list,
   * sortable by name or size). A row opens its sheet through `?edit=<id>`,
   * so the editor is a real link and Back closes it. UI-4b: `PageHeader`
   * with the catalog tabs and the one primary; the lead line shows only
   * beside a list (the empty state says it once); `PageEmpty` states. Shown only where items
   * can link groups (BE-43), so it is never a dead editor.
   */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
  const catalog = $derived(catalogPage(data)!);
  const access = $derived(catalog.access);
  const businessId = $derived(catalog.businessId);
  const readOnly = $derived(readOnlyReason(access, vertical));
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const groups = createQuery(() => ({
    queryKey: catalogKeys.modifierGroups(businessId),
    queryFn: () => fetchModifierGroups(client, businessId),
  }));
  const section = $derived(toSectionState(groups));
  const hasGroups = $derived(groups.isSuccess && groups.data.length > 0);

  // The sheet follows the URL: `?new=1` or `?edit=<id>`.
  const editId = $derived(access.editModifierGroups ? page.url.searchParams.get('edit') : null);
  const creating = $derived(access.editModifierGroups && page.url.searchParams.get('new') === '1');
  const editing = $derived(
    editId ? ((groups.data ?? []).find((g) => g.id === editId) ?? null) : null,
  );
  const sheetOpen = $derived(creating || (editId !== null && editing !== null));
  const listHref = $derived(`${catalog.base}/modifiers`);
  function closeSheet() {
    void goto(listHref, { keepFocus: true, noScroll: true });
  }

  let deleting = $state<ModifierGroup | null>(null);
  let deleteOpen = $state(false);

  function rule(g: ModifierGroup): string {
    const n = g.options.length;
    if (!g.multiSelect)
      return g.required ? m.catalog_rule_pick_1() : m.catalog_rule_pick_up_to_one();
    const max = g.maxSelections ?? n;
    return g.minSelections > 0
      ? m.catalog_rule_pick_range({ min: g.minSelections, max })
      : m.catalog_rule_pick_up_to({ max });
  }
  function optionsLine(g: ModifierGroup): string {
    const names = g.options
      .slice(0, 4)
      .map((o) =>
        Number(o.price) > 0 ? `${o.name} +${formatMoney(o.price, catalog.currency)}` : o.name,
      );
    return g.options.length > 4
      ? m.catalog_options_more({ names: names.join(', '), count: g.options.length - 4 })
      : names.join(', ');
  }

  const columns = $derived<ColumnDef<ModifierGroup>[]>([
    {
      id: 'name',
      accessorKey: 'name',
      header: m.catalog_col_group(),
      meta: { primary: true, label: m.catalog_col_group() },
      cell: ({ row }) => renderSnippet(nameCell, row.original),
    },
    {
      id: 'options',
      accessorFn: (g) => g.options.length,
      header: m.catalog_item_options(),
      meta: { numeric: true, label: m.catalog_item_options(), hideOnMobile: true },
    },
    {
      id: 'rule',
      accessorFn: (g) => rule(g),
      header: m.catalog_col_rule(),
      enableSorting: false,
      meta: { label: m.catalog_col_rule(), align: 'end' },
    },
  ]);

  const model = createDataTable<ModifierGroup>({
    get data() {
      return (groups.data ?? []) as ModifierGroup[];
    },
    get columns() {
      return access.editModifierGroups
        ? [
            ...columns,
            actionsColumn<ModifierGroup>({
              label: (g) => m.catalog_actions_for({ name: g.name }),
              actions: (g) => [
                {
                  label: m.common_edit(),
                  icon: 'edit',
                  onSelect: () => goto(`${listHref}?edit=${g.id}`),
                },
                {
                  label: m.common_delete(),
                  icon: 'trash',
                  variant: 'destructive',
                  separatorBefore: true,
                  onSelect: () => {
                    deleting = g;
                    deleteOpen = true;
                  },
                },
              ],
            }),
          ]
        : columns;
    },
    getRowId: (g) => g.id,
    mode: 'client',
    features: { sorting: true },
  });
</script>

{#snippet nameCell(g: ModifierGroup)}
  <span class="flex min-w-0 flex-col gap-0.5">
    <span class="flex items-center gap-2">
      <span class="truncate font-medium">{g.name}</span>
      {#if g.required}<Badge tone="primary">{m.catalog_required()}</Badge>{/if}
    </span>
    <span class="truncate text-sm text-muted-foreground">{optionsLine(g)}</span>
  </span>
{/snippet}

<svelte:head
  ><title
    >{m.catalog_head({
      vertical,
      page: m.catalog_tab_modifiers(),
      business: catalog.businessName,
    })}</title
  ></svelte:head
>

<div class="flex min-w-0 flex-col gap-6">
  <PageHeader
    title={m.catalog_tab_modifiers()}
    description={readOnly ?? (hasGroups ? m.catalog_mods_lead() : undefined)}
  >
    {#snippet actions()}
      {#if access.editModifierGroups && hasGroups}
        <Button href="{listHref}?new=1"><Icon name="plus" size={16} />{m.catalog_grp_add()}</Button>
      {/if}
    {/snippet}
    {#snippet tabs()}<CatalogTabs {catalog} />{/snippet}
  </PageHeader>

  {#if section.status === 'forbidden'}
    <PageEmpty
      kind="restricted"
      title={m.catalog_mods_forbidden_title()}
      description={m.catalog_mods_forbidden_body()}
    />
  {:else}
    <DataTable
      {model}
      label={m.catalog_tab_modifiers()}
      status={section.status === 'loading'
        ? 'loading'
        : section.status === 'error' || section.status === 'feature-disabled'
          ? 'error'
          : section.status === 'empty'
            ? 'empty'
            : 'data'}
      errorMessage={'error' in section ? section.error.message : undefined}
      onRetry={() => groups.refetch()}
      retrying={groups.isFetching}
      rowHref={access.editModifierGroups ? (g) => `${listHref}?edit=${g.id}` : undefined}
      rowLabel={(g) => g.name}
      stickyFirstColumn
      skeletonRows={4}
    >
      {#snippet empty()}
        {#if access.editModifierGroups}
          <PageEmpty
            kind="first-run"
            icon="layers"
            title={m.catalog_mods_none_title()}
            description={m.catalog_mods_none_body({ vertical })}
            action={{ label: m.catalog_grp_add(), href: `${listHref}?new=1`, icon: 'plus' }}
          />
        {:else}
          <PageEmpty
            kind="restricted"
            icon="layers"
            title={m.catalog_mods_none_title()}
            description={m.catalog_mods_none_reader()}
          />
        {/if}
      {/snippet}
    </DataTable>
  {/if}
</div>

{#if access.editModifierGroups}
  <ModifierGroupSheet
    {catalog}
    bind:open={() => sheetOpen, (open) => !open && closeSheet()}
    group={creating ? null : editing}
  />
  <ConfirmDialog
    bind:open={deleteOpen}
    title={deleting
      ? m.catalog_delete_named_q({ name: deleting.name })
      : m.catalog_delete_group_q()}
    description={m.catalog_delete_group_desc()}
    confirmLabel={m.catalog_delete_group()}
    busyLabel={m.catalog_deleting()}
    tone="destructive"
    onConfirm={async () => {
      if (!deleting) return;
      await deleteModifierGroup(client, businessId, deleting.id);
      await invalidateCatalog(queryClient, businessId);
      toast.success(m.catalog_item_deleted_toast({ name: deleting.name }));
    }}
  />
{/if}
