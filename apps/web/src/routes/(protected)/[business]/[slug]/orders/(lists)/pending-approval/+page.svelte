<script lang="ts">
  import { toSectionState, toPresentedError } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, ErrorState, Icon, Skeleton, SoundGate } from '@ocopus/ui';
  import { approvals } from '$lib/orders/approvals.svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { canDecidePendingOrder } from '@ocopus/domain/browser';
  import ApprovalRow from '$lib/orders/ApprovalRow.svelte';
  import { approvalsQuery, getWorkspace, refreshLive } from '$lib/orders/workspace';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The approval queue (orders-kds-brief §6; ORD-FR-46..49). Every
   * `pending_approval` order from any source, paged on the server with
   * `total`, live through the workspace room. The first row opens so the
   * manager sees the items before deciding. A decided row leaves at once
   * (optimistic) and comes back if the call failed for another reason. The
   * alert sound and the reminder run app-wide for managers (`ApprovalAlerts`).
   */
  const w = getWorkspace();
  const o = $derived(w.page);
  const queryClient = useQueryClient();
  const now = useNow(15_000);
  const refresh = () => refreshLive(queryClient, o.businessId);
  const SIZE = 50;
  const pageIndex = $derived(Math.max(0, Number(page.url.searchParams.get('page') ?? '1') - 1) || 0);
  const list = createQuery(() => approvalsQuery(w, pageIndex, SIZE));
  const decided = new SvelteSet<string>();
  const rows = $derived((list.data?.orders ?? []).filter((x) => !decided.has(x.id)));
  const total = $derived(list.data?.total ?? 0);
  const pages = $derived(Math.max(1, Math.ceil(total / SIZE)));
  const section = $derived(toSectionState(list, { isEmpty: () => rows.length === 0 }));

  let opened = $state<string | null>(null);
  let touched = $state(false);
  const expandedId = $derived(touched ? opened : (rows[0]?.id ?? null));

  // A decided row stays hidden until the refetch no longer has it.
  $effect(() => {
    const ids = new Set((list.data?.orders ?? []).map((x) => x.id));
    for (const id of decided) if (!ids.has(id)) decided.delete(id);
  });
</script>

<svelte:head
  ><title
    >{m.orders_page_title_approval({
      label: m.orders_back_to_orders(),
      business: o.businessName,
    })}</title
  ></svelte:head
>

<div class="flex flex-col gap-4">
  <div class="flex flex-wrap items-baseline justify-between gap-3">
    <p class="text-sm text-muted-foreground">
      {#if o.access.approve}
        {m.orders_approval_lead_manager()}
      {:else}
        {m.orders_approval_lead_staff()}
      {/if}
    </p>
    {#if o.access.approve}
      <span class="flex items-center gap-2 text-[0.8125rem] text-muted-foreground">
        {#if approvals.sound === 'ready'}<span
            >{approvals.muted ? m.orders_approval_muted() : m.orders_approval_chime()}</span
          >{/if}
        <SoundGate state={approvals.sound} muted={approvals.muted} onEnable={() => approvals.unlock()} onToggleMute={() => approvals.toggleMute()} />
      </span>
    {/if}
    {#if list.data && total > SIZE}
      <p class="text-sm text-muted-foreground tabular-nums">
        {m.orders_range_of({
          from: Math.min(total, pageIndex * SIZE + 1),
          to: Math.min(total, (pageIndex + 1) * SIZE),
          total,
        })}
      </p>
    {/if}
  </div>

  {#if section.status === 'loading'}
    <div class="flex flex-col divide-y border-t" aria-busy="true">
      <span class="sr-only">{m.orders_approval_loading()}</span>
      {#each [0, 1, 2] as i (i)}
        <div class="flex items-center gap-4 py-4">
          <Skeleton class="size-11 rounded-lg" />
          <div class="flex flex-1 flex-col gap-2"><Skeleton class="h-5 w-44" /><Skeleton class="h-4 w-72" /></div>
          <Skeleton class="h-11 w-48" />
        </div>
      {/each}
    </div>
  {:else if section.status === 'error'}
    <ErrorState
      level={3}
      title={m.orders_approval_load_failed()}
      message={toPresentedError(list.error).message}
      onRetry={() => list.refetch()}
      class="items-start text-left"
    />
  {:else if section.status === 'forbidden'}
    <StateNotice
      icon="forbidden"
      title={m.orders_approval_forbidden_title()}
      body={m.orders_approval_forbidden_body()}
    />
  {:else if section.status === 'empty'}
    <StateNotice
      icon="approval"
      title={m.orders_approval_empty_title()}
      body={m.orders_approval_empty_body()}
    />
  {:else}
    <ul class="flex flex-col divide-y border-t">
      {#each rows as order (order.id)}
        <li>
          <ApprovalRow
            {order}
            href="{o.tenant}/orders/{order.id}"
            now={now.current}
            businessId={o.businessId}
            client={w.client}
            canDecide={o.access.approve && canDecidePendingOrder(o.access.role, order)}
            expanded={expandedId === order.id}
            onToggle={() => {
              touched = true;
              opened = expandedId === order.id ? null : order.id;
            }}
            onDecided={(id) => decided.add(id)}
            onChanged={refresh}
          />
        </li>
      {/each}
    </ul>
    {#if pages > 1}
      <nav aria-label={m.orders_pages()} class="flex items-center justify-end gap-2">
        <Button variant="outline" size="md" disabled={pageIndex === 0} onclick={() => goto(`?page=${pageIndex}`)}>
          <Icon name="chevron-left" />{m.orders_previous()}
        </Button>
        <span class="text-sm text-muted-foreground tabular-nums"
          >{m.orders_page_of({ page: pageIndex + 1, pages })}</span
        >
        <Button variant="outline" size="md" disabled={pageIndex + 1 >= pages} onclick={() => goto(`?page=${pageIndex + 2}`)}>
          {m.orders_next()}<Icon name="chevron-right" />
        </Button>
      </nav>
    {/if}
  {/if}
</div>
