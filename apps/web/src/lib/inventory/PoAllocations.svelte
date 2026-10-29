<script lang="ts">
  import {
    allocationCell,
    allocationTotal,
    centralPoKeys,
    createAllocationTransfers,
    fetchPoAllocation,
    invalidatePurchasing,
    savePoAllocation,
    toPresentedError,
    toSectionState,
    type PoAllocation,
    type PoAllocationRunResult,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    Cell,
    DataTable,
    Dialog,
    Field,
    Input,
    Section,
    StatusBadge,
    TableSkeleton,
    countColumn,
    createDataTable,
    renderSnippet,
    textColumn,
    toast,
    type ColumnDef,
  } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import { allocationStateLabel, allocationStateTone, splitEvenly } from './central-po';
  import { transferStatusLabel, transferStatusTone, trimQty } from './transfers';

  /**
   * UI-4c: rebuilt on the shared `Section` + `DataTable` (was
   * `PoAllocationSection`, a private copy). One row per line and branch.
   *
   * RX-51 central buying, on a warehouse's purchase order: how each line is
   * split among branches, what is already on transfers, and **Create
   * transfers** for what is received (a short receipt is split pro rata by
   * the server). Edit the split until it is dispatched. Quantities are in
   * each line's base unit (pieces for retail).
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    purchaseOrderId: string;
    /** Transfers base path (`/<type>/<slug>/inventory/transfers`). */
    transfersHref: string;
    canManage: boolean;
  }
  let { client, businessId, purchaseOrderId, transfersHref, canManage }: Props = $props();
  const queryClient = useQueryClient();

  const query = createQuery(() => ({
    queryKey: centralPoKeys.allocation(businessId, purchaseOrderId),
    queryFn: () => fetchPoAllocation(client, businessId, purchaseOrderId),
    enabled: !!businessId && !!purchaseOrderId,
  }));
  // A store's order (not a warehouse) has no allocation: nothing is shown.
  const section = $derived(toSectionState(query, { isEmpty: (d) => !d.warehouse }));

  let editing = $state(false);
  let draft = $state<Record<string, Record<string, string>>>({});
  let editKey = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let runKey = $state<string | null>(null);
  let failed = $state<PoAllocationRunResult[]>([]);

  const branchName = (a: PoAllocation, id: string) =>
    a.branches.find((b) => b.businessId === id)?.name || m.inv_ca_branch_gone();
  const qty = (v: string) => trimQty(v);

  function startEdit(a: PoAllocation) {
    const next: Record<string, Record<string, string>> = {};
    for (const l of a.lines) {
      const row: Record<string, string> = {};
      for (const b of a.branches) {
        const c = allocationCell(l, b.businessId);
        row[b.businessId] = Number(c.allocated) > 0 ? String(Number(c.allocated)) : '';
      }
      next[l.purchaseOrderItemId] = row;
    }
    draft = next;
    editKey = crypto.randomUUID();
    error = null;
    editing = true;
  }

  function evenly(a: PoAllocation) {
    const ids = a.branches.filter((b) => b.available).map((b) => b.businessId);
    for (const l of a.lines) {
      const shares = splitEvenly(Number(l.ordered), ids.length);
      ids.forEach((id, i) => {
        const share = shares[i] ?? 0;
        setDraft(l.purchaseOrderItemId, id, share > 0 ? String(share) : '');
      });
    }
  }

  function setDraft(itemId: string, branchId: string, value: string) {
    draft = { ...draft, [itemId]: { ...(draft[itemId] ?? {}), [branchId]: value } };
  }

  const lineTotal = (itemId: string) =>
    Object.values(draft[itemId] ?? {}).reduce((s, v) => s + (Number(v) || 0), 0);

  const overLines = $derived(
    (query.data?.lines ?? []).filter(
      (l) => lineTotal(l.purchaseOrderItemId) > Number(l.ordered) + 1e-9,
    ),
  );

  async function save() {
    if (overLines.length || busy) return;
    busy = true;
    error = null;
    try {
      const entries = Object.entries(draft).flatMap(([purchaseOrderItemId, row]) =>
        Object.entries(row)
          .filter(([, v]) => Number(v) > 0)
          .map(([bid, v]) => ({ purchaseOrderItemId, businessId: bid, qty: Number(v) })),
      );
      const next = await savePoAllocation(client, businessId, purchaseOrderId, {
        entries,
        idempotencyKey: editKey,
      });
      queryClient.setQueryData(centralPoKeys.allocation(businessId, purchaseOrderId), next);
      editing = false;
      toast.success(m.inv_ca_saved());
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  async function run() {
    if (busy) return;
    busy = true;
    error = null;
    failed = [];
    runKey ??= crypto.randomUUID();
    try {
      const r = await createAllocationTransfers(client, businessId, purchaseOrderId, runKey);
      queryClient.setQueryData(centralPoKeys.allocation(businessId, purchaseOrderId), r.allocation);
      await invalidatePurchasing(queryClient, businessId);
      const made = r.results.filter((x) => x.status !== 'failed').length;
      failed = r.results.filter((x) => x.status === 'failed');
      if (made) toast.success(m.inv_ca_created({ count: String(made) }));
      runKey = null;
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
  const badgeTone = <T extends string>(t: T) =>
    (t === 'outline' ? 'neutral' : t) as Exclude<T, 'outline'>;
  // ── UI-4c: one row per line and branch, on the shared DataTable ──
  type Alloc = NonNullable<typeof query.data>;
  type AllocRow = {
    id: string;
    line: Alloc['lines'][number];
    cell: Alloc['lines'][number]['cells'][number];
    first: boolean;
  };
  const cellRows = $derived<AllocRow[]>(
    (query.data?.lines ?? []).flatMap((l) =>
      l.cells.map((c, i) => ({
        id: `${l.purchaseOrderItemId}:${c.businessId}`,
        line: l,
        cell: c,
        first: i === 0,
      })),
    ),
  );
  const cellColumns: ColumnDef<AllocRow>[] = [
    {
      id: 'line',
      header: () => m.inv_ca_col_line(),
      enableSorting: false,
      meta: { label: m.inv_ca_col_line(), primary: true },
      size: 240,
      cell: ({ row }) => renderSnippet(lineCell, row.original),
    },
    textColumn<AllocRow>({
      id: 'branch',
      header: m.inv_ca_col_branch(),
      value: (r) => (query.data ? branchName(query.data, r.cell.businessId) : ''),
      sub: (r) => (Number(r.cell.short) > 0 ? m.inv_ca_short({ qty: qty(r.cell.short) }) : null),
      def: { enableSorting: false },
    }),
    countColumn<AllocRow>({
      id: 'allocated',
      header: m.inv_ca_col_allocated(),
      count: (r) => Number(r.cell.allocated),
      def: { enableSorting: false },
    }),
    countColumn<AllocRow>({
      id: 'onTransfer',
      header: m.inv_ca_col_on_transfer(),
      count: (r) => Number(r.cell.onTransfer),
      def: { enableSorting: false },
    }),
    countColumn<AllocRow>({
      id: 'sent',
      header: m.inv_ca_col_sent(),
      count: (r) => Number(r.cell.dispatched),
      def: { enableSorting: false },
    }),
    countColumn<AllocRow>({
      id: 'sendNow',
      header: m.inv_ca_col_send_now(),
      count: (r) => Number(r.cell.sendNow),
      def: { enableSorting: false },
    }),
  ];
  const cellsModel = createDataTable<AllocRow>({
    get data() {
      return cellRows;
    },
    columns: cellColumns,
    getRowId: (r) => r.id,
  });
</script>

{#snippet lineCell(r: AllocRow)}
  {#if r.first}
    <Cell
      strong
      value={r.line.description}
      sub={m.inv_ca_line_detail({
        ordered: qty(r.line.ordered),
        received: qty(r.line.received),
        available: qty(r.line.available),
        unit: r.line.baseUnit,
      })}
    />
  {/if}
{/snippet}

<SectionView
  state={section}
  noun={m.inv_ca_noun()}
  onRetry={() => query.refetch()}
  retrying={query.isFetching}
>
  {#snippet loading()}
    <TableSkeleton
      label={m.inv_ca_title()}
      columns={[
        { label: m.inv_ca_col_line() },
        { label: m.inv_ca_col_branch() },
        { numeric: true },
        { numeric: true },
        { numeric: true },
        { numeric: true },
      ]}
      rows={3}
    />
  {/snippet}
  {#snippet empty()}{/snippet}
  {#snippet data(a)}
    <div data-testid="po-allocation">
      <Section title={m.inv_ca_title()} description={m.inv_ca_lead()}>
        {#snippet actions()}
          <StatusBadge
            tone={badgeTone(allocationStateTone(a.state))}
            label={allocationStateLabel(a.state)}
          />
          {#if canManage}
            {#if a.editable && a.branches.length > 0}
              <Button variant="outline" onclick={() => startEdit(a)}
                >{a.state === 'none' ? m.inv_ca_allocate() : m.inv_ca_edit()}</Button
              >
            {/if}
            {#if a.canCreateTransfers}
              <Button loading={busy && !editing} onclick={run} data-testid="po-allocation-run"
                >{allocationTotal(a.lines, 'sendNow') > 0
                  ? m.inv_ca_create_transfers({
                      qty: qty(String(allocationTotal(a.lines, 'sendNow'))),
                    })
                  : m.inv_ca_settle_short()}</Button
              >
            {/if}
          {/if}
        {/snippet}
        <div class="flex flex-col gap-6">
          {#if a.branches.length === 0}
            <p class="text-sm text-muted-foreground">{m.inv_ca_no_branches()}</p>
          {:else if a.state === 'none'}
            <p class="text-sm text-muted-foreground">{m.inv_ca_none()}</p>
          {:else}
            <DataTable model={cellsModel} label={m.inv_ca_title()} stickyFirstColumn />
            <p class="text-xs text-muted-foreground">{m.inv_ca_short_rule()}</p>
          {/if}

          {#if a.transfers.length > 0}
            <div class="flex flex-col gap-2">
              <h3 class="text-sm font-medium text-foreground">{m.inv_ca_transfers()}</h3>
              <ul class="flex flex-col divide-y border-y">
                {#each a.transfers as t (t.transferId)}
                  <li class="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
                    <span class="flex min-w-0 flex-col">
                      <span class="truncate text-foreground">{branchName(a, t.businessId)}</span>
                      <span class="text-xs text-muted-foreground"
                        >{t.documentNumber
                          ? m.inv_ca_doc_numbered({
                              kind:
                                t.documentKind === 'invoice'
                                  ? m.inv_ca_doc_invoice()
                                  : m.inv_ca_doc_challan(),
                              number: t.documentNumber,
                            })
                          : t.documentKind === 'invoice'
                            ? m.inv_ca_doc_invoice()
                            : m.inv_ca_doc_challan()}</span
                      >
                    </span>
                    <span class="flex items-center gap-2">
                      <StatusBadge
                        tone={badgeTone(transferStatusTone(t.status))}
                        label={transferStatusLabel(t.status)}
                      />
                      <Button variant="ghost" href={`${transfersHref}/${t.transferId}`}
                        >{m.inv_ca_open_transfer()}</Button
                      >
                    </span>
                  </li>
                {/each}
              </ul>
            </div>
          {/if}

          {#if failed.length > 0}
            <div data-testid="po-allocation-failed">
              <Alert tone="warning">
                <ul class="flex flex-col gap-1">
                  {#each failed as f (f.businessId)}
                    <li>{f.name || branchName(a, f.businessId)}: {f.message ?? f.code ?? ''}</li>
                  {/each}
                </ul>
              </Alert>
            </div>
          {/if}
          {#if error && !editing}<Alert tone="destructive">{error}</Alert>{/if}
        </div>
      </Section>
    </div>

    <Dialog.Root bind:open={editing}>
      <Dialog.Content class="max-h-[calc(100dvh-2rem)] max-w-3xl overflow-y-auto">
        <Dialog.Header>
          <Dialog.Title>{m.inv_ca_edit_title()}</Dialog.Title>
          <Dialog.Description>{m.inv_ca_edit_lead()}</Dialog.Description>
        </Dialog.Header>
        <div>
          <Button variant="outline" onclick={() => evenly(a)}>{m.inv_ca_split_evenly()}</Button>
        </div>
        <div class="flex flex-col gap-6">
          {#each a.lines as l (l.purchaseOrderItemId)}
            {@const total = lineTotal(l.purchaseOrderItemId)}
            <fieldset class="flex flex-col gap-3 border-t pt-4">
              <legend class="contents">
                <span class="text-sm font-medium text-foreground">{l.description}</span>
              </legend>
              <p class="-mt-2 text-xs text-muted-foreground">
                {m.inv_ca_edit_line({
                  ordered: qty(l.ordered),
                  allocated: qty(String(total)),
                  unit: l.baseUnit,
                })}
              </p>
              <div class="grid gap-3 sm:grid-cols-2">
                {#each a.branches.filter((b) => b.available) as b (b.businessId)}
                  {@const c = allocationCell(l, b.businessId)}
                  <Field.Root>
                    <Field.Label>{b.name}</Field.Label>
                    <Input
                      inputmode="decimal"
                      class="tabular-nums"
                      bind:value={
                        () => draft[l.purchaseOrderItemId]?.[b.businessId] ?? '',
                        (v) => setDraft(l.purchaseOrderItemId, b.businessId, v)
                      }
                    />
                    {#if Number(c.dispatched) > 0}
                      <Field.Description
                        >{m.inv_ca_min_sent({ qty: qty(c.dispatched) })}</Field.Description
                      >
                    {/if}
                  </Field.Root>
                {/each}
              </div>
              {#if total > Number(l.ordered) + 1e-9}
                <p class="text-sm text-destructive">{m.inv_ca_over({ ordered: qty(l.ordered) })}</p>
              {/if}
            </fieldset>
          {/each}
        </div>
        {#if error}<Alert tone="destructive">{error}</Alert>{/if}
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (editing = false)}>{m.common_cancel()}</Button>
          <Button loading={busy} disabled={overLines.length > 0} onclick={save}
            >{m.inv_ca_save()}</Button
          >
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  {/snippet}
</SectionView>
