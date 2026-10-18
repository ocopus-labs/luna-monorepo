<script lang="ts">
  import {
    fetchActiveOrders,
    fetchPosTables,
    mergeOrder,
    splitOrder,
    transferOrder,
    type OrderView,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    Checkbox,
    ErrorState,
    Field,
    RadioGroup,
    Sheet,
    Skeleton,
    TableTile,
    toast,
  } from '@ocopus/ui';
  import { SvelteSet } from 'svelte/reactivity';
  import { money } from '$lib/pos/money';
  import { classifyWrite } from '../errors';
  import { itemsSummary, placeLabel, shortNumber } from '../format';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Transfer, split and merge (orders-kds-brief §8.3; ORD-FR-42..45), in one
   * right sheet. Transfer and split pick a free or reserved table on the
   * till's table tiles; split first picks the lines (cancelled ones can't be
   * moved; picking all of them becomes a transfer). Merge (MANAGER+) lists
   * open orders without payments and says what happens to the other one.
   * Every outcome refetches both orders, the tables and the lists.
   */
  interface Props {
    open: boolean;
    mode: 'transfer' | 'split' | 'merge';
    order: OrderView;
    businessId: string;
    client: PolicyClient;
    onDone: (navigateTo: string | null) => void;
  }
  let {
    open = $bindable(false),
    mode = $bindable('transfer'),
    order,
    businessId,
    client,
    onDone,
  }: Props = $props();

  const tables = createQuery(() => ({
    queryKey: ['biz', businessId, 'orders', 'tables-for-move', order.id],
    queryFn: () => fetchPosTables(client, businessId, order.currency),
    enabled: open && mode !== 'merge',
    staleTime: 0,
  }));
  const others = createQuery(() => ({
    queryKey: ['biz', businessId, 'orders', 'merge-sources', order.id],
    queryFn: () => fetchActiveOrders(client, businessId),
    enabled: open && mode === 'merge',
    staleTime: 0,
  }));

  const picked = new SvelteSet<string>();
  let target = $state<string | null>(null);
  let source = $state<string>('');
  let busy = $state(false);

  $effect(() => {
    if (!open) return;
    picked.clear();
    target = null;
    source = '';
  });

  const movable = $derived(order.lines.filter((l) => l.status !== 'cancelled'));
  const allPicked = $derived(mode === 'split' && picked.size > 0 && picked.size === movable.length);
  const effective = $derived(allPicked ? 'transfer' : mode);
  const free = $derived(
    (tables.data ?? []).filter(
      (t) => t.id !== order.tableId && (t.status === 'available' || t.status === 'reserved'),
    ),
  );
  // Sources: open, not approval, not this one, and with nothing paid (Q54).
  const sources = $derived(
    (others.data ?? []).filter(
      (x) =>
        x.id !== order.id &&
        x.status !== 'pending_approval' &&
        x.paymentStatus === 'pending' &&
        x.balanceDueMinor === x.pricing.totalMinor,
    ),
  );
  const title = $derived(
    mode === 'transfer'
      ? m.orders_more_move_table()
      : mode === 'split'
        ? m.orders_more_split()
        : m.orders_move_title_merge(),
  );
  const ready = $derived(
    mode === 'merge' ? !!source : !!target && (mode === 'transfer' || picked.size > 0),
  );
  const actionLabel = $derived.by(() => {
    if (mode === 'merge') return m.orders_move_merge_orders();
    const t = free.find((x) => x.id === target);
    const name = t?.name ?? m.orders_move_table_fallback();
    return effective === 'transfer'
      ? m.orders_move_to({ table: name })
      : m.orders_move_n_to({ count: picked.size, table: name });
  });

  async function submit() {
    busy = true;
    try {
      if (mode === 'merge') {
        const merged = await mergeOrder(client, businessId, order.id, source);
        toast.success(m.orders_move_merged_into({ number: shortNumber(merged) }), {
          description: m.orders_move_merged_body(),
        });
        open = false;
        onDone(null);
      } else if (effective === 'transfer') {
        await transferOrder(client, businessId, order.id, target!);
        toast.success(m.orders_move_moved({ number: shortNumber(order) }));
        open = false;
        onDone(null);
      } else {
        const r = await splitOrder(client, businessId, order.id, [...picked], target!);
        toast.success(m.orders_move_split_done({ count: picked.size }));
        open = false;
        onDone(r.newOrderId);
      }
    } catch (e) {
      toast.error(m.orders_move_failed(), { description: classifyWrite(e).message });
      onDone(null);
    } finally {
      busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0">
    <Sheet.Header class="border-b px-6 pt-6 pb-4">
      <Sheet.Title>{title}</Sheet.Title>
      <Sheet.Description>
        {m.orders_move_subtitle({ number: shortNumber(order), place: placeLabel(order) })}
      </Sheet.Description>
    </Sheet.Header>
    <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
      {#if mode === 'split'}
        <fieldset class="flex flex-col gap-2">
          <legend class="mb-2 text-sm font-medium text-foreground"
            >{m.orders_move_items_to_move()}
            <span class="text-muted-foreground"
              >· {m.orders_move_picked_of({ picked: picked.size, total: movable.length })}</span
            ></legend
          >
          {#each movable as line (line.id)}
            <Field.Root orientation="horizontal" class="min-h-11 items-center">
              <Checkbox
                checked={picked.has(line.id)}
                onCheckedChange={(on: boolean) =>
                  on ? picked.add(line.id) : picked.delete(line.id)}
              />
              <Field.Label class="flex justify-between gap-3">
                <span>{line.quantity} × {line.name}</span>
                <span class="text-muted-foreground tabular-nums"
                  >{money(line.totalMinor, order.currency)}</span
                >
              </Field.Label>
            </Field.Root>
          {/each}
          {#if allPicked}
            <p class="text-[0.8125rem] text-muted-foreground">
              {m.orders_move_all_picked()}
            </p>
          {/if}
        </fieldset>
      {/if}

      {#if mode !== 'merge'}
        <div class="flex flex-col gap-3">
          <p class="text-sm font-medium text-foreground">{m.orders_move_table()}</p>
          {#if tables.isPending}
            <div class="grid grid-cols-3 gap-3">
              {#each [0, 1, 2] as i (i)}<Skeleton class="h-24 rounded-2xl" />{/each}
            </div>
          {:else if tables.isError}
            <ErrorState
              level={3}
              title={m.orders_move_tables_failed()}
              message={m.orders_check_connection()}
              onRetry={() => tables.refetch()}
              class="items-start text-left"
            />
          {:else if free.length === 0}
            <p class="text-sm text-muted-foreground">{m.orders_move_no_free()}</p>
          {:else}
            <div
              class="grid grid-cols-3 gap-3"
              role="group"
              aria-label={m.orders_move_free_tables()}
            >
              {#each free as t (t.id)}
                <TableTile
                  name={t.name}
                  status="free"
                  detail={t.status === 'reserved'
                    ? m.orders_move_reserved()
                    : m.orders_move_seats({ count: t.capacity })}
                  selected={target === t.id}
                  onclick={() => (target = t.id)}
                />
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        <div class="flex flex-col gap-3">
          <p class="text-sm text-muted-foreground">
            {m.orders_move_merge_hint()}
          </p>
          {#if others.isPending}
            <Skeleton class="h-32 w-full" />
          {:else if others.isError}
            <ErrorState
              level={3}
              title={m.orders_move_open_failed()}
              message={m.orders_check_connection()}
              onRetry={() => others.refetch()}
              class="items-start text-left"
            />
          {:else if sources.length === 0}
            <p class="text-sm text-muted-foreground">{m.orders_move_no_sources()}</p>
          {:else}
            <RadioGroup
              aria-label={m.orders_move_order_to_merge()}
              bind:value={source}
              options={sources.map((x) => ({
                value: x.id,
                label: `${shortNumber(x)} · ${placeLabel(x)}`,
                description: `${itemsSummary(x)} · ${money(x.pricing.totalMinor, x.currency)}`,
              }))}
            />
          {/if}
        </div>
      {/if}
    </div>
    <div class="flex gap-2 border-t px-6 py-4">
      <Button variant="outline" size="touch" class="flex-1" onclick={() => (open = false)}
        >{m.common_cancel()}</Button
      >
      <Button
        size="touch"
        class="flex-1"
        disabled={!ready || busy}
        aria-busy={busy}
        onclick={submit}
      >
        {busy ? m.common_working() : actionLabel}
      </Button>
    </div>
  </Sheet.Content>
</Sheet.Root>
