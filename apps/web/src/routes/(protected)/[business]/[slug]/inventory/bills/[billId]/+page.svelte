<script lang="ts">
  import {
    cancelPurchaseBill,
    fetchPurchaseBill,
    formatDateKey,
    formatDateTime,
    formatMoney,
    invalidatePurchasing,
    purchasingKeys,
    releasePurchaseBill,
    toPresentedError,
    toSectionState,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    Dialog,
    Field,
    Icon,
    Skeleton,
    Table,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import {
    BILL_STATUS_TONE,
    MATCH_TONE,
    billStatusLabel,
    itcReasonLabel,
    matchLabel,
  } from '$lib/inventory/bills';
  import { trimQty } from '$lib/inventory/purchasing';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One purchase bill (RX-05): the supplier's invoice as entered, each line
   * against its GRN with the 3-way match verdict, the GST heads, the input
   * tax claimable and blocked (with the s.16/s.17(5) reason), and how the
   * price difference from the receipt was posted (stock value or the
   * variance account). A held bill can be accepted by an owner or cancelled.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const billId = $derived(page.params.billId ?? '');

  const bill = createQuery(() => ({
    queryKey: purchasingKeys.bill(p?.businessId ?? '', billId),
    queryFn: () => fetchPurchaseBill(client, p!.businessId, billId),
    enabled: !!p && !!access?.purchaseBills && !!billId,
  }));
  const section = $derived(toSectionState(bill, { isEmpty: () => false }));
  const money = (v: string | null | undefined) => (v ? formatMoney(v, p!.currency) : '—');
  const when = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });

  let releaseOpen = $state(false);
  let cancelOpen = $state(false);
  let note = $state('');
  let reason = $state('');
  let busy = $state(false);
  let touched = $state(false);
  let error = $state<string | null>(null);

  async function after(message: string) {
    await invalidatePurchasing(queryClient, p!.businessId);
    toast.success(message);
  }
  async function release(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    error = null;
    if (!p || busy || !note.trim()) return;
    busy = true;
    try {
      const b = await releasePurchaseBill(client, p.businessId, billId, note.trim());
      releaseOpen = false;
      await after(m.inv_bill_toast_released({ number: b.billNumber }));
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
  async function cancel(event: SubmitEvent) {
    event.preventDefault();
    error = null;
    if (!p || busy) return;
    busy = true;
    try {
      const b = await cancelPurchaseBill(client, p.businessId, billId, reason.trim() || undefined);
      cancelOpen = false;
      await after(m.inv_bill_toast_cancelled({ number: b.billNumber }));
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head
  ><title
    >{bill.data?.billNumber ?? m.inv_tab_bills()} · {m.inv_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseBills}
  <StateNotice
    icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
    title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
    body={access.reason === 'feature_disabled'
      ? m.inv_po_off_body()
      : m.inv_bill_forbidden({ business: p.businessName })}
  />
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <Button
      variant="ghost"
      size="sm"
      href={`${p.tenant}/inventory/bills`}
      class="-mb-4 -ml-3 self-start text-muted-foreground"
      ><Icon name="arrow-left" size={16} />{m.inv_tab_bills()}</Button
    >
    <SectionView
      state={section}
      noun={m.inv_bill_noun_one()}
      featureLabel={m.inv_title()}
      onRetry={() => bill.refetch()}
      retrying={bill.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <div class="flex flex-col gap-2">
            <Skeleton class="h-9 w-40" /><Skeleton class="h-4 w-72" />
          </div>
          <div class="grid gap-4 sm:grid-cols-4">
            {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-10" />{/each}
          </div>
          <div class="divide-y border-y">
            {#each [0, 1, 2] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="h-4 w-48" /><Skeleton class="ml-auto h-4 w-24" />
              </div>
            {/each}
          </div>
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(b)}
        <div class="flex flex-col gap-10">
          <header class="flex flex-wrap items-end justify-between gap-4">
            <div class="flex flex-col gap-1.5">
              <div class="flex flex-wrap items-center gap-3">
                <h1
                  class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground tabular-nums"
                >
                  {b.billNumber}
                </h1>
                <Badge tone={BILL_STATUS_TONE[b.status]}>{billStatusLabel(b.status)}</Badge>
                {#if b.matchStatus === 'mismatch'}
                  <Badge tone="warning">{m.inv_bill_mismatch()}</Badge>
                {/if}
              </div>
              <p class="text-sm text-muted-foreground">
                {m.inv_bill_detail_lead({
                  supplier: b.supplier.name,
                  number: b.supplierInvoiceNo,
                  date: formatDateKey(b.supplierInvoiceDate),
                  by: b.createdBy,
                })}
              </p>
            </div>
            {#if b.status === 'posted' && access.enterReturn}
              <Button
                variant="outline"
                size="touch"
                href={`${p.tenant}/inventory/purchase-returns/new?bill=${b.id}`}
                ><Icon name="undo" size={16} />{m.inv_ret_this_bill()}</Button
              >
            {/if}
            {#if b.status === 'posted' && access.recordPayment}
              <Button
                variant="outline"
                size="touch"
                href={`${p.tenant}/inventory/payables/pay?supplier=${b.supplier.id}&bill=${b.id}`}
                ><Icon name="payments" size={16} />{m.inv_pay_this_bill()}</Button
              >
            {/if}
            {#if b.status === 'held' && (access.releaseBill || access.enterBill)}
              <div class="flex gap-2">
                {#if access.enterBill}
                  <Button
                    variant="outline"
                    size="touch"
                    onclick={() => ((cancelOpen = true), (error = null))}
                    >{m.inv_bill_cancel()}</Button
                  >
                {/if}
                {#if access.releaseBill}
                  <Button
                    size="touch"
                    onclick={() => ((releaseOpen = true), (error = null), (touched = false))}
                    ><Icon name="approval" size={16} />{m.inv_bill_release()}</Button
                  >
                {/if}
              </div>
            {/if}
          </header>

          {#if b.status === 'held'}
            <Alert tone="warning">
              {access.releaseBill ? m.inv_bill_held_owner() : m.inv_bill_held_waiting()}
            </Alert>
          {/if}
          {#if b.release}
            <p class="text-sm text-muted-foreground">
              {m.inv_bill_released_note({ note: b.release.note ?? '' })}
            </p>
          {/if}
          {#if b.status === 'cancelled' && b.cancelledAt}
            <p class="text-sm text-muted-foreground">
              {b.cancelReason
                ? m.inv_bill_cancelled_on({ when: when(b.cancelledAt), reason: b.cancelReason })
                : m.inv_bill_cancelled_on_plain({ when: when(b.cancelledAt) })}
            </p>
          {/if}

          <dl class="grid gap-x-8 gap-y-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_bill_col_total()}</dt>
              <dd class="text-lg font-semibold text-foreground tabular-nums">
                {money(b.totalAmount)}
              </dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_bill_col_due()}</dt>
              <dd class="text-foreground tabular-nums">
                {formatDateKey(b.dueDate)} · {m.inv_bill_credit_days({ days: b.creditDays })}
              </dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_bill_taxable()}</dt>
              <dd class="text-foreground tabular-nums">{money(b.taxableAmount)}</dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">
                {b.supplyType === 'inter' ? m.inv_bill_igst() : m.inv_bill_cgst_sgst()}
              </dt>
              <dd class="text-foreground tabular-nums">
                {b.supplyType === 'inter'
                  ? money(b.igstAmount)
                  : `${money(b.cgstAmount)} + ${money(b.sgstAmount)}`}
              </dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_bill_itc_claimable()}</dt>
              <dd class="text-foreground tabular-nums">
                {money((Number(b.itcCgst) + Number(b.itcSgst) + Number(b.itcIgst)).toFixed(2))}
              </dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_bill_itc_blocked()}</dt>
              <dd class="text-foreground tabular-nums">{money(b.itcBlocked)}</dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_bill_variance()}</dt>
              <dd class="text-foreground tabular-nums">{money(b.varianceAmount)}</dd>
            </div>
            {#if b.status === 'posted'}
              <div class="flex flex-col gap-1">
                <dt class="text-muted-foreground">{m.inv_bill_variance_split()}</dt>
                <dd class="text-foreground tabular-nums">
                  {m.inv_bill_variance_split_value({
                    stock: money(b.revaluedAmount),
                    account: money(b.varianceAccountAmount),
                  })}
                </dd>
              </div>
            {/if}
          </dl>

          {#if b.supplierGstin}
            <p class="text-sm text-muted-foreground tabular-nums">
              {m.inv_bill_gstin_line({ gstin: b.supplierGstin, fy: b.financialYear })}
            </p>
          {/if}
          {#if b.note}<p class="text-sm text-muted-foreground">{b.note}</p>{/if}

          <section aria-labelledby="bill-lines" class="flex flex-col gap-3">
            <h2 id="bill-lines" class="text-base font-semibold text-foreground">
              {m.inv_bill_lines()}
            </h2>
            <Table.Root caption={m.inv_bill_lines()} class="max-md:hidden">
              <Table.Header>
                <Table.Row>
                  <Table.Head>{m.inv_grn_col_item()}</Table.Head>
                  <Table.Head numeric>{m.inv_grn_col_qty()}</Table.Head>
                  <Table.Head numeric>{m.inv_bill_col_price()}</Table.Head>
                  <Table.Head numeric class="max-lg:hidden">{m.inv_bill_col_ref_price()}</Table.Head
                  >
                  <Table.Head numeric>{m.inv_bill_taxable()}</Table.Head>
                  <Table.Head numeric class="max-lg:hidden">{m.inv_bill_col_gst()}</Table.Head>
                  <Table.Head>{m.inv_bill_col_match()}</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each b.lines as l (l.id)}
                  <Table.Row>
                    <Table.Cell>
                      <span class="flex flex-col gap-0.5">
                        <span>{l.description}</span>
                        <span class="text-xs text-muted-foreground tabular-nums"
                          >{l.grnNumber}{#if !l.itcEligible && l.itcBlockReason}
                            · {m.inv_bill_itc_blocked_because({
                              reason: itcReasonLabel(l.itcBlockReason),
                            })}{/if}</span
                        >
                      </span>
                    </Table.Cell>
                    <Table.Cell numeric
                      >{l.kind === 'goods' ? `${trimQty(l.qty)} ${l.unit ?? ''}` : '—'}</Table.Cell
                    >
                    <Table.Cell numeric>{money(l.unitPrice)}</Table.Cell>
                    <Table.Cell numeric class="text-muted-foreground max-lg:hidden"
                      >{money(l.refUnitPrice)}</Table.Cell
                    >
                    <Table.Cell numeric class="font-medium">{money(l.taxableValue)}</Table.Cell>
                    <Table.Cell numeric class="text-muted-foreground max-lg:hidden"
                      >{trimQty(l.gstRate)} %</Table.Cell
                    >
                    <Table.Cell
                      ><Badge tone={MATCH_TONE[l.matchStatus]}>{matchLabel(l.matchStatus)}</Badge
                      ></Table.Cell
                    >
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
            <ul class="divide-y border-y md:hidden" aria-label={m.inv_bill_lines()}>
              {#each b.lines as l (l.id)}
                <li class="flex flex-col gap-1.5 py-3">
                  <div class="flex items-start justify-between gap-3">
                    <span class="font-medium text-foreground">{l.description}</span>
                    <span class="shrink-0 tabular-nums">{money(l.taxableValue)}</span>
                  </div>
                  <span class="text-xs text-muted-foreground tabular-nums">
                    {l.grnNumber} · {l.kind === 'goods'
                      ? `${trimQty(l.qty)} ${l.unit ?? ''} × ${money(l.unitPrice)}`
                      : money(l.unitPrice)} · {trimQty(l.gstRate)} %
                  </span>
                  <span
                    ><Badge tone={MATCH_TONE[l.matchStatus]}>{matchLabel(l.matchStatus)}</Badge
                    ></span
                  >
                </li>
              {/each}
            </ul>
          </section>
        </div>

        <Dialog.Root bind:open={releaseOpen}>
          <Dialog.Content class="max-w-md">
            <form class="flex flex-col gap-5" onsubmit={release} novalidate>
              <Dialog.Header>
                <Dialog.Title>{m.inv_bill_release_title({ number: b.billNumber })}</Dialog.Title>
                <Dialog.Description>{m.inv_bill_release_desc()}</Dialog.Description>
              </Dialog.Header>
              <Field.Root invalid={touched && !note.trim()} required>
                <Field.Label>{m.inv_bill_release_note()}</Field.Label>
                <Textarea bind:value={note} rows={3} maxlength={500} />
                <Field.Error
                  message={touched && !note.trim()
                    ? m.err_purchase_bill_release_note_required()
                    : undefined}
                />
              </Field.Root>
              {#if error}<Alert tone="destructive">{error}</Alert>{/if}
              <Dialog.Footer>
                <Button variant="outline" size="touch" onclick={() => (releaseOpen = false)}
                  >{m.common_cancel()}</Button
                >
                <Button type="submit" size="touch" loading={busy}>{m.inv_bill_release()}</Button>
              </Dialog.Footer>
            </form>
          </Dialog.Content>
        </Dialog.Root>

        <Dialog.Root bind:open={cancelOpen}>
          <Dialog.Content class="max-w-md">
            <form class="flex flex-col gap-5" onsubmit={cancel} novalidate>
              <Dialog.Header>
                <Dialog.Title>{m.inv_bill_cancel_title({ number: b.billNumber })}</Dialog.Title>
                <Dialog.Description>{m.inv_bill_cancel_desc()}</Dialog.Description>
              </Dialog.Header>
              <Field.Root>
                <Field.Label>{m.inv_bill_cancel_reason()}</Field.Label>
                <Textarea bind:value={reason} rows={2} maxlength={500} />
              </Field.Root>
              {#if error}<Alert tone="destructive">{error}</Alert>{/if}
              <Dialog.Footer>
                <Button variant="outline" size="touch" onclick={() => (cancelOpen = false)}
                  >{m.inv_bill_keep()}</Button
                >
                <Button type="submit" variant="destructive" size="touch" loading={busy}
                  >{m.inv_bill_cancel()}</Button
                >
              </Dialog.Footer>
            </form>
          </Dialog.Content>
        </Dialog.Root>
      {/snippet}
    </SectionView>
  </div>
{/if}
