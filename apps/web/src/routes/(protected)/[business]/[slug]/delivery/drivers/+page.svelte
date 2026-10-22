<script lang="ts">
  import {
    driverStats,
    formatDriverPhone,
    toPresentedError,
    updateDeliveryDriver,
    type DeliveryDriver,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    ConfirmDialog,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    Input,
    SegmentedControl,
    Skeleton,
    StatStrip,
    Switch,
    cn,
    toast,
  } from '@ocopus/ui';
  import DriverSheet from '$lib/delivery/DriverSheet.svelte';
  import { driversQuery, getDeliveryWorkspace, refreshDrivers, vehicleWord } from '$lib/delivery/workspace';

  /**
   * The driver roster (delivery-brief §4): a stats strip, search and an
   * availability filter, then plain rows. MANAGER+ add, edit and switch a
   * driver off; availability is the server's (D3). Switching off a busy
   * driver asks first: their delivery stays with them.
   */
  const w = getDeliveryWorkspace();
  const p = $derived(w.page);
  const a = $derived(p.access);
  const drivers = createQuery(() => driversQuery(w));
  const refresh = () => refreshDrivers(w.queryClient, p.businessId);

  let search = $state('');
  let filter = $state<'all' | 'available' | 'busy' | 'offline'>('all');
  let showInactive = $state(false);

  const stats = $derived(drivers.data ? driverStats(drivers.data) : null);
  const statItems = $derived([
    { id: 'total', label: m.dlv_drivers_total(), value: stats ? String(stats.total) : null, loading: !stats },
    { id: 'active', label: m.dlv_drivers_active(), value: stats ? String(stats.active) : null, loading: !stats },
    { id: 'available', label: m.dlv_drivers_available(), value: stats ? String(stats.available) : null, loading: !stats },
    { id: 'busy', label: m.dlv_drivers_busy(), value: stats ? String(stats.busy) : null, loading: !stats },
    { id: 'offline', label: m.dlv_drivers_offline(), value: stats ? String(stats.offline) : null, loading: !stats },
  ]);
  const filterOptions = $derived([
    { value: 'all', label: m.common_all() },
    { value: 'available', label: m.dlv_drivers_available() },
    { value: 'busy', label: m.dlv_drivers_busy() },
    { value: 'offline', label: m.dlv_drivers_offline() },
  ]);

  const rows = $derived.by(() => {
    const q = search.trim().toLowerCase();
    const digits = q.replace(/\D/g, '');
    return (drivers.data ?? []).filter(
      (d) =>
        (showInactive || d.isActive) &&
        (filter === 'all' || d.status === filter) &&
        (!q || d.name.toLowerCase().includes(q) || (digits.length > 0 && d.phone.includes(digits))),
    );
  });

  const writes = $derived(!a.graceReadOnly);
  let sheetOpen = $state(false);
  let editing = $state<DeliveryDriver | null>(null);
  function add() {
    editing = null;
    sheetOpen = true;
  }
  function edit(d: DeliveryDriver) {
    editing = d;
    sheetOpen = true;
  }

  let toggling = $state<Record<string, boolean>>({});
  let busyConfirm = $state<DeliveryDriver | null>(null);
  let busyConfirmOpen = $state(false);
  function setActive(d: DeliveryDriver, on: boolean) {
    if (!on && d.status === 'busy') {
      busyConfirm = d;
      busyConfirmOpen = true;
      return;
    }
    void apply(d, on);
  }
  async function apply(d: DeliveryDriver, on: boolean) {
    toggling = { ...toggling, [d.id]: true };
    try {
      await updateDeliveryDriver(w.client, p.businessId, d.id, { isActive: on });
      toast.success(on ? m.dlv_driver_on({ name: d.name }) : m.dlv_driver_off({ name: d.name }));
    } catch (e) {
      toast.error(m.dlv_driver_update_failed(), { description: toPresentedError(e).message });
    } finally {
      const { [d.id]: _x, ...rest } = toggling;
      void _x;
      toggling = rest;
      void refresh();
    }
  }

  const DOT: Record<DeliveryDriver['status'], string> = {
    available: 'bg-success',
    busy: 'bg-warning',
    offline: 'bg-muted-foreground/50',
  };
  const word = (s: DeliveryDriver['status']) =>
    s === 'available' ? m.dlv_drivers_available() : s === 'busy' ? m.dlv_drivers_busy() : m.dlv_drivers_offline();
</script>

<div class="flex flex-col gap-5 pb-24 lg:pb-8">
  <StatStrip stats={statItems} />

  <div class="flex flex-wrap items-end gap-3">
    <Field.Root class="w-full sm:w-72">
      <Field.Label class="sr-only">{m.dlv_drivers_search()}</Field.Label>
      <Input bind:value={search} placeholder={m.dlv_drivers_search()} type="search" />
    </Field.Root>
    <SegmentedControl
      options={filterOptions}
      bind:value={() => filter, (v) => (filter = v as typeof filter)}
      aria-label={m.dlv_drivers_filter()}
    />
    <Field.Root orientation="horizontal" class="items-center gap-2">
      <Switch bind:checked={showInactive} />
      <Field.Label class="font-normal">{m.dlv_drivers_show_inactive()}</Field.Label>
    </Field.Root>
    {#if a.drivers.create}
      <Button class="ml-auto" onclick={add} disabled={!writes}>
        <Icon name="plus" size={16} />
        {m.dlv_driver_add()}
      </Button>
    {/if}
  </div>

  {#if drivers.isPending}
    <div class="flex flex-col divide-y border-y" aria-busy="true">
      <span class="sr-only">{m.dlv_drivers_loading()}</span>
      {#each [0, 1, 2, 3] as i (i)}
        <div class="flex items-center gap-4 py-4">
          <Skeleton class="h-5 w-40" /><Skeleton class="h-5 w-32" /><Skeleton class="h-5 w-20" /><Skeleton
            class="ml-auto h-6 w-24"
          />
        </div>
      {/each}
    </div>
  {:else if drivers.isError && !drivers.data}
    <ErrorState
      title={m.dlv_drivers_load_failed()}
      message={toPresentedError(drivers.error).message}
      onRetry={() => drivers.refetch()}
      retrying={drivers.isFetching}
      class="items-start text-left"
    />
  {:else if (drivers.data ?? []).length === 0}
    <EmptyState icon="delivery" align="start" title={m.dlv_drivers_empty_title()} description={m.dlv_drivers_empty_body()}>
      {#snippet actions()}
        {#if a.drivers.create}
          <Button onclick={add} disabled={!writes}><Icon name="plus" size={16} /> {m.dlv_driver_add()}</Button>
        {/if}
      {/snippet}
    </EmptyState>
  {:else if rows.length === 0}
    <EmptyState icon="search" align="start" title={m.dlv_drivers_no_match()} description={m.dlv_drivers_no_match_body()} />
  {:else}
    <ul class="divide-y border-y" aria-label={m.dlv_tab_drivers()} data-testid="driver-rows">
      {#each rows as d (d.id)}
        <li class={cn('flex flex-wrap items-center gap-x-5 gap-y-2 py-3.5', !d.isActive && 'opacity-60')} data-driver={d.id}>
          <span class="flex min-w-0 flex-1 basis-48 flex-col">
            <span class="truncate text-[1rem] font-semibold text-foreground">{d.name}</span>
            <span class="text-[0.8125rem] text-muted-foreground tabular-nums"
              >{formatDriverPhone(d.phone)}{#if d.vehicleType}
                · {vehicleWord(d.vehicleType)}{/if}</span
            >
          </span>
          <span class="flex items-center gap-2 text-[0.875rem] text-foreground">
            <span class={cn('size-2 rounded-full', DOT[d.status])} aria-hidden="true"></span>
            {word(d.status)}
          </span>
          {#if a.drivers.edit}
            <span class="flex items-center gap-2">
              <Switch
                checked={d.isActive}
                onCheckedChange={(v) => setActive(d, v === true)}
                disabled={!writes || !!toggling[d.id]}
                aria-label={m.dlv_driver_active_label({ name: d.name })}
              />
              <Button variant="ghost" size="sm" onclick={() => edit(d)} disabled={!writes}
                >{m.common_edit()}<span class="sr-only"> {d.name}</span></Button
              >
            </span>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>

<DriverSheet bind:open={sheetOpen} driver={editing} {w} onSaved={refresh} />

<ConfirmDialog
  bind:open={busyConfirmOpen}
  title={m.dlv_driver_off_busy_title({ name: busyConfirm?.name ?? '' })}
  description={m.dlv_driver_off_busy_body({ name: busyConfirm?.name ?? '' })}
  confirmLabel={m.dlv_driver_off_confirm()}
  onConfirm={() => {
    busyConfirmOpen = false;
    if (busyConfirm) void apply(busyConfirm, false);
  }}
/>
