<script lang="ts">
  import {
    ApiError,
    applyCustomerReceipt,
    fetchCustomerReceipt,
    type CustomerReceipt,
    fetchCustomerReceiptPdf,
    formatDateKey,
    formatDateTime,
    invalidateReceivables,
    receivableKeys,
    toPresentedError,
    voidCustomerReceipt,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    ConfirmDialog,
    DataTable,
    Dialog,
    DropdownMenu,
    ErrorState,
    FactList,
    Field,
    Icon,
    IconButton,
    PageEmpty,
    PageHeader,
    Section,
    StatusBadge,
    Textarea,
    cellMoneyText,
    createDataTable,
    moneyColumn,
    textColumn,
    toast,
    type ColumnDef,
    type Fact,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { financePage } from '$lib/finance/access';
  import { isZero } from '$lib/inventory/payables';
  import { receiptMethodLabel } from '$lib/receivables/format';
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
   * with who, when and why. UI-4c Detail: facts, then what it paid on the
   * shared `DataTable`; apply is the one primary while an advance is left,
   * and Void sits in the overflow menu.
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
  const money = (v: string, c: string) => cellMoneyText(v, c)?.short ?? '';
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

  const v = $derived(receipt.data ?? null);
  const voided = $derived(v?.status === 'voided');
  const facts = $derived<Fact[]>(
    v
      ? [
          {
            id: 'amount',
            label: m.finance_recv_amount(),
            value: money(v.amount, v.currency),
            sub: voided ? m.finance_ui_recv_not_counted() : null,
            tone: voided ? 'warning' : 'default',
          },
          {
            id: 'method',
            label: m.finance_recv_method(),
            value: receiptMethodLabel(v.method),
            sub: v.receivedInto
              ? v.receivedInto === 'cash_drawer'
                ? m.finance_recv_into_drawer()
                : m.finance_recv_into_hand()
              : null,
          },
          { id: 'ref', label: m.finance_recv_reference(), value: v.reference ?? '—' },
          {
            id: 'left',
            label: m.finance_recv_col_left(),
            value: isZero(v.unallocatedAmount)
              ? m.finance_ui_recv_all_used()
              : money(v.unallocatedAmount, v.currency),
          },
          ...(v.note ? [{ id: 'note', label: m.finance_recv_note(), value: v.note }] : []),
        ]
      : [],
  );
  type Alloc = CustomerReceipt['allocations'][number];
  const allocColumns: ColumnDef<Alloc>[] = [
    textColumn<Alloc>({
      id: 'bill',
      header: m.finance_recv_col_bill(),
      value: (a) => (a.orderId ? a.label : m.finance_recv_kind_opening()),
      sub: (a) => when(a.createdAt),
      primary: true,
      def: { enableSorting: false, size: 300 },
    }),
    moneyColumn<Alloc>({
      id: 'amount',
      header: m.finance_ui_recv_col_paid(),
      amount: (a) => a.amount,
      currency: () => v?.currency ?? p?.currency ?? 'INR',
      def: { enableSorting: false },
    }),
  ];
  const allocModel = createDataTable<Alloc>({
    get data() {
      return v?.allocations ?? [];
    },
    columns: allocColumns,
    getRowId: (a) => a.id,
  });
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
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.finance_recv_receipts_title()}
      back={{ href: backHref, label: m.finance_recv_receipts_title() }}
    />
    <PageEmpty
      kind="restricted"
      title={m.finance_ui_recv_restricted_title()}
      description={m.finance_recv_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <PageHeader
      title={v?.receiptNumber ?? m.finance_ui_recv_receipt()}
      description={v
        ? m.finance_recv_receipt_lead({
            customer: v.customerName,
            date: formatDateKey(v.receivedOn),
          })
        : undefined}
      back={{ href: backHref, label: m.finance_recv_receipts_title() }}
    >
      {#snippet status()}
        {#if voided}<StatusBadge tone="destructive" label={m.finance_recv_voided()} />{/if}
      {/snippet}
      {#snippet actions()}
        {#if v}
          <Button variant="outline" href={`${p.tenant}/receivables/${v.customerId}`}
            >{m.finance_recv_see_account()}</Button
          >
          <Button
            variant="outline"
            loading={pdfBusy}
            onclick={() => downloadPdf(v.receiptNumber)}
            data-receipt-pdf
            >{#if !pdfBusy}<Icon name="download" size={16} />{/if}{m.inv_pay_pdf()}</Button
          >
          {#if !voided && access.receive && !isZero(v.unallocatedAmount)}
            <Button
              onclick={() => {
                applyError = null;
                applyOpen = true;
              }}
              data-receipt-apply>{m.finance_recv_apply()}</Button
            >
          {/if}
          {#if !voided && access.voidReceipt}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <IconButton
                    {...props}
                    icon="more"
                    variant="ghost"
                    label={m.finance_ui_recv_more({ number: v.receiptNumber })}
                    data-receipt-more
                  />
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                <DropdownMenu.Item variant="destructive" onSelect={openVoid} data-receipt-void
                  ><Icon name="close" size={16} />{m.finance_recv_void()}</DropdownMenu.Item
                >
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          {/if}
        {/if}
      {/snippet}
    </PageHeader>

    {#if receipt.isError && !v}
      <ErrorState
        level={2}
        title={m.finance_ui_recv_receipt_error_title()}
        message={m.finance_ui_recv_account_error()}
        onRetry={() => receipt.refetch()}
        retrying={receipt.isFetching}
        class="items-start text-left"
      />
    {:else}
      {#if pdfError}<Alert tone="destructive">{pdfError}</Alert>{/if}
      {#if voided && v?.voidedAt}
        <Alert tone="warning">
          {m.finance_recv_voided_on({
            when: when(v.voidedAt),
            by: v.voidedByName ?? '—',
            reason: v.voidReason ?? '',
          })}
        </Alert>
      {/if}

      <FactList
        label={m.finance_ui_recv_receipt_facts()}
        {facts}
        loading={receipt.isPending}
        skeleton={4}
      />

      <Section title={voided ? m.finance_recv_paid_voided() : m.finance_recv_paid()}>
        <DataTable
          model={allocModel}
          label={voided ? m.finance_recv_paid_voided() : m.finance_recv_paid()}
          status={receipt.isPending ? 'loading' : 'data'}
          rowHref={(a) =>
            a.orderId ? `${p.tenant}/orders/${a.orderId}` : `${p.tenant}/books/opening`}
          rowLabel={(a) => a.label}
          stickyFirstColumn
          skeletonRows={2}
          exportFilename={null}
        >
          {#snippet empty()}
            <p class="border-y py-6 text-sm text-muted-foreground">{m.finance_recv_paid_none()}</p>
          {/snippet}
        </DataTable>
      </Section>
    {/if}

    {#if v}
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
              <Dialog.Title>{m.finance_recv_void_title({ number: v.receiptNumber })}</Dialog.Title>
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
    {/if}
  </div>
{/if}
