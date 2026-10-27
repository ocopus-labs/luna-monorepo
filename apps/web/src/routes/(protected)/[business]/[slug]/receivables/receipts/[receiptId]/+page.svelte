<script lang="ts">
  import {
    ApiError,
    applyCustomerReceipt,
    fetchCustomerReceipt,
    fetchCustomerReceiptPdf,
    formatDateKey,
    formatDateTime,
    formatMoney,
    invalidateReceivables,
    receivableKeys,
    toPresentedError,
    toSectionState,
    voidCustomerReceipt,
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
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { financePage } from '$lib/finance/access';
  import { isZero } from '$lib/inventory/payables';
  import { receiptMethodLabel } from '$lib/receivables/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { saveFile } from '$lib/files/save';
  import type { PageProps } from './$types';

  /**
   * One customer receipt (RX-31b): how and when it was received, what it
   * paid, the advance left, a printable PDF. Its advance can be applied to
   * the customer's bills (oldest due first). A manager can void a receipt
   * entered by mistake (reason required): the server makes its bills owe
   * again, drops its advance, takes drawer cash back out of the same open
   * session and reverses the books. A voided receipt stays here, marked,
   * with who, when and why.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.receivables);
  const receiptId = $derived(data.receiptId ?? '');
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const receipt = createQuery(() => ({
    queryKey: receivableKeys.receipt(p?.businessId ?? '', receiptId),
    queryFn: () => fetchCustomerReceipt(client, p!.businessId, receiptId),
    enabled: !!p && !!access?.receipts && !!receiptId,
  }));
  const section = $derived(toSectionState(receipt, { isEmpty: () => false }));
  const money = (v: string, c: string) => formatMoney(v, c);
  const when = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });

  // ── Void ──
  let voidOpen = $state(false);
  let reason = $state('');
  let touched = $state(false);
  let voidBusy = $state(false);
  let voidError = $state<string | null>(null);
  function openVoid() {
    voidOpen = true;
    reason = '';
    touched = false;
    voidError = null;
  }
  async function submitVoid(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    voidError = null;
    if (!p || voidBusy || !reason.trim()) return;
    voidBusy = true;
    try {
      const res = await voidCustomerReceipt(client, p.businessId, receiptId, reason.trim());
      voidOpen = false;
      await invalidateReceivables(queryClient, p.businessId);
      toast.success(m.finance_recv_toast_voided({ number: res.receipt.receiptNumber }));
    } catch (e) {
      const presented = toPresentedError(e);
      voidError = presented.message;
      // Someone else voided it meanwhile: show the receipt as it is now.
      if (presented.code === 'CUSTOMER_RECEIPT_ALREADY_VOIDED') {
        await invalidateReceivables(queryClient, p.businessId);
      }
    } finally {
      voidBusy = false;
    }
  }

  // ── Apply the advance ──
  let applyOpen = $state(false);
  let applyBusy = $state(false);
  let applyError = $state<string | null>(null);
  let applyKey = $state(crypto.randomUUID());
  async function apply() {
    if (!p || applyBusy) return;
    applyBusy = true;
    applyError = null;
    try {
      const res = await applyCustomerReceipt(client, p.businessId, receiptId, {
        idempotencyKey: applyKey,
      });
      await invalidateReceivables(queryClient, p.businessId);
      toast.success(
        m.finance_recv_toast_applied({
          number: res.receipt.receiptNumber,
          left: money(res.receipt.unallocatedAmount, res.receipt.currency),
        }),
      );
      applyOpen = false;
      applyKey = crypto.randomUUID();
    } catch (e) {
      applyError = toPresentedError(e).message;
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
        applyKey = crypto.randomUUID();
      }
    } finally {
      applyBusy = false;
    }
  }

  // ── PDF ──
  let pdfBusy = $state(false);
  let pdfError = $state<string | null>(null);
  async function downloadPdf(number: string) {
    if (!p || pdfBusy) return;
    pdfBusy = true;
    pdfError = null;
    try {
      const blob = await fetchCustomerReceiptPdf(client, p.businessId, receiptId);
      const name = `Receipt-${number}.pdf`;
      await saveFile(new File([blob], name, { type: 'application/pdf' }), name);
    } catch (e) {
      pdfError = toPresentedError(e).message;
    } finally {
      pdfBusy = false;
    }
  }

  const backHref = $derived(p ? `${p.tenant}/receivables/receipts` : '');
</script>

<svelte:head
  ><title
    >{receipt.data?.receiptNumber ?? m.finance_recv_receipts_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.receipts}
  <StateNotice
    icon="forbidden"
    title={m.finance_recv_receipts_title()}
    body={m.finance_recv_forbidden({ business: p.businessName })}
  />
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <Button
      variant="ghost"
      size="sm"
      href={backHref}
      class="-mb-4 -ml-3 self-start text-muted-foreground"
      ><Icon name="arrow-left" size={16} />{m.finance_recv_receipts_title()}</Button
    >
    <SectionView
      state={section}
      noun={m.finance_recv_receipts_noun()}
      featureLabel={m.finance_recv_title()}
      onRetry={() => receipt.refetch()}
      retrying={receipt.isFetching}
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
            {#each [0, 1] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="h-4 w-48" /><Skeleton class="ml-auto h-4 w-24" />
              </div>
            {/each}
          </div>
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(v)}
        {@const voided = v.status === 'voided'}
        <div class="flex flex-col gap-10">
          <header class="flex flex-wrap items-end justify-between gap-4">
            <div class="flex flex-col gap-1.5">
              <div class="flex flex-wrap items-center gap-3">
                <h1
                  class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground tabular-nums"
                >
                  {v.receiptNumber}
                </h1>
                {#if voided}<Badge tone="destructive">{m.finance_recv_voided()}</Badge>{/if}
              </div>
              <p class="text-sm text-muted-foreground">
                {m.finance_recv_receipt_lead({
                  customer: v.customerName,
                  date: formatDateKey(v.receivedOn),
                })}
              </p>
            </div>
            <div class="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="touch"
                href={`${p.tenant}/receivables/${v.customerId}`}
                >{m.finance_recv_see_account()}</Button
              >
              <Button
                variant="outline"
                size="touch"
                loading={pdfBusy}
                onclick={() => downloadPdf(v.receiptNumber)}
                data-receipt-pdf
                >{#if !pdfBusy}<Icon name="download" size={16} />{/if}{m.inv_pay_pdf()}</Button
              >
              {#if !voided && access.receive && !isZero(v.unallocatedAmount)}
                <Button
                  variant="outline"
                  size="touch"
                  onclick={() => {
                    applyError = null;
                    applyOpen = true;
                  }}
                  data-receipt-apply>{m.finance_recv_apply()}</Button
                >
              {/if}
              {#if !voided && access.voidReceipt}
                <Button variant="outline" size="touch" onclick={openVoid} data-receipt-void
                  ><Icon name="close" size={16} />{m.finance_recv_void()}</Button
                >
              {/if}
            </div>
          </header>

          {#if pdfError}<Alert tone="destructive">{pdfError}</Alert>{/if}

          {#if voided && v.voidedAt}
            <Alert tone="warning">
              {m.finance_recv_voided_on({
                when: when(v.voidedAt),
                by: v.voidedByName ?? '—',
                reason: v.voidReason ?? '',
              })}
            </Alert>
          {/if}

          <dl class="grid gap-x-8 gap-y-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.finance_recv_amount()}</dt>
              <dd
                class={[
                  'text-lg font-semibold tabular-nums',
                  voided ? 'text-muted-foreground line-through' : 'text-foreground',
                ]}
              >
                {money(v.amount, v.currency)}
              </dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.finance_recv_method()}</dt>
              <dd class="text-foreground">
                {receiptMethodLabel(v.method)}{#if v.receivedInto}
                  · {v.receivedInto === 'cash_drawer'
                    ? m.finance_recv_into_drawer()
                    : m.finance_recv_into_hand()}{/if}
              </dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.finance_recv_reference()}</dt>
              <dd class="text-foreground tabular-nums">{v.reference ?? '—'}</dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.finance_recv_col_left()}</dt>
              <dd class="text-foreground tabular-nums">
                {isZero(v.unallocatedAmount) ? '—' : money(v.unallocatedAmount, v.currency)}
              </dd>
            </div>
            {#if v.note}
              <div class="flex flex-col gap-1 sm:col-span-2 lg:col-span-4">
                <dt class="text-muted-foreground">{m.finance_recv_note()}</dt>
                <dd class="text-foreground">{v.note}</dd>
              </div>
            {/if}
          </dl>

          <section class="flex flex-col gap-3" aria-labelledby="cr-paid">
            <h2 id="cr-paid" class="text-base font-semibold text-foreground">
              {voided ? m.finance_recv_paid_voided() : m.finance_recv_paid()}
            </h2>
            {#if v.allocations.length === 0}
              <p class="text-sm text-muted-foreground">{m.finance_recv_paid_none()}</p>
            {:else}
              <ul class="divide-y border-y">
                {#each v.allocations as a (a.id)}
                  <li class="flex items-center justify-between gap-4 py-3 text-sm">
                    <span class="flex min-w-0 flex-col">
                      {#if a.orderId}
                        <Button
                          variant="link"
                          href={`${p.tenant}/orders/${a.orderId}`}
                          class="h-auto min-h-11 justify-start p-0 font-medium text-foreground tabular-nums"
                          >{a.label}</Button
                        >
                      {:else}
                        <span class="font-medium text-foreground"
                          >{m.finance_recv_kind_opening()}</span
                        >
                      {/if}
                      <span class="text-xs text-muted-foreground tabular-nums"
                        >{when(a.createdAt)}</span
                      >
                    </span>
                    <span
                      class={[
                        'shrink-0 tabular-nums',
                        voided ? 'text-muted-foreground line-through' : 'text-foreground',
                      ]}>{money(a.amount, v.currency)}</span
                    >
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        </div>

        <ConfirmDialog
          bind:open={applyOpen}
          title={m.finance_recv_apply_title({ number: v.receiptNumber })}
          description={m.finance_recv_apply_desc({
            amount: money(v.unallocatedAmount, v.currency),
          })}
          confirmLabel={m.finance_recv_apply()}
          busy={applyBusy}
          onConfirm={apply}
        >
          {#if applyError}<Alert tone="destructive">{applyError}</Alert>{/if}
        </ConfirmDialog>

        <Dialog.Root bind:open={voidOpen}>
          <Dialog.Content class="max-w-md">
            <form class="flex flex-col gap-5" onsubmit={submitVoid} novalidate>
              <Dialog.Header>
                <Dialog.Title>{m.finance_recv_void_title({ number: v.receiptNumber })}</Dialog.Title
                >
                <Dialog.Description>
                  {m.finance_recv_void_desc()}
                  {#if v.receivedInto === 'cash_drawer'}
                    {m.finance_recv_void_desc_drawer({ amount: money(v.amount, v.currency) })}
                  {/if}
                </Dialog.Description>
              </Dialog.Header>
              <Field.Root invalid={touched && !reason.trim()} required>
                <Field.Label>{m.finance_recv_void_reason()}</Field.Label>
                <Textarea bind:value={reason} rows={3} maxlength={500} />
                <Field.Error
                  message={touched && !reason.trim()
                    ? m.err_customer_receipt_void_reason_required()
                    : undefined}
                />
              </Field.Root>
              {#if voidError}<Alert tone="destructive">{voidError}</Alert>{/if}
              <Dialog.Footer>
                <Button variant="outline" size="touch" onclick={() => (voidOpen = false)}
                  >{m.finance_recv_void_keep()}</Button
                >
                <Button type="submit" variant="destructive" size="touch" loading={voidBusy}
                  >{m.finance_recv_void()}</Button
                >
              </Dialog.Footer>
            </form>
          </Dialog.Content>
        </Dialog.Root>
      {/snippet}
    </SectionView>
  </div>
{/if}
