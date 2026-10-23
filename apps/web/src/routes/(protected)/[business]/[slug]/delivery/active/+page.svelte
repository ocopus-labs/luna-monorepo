<script lang="ts">
  import {
    DELIVERY_STAGES,
    callNumber,
    dedupeByOrder,
    deliveryColumns,
    setDeliveryStatus,
    switchDeliveryToPickup,
    type DeliveryBoardItem,
    type DeliveryStage,
  } from '@ocopus/client-core';
  import { createQuery, useNow } from '@ocopus/client-core/svelte';
  import { DELIVERY_LIMITS, isTerminalDeliveryStatus } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    ConfirmDialog,
    EmptyState,
    ErrorState,
    Field,
    IconButton,
    SegmentedControl,
    Sheet,
    Skeleton,
    Switch,
    Textarea,
    cn,
    toast,
  } from '@ocopus/ui';
  import AssignDialog from '$lib/delivery/AssignDialog.svelte';
  import DeliveryMap from '$lib/delivery/DeliveryMap.svelte';
  import DeliveryPanel from '$lib/delivery/DeliveryPanel.svelte';
  import DeliveryTicket from '$lib/delivery/DeliveryTicket.svelte';
  import {
    boardQuery,
    deliveryWriteMessage,
    getDeliveryWorkspace,
    refreshBoard,
    stageLabel,
    zonesQuery,
  } from '$lib/delivery/workspace';
  import { useMedia } from '$lib/tables/media.svelte';

  /**
   * The dispatch board (delivery-brief §3): stage columns Pending · Assigned
   * · Picked up · On the way · Done (last 12 h), dense tickets with one next
   * step, a details panel (a sheet below 1280 px, docked at 1280+ in place
   * of the map pane) and an optional map pane (1024+, on by default at
   * 1536+). Phones get a stage switcher over one list. Live on the business
   * room; every write refetches (no optimistic moves: one server truth).
   */
  const w = getDeliveryWorkspace();
  const p = $derived(w.page);
  const a = $derived(p.access);
  const now = useNow(30_000);
  const phone = useMedia('(max-width: 767px)');
  const wide = useMedia('(min-width: 1024px)');
  const desk = useMedia('(min-width: 1280px)');
  // The map starts on only where five columns still fit beside it.
  const roomy = useMedia('(min-width: 1536px)');

  const board = createQuery(() => boardQuery(w));
  const refresh = () => refreshBoard(w.queryClient, p.businessId);

  const columns = $derived(board.data ? deliveryColumns(board.data) : null);
  const activeCount = $derived(
    columns
      ? columns.needs_action.length +
          columns.pending.length +
          columns.assigned.length +
          columns.picked_up.length +
          columns.in_transit.length
      : 0,
  );
  // QA-5: "Needs action" shows only while something waits for a decision.
  const stages = $derived(
    DELIVERY_STAGES.filter((s) => s !== 'needs_action' || (columns?.needs_action.length ?? 0) > 0),
  );
  const all = $derived(columns ? DELIVERY_STAGES.flatMap((s) => columns[s]) : []);

  // A legacy duplicate row shows once (brief §3.2); say so in the console.
  $effect(() => {
    if (!board.data) return;
    const { duplicates } = dedupeByOrder(board.data.deliveries.filter((x) => !isTerminalDeliveryStatus(x.status)));
    if (duplicates.length > 0) console.warn('[delivery] duplicate delivery rows for orders', duplicates);
  });

  // Map pane: a toggle at 1024+, on by default at 1536+ (brief D4 said 1280;
  // at 1280 the pane left room for two of the five columns).
  let mapChoice = $state<boolean | null>(null);
  const mapOn = $derived(wide.matches && (mapChoice ?? roomy.matches));
  const zones = createQuery(() => ({ ...zonesQuery(w), enabled: a.zones.read && mapOn }));
  let hoverId = $state<string | null>(null);

  // QA-8 P3-3: the stage columns scroll sideways when they don't fit (800 px,
  // or beside the map): edge fades and arrow buttons say there's more.
  let columnsEl = $state<HTMLElement | null>(null);
  let canLeft = $state(false);
  let canRight = $state(false);
  function measureColumns() {
    const el = columnsEl;
    if (!el) return;
    canLeft = el.scrollLeft > 4;
    canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
  }
  function scrollColumns(dir: 1 | -1) {
    const el = columnsEl;
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: reduce ? 'auto' : 'smooth' });
  }
  $effect(() => {
    const el = columnsEl;
    if (!el) return;
    measureColumns();
    const ro = new ResizeObserver(measureColumns);
    ro.observe(el);
    el.addEventListener('scroll', measureColumns, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', measureColumns);
    };
  });

  // A stage column coming or going changes the scroll width, not the size.
  $effect(() => {
    void stages.length;
    queueMicrotask(measureColumns);
  });

  // Selection → the details panel.
  let selectedId = $state<string | null>(null);
  const selected = $derived(selectedId ? (all.find((d) => d.id === selectedId) ?? null) : null);
  let sheetOpen = $state(false);
  const docked = $derived(desk.matches && !!selected);
  function open(item: DeliveryBoardItem) {
    selectedId = item.id;
    if (!desk.matches) sheetOpen = true;
  }
  $effect(() => {
    if (!sheetOpen && !desk.matches) selectedId = null;
  });

  // Phones: one stage at a time.
  let stage = $state<DeliveryStage>('pending');
  const stageOptions = $derived(
    stages.map((s) => ({ value: s, label: stageLabel(s), count: columns ? columns[s].length : null })),
  );

  // Writes.
  const frozen = $derived(a.graceReadOnly || w.live.offline);
  let busy = $state<Record<string, boolean>>({});
  async function advance(item: DeliveryBoardItem, to: 'picked_up' | 'in_transit' | 'delivered') {
    if (to === 'delivered') {
      confirmFor = item;
      confirmKind = 'delivered';
      confirmOpen = true;
      return;
    }
    await move(item, to);
  }
  async function move(item: DeliveryBoardItem, to: 'picked_up' | 'in_transit' | 'delivered' | 'failed', reason?: string) {
    busy = { ...busy, [item.id]: true };
    try {
      await setDeliveryStatus(w.client, p.businessId, item.id, to, reason);
      const call = callNumber(item.order);
      toast.success(
        to === 'picked_up'
          ? m.dlv_moved_picked_up({ call })
          : to === 'in_transit'
            ? m.dlv_moved_on_the_way({ call })
            : to === 'delivered'
              ? m.dlv_moved_delivered({ call })
              : m.dlv_moved_failed({ call }),
      );
    } catch (e) {
      toast.error(m.dlv_move_failed(), { description: deliveryWriteMessage(e) });
    } finally {
      const { [item.id]: _done, ...rest } = busy;
      void _done;
      busy = rest;
      void refresh();
    }
  }

  // Confirm: Delivered, Mark failed (optional reason ≤ 200, D6).
  let confirmFor = $state<DeliveryBoardItem | null>(null);
  let confirmKind = $state<'delivered' | 'failed'>('delivered');
  let confirmOpen = $state(false);
  let failReason = $state('');
  function fail(item: DeliveryBoardItem) {
    confirmFor = item;
    confirmKind = 'failed';
    failReason = '';
    confirmOpen = true;
  }
  async function confirmMove() {
    const item = confirmFor;
    if (!item) return;
    confirmOpen = false;
    await move(item, confirmKind, confirmKind === 'failed' ? failReason : undefined);
  }

  // QA-5: a failed delivery: the customer collects it (MANAGER+).
  let pickupFor = $state<DeliveryBoardItem | null>(null);
  let pickupOpen = $state(false);
  function pickup(item: DeliveryBoardItem) {
    pickupFor = item;
    pickupOpen = true;
  }
  async function confirmPickup() {
    const item = pickupFor;
    if (!item) return;
    pickupOpen = false;
    busy = { ...busy, [item.id]: true };
    try {
      await switchDeliveryToPickup(w.client, p.businessId, item.id);
      toast.success(m.dlv_pickup_toast({ call: callNumber(item.order) }));
    } catch (e) {
      toast.error(m.dlv_move_failed(), { description: deliveryWriteMessage(e) });
    } finally {
      const { [item.id]: _done, ...rest } = busy;
      void _done;
      busy = rest;
      void refresh();
    }
  }

  // Assign / Reassign / Send again (MANAGER+).
  let assignFor = $state<DeliveryBoardItem | null>(null);
  let assignMode = $state<'assign' | 'reassign' | 'retry'>('assign');
  let assignOpen = $state(false);
  function assign(item: DeliveryBoardItem) {
    assignFor = item;
    assignMode = 'assign';
    assignOpen = true;
  }
  function reassign(item: DeliveryBoardItem) {
    assignFor = item;
    assignMode = 'reassign';
    assignOpen = true;
  }
  function retry(item: DeliveryBoardItem) {
    assignFor = item;
    assignMode = 'retry';
    assignOpen = true;
  }
</script>

{#snippet ticket(item: DeliveryBoardItem)}
  <DeliveryTicket
    {item}
    access={a}
    currency={p.currency}
    timezone={p.timezone}
    now={now.current}
    selected={selectedId === item.id}
    busy={!!busy[item.id]}
    {frozen}
    onOpen={open}
    onAssign={assign}
    onAdvance={advance}
    onHover={(id) => (hoverId = id)}
  />
{/snippet}

{#snippet panel(item: DeliveryBoardItem)}
  <DeliveryPanel
    {item}
    {w}
    busy={!!busy[item.id]}
    {frozen}
    onAssign={assign}
    onReassign={reassign}
    onAdvance={advance}
    onFail={fail}
    onRetry={retry}
    onPickup={pickup}
    onChanged={refresh}
  />
{/snippet}

<div class="flex flex-col gap-4 pb-24 lg:pb-8">
  <div class="flex flex-wrap items-center gap-3">
    <p class="text-[0.9375rem] text-muted-foreground tabular-nums" aria-live="polite">
      {#if columns}
        {activeCount === 0 ? m.dlv_board_none_active() : m.dlv_board_summary({ count: String(activeCount), pending: String(columns.pending.length) })}
      {:else}&nbsp;{/if}
    </p>
    <div class="ml-auto flex items-center gap-2">
      {#if wide.matches}
        <Field.Root orientation="horizontal" class="items-center gap-2">
          <Field.Label class="text-[0.875rem] font-normal text-muted-foreground">{m.dlv_board_map()}</Field.Label>
          <Switch checked={mapOn} onCheckedChange={(v) => (mapChoice = v === true)} />
        </Field.Root>
      {/if}
      <IconButton
        icon="refresh"
        label={m.dlv_board_refresh()}
        variant="ghost"
        onclick={() => board.refetch()}
        disabled={board.isFetching}
      />
    </div>
  </div>

  {#if board.isPending}
    <div class="grid auto-cols-[minmax(15rem,1fr)] grid-flow-col gap-4 overflow-hidden" aria-busy="true">
      <span class="sr-only">{m.dlv_board_loading()}</span>
      {#each [3, 2, 2, 1, 2] as n, i (i)}
        <div class="flex flex-col gap-3">
          <Skeleton class="h-5 w-24" />
          {#each Array.from({ length: n }) as _, j (j)}
            <div class="flex flex-col gap-2 rounded-2xl border p-3.5">
              <div class="flex justify-between"><Skeleton class="h-5 w-12" /><Skeleton class="h-4 w-10" /></div>
              <Skeleton class="h-4 w-32" />
              <Skeleton class="h-4 w-full" />
              <Skeleton class="mt-1 h-11 w-full" />
            </div>
          {/each}
        </div>
      {/each}
    </div>
  {:else if board.isError && !board.data}
    <ErrorState
      title={m.dlv_board_load_failed()}
      message={deliveryWriteMessage(board.error)}
      onRetry={() => board.refetch()}
      retrying={board.isFetching}
      class="items-start text-left"
    />
  {:else if columns}
    {#if activeCount === 0}
      <EmptyState
        icon="delivery"
        align="start"
        title={m.dlv_board_empty_title()}
        description={m.dlv_board_empty_body()}
      />
    {/if}

    {#if phone.matches}
      {#if activeCount > 0 || columns.done.length > 0}
        <SegmentedControl
          options={stageOptions}
          bind:value={() => stage, (v) => (stage = v as DeliveryStage)}
          aria-label={m.dlv_board_stages()}
          size="touch"
          block
        />
        <ul class="flex flex-col gap-3" aria-label={stageLabel(stage)}>
          {#each columns[stage] as item (item.id)}
            <li>{@render ticket(item)}</li>
          {:else}
            <li class="py-6 text-center text-[0.875rem] text-muted-foreground">{m.dlv_column_none()}</li>
          {/each}
        </ul>
      {/if}
    {:else}
      <div class={cn('flex min-h-0 gap-4', !(activeCount > 0 || columns.done.length > 0) && 'hidden')}>
        <div class="min-w-0 flex-1">
          {#if canLeft || canRight}
            <!-- Above the columns, so they never cover a stage heading. -->
            <div class="mb-2 flex justify-end gap-2">
              <IconButton
                icon="chevron-left"
                label={m.dlv_board_scroll_prev()}
                variant="outline"
                class="rounded-full"
                disabled={!canLeft}
                data-testid="delivery-columns-prev"
                onclick={() => scrollColumns(-1)}
              />
              <IconButton
                icon="chevron-right"
                label={m.dlv_board_scroll_next()}
                variant="outline"
                class="rounded-full"
                disabled={!canRight}
                data-testid="delivery-columns-next"
                onclick={() => scrollColumns(1)}
              />
            </div>
          {/if}
          <div class="relative">
            <div
              bind:this={columnsEl}
              class="grid snap-x snap-mandatory auto-cols-[minmax(13rem,1fr)] grid-flow-col gap-4 overflow-x-auto pb-2"
              data-testid="delivery-columns"
            >
              {#each stages as s (s)}
                {@const list = columns[s]}
                <section class="flex min-w-0 snap-start flex-col gap-3" aria-labelledby="col-{s}" data-stage={s}>
                  <h2 id="col-{s}" class="flex items-baseline gap-2 border-b pb-2 text-[0.9375rem] font-semibold text-foreground">
                    {stageLabel(s)}
                    <span class="text-[0.8125rem] font-normal text-muted-foreground tabular-nums">{list.length}</span>
                    {#if s === 'done'}<span class="ml-auto text-[0.75rem] font-normal text-muted-foreground">{m.dlv_column_done_hint()}</span>{/if}
                  </h2>
                  <ul class="flex flex-col gap-3">
                    {#each list as item (item.id)}
                      <li>{@render ticket(item)}</li>
                    {:else}
                      <li class="text-[0.875rem] text-muted-foreground">{m.dlv_column_none()}</li>
                    {/each}
                  </ul>
                </section>
              {/each}
            </div>
            {#if canLeft}
              <div
                class="pointer-events-none absolute inset-y-0 left-0 w-12 bg-linear-to-r from-background to-transparent"
                aria-hidden="true"
              ></div>
            {/if}
            {#if canRight}
              <div
                class="pointer-events-none absolute inset-y-0 right-0 w-12 bg-linear-to-l from-background to-transparent"
                aria-hidden="true"
              ></div>
            {/if}
          </div>
        </div>

        {#if docked && selected}
          <aside
            class="sticky top-4 flex max-h-[calc(100dvh-8rem)] w-[24rem] shrink-0 flex-col overflow-y-auto rounded-2xl border bg-card p-5"
            aria-label={m.dlv_panel_label()}
          >
            <div class="relative">
              <IconButton
                icon="close"
                label={m.common_close()}
                variant="ghost"
                class="absolute -top-2 -right-2"
                onclick={() => (selectedId = null)}
              />
              {@render panel(selected)}
            </div>
          </aside>
        {:else if mapOn}
          <aside class="sticky top-4 flex w-[22rem] shrink-0 flex-col xl:w-[26rem]" aria-label={m.dlv_map_label()}>
            <DeliveryMap
              items={all.filter((d) => d.stage !== 'done')}
              zones={zones.data ?? []}
              outlet={p.outlet}
              {selectedId}
              {hoverId}
              onSelect={open}
              class="h-[min(36rem,calc(100dvh-12rem))]"
            />
          </aside>
        {/if}
      </div>
    {/if}
    {#if board.isError}
      <p class="text-[0.8125rem] text-warning-soft-foreground">{m.dlv_board_refresh_failed()}</p>
    {/if}
  {/if}
</div>

{#if !desk.matches}
  <Sheet.Root bind:open={sheetOpen}>
    <Sheet.Content side={phone.matches ? 'bottom' : 'right'} class={phone.matches ? 'h-[calc(100dvh-1rem)]' : 'w-[min(26rem,100%)]'}>
      <Sheet.Title class="sr-only">{m.dlv_panel_label()}</Sheet.Title>
      {#if selected}{@render panel(selected)}{/if}
    </Sheet.Content>
  </Sheet.Root>
{/if}

<AssignDialog bind:open={assignOpen} item={assignFor} mode={assignMode} {w} onDone={refresh} />

<ConfirmDialog
  bind:open={pickupOpen}
  title={pickupFor ? m.dlv_pickup_title({ call: callNumber(pickupFor.order) }) : ''}
  description={m.dlv_pickup_body()}
  confirmLabel={m.dlv_action_pickup()}
  onConfirm={confirmPickup}
/>

<ConfirmDialog
  bind:open={confirmOpen}
  title={confirmFor
    ? confirmKind === 'delivered'
      ? m.dlv_confirm_delivered_title({ call: callNumber(confirmFor.order) })
      : m.dlv_confirm_failed_title({ call: callNumber(confirmFor.order) })
    : ''}
  description={confirmKind === 'delivered' ? m.dlv_confirm_delivered_body() : m.dlv_confirm_failed_body()}
  confirmLabel={confirmKind === 'delivered' ? m.dlv_action_delivered() : m.dlv_action_fail()}
  tone={confirmKind === 'failed' ? 'destructive' : 'primary'}
  onConfirm={confirmMove}
>
  {#if confirmKind === 'failed'}
    <Field.Root>
      <Field.Label>{m.dlv_fail_reason()}</Field.Label>
      <Textarea bind:value={failReason} maxlength={DELIVERY_LIMITS.reasonMax} rows={3} />
      <Field.Description>{m.dlv_fail_reason_hint()}</Field.Description>
    </Field.Root>
  {/if}
</ConfirmDialog>

