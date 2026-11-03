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
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    ConfirmDialog,
    ErrorState,
    IconButton,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    Section,
    toast,
  } from '@ocopus/ui';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import StationSheet from '$lib/settings/kitchen/StationSheet.svelte';
  import KitchenTabletHelp from '$lib/settings/kitchen/KitchenTabletHelp.svelte';
  import { page } from '$app/state';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';

  /**
   * Settings › Kitchen routing (PRD 16 §5.11, settings-brief §4.9): KOT
   * routing is kitchen stations. Each station prints the categories it
   * takes; categories nobody takes are called out. These are list actions,
   * each applied at once, so the page has no save bar.
   *
   * UI-4f: the stations are a `Section` list; with none yet the page is the
   * first-run `PageEmpty` alone (the "category doesn't reach a station"
   * warning only shows once there is a station to route to).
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
    toast.success(editing ? m.settings_kds_saved() : m.settings_kds_added());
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
        if (s.sortOrder !== i)
          await updateStation(ws.client, ws.businessId, s.id, { sortOrder: i });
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
      toast.success(m.settings_kds_deactivated({ name: station.name }));
    } catch (error) {
      confirmOpen = false;
      const message = toPresentedError(error).message;
      rowError = {
        id: station.id,
        text:
          error instanceof ApiError && error.status === 409
            ? m.settings_kds_busy_orders({ message })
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
      toast.success(m.settings_kds_reactivated({ name: station.name }));
    } catch (error) {
      rowError = { id: station.id, text: toPresentedError(error).message };
    } finally {
      busy = false;
    }
  }

  const canEdit = $derived(writable && !grace);
  // Only when there is nothing to show: saved data stays on screen offline.
  const loadError = $derived(
    stations.isError && !stations.data
      ? stations.error
      : categories.isError && !categories.data
        ? categories.error
        : null,
  );
</script>

<svelte:head
  ><title
    >{m.settings_head({
      section: m.settings_rail_kitchen_stations(),
      app: env.PUBLIC_APP_NAME,
    })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader title={m.settings_rail_kitchen_stations()} description={m.settings_kds_lead()}>
    {#snippet actions()}
      {#if canEdit && stations.data && active.length > 0}
        <Button onclick={() => openSheet(null)}>{m.settings_kds_add_station()}</Button>
      {/if}
    {/snippet}
  </PageHeader>

  {#if grace}
    <Alert tone="warning" title={m.settings_kds_grace_title()}>
      {m.settings_kds_grace_body()}
      {#snippet actions()}
        {#if ws.access.isOwner}<Button variant="outline" size="sm" href="/dashboard/billing"
            >{m.settings_see_plans()}</Button
          >{/if}
      {/snippet}
    </Alert>
  {:else if !writable}
    <ReadOnlyNote text={MANAGERS_PLUS} />
  {/if}

  {#if loadError}
    <ErrorState
      level={3}
      title={m.settings_section_error_title({ what: m.settings_kds_noun() })}
      message={m.settings_section_error_body({ message: toPresentedError(loadError).message })}
      onRetry={refresh}
      retrying={stations.isFetching || categories.isFetching}
      class="items-start text-left"
    />
  {:else if !stations.data || !categories.data}
    <Section title={m.settings_u4o_kds_stations()} loading>
      <ListSkeleton rows={3} mark="round" />
    </Section>
  {:else}
    {#if active.length === 0}
      <PageEmpty
        kind="first-run"
        icon="kitchen"
        title={m.settings_kds_empty_title()}
        description={m.settings_kds_empty_desc()}
        action={canEdit
          ? { label: m.settings_kds_add_station(), onclick: () => openSheet(null) }
          : null}
      />
    {:else}
      {#if (unassigned.data?.length ?? 0) > 0}
        {@const list = unassigned.data ?? []}
        <Alert tone="warning" title={m.settings_kds_unassigned_title({ count: list.length })}>
          {m.settings_kds_unassigned_body({ list: list.map((c) => `“${c.name}”`).join(', ') })}
        </Alert>
      {/if}

      <Section title={m.settings_u4o_kds_stations()} count={active.length}>
        <ul class="flex flex-col divide-y border-y" aria-label={m.settings_kds_list_aria()}>
          {#each active as station, index (station.id)}
            {@const cats = categoryNames(station)}
            <li class="flex min-h-14 flex-col justify-center gap-2 py-3">
              <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
                <span
                  class="size-3 shrink-0 rounded-full ring-1 ring-border"
                  style="background-color: {station.displayColor}"
                  aria-hidden="true"
                ></span>
                <div class="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
                  <span class="text-sm font-medium text-foreground">{station.name}</span>
                  <span
                    class="text-sm text-pretty {cats.length
                      ? 'text-muted-foreground'
                      : 'text-muted-foreground italic'}"
                  >
                    {cats.length ? cats.join(', ') : m.settings_kds_no_categories()}
                  </span>
                </div>
                {#if canEdit}
                  <div class="flex items-center gap-1">
                    <IconButton
                      icon="arrow-up"
                      label={m.settings_kds_move_up({ name: station.name })}
                      disabled={index === 0 || moving !== null}
                      onclick={() => move(index, -1)}
                    />
                    <IconButton
                      icon="arrow-down"
                      label={m.settings_kds_move_down({ name: station.name })}
                      disabled={index === active.length - 1 || moving !== null}
                      onclick={() => move(index, 1)}
                    />
                    <Button variant="ghost" size="sm" onclick={() => openSheet(station)}
                      >{m.common_edit()}</Button
                    >
                    <Button variant="ghost" size="sm" onclick={() => askDeactivate(station)}
                      >{m.settings_kds_deactivate()}</Button
                    >
                  </div>
                {/if}
              </div>
              {#if rowError?.id === station.id}
                <p class="text-sm font-medium text-destructive sm:pl-7" role="alert">
                  {rowError.text}
                </p>
              {/if}
            </li>
          {/each}
        </ul>
      </Section>
    {/if}

    {#if inactive.length > 0}
      <Section title={m.settings_kds_inactive()} count={inactive.length}>
        <ul class="flex flex-col divide-y border-y">
          {#each inactive as station (station.id)}
            <li class="flex min-h-14 flex-col justify-center gap-2 py-2">
              <div class="flex items-center gap-4">
                <span
                  class="size-3 shrink-0 rounded-full opacity-50 ring-1 ring-border"
                  style="background-color: {station.displayColor}"
                  aria-hidden="true"
                ></span>
                <span class="flex-1 text-sm text-muted-foreground">{station.name}</span>
                {#if canEdit}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onclick={() => reactivate(station)}>{m.settings_kds_reactivate()}</Button
                  >
                {/if}
              </div>
              {#if rowError?.id === station.id}
                <p class="text-sm font-medium text-destructive sm:pl-7" role="alert">
                  {rowError.text}
                </p>
              {/if}
            </li>
          {/each}
        </ul>
      </Section>
    {/if}

    <!-- Where the two kitchen settings live, so nobody builds a station for bottled water. -->
    <Section title={m.settings_u4o_kds_tips()}>
      <div class="flex max-w-2xl flex-col gap-3 text-sm leading-6 text-muted-foreground">
        <p>
          <RichText text={m.settings_kds_other_counter({ lead: slot('lead'), link: slot('link') })}>
            {#snippet part(name)}{#if name === 'lead'}<span class="font-medium text-foreground"
                  >{m.settings_kds_other_counter_lead()}</span
                >{:else}<a
                  href="{ws.tenant}/menu/categories"
                  class="inline-flex min-h-10 items-center font-medium text-foreground underline underline-offset-2"
                  >{m.settings_kds_menu_categories()}</a
                >{/if}{/snippet}
          </RichText>
        </p>
        <p>
          <RichText text={m.settings_kds_ready_body({ lead: slot('lead'), ready: slot('ready') })}>
            {#snippet part(name)}{#if name === 'lead'}<span class="font-medium text-foreground"
                  >{m.settings_kds_ready_lead()}</span
                >{:else}<span class="text-foreground">{m.settings_kds_ready_to_serve()}</span
                >{/if}{/snippet}
          </RichText>
        </p>
        <KitchenTabletHelp launchUrl="{page.url.origin}/launch/kds" />
      </div>
    </Section>
  {/if}
</div>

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
  title={m.settings_kds_deactivate_q({ name: confirming?.name ?? m.settings_kds_this_station() })}
  description={m.settings_kds_deactivate_desc()}
  confirmLabel={m.settings_kds_deactivate()}
  tone="destructive"
  {busy}
  onConfirm={deactivate}
/>
