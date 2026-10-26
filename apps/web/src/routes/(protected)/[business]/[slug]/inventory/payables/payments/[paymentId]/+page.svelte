<script lang="ts">
  import {
    fetchVendorPayment,
    formatDateKey,
    formatDateTime,
    formatMoney,
    invalidatePurchasing,
    purchasingKeys,
    toPresentedError,
    toSectionState,
    voidVendorPayment,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Badge, Button, Dialog, Field, Icon, Skeleton, Textarea, toast } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { isZero, paymentMethodLabel, paymentSourceLabel } from '$lib/inventory/payables';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One vendor payment (RX-07): how and from where it was paid, and what it
   * settled. A manager can void a payment entered by mistake (RX-07b, reason
   * required): the server gives its bills back what it paid, drops its
   * advance, puts drawer cash back into the open session and reverses the
   * books. A voided payment stays here, marked, with who, when and why.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const paymentId = $derived(page.params.paymentId ?? '');

  const payment = createQuery(() => ({
    queryKey: purchasingKeys.vendorPayment(p?.businessId ?? '', paymentId),
    queryFn: () => fetchVendorPayment(client, p!.businessId, paymentId),
    enabled: !!p && !!access?.vendorPayments && !!paymentId,
  }));
  const section = $derived(toSectionState(payment, { isEmpty: () => false }));
  const money = (v: string, c: string) => formatMoney(v, c);
  const when = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });

  let voidOpen = $state(false);
  let reason = $state('');
  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  function openVoid() {
    voidOpen = true;
    reason = '';
    touched = false;
    error = null;
  }

  async function submitVoid(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    error = null;
    if (!p || busy || !reason.trim()) return;
    busy = true;
    try {
      const res = await voidVendorPayment(client, p.businessId, paymentId, reason.trim());
      voidOpen = false;
      await invalidatePurchasing(queryClient, p.businessId);
      toast.success(m.inv_pay_toast_voided({ number: res.payment.paymentNumber }));
    } catch (e) {
      const presented = toPresentedError(e);
      error = presented.message;
      // Someone else voided it meanwhile: show the payment as it is now.
      if (presented.code === 'VENDOR_PAYMENT_ALREADY_VOIDED') {
        await invalidatePurchasing(queryClient, p.businessId);
      }
    } finally {
      busy = false;
    }
  }

  const backHref = $derived(p ? `${p.tenant}/inventory/payables/payments` : '');
</script>

<svelte:head
  ><title
    >{payment.data?.paymentNumber ?? m.inv_pay_payments()} · {m.inv_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.vendorPayments}
  <StateNotice
    icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
    title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
    body={access.reason === 'feature_disabled'
      ? m.inv_po_off_body()
      : m.inv_pay_forbidden({ business: p.businessName })}
  />
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <Button
      variant="ghost"
      size="sm"
      href={backHref}
      class="-mb-4 -ml-3 self-start text-muted-foreground"
      ><Icon name="arrow-left" size={16} />{m.inv_pay_payments()}</Button
    >
    <SectionView
      state={section}
      noun={m.inv_pay_payments_noun()}
      featureLabel={m.inv_title()}
      onRetry={() => payment.refetch()}
      retrying={payment.isFetching}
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
                  {v.paymentNumber}
                </h1>
                {#if voided}<Badge tone="destructive">{m.inv_pay_voided()}</Badge>{/if}
              </div>
              <p class="text-sm text-muted-foreground">
                {m.inv_pay_detail_lead({
                  supplier: v.supplier.name,
                  date: formatDateKey(v.paidOn),
                  by: v.createdByName ?? '—',
                })}
              </p>
            </div>
            <div class="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="touch"
                href={`${p.tenant}/inventory/payables/${v.supplier.id}`}
                >{m.inv_pay_see_supplier()}</Button
              >
              {#if !voided && access.recordPayment}
                <Button variant="outline" size="touch" onclick={openVoid}
                  ><Icon name="close" size={16} />{m.inv_pay_void()}</Button
                >
              {/if}
            </div>
          </header>

          {#if voided && v.voidedAt}
            <Alert tone="warning">
              {m.inv_pay_voided_on({
                when: when(v.voidedAt),
                by: v.voidedByName ?? '—',
                reason: v.voidReason ?? '',
              })}
            </Alert>
          {/if}

          <dl class="grid gap-x-8 gap-y-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_pay_col_amount()}</dt>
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
              <dt class="text-muted-foreground">{m.inv_pay_method()}</dt>
              <dd class="text-foreground">
                {paymentMethodLabel(v.method)} · {paymentSourceLabel(v.paidFrom)}
              </dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_pay_reference()}</dt>
              <dd class="text-foreground tabular-nums">{v.reference ?? '—'}</dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_pay_col_left()}</dt>
              <dd class="text-foreground tabular-nums">
                {isZero(v.unallocatedAmount) ? '—' : money(v.unallocatedAmount, v.currency)}
              </dd>
            </div>
            {#if v.note}
              <div class="flex flex-col gap-1 sm:col-span-2 lg:col-span-4">
                <dt class="text-muted-foreground">{m.inv_pay_note()}</dt>
                <dd class="text-foreground">{v.note}</dd>
              </div>
            {/if}
          </dl>

          <section class="flex flex-col gap-3" aria-labelledby="vp-settled">
            <h2 id="vp-settled" class="text-base font-semibold text-foreground">
              {voided ? m.inv_pay_settled_voided() : m.inv_pay_settled()}
            </h2>
            {#if v.allocations.length === 0}
              <p class="text-sm text-muted-foreground">{m.inv_pay_settled_none()}</p>
            {:else}
              <ul class="divide-y border-y">
                {#each v.allocations as a (a.id)}
                  <li class="flex items-center justify-between gap-4 py-3 text-sm">
                    <span class="flex min-w-0 flex-col">
                      {#if a.billId}
                        <Button
                          variant="link"
                          href={`${p.tenant}/inventory/bills/${a.billId}`}
                          class="h-auto min-h-11 justify-start p-0 font-medium text-foreground tabular-nums"
                          >{a.billNumber ?? '—'}{a.supplierInvoiceNo
                            ? ` · ${a.supplierInvoiceNo}`
                            : ''}</Button
                        >
                      {:else}
                        <span class="font-medium text-foreground">{m.inv_pay_opening()}</span>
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

        <Dialog.Root bind:open={voidOpen}>
          <Dialog.Content class="max-w-md">
            <form class="flex flex-col gap-5" onsubmit={submitVoid} novalidate>
              <Dialog.Header>
                <Dialog.Title>{m.inv_pay_void_title({ number: v.paymentNumber })}</Dialog.Title>
                <Dialog.Description>
                  {m.inv_pay_void_desc()}
                  {#if v.paidFrom === 'cash_drawer'}
                    {m.inv_pay_void_desc_drawer({ amount: money(v.amount, v.currency) })}
                  {/if}
                </Dialog.Description>
              </Dialog.Header>
              <Field.Root invalid={touched && !reason.trim()} required>
                <Field.Label>{m.inv_pay_void_reason()}</Field.Label>
                <Textarea bind:value={reason} rows={3} maxlength={500} />
                <Field.Error
                  message={touched && !reason.trim()
                    ? m.err_vendor_payment_void_reason_required()
                    : undefined}
                />
              </Field.Root>
              {#if error}<Alert tone="destructive">{error}</Alert>{/if}
              <Dialog.Footer>
                <Button variant="outline" size="touch" onclick={() => (voidOpen = false)}
                  >{m.inv_pay_void_keep()}</Button
                >
                <Button type="submit" variant="destructive" size="touch" loading={busy}
                  >{m.inv_pay_void()}</Button
                >
              </Dialog.Footer>
            </form>
          </Dialog.Content>
        </Dialog.Root>
      {/snippet}
    </SectionView>
  </div>
{/if}
