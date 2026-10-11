<script lang="ts">
  import {
    cancelPurchaseOrder,
    fetchPurchaseOrder,
    formatDateKey,
    formatDateTime,
    formatMoney,
    formatQuantity,
    invalidatePurchasing,
    purchasingKeys,
    sendPurchaseOrder,
    toPresentedError,
    toSectionState,
    type PurchaseOrder,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    Dialog,
    Field,
    Icon,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import {
    PO_STATUS_TONE,
    VERDICT_LABELS,
    VERDICT_TONE,
    isPackUnit,
    lineState,
    pctLabel,
    poStatusLabel,
    poUnit,
    receiveReasonLabel,
    receivedProgress,
    trimQty,
  } from '$lib/inventory/purchasing';
  import ReceiveSheet from '$lib/inventory/ReceiveSheet.svelte';
  import SupplierPicker from '$lib/inventory/SupplierPicker.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One purchase order (PRD 09 INV-FR-25..28, inventory-brief §5.7): a
   * document with its lines, what has arrived of each and the receipts that
   * brought it. Once sent, **Receive** is the one primary action. Totals and
   * received value are the server's, for cost roles only.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const poId = $derived(page.params.poId ?? '');

  const po = createQuery(() => ({
    queryKey: purchasingKeys.order(p?.businessId ?? '', poId),
    queryFn: () => fetchPurchaseOrder(client, p!.businessId, poId),
    enabled: !!p && !!access?.purchaseOrders && !!poId,
    refetchOnWindowFocus: true,
  }));
  const section = $derived(toSectionState(po, { isEmpty: () => false }));

  let receiving = $state(false);
  let cancelling = $state(false);
  let sending = $state(false);
  let confirmSend = $state(false);
  let sendSupplier = $state('');
  let busy = $state(false);
  let actionError = $state<string | null>(null);

  const receivable = (d: PurchaseOrder) => d.status === 'sent' || d.status === 'partially_received';
  const cancellable = (d: PurchaseOrder) =>
    d.status === 'draft' || d.status === 'sent' || d.status === 'partially_received';
  const day = (key: string | null) => (key ? formatDateKey(key) : '—');
  const when = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });
  const money = (v: string | null | undefined) => (v ? formatMoney(v, p!.currency) : '—');

  async function run(fn: () => Promise<unknown>, done: string) {
    busy = true;
    actionError = null;
    try {
      await fn();
      await invalidatePurchasing(queryClient, p!.businessId);
      toast.success(done);
      return true;
    } catch (e) {
      actionError = toPresentedError(e).message;
      await invalidatePurchasing(queryClient, p!.businessId);
      return false;
    } finally {
      busy = false;
    }
  }
  async function send(d: PurchaseOrder) {
    if (!d.supplier && !sendSupplier) {
      sending = true;
      return;
    }
    const ok = await run(
      () => sendPurchaseOrder(client, p!.businessId, d.id, sendSupplier || undefined),
      `${d.orderNumber} sent`,
    );
    if (ok) sending = false;
  }
</script>

<svelte:head
  ><title
    >{po.data?.orderNumber ?? 'Purchase order'} · Inventory{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseOrders}
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="inventory" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled'
        ? 'Inventory is turned off'
        : 'You can’t open purchase orders'}
      body={access.reason === 'feature_disabled'
        ? 'Turn on Inventory in Settings → Features to order stock.'
        : `Your role in ${p.businessName} doesn’t include purchasing.`}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <Button
      variant="ghost"
      size="sm"
      href={`${p.tenant}/inventory/purchase-orders`}
      class="-mb-4 -ml-3 self-start text-muted-foreground"
      ><Icon name="arrow-left" size={16} />Purchase orders</Button
    >
    <SectionView
      state={section}
      noun="the purchase order"
      featureLabel="Inventory"
      onRetry={() => po.refetch()}
      retrying={po.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <div class="flex flex-col gap-2">
            <Skeleton class="h-9 w-48" /><Skeleton class="h-4 w-72" />
          </div>
          <div class="grid gap-6 sm:grid-cols-4">
            {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-10 w-full" />{/each}
          </div>
          <div class="divide-y border-y">
            {#each [0, 1, 2] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="h-4 w-40" /><Skeleton class="ml-auto h-4 w-24" /><Skeleton
                  class="h-5 w-20 rounded-full"
                />
              </div>
            {/each}
          </div>
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(d)}
        <div class="flex flex-col gap-10">
          <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
            <div class="flex min-w-0 flex-col gap-1.5">
              <div class="flex flex-wrap items-center gap-3">
                <h1
                  class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground tabular-nums"
                >
                  {d.orderNumber}
                </h1>
                <Badge tone={PO_STATUS_TONE[d.status]}>{poStatusLabel(d.status)}</Badge>
                {#if d.source === 'auto_reorder'}<Badge tone="outline">Auto-reorder</Badge>{/if}
              </div>
              <p class="text-[0.875rem] leading-6 text-muted-foreground">
                {#if d.supplier}
                  <Button
                    variant="link"
                    class="h-auto min-h-11 px-0 text-[0.875rem] text-foreground"
                    href={`${p.tenant}/inventory/suppliers?supplier=${d.supplier.id}`}
                    >{d.supplier.name}</Button
                  >{#if d.supplier.status === 'inactive'}
                    (archived){/if}
                {:else}
                  No supplier yet
                {/if}
                {#if d.status !== 'draft' && d.status !== 'cancelled'}
                  · {receivedProgress(d)} received
                {/if}
              </p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              {#if d.status === 'draft' && access.managePurchasing}
                <Button
                  variant="outline"
                  href={`${p.tenant}/inventory/purchase-orders/${d.id}/edit`}
                  ><Icon name="edit" size={16} />Edit</Button
                >
              {/if}
              {#if cancellable(d) && access.managePurchasing}
                <Button variant="ghost" onclick={() => (cancelling = true)}>Cancel order</Button>
              {/if}
              {#if d.status === 'draft' && access.managePurchasing}
                <Button
                  disabled={busy}
                  onclick={() => (d.supplier ? (confirmSend = true) : (sending = true))}
                  ><Icon name="check" size={16} />Mark as sent</Button
                >
              {/if}
              {#if receivable(d) && access.receive}
                <Button size="lg" onclick={() => (receiving = true)} class="max-sm:hidden"
                  ><Icon name="delivery" size={20} />Receive delivery</Button
                >
              {/if}
            </div>
          </header>

          {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}

          <dl class="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
            <div class="flex flex-col gap-1">
              <dt class="text-xs text-muted-foreground">Ordered</dt>
              <dd class="text-sm font-medium text-foreground tabular-nums">{day(d.orderDate)}</dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-xs text-muted-foreground">Expected</dt>
              <dd class="text-sm font-medium text-foreground tabular-nums">
                {day(d.expectedDate)}
              </dd>
            </div>
            {#if access.seeCost}
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">Order total</dt>
                <dd class="text-sm font-medium text-foreground tabular-nums">
                  {money(d.totalAmount)}
                </dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">Received value</dt>
                <dd class="text-sm font-medium text-foreground tabular-nums">
                  {d.receipts.length ? money(d.receivedValue) : '—'}
                </dd>
              </div>
            {:else}
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">Lines</dt>
                <dd class="text-sm font-medium text-foreground tabular-nums">{d.lineCount}</dd>
              </div>
            {/if}
          </dl>
          {#if d.notes}
            <p class="-mt-4 max-w-2xl text-sm whitespace-pre-line text-muted-foreground">
              {d.notes}
            </p>
          {/if}

          <section aria-labelledby="lines-h" class="flex flex-col gap-3">
            <h2 id="lines-h" class="text-base font-semibold text-foreground">Lines</h2>
            <div class="overflow-x-auto max-md:hidden">
              <table class="w-full border-collapse text-[0.875rem]">
                <caption class="sr-only">Lines on {d.orderNumber}</caption>
                <thead>
                  <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                    <th scope="col" class="py-2 pr-3 font-medium">Item</th>
                    <th scope="col" class="py-2 pr-3 text-right font-medium">Ordered</th>
                    <th scope="col" class="py-2 pr-3 text-right font-medium">Received</th>
                    <th scope="col" class="py-2 pr-3 text-right font-medium max-lg:hidden"
                      >Remaining</th
                    >
                    {#if access.seeCost}
                      <th scope="col" class="py-2 pr-3 text-right font-medium max-lg:hidden"
                        >Price</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium">Line total</th>
                    {/if}
                    <th scope="col" class="py-2 font-medium">State</th>
                  </tr>
                </thead>
                <tbody class="divide-y">
                  {#each d.lines as l (l.id)}
                    {@const st = lineState(l)}
                    <tr>
                      <td class="py-3 pr-3">
                        <span class="font-medium text-foreground">{l.name}</span>
                        {#if !l.itemActive}<span class="text-xs text-muted-foreground">
                            · archived</span
                          >{/if}
                      </td>
                      <td class="py-3 pr-3 text-right whitespace-nowrap tabular-nums">
                        <span class="text-foreground">{trimQty(l.quantity)} {poUnit(l)}</span>
                        {#if isPackUnit(l)}
                          <span class="block text-xs text-muted-foreground"
                            >{formatQuantity(l.qtyBase, l.baseUnit, l.displayUnit)}</span
                          >
                        {/if}
                      </td>
                      <td
                        class="py-3 pr-3 text-right whitespace-nowrap text-foreground tabular-nums"
                      >
                        {formatQuantity(l.receivedBase, l.baseUnit, l.displayUnit)}
                        {#if l.variancePct}
                          <span class="block text-xs text-muted-foreground"
                            >{pctLabel(l.variancePct)}</span
                          >
                        {/if}
                      </td>
                      <td
                        class="py-3 pr-3 text-right whitespace-nowrap text-muted-foreground tabular-nums max-lg:hidden"
                      >
                        {l.closed
                          ? '—'
                          : formatQuantity(l.remainingBase, l.baseUnit, l.displayUnit)}
                      </td>
                      {#if access.seeCost}
                        <td
                          class="py-3 pr-3 text-right whitespace-nowrap text-muted-foreground tabular-nums max-lg:hidden"
                          >{money(l.unitPrice)} / {poUnit(l)}</td
                        >
                        <td
                          class="py-3 pr-3 text-right whitespace-nowrap text-foreground tabular-nums"
                          >{money(l.lineTotal)}</td
                        >
                      {/if}
                      <td class="py-3">
                        <Badge tone={st.tone}>{st.label}</Badge>
                        {#if l.closeReason}
                          <span class="mt-1 block text-xs text-muted-foreground"
                            >{receiveReasonLabel(l.closeReason)}{l.closeNote
                              ? ` · ${l.closeNote}`
                              : ''}</span
                          >
                        {/if}
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            <ul class="divide-y border-y md:hidden" aria-label="Lines on {d.orderNumber}">
              {#each d.lines as l (l.id)}
                {@const st = lineState(l)}
                <li class="flex items-start justify-between gap-3 py-3">
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{l.name}</span
                    >
                    <span class="text-xs text-muted-foreground tabular-nums">
                      {formatQuantity(l.receivedBase, l.baseUnit, l.displayUnit)} of {trimQty(
                        l.quantity,
                      )}
                      {poUnit(l)}{access.seeCost && l.lineTotal ? ` · ${money(l.lineTotal)}` : ''}
                    </span>
                    {#if l.closeReason}
                      <span class="text-xs text-muted-foreground"
                        >{receiveReasonLabel(l.closeReason)}</span
                      >
                    {/if}
                  </span>
                  <Badge tone={st.tone}>{st.label}</Badge>
                </li>
              {/each}
            </ul>
          </section>

          <section aria-labelledby="receipts-h" class="flex flex-col gap-3">
            <h2 id="receipts-h" class="text-base font-semibold text-foreground">Receipts</h2>
            {#if !d.receipts.length}
              <p class="border-y py-6 text-sm text-muted-foreground">
                {d.status === 'draft'
                  ? 'Nothing is received on a draft. Send it first.'
                  : d.status === 'cancelled'
                    ? 'Nothing was received before it was cancelled.'
                    : 'Nothing has arrived yet.'}
              </p>
            {:else}
              <ol class="divide-y border-y">
                {#each d.receipts as r (r.id)}
                  <li class="flex flex-col gap-3 py-4">
                    <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <span class="text-sm font-medium text-foreground"
                        >{when(r.receivedAt)} · {r.receivedBy}</span
                      >
                      {#if access.seeCost && r.value}
                        <span class="text-sm text-foreground tabular-nums">{money(r.value)}</span>
                      {/if}
                    </div>
                    {#if r.note}<p class="text-sm text-muted-foreground">{r.note}</p>{/if}
                    <ul class="flex flex-col gap-2">
                      {#each r.lines as rl (rl.id)}
                        {@const line = d.lines.find((x) => x.id === rl.purchaseOrderItemId)}
                        <li
                          class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm"
                        >
                          <span class="min-w-0 text-foreground tabular-nums"
                            >{rl.name} · {trimQty(rl.qty)}
                            {line ? poUnit(line) : rl.unit}
                            {#if access.seeCost && rl.unitCost}<span class="text-muted-foreground">
                                at {money(rl.unitCost)}</span
                              >{/if}</span
                          >
                          <span class="flex items-center gap-2">
                            <span class="text-xs text-muted-foreground tabular-nums"
                              >{pctLabel(rl.variancePct)}{rl.reasonCode
                                ? ` · ${receiveReasonLabel(rl.reasonCode)}`
                                : ''}</span
                            >
                            <Badge tone={VERDICT_TONE[rl.verdict]}
                              >{VERDICT_LABELS[rl.verdict]}</Badge
                            >
                          </span>
                        </li>
                      {/each}
                    </ul>
                  </li>
                {/each}
              </ol>
            {/if}
          </section>
        </div>

        {#if receivable(d) && access.receive}
          <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
            <Button class="w-full" size="touch" onclick={() => (receiving = true)}
              ><Icon name="delivery" size={16} />Receive delivery</Button
            >
          </div>
          <ReceiveSheet bind:open={receiving} po={d} page={p} {access} {client} />
        {/if}

        <ConfirmDialog
          bind:open={cancelling}
          title="Cancel {d.orderNumber}?"
          description={d.status === 'partially_received'
            ? 'Nothing more will be received on it. What has already arrived stays in stock.'
            : 'The supplier order is called off. You can’t reopen it.'}
          confirmLabel="Cancel order"
          cancelLabel="Keep it"
          tone="destructive"
          {busy}
          onConfirm={async () => {
            if (
              await run(
                () => cancelPurchaseOrder(client, p.businessId, d.id),
                `${d.orderNumber} cancelled`,
              )
            )
              cancelling = false;
          }}
        />

        <ConfirmDialog
          bind:open={confirmSend}
          title="Mark {d.orderNumber} as sent?"
          description="It can’t go back to draft. Receive it when the delivery arrives, or cancel it."
          confirmLabel="Mark as sent"
          {busy}
          onConfirm={async () => {
            await send(d);
            confirmSend = false;
          }}
        />

        <Dialog.Root bind:open={sending}>
          <Dialog.Content class="max-w-lg">
            <Dialog.Header>
              <Dialog.Title>Who is it going to?</Dialog.Title>
              <Dialog.Description
                >{d.orderNumber} has no supplier yet. Pick one to send it.</Dialog.Description
              >
            </Dialog.Header>
            <Field.Root>
              <Field.Label>Supplier</Field.Label>
              <SupplierPicker
                bind:value={sendSupplier}
                businessId={p.businessId}
                {client}
                canCreate={access.manageSuppliers}
              />
            </Field.Root>
            {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
            <Dialog.Footer>
              <Button variant="outline" onclick={() => (sending = false)}>Cancel</Button>
              <Button disabled={!sendSupplier || busy} onclick={() => send(d)}
                >{busy ? 'Sending…' : 'Mark as sent'}</Button
              >
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Root>
      {/snippet}
    </SectionView>
  </div>
{/if}
