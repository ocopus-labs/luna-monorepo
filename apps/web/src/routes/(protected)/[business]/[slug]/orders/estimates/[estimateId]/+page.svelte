<script lang="ts">
  import {
    deleteEstimate,
    estimateKeys,
    fetchEstimate,
    fetchEstimatePdf,
    formatDateKey,
    invalidateEstimates,
    setEstimateStatus,
    shareEstimate,
    toPresentedError,
    toSectionState,
    type Estimate,
    type EstimateLine,
    type EstimateManualStatus,
    type EstimateShare,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    ConfirmDialog,
    DataTable,
    FactList,
    Icon,
    PageHeader,
    RowActions,
    Section,
    StatusBadge,
    TableSkeleton,
    createDataTable,
    moneyColumn,
    textColumn,
    toast,
    type ColumnDef,
    type Fact,
    type RowAction,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import { ordersPage } from '$lib/orders/access';
  import { browserStaffClient } from '$lib/session/staff';
  import SectionView from '$lib/section/SectionView.svelte';
  import ConvertDialog from '$lib/estimates/ConvertDialog.svelte';
  import EstimateTotals from '$lib/estimates/EstimateTotals.svelte';
  import ShareDialog from '$lib/estimates/ShareDialog.svelte';
  import {
    ESTIMATE_STATUS_TONE,
    estimateStatusLabel,
    partyLabel,
    rateLabel,
    validityLabel,
  } from '$lib/estimates/format';
  import type { PageProps } from './$types';

  /**
   * One estimate (RX-70, UI-4 Detail: read first, one primary action, the
   * rest in the overflow): who it is for, its dates and where it stands,
   * the lines as the server priced them and the totals (GST shown, never
   * posted). Convert to order is the primary action for managers; share,
   * PDF, mark accepted or declined, edit and delete live in the menu.
   */
  let { data, params }: PageProps = $props();
  const o = $derived(ordersPage(data)!);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const ref = $derived({ businessId: o.businessId, estimateId: params.estimateId });
  const listHref = $derived(`${o.tenant}/orders/estimates`);

  const q = createQuery(() => ({
    queryKey: estimateKeys.detail(ref),
    queryFn: () => fetchEstimate(client, ref),
    enabled: o.access.estimatesRead,
    refetchOnWindowFocus: true,
  }));
  const section = $derived(toSectionState(q, { isEmpty: () => false }));

  let busy = $state(false);
  let actionError = $state<string | null>(null);
  let converting = $state(false);
  let deleting = $state(false);
  let shareOpen = $state(false);
  let share = $state<EstimateShare | null>(null);

  async function run<T>(work: () => Promise<T>, done?: (r: T) => void) {
    if (busy) return;
    busy = true;
    actionError = null;
    try {
      const r = await work();
      await invalidateEstimates(queryClient, o.businessId);
      done?.(r);
    } catch (e) {
      actionError = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
  const mark = (e: Estimate, status: EstimateManualStatus) =>
    run(
      () => setEstimateStatus(client, ref, status),
      () =>
        toast.success(
          m.orders_est_toast_marked({ number: e.number, status: estimateStatusLabel(status) }),
        ),
    );
  const doShare = () =>
    run(
      () => shareEstimate(client, ref),
      (r) => {
        share = r;
        shareOpen = true;
      },
    );
  async function downloadPdf(e: Estimate) {
    await run(async () => {
      const blob = await fetchEstimatePdf(client, ref);
      const file = new File([blob], `${e.number.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`, {
        type: 'application/pdf',
      });
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    });
  }

  function overflow(e: Estimate): RowAction[] {
    const items: RowAction[] = [];
    if (o.access.estimatesShare && e.status !== 'declined' && e.status !== 'converted')
      items.push({ label: m.orders_est_action_share(), icon: 'share', onSelect: doShare });
    if (o.access.estimatesPdf)
      items.push({
        label: m.orders_est_action_pdf(),
        icon: 'download',
        onSelect: () => downloadPdf(e),
      });
    if (o.access.estimatesStatus && e.status === 'draft')
      items.push({
        label: m.orders_est_action_mark_sent(),
        icon: 'check',
        onSelect: () => mark(e, 'sent'),
      });
    if (o.access.estimatesStatus && (e.status === 'sent' || e.status === 'declined'))
      items.push({
        label:
          e.status === 'declined' ? m.orders_est_action_reopen() : m.orders_est_action_accepted(),
        icon: 'check',
        onSelect: () => mark(e, e.status === 'declined' ? 'sent' : 'accepted'),
      });
    if (o.access.estimatesStatus && (e.status === 'sent' || e.status === 'accepted'))
      items.push({
        label: m.orders_est_action_declined(),
        icon: 'close',
        onSelect: () => mark(e, 'declined'),
      });
    if (e.party.customerId)
      items.push({
        label: m.orders_est_action_customer_estimates(),
        icon: 'customers',
        href: `${listHref}?customer=${e.party.customerId}`,
      });
    if (e.can.delete && o.access.estimatesDelete)
      items.push({
        label: m.orders_est_action_delete(),
        icon: 'trash',
        variant: 'destructive',
        separatorBefore: items.length > 0,
        onSelect: () => (deleting = true),
      });
    return items;
  }

  function facts(e: Estimate): Fact[] {
    return [
      { id: 'for', label: m.orders_est_col_customer(), value: partyLabel(e.party) },
      { id: 'date', label: m.orders_est_date(), value: formatDateKey(e.issuedOn) },
      {
        id: 'valid',
        label: m.orders_est_valid_until_label(),
        value: formatDateKey(e.validUntil),
        // Only when it says more than the date: soon, today or past.
        sub:
          e.status === 'converted' || e.status === 'declined' || e.daysLeft > 3
            ? null
            : validityLabel(e.validUntil, e.daysLeft),
        tone: e.status === 'expired' ? 'warning' : 'default',
      },
      ...(e.order
        ? [{ id: 'order', label: m.orders_est_fact_order(), value: e.order.orderNumber }]
        : []),
    ];
  }

  const columns = $derived<ColumnDef<EstimateLine>[]>([
    textColumn<EstimateLine>({
      id: 'item',
      header: m.orders_est_col_item(),
      primary: true,
      value: (l) => l.name,
      sub: (l) =>
        [
          l.kind === 'manual' ? m.orders_est_typed_line() : null,
          l.taxCode ? `HSN ${l.taxCode}` : null,
          l.promotionName,
        ]
          .filter(Boolean)
          .join(' · ') || null,
      def: { enableSorting: false },
    }),
    textColumn<EstimateLine>({
      id: 'qty',
      header: m.orders_est_line_qty(),
      value: (l) => String(l.quantity),
      def: { enableSorting: false, meta: { numeric: true } },
    }),
    moneyColumn<EstimateLine>({
      id: 'rate',
      header: m.orders_est_col_rate(),
      amount: (l) => l.unitPrice,
      currency: () => q.data?.currency ?? o.currency,
      def: { enableSorting: false },
    }),
    moneyColumn<EstimateLine>({
      id: 'disc',
      header: m.orders_est_line_discount(),
      amount: (l) => l.discountAmount,
      currency: () => q.data?.currency ?? o.currency,
      def: { enableSorting: false },
    }),
    textColumn<EstimateLine>({
      id: 'gst',
      header: m.orders_est_line_gst(),
      value: (l) => rateLabel(l.taxRate),
      def: { enableSorting: false, meta: { numeric: true } },
    }),
    moneyColumn<EstimateLine>({
      id: 'amount',
      header: m.orders_est_col_amount(),
      amount: (l) => (Number(l.amount) - Number(l.discountAmount)).toFixed(2),
      currency: () => q.data?.currency ?? o.currency,
      def: { enableSorting: false },
    }),
  ]);
  const linesModel = createDataTable<EstimateLine>({
    get data() {
      return q.data?.lines ?? [];
    },
    get columns() {
      return columns;
    },
    getRowId: (l) => String(l.lineIndex),
    mode: 'client',
  });
</script>

<svelte:head><title>{q.data?.number ?? m.orders_est_one()} · {o.businessName}</title></svelte:head>

<div class="flex flex-col gap-8 pb-24 sm:pb-8" data-estimate-detail>
  <SectionView
    state={section}
    noun={m.orders_est_noun()}
    featureLabel={m.orders_est_title()}
    onRetry={() => q.refetch()}
    retrying={q.isFetching}
  >
    {#snippet loading()}
      <div class="flex flex-col gap-8">
        <PageHeader
          title={m.orders_est_one()}
          back={{ href: listHref, label: m.orders_est_back_to_list() }}
        />
        <FactList label={m.orders_est_facts()} facts={[]} loading />
        <TableSkeleton
          columns={[{ label: m.orders_est_col_item() }, { numeric: true }, { numeric: true }]}
          rows={4}
        />
      </div>
    {/snippet}
    {#snippet empty()}{/snippet}
    {#snippet data(e)}
      <div class="flex flex-col gap-8">
        <PageHeader title={e.number} back={{ href: listHref, label: m.orders_est_back_to_list() }}>
          {#snippet status()}
            <StatusBadge
              tone={ESTIMATE_STATUS_TONE[e.status]}
              label={estimateStatusLabel(e.status)}
            />
          {/snippet}
          {#snippet meta()}{m.orders_est_meta({
              date: formatDateKey(e.issuedOn),
              lines: String(e.lines.length),
            })}{/snippet}
          {#snippet actions()}
            {#if overflow(e).length}
              <RowActions actions={overflow(e)} label={e.number} />
            {/if}
            {#if e.editable && o.access.estimatesUpdate}
              <Button variant="outline" href={`${listHref}/${e.id}/edit`} data-edit-estimate
                ><Icon name="edit" size={16} />{m.common_edit()}</Button
              >
            {/if}
            {#if e.order}
              <Button href={`${o.tenant}/orders/${e.order.id}`} data-open-order
                ><Icon name="orders" size={16} />{m.orders_est_open_order({
                  number: e.order.orderNumber,
                })}</Button
              >
            {:else if e.can.convert && o.access.estimatesConvert}
              <Button onclick={() => (converting = true)} disabled={busy} data-convert
                ><Icon name="cart" size={16} />{m.orders_est_action_convert()}</Button
              >
            {:else if o.access.estimatesShare && e.status === 'draft'}
              <Button onclick={doShare} loading={busy} data-share
                ><Icon name="share" size={16} />{m.orders_est_action_share()}</Button
              >
            {/if}
          {/snippet}
        </PageHeader>

        {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
        {#if e.status === 'expired'}
          <Alert tone="warning">{m.orders_est_expired_note()}</Alert>
        {/if}

        <FactList label={m.orders_est_facts()} facts={facts(e)} />

        <Section title={m.orders_est_section_lines()} count={e.lines.length}>
          <DataTable
            model={linesModel}
            label={m.orders_est_lines_of({ number: e.number })}
            stickyFirstColumn
          />
        </Section>

        <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div class="flex flex-col gap-2">
            {#if e.notes}
              <h2 class="text-sm font-medium text-foreground">{m.orders_est_notes()}</h2>
              <p class="max-w-2xl text-sm whitespace-pre-line text-muted-foreground">{e.notes}</p>
            {/if}
          </div>
          <div class="flex flex-col gap-2">
            <EstimateTotals totals={e.totals} currency={e.currency} />
            <p class="text-xs text-muted-foreground">{m.orders_est_gst_not_posted()}</p>
          </div>
        </div>
      </div>

      {#if e.can.convert}
        <ConvertDialog
          bind:open={converting}
          {client}
          businessId={o.businessId}
          estimate={e}
          onConverted={(r) => {
            toast.success(m.orders_est_toast_converted({ number: e.number, order: r.orderNumber }));
            void goto(`${o.tenant}/orders/${r.orderId}`);
          }}
        />
      {/if}
      <ConfirmDialog
        bind:open={deleting}
        title={m.orders_est_delete_title({ number: e.number })}
        description={m.orders_est_delete_body()}
        confirmLabel={m.orders_est_action_delete()}
        tone="destructive"
        onConfirm={() =>
          run(
            () => deleteEstimate(client, ref),
            () => {
              toast.success(m.orders_est_toast_deleted({ number: e.number }));
              void goto(listHref);
            },
          )}
      />
    {/snippet}
  </SectionView>
  <ShareDialog bind:open={shareOpen} {share} />
</div>
