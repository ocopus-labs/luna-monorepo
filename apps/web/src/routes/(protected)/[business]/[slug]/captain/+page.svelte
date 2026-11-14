<script lang="ts">
  import {
    fetchOrders,
    fetchPosTablesRaw,
    ordersKeys,
    posKeys,
    posTablesSelect,
    shortOrderNumber,
    toSectionState,
    type PosTable,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import { canDecidePendingOrder } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    ConnectionIndicator,
    Dialog,
    Icon,
    SegmentedControl,
    Skeleton,
    TableTile,
    cn,
  } from '@ocopus/ui';
  import { SvelteSet } from 'svelte/reactivity';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { persisted } from '$lib/local/persisted';
  import {
    elapsedLabel,
    floorAction,
    floorSections,
    floorStatus,
    minutesSeated,
    tillForRound,
    tillForTable,
  } from '$lib/captain/floor';
  import ApprovalRow from '$lib/orders/ApprovalRow.svelte';
  import { money } from '$lib/pos/money';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { useFloorLive } from '$lib/tables/live.svelte';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import type { PageProps } from './$types';
  import { waitingOrderBadge } from '$lib/tables/waiting-badge';

  /**
   * Captain (NAT-04, native-apps-brief §2.1): the waiter's phone. Table
   * first: the floor as tiles, a free table opens the till for it (dine-in,
   * that table), a table with an open order offers a round. After the send
   * the till brings the waiter back here. A second tab holds the QR orders
   * waiting to be accepted, for roles that may accept them. Same reads as
   * the till and the approval queue, live over the floor room.
   */
  let { data }: PageProps = $props();
  const c = $derived(data.captain);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const now = useNow(30_000);
  const WARN_AFTER = 60;

  // The till's table key (class A, read-layer-brief §3): the raw DTO is
  // shared with the POS and parsed here.
  const tables = createQuery(() =>
    persisted(
      {
        queryKey: posKeys.tables(c?.businessId ?? ''),
        queryFn: () => fetchPosTablesRaw(client, c!.businessId),
        select: posTablesSelect(c?.currency ?? 'INR'),
        enabled: !!c?.allowed,
        staleTime: 0,
        refetchInterval: 30_000,
        refetchOnWindowFocus: true,
      },
      queryClient,
    ),
  );
  const QUEUE_SIZE = 50;
  const queue = createQuery(() => ({
    queryKey: ordersKeys.approvals(c?.businessId ?? '', 0, QUEUE_SIZE),
    queryFn: () =>
      fetchOrders(
        client,
        c!.businessId,
        { status: 'pending_approval', limit: QUEUE_SIZE, offset: 0 },
        c!.timezone,
      ),
    enabled: !!c?.allowed && !!c?.approve,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  }));

  function refresh() {
    if (!c) return;
    void queryClient.invalidateQueries({ queryKey: posKeys.tables(c.businessId) });
    // Only the approval queue (perf-plan §2.4): the floor event can't move other orders views here.
    if (c.approve) {
      void queryClient.invalidateQueries({
        queryKey: ['biz', c.businessId, 'orders', 'approvals'],
      });
    }
  }
  const live = useFloorLive(() => (c?.allowed ? c.businessId : null), refresh);

  let tab = $state<'tables' | 'qr'>(page.url.searchParams.get('tab') === 'qr' ? 'qr' : 'tables');
  let section = $state<string | null>(null);
  const list = $derived(tables.data ?? []);
  const sections = $derived(floorSections(list));
  const free = $derived(list.filter((t) => t.status === 'available').length);
  const tablesState = $derived(toSectionState(tables, { isEmpty: () => list.length === 0 }));

  const decided = new SvelteSet<string>();
  const waiting = $derived((queue.data?.orders ?? []).filter((o) => !decided.has(o.id)));
  const waitingCount = $derived(
    queue.data ? Math.max(0, (queue.data.total ?? waiting.length) - decided.size) : null,
  );
  const queueState = $derived(toSectionState(queue, { isEmpty: () => waiting.length === 0 }));
  let opened = $state<string | null>(null);
  $effect(() => {
    const ids = new Set((queue.data?.orders ?? []).map((o) => o.id));
    for (const id of decided) if (!ids.has(id)) decided.delete(id);
  });

  let picked = $state<PosTable | null>(null);
  let sheetOpen = $state(false);

  function tap(t: PosTable) {
    if (!c) return;
    const action = floorAction(t);
    if (action.kind === 'order') void goto(tillForTable(c.tenant, action.tableId));
    else if (action.kind === 'open' || action.kind === 'start') {
      picked = action.table;
      sheetOpen = true;
    }
  }

  function detail(t: PosTable): string {
    const st = floorStatus(t);
    if (st === 'free') return m.captain_seats({ count: t.capacity });
    if (st === 'occupied') {
      if (t.session?.totalMinor != null && c) return money(t.session.totalMinor, c.currency);
      return t.session ? m.captain_items({ count: t.session.itemCount }) : m.captain_no_order_yet();
    }
    if (st === 'reserved') return m.captain_reserved();
    return m.tables_status_out_of_service();
  }
</script>

<svelte:head
  ><title>{c ? m.captain_page_title({ business: c.businessName }) : m.captain_floor()}</title
  ></svelte:head
>

{#if !c}
  <!-- The tenant layout renders the business state. -->
{:else if !c.allowed}
  <StateNotice
    icon="tables"
    title={m.captain_closed_title()}
    body={c.reason === 'feature_disabled' || c.reason === 'feature_unavailable_for_type'
      ? c.canEnableFeature
        ? m.captain_closed_owner()
        : m.captain_closed_staff()
      : m.captain_closed_role()}
    href={c.canEnableFeature ? `${c.tenant}/settings/features` : `${c.tenant}/dashboard`}
    action={c.canEnableFeature ? m.captain_open_settings() : m.captain_go_home()}
  />
{:else}
  <div class="flex flex-col gap-4 pb-4">
    <header class="flex flex-col gap-3">
      <div class="flex items-center justify-between gap-3">
        <div class="flex min-w-0 flex-col">
          <h1 class="text-[1.375rem] leading-7 font-semibold tracking-[-0.02em] text-foreground">
            {m.captain_floor()}
          </h1>
          <p class="text-sm text-muted-foreground tabular-nums">
            {#if tables.data}{m.captain_free_of({ free, total: list.length })}{:else}&nbsp;{/if}
          </p>
        </div>
        <ConnectionIndicator state={live.indicator} pollSeconds={30} compact class="shrink-0" />
      </div>
      {#if c.approve}
        <SegmentedControl
          size="touch"
          block
          aria-label={m.captain_tab_label()}
          value={tab}
          onValueChange={(v) => (tab = v === 'qr' ? 'qr' : 'tables')}
          options={[
            { value: 'tables', label: m.nav_tables(), icon: 'tables' },
            { value: 'qr', label: m.captain_qr_orders(), icon: 'qr', count: waitingCount || null },
          ]}
        />
      {/if}
    </header>

    {#if tab === 'tables' || !c.approve}
      {#if sections.length > 1}
        <div
          class="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0"
          role="group"
          aria-label={m.captain_sections()}
        >
          <Button
            variant="outline"
            class={cn(
              'h-12 shrink-0 rounded-full px-4 shadow-none',
              section === null && 'border-transparent bg-accent text-accent-foreground',
            )}
            aria-pressed={section === null}
            onclick={() => (section = null)}
          >
            {m.common_all()}
            <span class="text-xs text-muted-foreground tabular-nums">{list.length}</span>
          </Button>
          {#each sections as s (s)}
            <Button
              variant="outline"
              class={cn(
                'h-12 shrink-0 rounded-full px-4 shadow-none',
                section === s && 'border-transparent bg-accent text-accent-foreground',
              )}
              aria-pressed={section === s}
              onclick={() => (section = s)}
            >
              {s || m.captain_section_other()}
              <span class="text-xs text-muted-foreground tabular-nums"
                >{list.filter((t) => (t.section ?? '') === s).length}</span
              >
            </Button>
          {/each}
        </div>
      {/if}

      <SectionView
        state={tablesState}
        noun={m.captain_noun_tables()}
        onRetry={() => tables.refetch()}
        retrying={tables.isRefetching}
        featureHref={c.canEnableFeature ? `${c.tenant}/settings/features` : null}
        featureLabel="Tables"
      >
        {#snippet loading()}
          <div class="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-3">
            {#each Array.from({ length: 12 }, (_, i) => i) as i (i)}<Skeleton
                class="h-24 rounded-2xl"
              />{/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <StateNotice
            icon="floor-plan"
            title={m.captain_no_tables_title()}
            body={m.captain_no_tables_body()}
            href="{c.tenant}/pos"
            action={m.captain_open_till()}
          />
        {/snippet}
        {#snippet data(rows)}
          <div class="flex flex-col gap-4">
            <div class="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-3">
              {#each rows.filter((t) => section === null || (t.section ?? '') === section) as t (t.id)}
                {@const st = floorStatus(t)}
                {@const mins = minutesSeated(t, now.current)}
                <TableTile
                  name={t.name}
                  status={st}
                  detail={detail(t)}
                  elapsed={st === 'occupied' ? elapsedLabel(mins) : null}
                  warn={mins !== null && mins >= WARN_AFTER}
                  call={waitingOrderBadge(t.awaitingApproval)}
                  selected={sheetOpen && picked?.id === t.id}
                  onclick={() => tap(t)}
                />
              {/each}
            </div>
            <p class="text-[0.8125rem] leading-5 text-muted-foreground">
              {m.captain_tap_hint()}
            </p>
          </div>
        {/snippet}
      </SectionView>
    {:else}
      <SectionView
        state={queueState}
        noun={m.captain_noun_qr_orders()}
        onRetry={() => queue.refetch()}
        retrying={queue.isRefetching}
      >
        {#snippet loading()}
          <div class="flex flex-col divide-y border-y">
            {#each [0, 1, 2] as i (i)}
              <div class="flex items-center gap-3 py-4">
                <Skeleton class="size-11 rounded-lg" />
                <div class="flex flex-1 flex-col gap-2">
                  <Skeleton class="h-5 w-32" /><Skeleton class="h-4 w-48" />
                </div>
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <StateNotice icon="qr" title={m.captain_no_qr_title()} body={m.captain_no_qr_body()} />
        {/snippet}
        {#snippet data()}
          <ul class="flex flex-col divide-y border-y">
            {#each waiting as order (order.id)}
              <li>
                <ApprovalRow
                  {order}
                  href="{c.tenant}/orders/{order.id}"
                  now={now.current}
                  businessId={c.businessId}
                  {client}
                  canDecide={canDecidePendingOrder(c.role, order)}
                  expanded={opened === order.id}
                  compact
                  localNames
                  onToggle={() => (opened = opened === order.id ? null : order.id)}
                  onDecided={(id) => {
                    decided.add(id);
                    refresh();
                    void queryClient.invalidateQueries({
                      queryKey: ordersKeys.counts(c.businessId),
                    });
                  }}
                  onChanged={refresh}
                />
              </li>
            {/each}
          </ul>
        {/snippet}
      </SectionView>
    {/if}
  </div>

  <Dialog.Root bind:open={sheetOpen}>
    <Dialog.Content class="max-w-md">
      {#if picked}
        {@const s = picked.session}
        {@const mins = minutesSeated(picked, now.current)}
        <Dialog.Header>
          <Dialog.Title>
            {#if s}<RichText
                text={m.captain_table_order({ table: picked.name, number: slot('number') })}
                >{#snippet part()}<span class="font-mono">{shortOrderNumber(s.orderNumber)}</span
                  >{/snippet}</RichText
              >{:else}{picked.name}{/if}
          </Dialog.Title>
          <Dialog.Description>
            {#if s}
              {[
                m.captain_items({ count: s.itemCount }),
                mins !== null ? m.captain_seated_for({ elapsed: elapsedLabel(mins) ?? '' }) : null,
                s.totalMinor != null ? money(s.totalMinor, c.currency) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            {:else}
              {floorStatus(picked) === 'reserved'
                ? m.captain_reserved_no_order()
                : m.captain_seated_no_order()}
            {/if}
          </Dialog.Description>
        </Dialog.Header>
        <div class="flex flex-col gap-3">
          {#if s && c.addRounds}
            <Button size="lg" block href={tillForRound(c.tenant, s.orderId)}>
              <Icon name="plus" size={20} />{m.captain_add_round()}
            </Button>
          {:else if !s}
            <Button size="lg" block href={tillForTable(c.tenant, picked.id)}>
              <Icon name="plus" size={20} />{m.captain_start_order()}
            </Button>
          {/if}
          {#if s && c.ordersRead}
            <Button size="lg" variant="outline" block href="{c.tenant}/orders/{s.orderId}">
              <Icon name="orders" size={20} />{m.captain_open_order()}
            </Button>
          {/if}
        </div>
      {/if}
    </Dialog.Content>
  </Dialog.Root>
{/if}
