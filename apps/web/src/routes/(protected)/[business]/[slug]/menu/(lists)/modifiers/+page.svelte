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
    actionsColumn,
    createDataTable,
    renderSnippet,
    toast,
    type ColumnDef,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { catalogPage } from '$lib/catalog/access';
  import ModifierGroupSheet from '$lib/catalog/ModifierGroupSheet.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * The modifier-group library (PRD 08 CAT-FR-33/34): shared choice sets
   * linked to items, on the shared data table in client mode (a short list,
   * sortable by name or size). A row opens its sheet through `?edit=<id>`,
   * so the editor is a real link and Back closes it. Shown only where items
   * can link groups (BE-43), so it is never a dead editor.
   */
  let { data }: PageProps = $props();
  const catalog = $derived(catalogPage(data)!);
  const access = $derived(catalog.access);
  const businessId = $derived(catalog.businessId);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const groups = createQuery(() => ({
    queryKey: catalogKeys.modifierGroups(businessId),
    queryFn: () => fetchModifierGroups(client, businessId),
  }));
  const section = $derived(toSectionState(groups));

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
    if (!g.multiSelect) return g.required ? 'Pick 1' : 'Pick up to 1';
    const max = g.maxSelections ?? n;
    return g.minSelections > 0 ? `Pick ${g.minSelections}–${max}` : `Pick up to ${max}`;
  }
  function optionsLine(g: ModifierGroup): string {
    const names = g.options
      .slice(0, 4)
      .map((o) =>
        Number(o.price) > 0 ? `${o.name} +${formatMoney(o.price, catalog.currency)}` : o.name,
      );
    return g.options.length > 4
      ? `${names.join(', ')} and ${g.options.length - 4} more`
      : names.join(', ');
  }

  const columns: ColumnDef<ModifierGroup>[] = [
    {
      id: 'name',
      accessorKey: 'name',
      header: 'Group',
      meta: { primary: true, label: 'Group' },
      cell: ({ row }) => renderSnippet(nameCell, row.original),
    },
    {
      id: 'options',
      accessorFn: (g) => g.options.length,
      header: 'Options',
      meta: { numeric: true, label: 'Options', hideOnMobile: true },
    },
    {
      id: 'rule',
      accessorFn: (g) => rule(g),
      header: 'Rule',
      enableSorting: false,
      meta: { label: 'Rule', align: 'end' },
    },
  ];

  const model = createDataTable<ModifierGroup>({
    get data() {
      return (groups.data ?? []) as ModifierGroup[];
    },
    get columns() {
      return access.editModifierGroups
        ? [
            ...columns,
            actionsColumn<ModifierGroup>({
              label: (g) => `Actions for ${g.name}`,
              actions: (g) => [
                { label: 'Edit', icon: 'edit', onSelect: () => goto(`${listHref}?edit=${g.id}`) },
                {
                  label: 'Delete',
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
      {#if g.required}<Badge tone="primary">Required</Badge>{/if}
    </span>
    <span class="truncate text-sm text-muted-foreground">{optionsLine(g)}</span>
  </span>
{/snippet}

<svelte:head><title>Modifier groups · Menu · {catalog.businessName}</title></svelte:head>

<div class="flex min-w-0 flex-col gap-5">
  <p class="max-w-xl text-sm text-muted-foreground">
    Build a choice once, such as breads or sauces, and attach it to any item from the item's page.
  </p>

  {#if section.status === 'forbidden'}
    <StateNotice
      icon="forbidden"
      title="You can't see modifier groups"
      body="Your role in this business doesn't include them."
    />
  {:else}
    <DataTable
      {model}
      label="Modifier groups"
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
      skeletonRows={4}
    >
      {#snippet toolbarEnd()}
        {#if access.editModifierGroups && groups.isSuccess && groups.data.length > 0}
          <Button href="{listHref}?new=1"><Icon name="plus" /> Add group</Button>
        {/if}
      {/snippet}
      {#snippet empty()}
        {#if access.editModifierGroups}
          <StateNotice
            icon="layers"
            title="No modifier groups yet"
            body="Make one for a choice many dishes share, like “Choose your bread”. Then link it on each item."
            href="{listHref}?new=1"
            action="Add group"
          />
        {:else}
          <StateNotice
            icon="layers"
            title="No modifier groups yet"
            body="A manager or owner adds them."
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
    title="Delete {deleting?.name ?? 'group'}?"
    description="Items linked to it stop asking this question. Orders already taken keep their choices."
    confirmLabel="Delete group"
    busyLabel="Deleting…"
    tone="destructive"
    onConfirm={async () => {
      if (!deleting) return;
      await deleteModifierGroup(client, businessId, deleting.id);
      await invalidateCatalog(queryClient, businessId);
      toast.success(`${deleting.name} deleted`);
    }}
  />
{/if}
