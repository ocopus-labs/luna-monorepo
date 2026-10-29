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
  import {
    Alert,
    Button,
    Dialog,
    FactList,
    Field,
    PageHeader,
    RowActions,
    Section,
    StatusBadge,
    Textarea,
    cellMoneyText,
    moneyText,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { isZero, paymentMethodLabel, paymentSourceLabel } from '$lib/inventory/payables';
  import SectionView from '$lib/section/SectionView.svelte';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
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
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.inv_pay_payments()}
      back={{ href: backHref, label: m.inv_pay_payments() }}
    />
    <InventoryGate
      page={p}
      reason={access.reason}
      feature="purchasing"
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_u4_pay_forbidden_title()}
      forbiddenBody={m.inv_pay_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <SectionView
      state={section}
      noun={m.inv_pay_payments_noun()}
      featureLabel={m.inv_title()}
      onRetry={() => payment.refetch()}
      retrying={payment.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <PageHeader
            title={m.inv_pay_col_payment()}
            back={{ href: backHref, label: m.inv_pay_payments() }}
          />
          <FactList label={m.inv_u4_paym_facts()} facts={[]} loading />
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(v)}
        {@const voided = v.status === 'voided'}
        <div class="flex flex-col gap-8">
          <PageHeader
            title={v.paymentNumber}
            back={{ href: backHref, label: m.inv_pay_payments() }}
          >
            {#snippet status()}
              {#if voided}<StatusBadge tone="destructive" label={m.inv_pay_voided()} />{/if}
            {/snippet}
            {#snippet meta()}
              {m.inv_pay_detail_lead({
                supplier: v.supplier.name,
                date: formatDateKey(v.paidOn),
                by: v.createdByName ?? '—',
              })}
            {/snippet}
            {#snippet actions()}
              {#if !voided && access.recordPayment}
                <RowActions
                  label={v.paymentNumber}
                  actions={[
                    {
                      label: m.inv_pay_void(),
                      icon: 'close',
                      variant: 'destructive',
                      onSelect: openVoid,
                    },
                  ]}
                />
              {/if}
              <Button variant="outline" href={`${p.tenant}/inventory/payables/${v.supplier.id}`}
                >{m.inv_pay_see_supplier()}</Button
              >
            {/snippet}
          </PageHeader>

          {#if voided && v.voidedAt}
            <Alert tone="warning">
              {m.inv_pay_voided_on({
                when: when(v.voidedAt),
                by: v.voidedByName ?? '—',
                reason: v.voidReason ?? '',
              })}
            </Alert>
          {/if}

          <FactList
            label={m.inv_u4_paym_facts()}
            facts={[
              {
                id: 'amount',
                label: m.inv_pay_col_amount(),
                value: moneyText(v.amount, v.currency)?.short ?? '',
                exact: moneyText(v.amount, v.currency)?.exact,
                sub: voided ? m.inv_pay_voided() : null,
                tone: voided ? 'destructive' : 'default',
              },
              {
                id: 'method',
                label: m.inv_pay_method(),
                value: paymentMethodLabel(v.method),
                sub: paymentSourceLabel(v.paidFrom),
              },
              ...(v.reference
                ? [{ id: 'ref', label: m.inv_pay_reference(), value: v.reference }]
                : []),
              ...(!isZero(v.unallocatedAmount) && !voided
                ? [
                    {
                      id: 'left',
                      label: m.inv_pay_col_left(),
                      value: moneyText(v.unallocatedAmount, v.currency)?.short ?? '',
                    },
                  ]
                : []),
            ]}
          />
          {#if v.note}<p class="-mt-4 text-sm text-muted-foreground">{v.note}</p>{/if}

          <Section
            title={voided ? m.inv_pay_settled_voided() : m.inv_pay_settled()}
            count={v.allocations.length || undefined}
          >
            {#if v.allocations.length === 0}
              <p class="text-sm text-muted-foreground">{m.inv_pay_settled_none()}</p>
            {:else}
              <ul class="divide-y border-y">
                {#each v.allocations as a (a.id)}
                  <li class="flex min-h-14 items-center justify-between gap-4 py-2 text-sm">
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
                      ]}>{cellMoneyText(a.amount, v.currency)?.short}</span
                    >
                  </li>
                {/each}
              </ul>
            {/if}
          </Section>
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
