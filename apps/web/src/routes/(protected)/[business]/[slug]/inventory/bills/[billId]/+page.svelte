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
    dateKey,
    unitLabel,
    type PurchaseBill,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    DataTable,
    Dialog,
    FactList,
    Field,
    Icon,
    PageHeader,
    RowActions,
    Section,
    StatusBadge,
    TableSkeleton,
    Textarea,
    createDataTable,
    moneyColumn,
    moneyText,
    textColumn,
    toast,
    type ColumnDef,
    type Fact,
    type RowAction,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import {
    BILL_STATUS_TONE,
    billStatusLabel,
    itcReasonLabel,
    matchLabel,
  } from '$lib/inventory/bills';
  import { trimQty } from '$lib/inventory/purchasing';
  import SectionView from '$lib/section/SectionView.svelte';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import { absMoney, isNegative, isZero, sumPaise } from '$lib/inventory/payables';
  import { daysAgo } from '$lib/inventory/purchasing-figures';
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

  // ── UI-4c: facts, lines and the overflow menu ──
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const short = (v: string | null | undefined) =>
    v ? (moneyText(v, p!.currency)?.short ?? '') : '';
  const owes = (b: PurchaseBill) =>
    b.status === 'posted' &&
    !!b.outstanding &&
    !isZero(b.outstanding) &&
    !isNegative(b.outstanding);
  function billFacts(b: PurchaseBill): Fact[] {
    const itc = sumPaise([b.itcCgst, b.itcSgst, b.itcIgst]);
    const gst =
      b.supplyType === 'inter'
        ? m.inv_u4_bill_igst_sub({ amount: short(b.igstAmount) })
        : m.inv_u4_bill_cgst_sgst_sub({ cgst: short(b.cgstAmount), sgst: short(b.sgstAmount) });
    const late = owes(b) && b.dueDate < today;
    const out: Fact[] = [
      {
        id: 'total',
        label: m.inv_bill_col_total(),
        value: short(b.totalAmount),
        exact: moneyText(b.totalAmount, p!.currency)?.exact,
        sub: m.inv_u4_bill_taxable_sub({ taxable: short(b.taxableAmount), gst }),
      },
      {
        id: 'due',
        label: m.inv_bill_col_due(),
        value: formatDateKey(b.dueDate),
        sub: late
          ? m.inv_u4_bill_days_late({ days: String(daysAgo(today, b.dueDate)) })
          : m.inv_bill_credit_days({ days: b.creditDays }),
        tone: late ? 'warning' : 'default',
      },
    ];
    if (b.status === 'posted')
      out.push({
        id: 'owed',
        label: m.inv_pay_col_outstanding(),
        value: owes(b)
          ? short(b.outstanding)
          : b.outstanding && isNegative(b.outstanding)
            ? m.inv_pay_credit_of({ amount: short(absMoney(b.outstanding)) })
            : m.inv_u4_bill_paid(),
        sub:
          isZero(b.paidAmount) && isZero(b.returnedAmount)
            ? null
            : m.inv_u4_bill_settled_sub({
                paid: short(b.paidAmount),
                returned: short(b.returnedAmount),
              }),
        tone: late ? 'warning' : 'default',
      });
    out.push({
      id: 'itc',
      label: m.inv_bill_itc_claimable(),
      value: short(itc),
      sub: isZero(b.itcBlocked)
        ? null
        : m.inv_u4_bill_itc_blocked_sub({ amount: short(b.itcBlocked) }),
    });
    if (!isZero(b.varianceAmount))
      out.push({
        id: 'variance',
        label: m.inv_bill_variance(),
        value: short(b.varianceAmount),
        sub:
          b.status === 'posted'
            ? m.inv_bill_variance_split_value({
                stock: short(b.revaluedAmount),
                account: short(b.varianceAccountAmount),
              })
            : null,
      });
    return out;
  }
  function billOverflow(b: PurchaseBill): RowAction[] {
    const items: RowAction[] = [];
    if (b.status === 'posted' && access?.enterReturn)
      items.push({
        label: m.inv_ret_this_bill(),
        icon: 'undo',
        href: `${p!.tenant}/inventory/purchase-returns/new?bill=${b.id}`,
      });
    if (b.status === 'held' && access?.enterBill)
      items.push({
        label: m.inv_bill_cancel(),
        icon: 'close',
        variant: 'destructive',
        separatorBefore: items.length > 0,
        onSelect: () => ((cancelOpen = true), (error = null)),
      });
    return items;
  }
  type BillLine = PurchaseBill['lines'][number];
  const lineColumns: ColumnDef<BillLine>[] = [
    textColumn<BillLine>({
      id: 'item',
      header: m.inv_grn_col_item(),
      primary: true,
      value: (l) => l.description,
      sub: (l) =>
        !l.itcEligible && l.itcBlockReason
          ? `${l.grnNumber} · ${m.inv_bill_itc_blocked_because({ reason: itcReasonLabel(l.itcBlockReason) })}`
          : l.grnNumber,
      tag: (l) => (l.matchStatus === 'matched' ? null : matchLabel(l.matchStatus)),
      def: { size: 300, enableSorting: false },
    }),
    textColumn<BillLine>({
      id: 'qty',
      header: m.inv_grn_col_qty(),
      value: (l) =>
        l.kind === 'goods' ? `${trimQty(l.qty)} ${l.unit ? unitLabel(l.unit) : ''}` : null,
      def: { enableSorting: false, meta: { numeric: true } },
    }),
    moneyColumn<BillLine>({
      id: 'price',
      header: m.inv_bill_col_price(),
      amount: (l) => l.unitPrice,
      currency: () => p!.currency,
      sub: (l) =>
        l.kind === 'goods' && Number(l.refUnitPrice) !== Number(l.unitPrice)
          ? m.inv_u4_bill_ref_sub({ price: money(l.refUnitPrice) })
          : null,
      def: { enableSorting: false },
    }),
    moneyColumn<BillLine>({
      id: 'taxable',
      header: m.inv_bill_taxable(),
      amount: (l) => l.taxableValue,
      currency: () => p!.currency,
      sub: (l) => m.inv_u4_bill_gst_rate({ rate: trimQty(l.gstRate) }),
      def: { enableSorting: false },
    }),
  ];
  const linesModel = createDataTable<BillLine>({
    get data() {
      return bill.data?.lines ?? [];
    },
    columns: lineColumns,
    getRowId: (l, i) => l.id ?? String(i),
  });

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
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.inv_tab_bills()}
      back={{ href: `${p.tenant}/inventory/bills`, label: m.inv_tab_bills() }}
    />
    <InventoryGate
      page={p}
      reason={access.reason}
      feature="purchasing"
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_u4_bill_forbidden_title()}
      forbiddenBody={m.inv_bill_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <SectionView
      state={section}
      noun={m.inv_bill_noun_one()}
      featureLabel={m.inv_title()}
      onRetry={() => bill.refetch()}
      retrying={bill.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <PageHeader
            title={m.inv_tab_bills()}
            back={{ href: `${p.tenant}/inventory/bills`, label: m.inv_tab_bills() }}
          />
          <FactList label={m.inv_u4_bill_facts()} facts={[]} loading />
          <TableSkeleton
            columns={[
              { label: m.inv_grn_col_item() },
              { numeric: true },
              { numeric: true },
              { numeric: true },
            ]}
            rows={4}
          />
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(b)}
        <div class="flex flex-col gap-8">
          <PageHeader
            title={b.billNumber}
            back={{ href: `${p.tenant}/inventory/bills`, label: m.inv_tab_bills() }}
          >
            {#snippet status()}
              {#if b.status !== 'posted'}
                {@const tone = BILL_STATUS_TONE[b.status]}
                <StatusBadge
                  tone={tone === 'outline' ? 'neutral' : tone}
                  label={billStatusLabel(b.status)}
                />
              {/if}
              {#if b.matchStatus === 'mismatch'}
                <StatusBadge tone="warning" label={m.inv_bill_mismatch()} />
              {/if}
            {/snippet}
            {#snippet meta()}
              {m.inv_bill_detail_lead({
                supplier: b.supplier.name,
                number: b.supplierInvoiceNo,
                date: formatDateKey(b.supplierInvoiceDate),
                by: b.createdBy,
              })}
            {/snippet}
            {#snippet actions()}
              {#if billOverflow(b).length}
                <RowActions actions={billOverflow(b)} label={b.billNumber} />
              {/if}
              {#if b.status === 'held' && access.releaseBill}
                <Button onclick={() => ((releaseOpen = true), (error = null), (touched = false))}
                  ><Icon name="approval" size={16} />{m.inv_bill_release()}</Button
                >
              {/if}
              {#if b.status === 'posted' && access.recordPayment && owes(b)}
                <Button
                  href={`${p.tenant}/inventory/payables/pay?supplier=${b.supplier.id}&bill=${b.id}`}
                  ><Icon name="payments" size={16} />{m.inv_pay_this_bill()}</Button
                >
              {/if}
            {/snippet}
          </PageHeader>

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

          <FactList label={m.inv_u4_bill_facts()} facts={billFacts(b)} />
          {#if b.supplierGstin || b.note}
            <p class="-mt-4 text-sm text-muted-foreground tabular-nums">
              {#if b.supplierGstin}{m.inv_bill_gstin_line({
                  gstin: b.supplierGstin,
                  fy: b.financialYear,
                })}{/if}
              {#if b.note}<span class="block">{b.note}</span>{/if}
            </p>
          {/if}

          <Section title={m.inv_bill_lines()} count={b.lines.length}>
            <DataTable model={linesModel} label={m.inv_bill_lines()} stickyFirstColumn />
          </Section>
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
