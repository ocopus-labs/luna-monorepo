<script lang="ts">
  import {
    ApiError,
    deactivateStation,
    fetchMenuCategories,
    fetchStationRows,
    fetchUnassignedCategories,
    settingsKeys,
    toPresentedError,
    updateStation,
    type StationRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, ConfirmDialog, EmptyState, IconButton, Skeleton, toast } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import StationSheet from '$lib/settings/kitchen/StationSheet.svelte';
  import KitchenTabletHelp from '$lib/settings/kitchen/KitchenTabletHelp.svelte';
  import { page } from '$app/state';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';

  /**
   * Settings › Kitchen routing (PRD 16 §5.11, settings-brief §4.9): KOT
   * routing is kitchen stations. Each station prints the categories it
   * takes; categories nobody takes are called out. These are list actions,
   * each applied at once, so the page has no save bar.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const writable = $derived(ws.access.sections['kitchen-stations'].write);
  const grace = $derived(ws.access.graceReadOnly);

  const stations = createQuery(() => ({
    queryKey: settingsKeys.stations(ws.businessId),
    queryFn: () => fetchStationRows(ws.client, ws.businessId),
    staleTime: 0,
  }));
  const categories = createQuery(() => ({
    queryKey: settingsKeys.categories(ws.businessId),
    queryFn: () => fetchMenuCategories(ws.client, ws.businessId),
    staleTime: 0,
  }));
  const unassigned = createQuery(() => ({
    queryKey: settingsKeys.unassigned(ws.businessId),
    queryFn: () => fetchUnassignedCategories(ws.client, ws.businessId),
    staleTime: 0,
  }));

  const active = $derived((stations.data ?? []).filter((s) => s.isActive));
  const inactive = $derived((stations.data ?? []).filter((s) => !s.isActive));
  const names = $derived(new Map((categories.data ?? []).map((c) => [c.id, c.name])));
  const categoryNames = (s: StationRow) =>
    s.categoryIds.map((id) => names.get(id)).filter((n): n is string => !!n);

  async function refresh() {
    await Promise.all([stations.refetch(), unassigned.refetch(), categories.refetch()]);
  }

  // Add / edit
  let sheetOpen = $state(false);
  let editing = $state<StationRow | null>(null);
  function openSheet(station: StationRow | null) {
    editing = station;
    sheetOpen = true;
  }
  async function saved() {
    await refresh();
    toast.success(editing ? 'Station saved' : 'Station added');
  }

  // Reorder (move up / move down), rewriting the sort order of the active list.
  let moving = $state<string | null>(null);
  async function move(index: number, by: -1 | 1) {
    const list = [...active];
    const target = index + by;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target]!, list[index]!];
    moving = list[target]!.id;
    try {
      for (const [i, s] of list.entries()) {
        if (s.sortOrder !== i) await updateStation(ws.client, ws.businessId, s.id, { sortOrder: i });
      }
      await stations.refetch();
    } catch (error) {
      toast.error(toPresentedError(error).message);
      await stations.refetch();
    } finally {
      moving = null;
    }
  }

  // Deactivate / reactivate
  let confirming = $state<StationRow | null>(null);
  let confirmOpen = $state(false);
  let busy = $state(false);
  let rowError = $state<{ id: string; text: string } | null>(null);
  function askDeactivate(station: StationRow) {
    confirming = station;
    rowError = null;
    confirmOpen = true;
  }
  async function deactivate() {
    if (!confirming) return;
    const station = confirming;
    busy = true;
    try {
      await deactivateStation(ws.client, ws.businessId, station.id);
      confirmOpen = false;
      await refresh();
      toast.success(`${station.name} deactivated`);
    } catch (error) {
      confirmOpen = false;
      const message = toPresentedError(error).message;
      rowError = {
        id: station.id,
        text:
          error instanceof ApiError && error.status === 409
            ? `${message}. Finish or move those orders first.`
            : message,
      };
    } finally {
      busy = false;
    }
  }
  async function reactivate(station: StationRow) {
    busy = true;
    rowError = null;
    try {
      await updateStation(ws.client, ws.businessId, station.id, {
        isActive: true,
        sortOrder: active.length,
      });
      await refresh();
      toast.success(`${station.name} is active again`);
    } catch (error) {
      rowError = { id: station.id, text: toPresentedError(error).message };
    } finally {
      busy = false;
    }
  }

  const canEdit = $derived(writable && !grace);
  const loadError = $derived(stations.isError ? stations.error : categories.isError ? categories.error : null);
</script>

<svelte:head><title>Kitchen routing · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="Kitchen routing"
  lead="Which kitchen station prints each order ticket. Every category the kitchen makes should reach one."
>
  {#snippet actions()}
    {#if canEdit && stations.data && active.length > 0}
      <Button onclick={() => openSheet(null)}>Add station</Button>
    {/if}
  {/snippet}
</PageHeader>

{#if grace}
  <div class="pb-6">
    <Alert tone="warning" title="Extras are read-only">
      Kitchen stations can't be changed until the plan is renewed.
      {#snippet actions()}
        {#if ws.access.isOwner}<Button variant="outline" size="sm" href="/dashboard/billing">See plans</Button>{/if}
      {/snippet}
    </Alert>
  </div>
{/if}

{#if loadError}
  <SectionError
    what="kitchen stations"
    message={toPresentedError(loadError).message}
    onRetry={refresh}
    retrying={stations.isFetching || categories.isFetching}
  />
{:else if !stations.data || !categories.data}
  <div class="flex flex-col divide-y border-y" aria-busy="true">
    <span class="sr-only">Loading kitchen stations…</span>
    {#each [0, 1, 2] as i (i)}
      <div class="flex items-center gap-4 py-4">
        <Skeleton class="size-3 rounded-full" />
        <div class="flex flex-1 flex-col gap-2">
          <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-56 max-w-full" />
        </div>
        <Skeleton class="h-9 w-20 rounded-lg" />
      </div>
    {/each}
  </div>
{:else}
  {#if (unassigned.data?.length ?? 0) > 0}
    {@const list = unassigned.data ?? []}
    <div class="pb-6">
      <Alert
        tone="warning"
        title="{list.length} {list.length === 1 ? "category doesn't" : "categories don't"} reach a station"
      >
        {list.map((c) => c.name).join(', ')}. Orders with these items won't print a kitchen ticket.
      </Alert>
    </div>
  {/if}

  {#if active.length === 0}
    <EmptyState
      icon="kitchen"
      align="start"
      title="No kitchen stations yet"
      description="Add one per counter and pick the categories it prints: a Tea counter for chai and coffee, a Bar, a Tandoor. The main kitchen never sees items sent to another station."
    >
      {#snippet actions()}
        {#if canEdit}<Button onclick={() => openSheet(null)}>Add station</Button>{/if}
      {/snippet}
    </EmptyState>
  {:else}
    <ul class="flex flex-col divide-y border-y" aria-label="Kitchen stations">
      {#each active as station, index (station.id)}
        {@const cats = categoryNames(station)}
        <li class="flex flex-col gap-2 py-4">
          <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span
              class="size-3 shrink-0 rounded-full ring-1 ring-border"
              style="background-color: {station.displayColor}"
              aria-hidden="true"
            ></span>
            <div class="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
              <span class="text-sm font-medium text-foreground">{station.name}</span>
              <span class="text-sm text-pretty {cats.length ? 'text-muted-foreground' : 'text-muted-foreground italic'}">
                {cats.length ? cats.join(', ') : 'No categories yet'}
              </span>
            </div>
            {#if canEdit}
              <div class="flex items-center gap-2">
                <IconButton
                  icon="arrow-up"
                  label="Move {station.name} up"
                  size="sm"
                  disabled={index === 0 || moving !== null}
                  onclick={() => move(index, -1)}
                />
                <IconButton
                  icon="arrow-down"
                  label="Move {station.name} down"
                  size="sm"
                  disabled={index === active.length - 1 || moving !== null}
                  onclick={() => move(index, 1)}
                />
                <Button variant="ghost" size="sm" onclick={() => openSheet(station)}>Edit</Button>
                <Button variant="ghost" size="sm" onclick={() => askDeactivate(station)}>Deactivate</Button>
              </div>
            {/if}
          </div>
          {#if rowError?.id === station.id}
            <p class="text-sm font-medium text-destructive sm:pl-7" role="alert">{rowError.text}</p>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if inactive.length > 0}
    <section class="mt-10 flex flex-col gap-3" aria-labelledby="inactive-title">
      <h2 id="inactive-title" class="text-base font-semibold text-foreground">Inactive</h2>
      <ul class="flex flex-col divide-y border-y">
        {#each inactive as station (station.id)}
          <li class="flex flex-col gap-2 py-3">
            <div class="flex items-center gap-4">
              <span
                class="size-3 shrink-0 rounded-full opacity-50 ring-1 ring-border"
                style="background-color: {station.displayColor}"
                aria-hidden="true"
              ></span>
              <span class="flex-1 text-sm text-muted-foreground">{station.name}</span>
              {#if canEdit}
                <Button variant="outline" size="sm" disabled={busy} onclick={() => reactivate(station)}
                  >Reactivate</Button
                >
              {/if}
            </div>
            {#if rowError?.id === station.id}
              <p class="text-sm font-medium text-destructive sm:pl-7" role="alert">{rowError.text}</p>
            {/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  <!-- Where the two kitchen settings live, so nobody builds a station for bottled water. -->
  <div class="mt-8 flex max-w-2xl flex-col gap-2 text-sm text-muted-foreground">
    <p>
      <span class="font-medium text-foreground">Made at another counter?</span> Chai, coffee or juice:
      give that counter a station and its category, and those items print there instead of the
      main kitchen. You can also pick the station on the category itself in
      <a href="{ws.tenant}/menu/categories" class="font-medium text-foreground underline underline-offset-2"
        >Menu › Categories</a
      >.
    </p>
    <p>
      <span class="font-medium text-foreground">Handed over as it is?</span> Bottled water, a cola,
      packaged snacks: mark the category <span class="text-foreground">Ready to serve</span>. Those
      items skip every station and the kitchen ticket, and are ready the moment they're ordered.
    </p>
  </div>

  <KitchenTabletHelp launchUrl="{page.url.origin}/launch/kds" />

  {#if !writable}
    <div class="pt-6"><ReadOnlyNote text={MANAGERS_PLUS} /></div>
  {/if}
{/if}

<StationSheet
  bind:open={sheetOpen}
  station={editing}
  stations={stations.data ?? []}
  categories={categories.data ?? []}
  nextSortOrder={active.length}
  onSaved={saved}
/>

<ConfirmDialog
  bind:open={confirmOpen}
  title="Deactivate {confirming?.name ?? 'this station'}?"
  description="Its categories stop printing here until you assign them to another station. You can reactivate it later."
  confirmLabel="Deactivate"
  tone="destructive"
  {busy}
  onConfirm={deactivate}
/>
