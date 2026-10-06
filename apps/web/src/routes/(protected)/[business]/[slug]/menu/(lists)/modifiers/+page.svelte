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
  import { Badge, Button, DropdownMenu, Icon, IconButton, Skeleton, toast } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { catalogPage } from '$lib/catalog/access';
  import ModifierGroupSheet from '$lib/catalog/ModifierGroupSheet.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * The modifier-group library (PRD 08 CAT-FR-33/34): shared choice sets
   * linked to items. Shown only where items can link groups (BE-43), so it is
   * never a dead editor.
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

  let sheetOpen = $state(false);
  let editing = $state<ModifierGroup | null>(null);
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
  function edit(g: ModifierGroup | null) {
    editing = g;
    sheetOpen = true;
  }
</script>

<svelte:head><title>Modifier groups · Menu · {catalog.businessName}</title></svelte:head>

<div class="flex min-w-0 flex-col gap-5">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <p class="max-w-xl text-sm text-muted-foreground">
      Build a choice once, such as breads or sauces, and attach it to any item from the item's page.
    </p>
    {#if access.editModifierGroups && groups.isSuccess && groups.data.length > 0}
      <Button onclick={() => edit(null)}><Icon name="plus" /> Add group</Button>
    {/if}
  </div>

  <SectionView
    state={section}
    noun="modifier groups"
    onRetry={() => groups.refetch()}
    retrying={groups.isFetching}
  >
    {#snippet loading()}
      <div class="flex flex-col divide-y border-y">
        {#each Array.from({ length: 4 }, (_, i) => i) as i (i)}
          <div class="flex h-16 items-center gap-4">
            <div class="flex flex-1 flex-col gap-2">
              <Skeleton class="h-3.5 w-36" />
              <Skeleton class="h-3 w-72 max-w-full" />
            </div>
            <Skeleton class="h-6 w-20 rounded-full" />
          </div>
        {/each}
      </div>
    {/snippet}
    {#snippet empty()}
      {#if access.editModifierGroups}
        <StateNotice
          icon="layers"
          title="No modifier groups yet"
          body="Make one for a choice many dishes share, like “Choose your bread”. Then link it on each item."
        >
          {#snippet actions()}
            <Button onclick={() => edit(null)}><Icon name="plus" /> Add group</Button>
          {/snippet}
        </StateNotice>
      {:else}
        <StateNotice
          icon="layers"
          title="No modifier groups yet"
          body="A manager or owner adds them."
        />
      {/if}
    {/snippet}
    {#snippet data(list: ModifierGroup[])}
      <ul class="divide-y border-y" aria-label="Modifier groups">
        {#each list as g (g.id)}
          <li class="flex min-h-16 items-center gap-4 py-2.5">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="flex items-center gap-2">
                {#if access.editModifierGroups}
                  <a
                    href="?edit={g.id}"
                    class="truncate font-medium hover:underline focus-visible:underline focus-visible:outline-none"
                    onclick={(event) => {
                      event.preventDefault();
                      edit(g);
                    }}>{g.name}</a
                  >
                {:else}
                  <span class="truncate font-medium">{g.name}</span>
                {/if}
                {#if g.required}<Badge tone="primary">Required</Badge>{/if}
              </span>
              <span class="truncate text-sm text-muted-foreground">{optionsLine(g)}</span>
            </div>
            <span class="text-sm whitespace-nowrap text-muted-foreground tabular-nums"
              >{rule(g)}</span
            >
            {#if access.editModifierGroups}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger>
                  {#snippet child({ props })}
                    <IconButton {...props} icon="more" label="Actions for {g.name}" />
                  {/snippet}
                </DropdownMenu.Trigger>
                <DropdownMenu.Content align="end">
                  <DropdownMenu.Item onSelect={() => edit(g)}
                    ><Icon name="edit" /> Edit</DropdownMenu.Item
                  >
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    variant="destructive"
                    onSelect={() => {
                      deleting = g;
                      deleteOpen = true;
                    }}><Icon name="trash" /> Delete</DropdownMenu.Item
                  >
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            {/if}
          </li>
        {/each}
      </ul>
    {/snippet}
  </SectionView>
</div>

{#if access.editModifierGroups}
  <ModifierGroupSheet {catalog} bind:open={sheetOpen} group={editing} />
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
