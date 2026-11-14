<script lang="ts" module>
  export interface GridLine {
    catalogItemId: string;
    variantId: string | null;
    name: string;
    qty: string;
  }
</script>

<script lang="ts">
  import {
    fetchPoCatalogGrid,
    toMilli,
    toPresentedError,
    type PoCatalogGrid,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Alert, Button, Dialog, Field, Input, Skeleton, Table } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * RX-10: a product's size × colour grid for a transfer (the RX-03 PO grid,
   * quantities only, no price). Sending, a variant must be linked to one
   * stock item here; asking another outlet for stock, any variant can be
   * asked for (the sending outlet resolves its own stock link).
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    itemId: string | null;
    /** `send`: only variants linked to stock here. */
    mode: 'send' | 'request';
    onAdd: (lines: GridLine[]) => void;
  }
  let { open = $bindable(), client, businessId, itemId, mode, onAdd }: Props = $props();

  let loading = $state(false);
  let error = $state<string | null>(null);
  let grid = $state<PoCatalogGrid | null>(null);
  let qty = $state<Record<string, string>>({});

  $effect(() => {
    if (!open || !itemId) return;
    const id = itemId;
    loading = true;
    error = null;
    grid = null;
    qty = {};
    fetchPoCatalogGrid(client, businessId, id)
      .then((g) => {
        if (itemId === id) grid = g;
      })
      .catch((e) => {
        error = toPresentedError(e).message;
      })
      .finally(() => {
        loading = false;
      });
  });

  const key = (id: string | null) => id ?? '';
  const usable = (v: PoCatalogGrid['variants'][number]) => mode === 'request' || !!v.stock;
  const shape = $derived.by(() => {
    if (!grid) return null;
    const g = grid;
    const [across, down] = g.axes;
    const valuesOf = (k: string | undefined) =>
      k ? [...new Set(g.variants.map((v) => v.values[k]).filter((x): x is string => !!x))] : [''];
    const cols = valuesOf(across?.key);
    const rows = valuesOf(down?.key);
    const cell = (row: string, col: string) =>
      g.variants.find(
        (v) => (!across || v.values[across.key] === col) && (!down || v.values[down.key] === row),
      ) ?? null;
    return { across, down, cols, rows, cell };
  });
  const count = $derived(
    Object.values(qty).filter((q) => {
      const milli = toMilli(q.trim());
      return milli !== null && milli > 0n;
    }).length,
  );
  const qtyError = $derived(
    Object.values(qty).some((q) => q.trim() && (toMilli(q.trim()) ?? -1n) <= 0n)
      ? m.inv_err_quantity_above_zero()
      : null,
  );

  function add() {
    if (!grid || !count || qtyError) return;
    const g = grid;
    const lines: GridLine[] = [];
    for (const v of g.variants) {
      const q = (qty[key(v.id)] ?? '').trim();
      const milli = toMilli(q);
      if (!usable(v) || milli === null || milli <= 0n) continue;
      lines.push({
        catalogItemId: g.item.id,
        variantId: v.id,
        // CQ-24: the label already starts with the product name.
        name: v.label,
        qty: q,
      });
    }
    onAdd(lines);
    open = false;
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-3xl">
    <Dialog.Header>
      <Dialog.Title>{grid?.item.name ?? m.inv_po_add_by_variant()}</Dialog.Title>
      <Dialog.Description>{m.inv_tr_grid_desc()}</Dialog.Description>
    </Dialog.Header>
    {#if loading}
      <div class="flex flex-col gap-3" aria-busy="true">
        {#each [0, 1, 2] as r (r)}
          <div class="flex items-center gap-2">
            <Skeleton class="h-4 w-20" />{#each [0, 1, 2, 3] as i (i)}<Skeleton
                class="h-11 w-16"
              />{/each}
          </div>
        {/each}
      </div>
    {:else if error}
      <Alert tone="destructive">{error}</Alert>
    {:else if grid && shape}
      {@const s = shape}
      <div class="overflow-x-auto">
        <Table.Root caption={m.inv_po_grid_caption({ name: grid.item.name })}>
          {#if s.across}
            <Table.Header>
              <tr>
                <Table.Head>{s.down?.label ?? ''}</Table.Head>
                {#each s.cols as col (col)}
                  <Table.Head class="text-center">{col}</Table.Head>
                {/each}
              </tr>
            </Table.Header>
          {/if}
          <Table.Body>
            {#each s.rows as row (row)}
              <Table.Row>
                <Table.Head scope="row" class="text-foreground">{row || grid.item.name}</Table.Head>
                {#each s.cols as col (col)}
                  {@const v = s.cell(row, col)}
                  <Table.Cell class="px-1">
                    {#if v && usable(v)}
                      <Field.Root>
                        <Field.Label class="sr-only"
                          >{m.inv_po_qty_of({ name: v.label })}</Field.Label
                        >
                        <Input
                          bind:value={
                            () => qty[key(v.id)] ?? '', (x) => (qty = { ...qty, [key(v.id)]: x })
                          }
                          inputmode="decimal"
                          autocomplete="off"
                          placeholder="0"
                          class="h-11 w-16 text-right tabular-nums"
                        />
                      </Field.Root>
                    {:else if v}
                      <span class="block text-center text-xs text-muted-foreground"
                        >{m.inv_po_grid_not_linked()}</span
                      >
                    {:else}
                      <span class="block text-center text-muted-foreground">—</span>
                    {/if}
                  </Table.Cell>
                {/each}
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      </div>
      {#if qtyError}<Alert tone="destructive">{qtyError}</Alert>{/if}
      {#if grid.variants.some((v) => !usable(v))}
        <p class="text-xs text-muted-foreground">{m.inv_tr_grid_unlinked_help()}</p>
      {/if}
    {/if}
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
      <Button disabled={!count || !!qtyError} onclick={add}>{m.inv_tr_grid_add({ count })}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
