<script lang="ts">
  import AppOrderChip from '$lib/orders/AppOrderChip.svelte';
  import {
    ApiError,
    ORDERS_API,
    applyOrderDiscount,
    deleteOrder,
    fetchEinvoice,
    fetchGatewayAttempt,
    fetchOrder,
    gatewayAttemptKey,
    fetchOrderPayments,
    fetchPosOrder,
    ewayBillKeys,
    fetchOrderEwayBill,
    minorFromApi,
    openSelfReport,
    ordersKeys,
    reprintKot,
    setOrderStatus,
    toPresentedError,
    voidPayment,
    fetchPosMenuRawSince,
    type PosMenuRaw,
    posKeys,
    posMenuSelect,
    type Approval,
    type CartDiscount,
    type ManualTender,
    type PaymentView,
    type PosOrder,
    type OrderPayments,
    type RefundState,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    POLL_INTERVALS,
    SETTLED_ORDER_PAYMENT_STATUSES,
    canAddItems,
    invoiceIssued,
    canMoveOrder,
    lateByMinutes,
    nextOrderVerb,
    type OrderPaymentStatus,
  } from '@ocopus/domain/browser';
  import {
    ActivityList,
    Badge,
    Button,
    ConfirmDialog,
    CopyButton,
    Dialog,
    DropdownMenu,
    ErrorState,
    Icon,
    PageEmpty,
    PageHeader,
    Section,
    Sheet,
    Skeleton,
    StatusBadge,
    toast,
    type ActivityEntry,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { ordersPage } from '$lib/orders/access';
  import { persisted } from '$lib/local/persisted';
  import { isOwner } from '$lib/tenant/shell-data';
  import OrderLines from '$lib/orders/detail/OrderLines.svelte';
  import PaymentRow from '$lib/orders/detail/PaymentRow.svelte';
  import RefundDialog from '$lib/orders/detail/RefundDialog.svelte';
  import RefundFirstRow from '$lib/orders/detail/RefundFirstRow.svelte';
  import RecordEwayBillDialog from '$lib/finance/gst/RecordEwayBillDialog.svelte';
  import SelfReport from '$lib/orders/detail/SelfReport.svelte';
  import TableMoveSheet from '$lib/orders/detail/TableMoveSheet.svelte';
  import ReceiptSection from '$lib/orders/detail/ReceiptSection.svelte';
  import { einvoiceStatusLabel, einvoiceStatusTone } from '$lib/finance/gst/einvoice-labels';
  import { ewayStatusLabel, ewayStatusTone } from '$lib/finance/gst/eway-bill-labels';
  import OrderReturnsSection from '$lib/returns/OrderReturnsSection.svelte';
  import OrderAlterationsSection from '$lib/alterations/OrderAlterationsSection.svelte';
  import OrderEstimateLink from '$lib/estimates/OrderEstimateLink.svelte';
  import { alterationServiceItems } from '$lib/alterations/format';
  import { describeActivity } from '$lib/orders/activity';
  import { classifyWrite } from '$lib/orders/errors';
  import {
    dateTimeLabel,
    expectedTenderLabel,
    orderStatus,
    paymentStatus,
    payOpensOn,
    placeLabel,
    shortNumber,
    sourceLabel,
    timeLabel,
  } from '$lib/orders/format';
  import { useOrdersLive } from '$lib/orders/live.svelte';
  import ReasonField from '$lib/orders/ReasonField.svelte';
  import GatewayGuard from '$lib/payment/GatewayGuard.svelte';
  import PaymentPanel from '$lib/payment/PaymentPanel.svelte';
  import ApprovalDialog from '$lib/pos/ApprovalDialog.svelte';
  import DiscountDialog from '$lib/pos/DiscountDialog.svelte';
  import { money } from '$lib/pos/money';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';
  import { useTenders } from '$lib/pos/tenders-query.svelte';

  /**
   * One order (orders-kds-brief §8; ORD-FR-20..45, -66..72). Two planes:
   * the kitchen (lines with their state and actions, then the activity) and
   * the money (bill, payments with refunds nested, the customer's report,
   * e-invoice). The order, payments and e-invoice load separately, so one
   * failing part never blanks the page (ORD-FR-20). Live via the orders
   * room; while disconnected it polls every 20 s (ORD-FR-18, -19).
   */
  let { data, params }: PageProps = $props();
  const o = $derived(ordersPage(data)!);
  const access = $derived(o.access);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const orderId = $derived(params.orderId);
  const now = useNow(30_000);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ordersKeys.order(o.businessId, orderId) });
    void queryClient.invalidateQueries({ queryKey: ordersKeys.payments(o.businessId, orderId) });
    // CQ-16 (R-6): a payment, refund or invoice changes the bill Print sends.
    void queryClient.invalidateQueries({ queryKey: ordersKeys.receipt(o.businessId, orderId) });
    void queryClient.invalidateQueries({ queryKey: ['biz', o.businessId, 'orders', 'refunds'] });
    void queryClient.invalidateQueries({ queryKey: ordersKeys.active(o.businessId) });
    void queryClient.invalidateQueries({ queryKey: gatewayAttemptKey(o.businessId, orderId) });
  };
  const live = useOrdersLive(
    () => o.businessId,
    () => refresh(),
  );
  const poll = () =>
    live.poll(ORDERS_API.paymentEvents ? POLL_INTERVALS.lists : POLL_INTERVALS.detail);

  const orderQ = createQuery(() => ({
    queryKey: ordersKeys.order(o.businessId, orderId),
    queryFn: () => fetchOrder(client, o.businessId, orderId),
    refetchInterval: poll,
  }));
  // The menu's photos for the lines: shared with the till's cache, and
  // decoration only, so a failure just leaves the lines without them.
  // The key caches the raw menu DTO (class A, read-layer-brief §4.3).
  const menuQ = createQuery(() =>
    persisted(
      {
        queryKey: posKeys.menu(o.businessId),
        queryFn: () =>
          fetchPosMenuRawSince(
            client,
            o.businessId,
            queryClient.getQueryData<PosMenuRaw>(posKeys.menu(o.businessId)),
          ),
        select: posMenuSelect(o.currency),
        staleTime: 5 * 60_000,
        retry: false,
      },
      queryClient,
    ),
  );
  const lineImages = $derived(
    new Map((menuQ.data?.items ?? []).map((i) => [i.id, i.image ?? null] as const)),
  );
  const paymentsQ = createQuery(() => ({
    queryKey: ordersKeys.payments(o.businessId, orderId),
    queryFn: () => fetchOrderPayments(client, o.businessId, orderId, o.currency),
    refetchInterval: poll,
  }));
  const einvoiceQ = createQuery(() => ({
    queryKey: ordersKeys.einvoice(o.businessId, orderId),
    queryFn: () => fetchEinvoice(client, o.businessId, orderId),
    enabled: access.einvoiceRead && !!orderQ.data?.invoiceNumber,
  }));
  // RX-25: the e-way bill the portal issued (number, validity).
  const ewayQ = createQuery(() => ({
    queryKey: ewayBillKeys.order(o.businessId, orderId),
    queryFn: () => fetchOrderEwayBill(client, o.businessId, orderId),
    enabled: access.ewayBillRead && !!orderQ.data?.invoiceNumber,
  }));
  let ewayRecordOpen = $state(false);
  const fmtEwayTime = (iso: string | null | undefined) =>
    iso
      ? new Intl.DateTimeFormat('en-IN', {
          timeZone: o.timezone,
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(iso))
      : '';

  // ORD-FR-23: the pending gateway charge is the server's, so every device
  // that opens this order shows the same guard (BE-POS-06).
  const attemptQ = createQuery(() => ({
    queryKey: gatewayAttemptKey(o.businessId, orderId),
    queryFn: () => fetchGatewayAttempt(client, o.businessId, orderId),
    enabled:
      access.gatewayAttempt &&
      !!orderQ.data &&
      orderQ.data.status !== 'cancelled' &&
      orderQ.data.balanceDueMinor > 0n,
    refetchInterval: poll,
  }));
  const guard = $derived(attemptQ.data ?? null);

  const order = $derived(orderQ.data ?? null);
  const payments = $derived(paymentsQ.data?.payments ?? []);
  const report = $derived(order && paymentsQ.data ? openSelfReport(payments, order.id) : null);
  const visiblePayments = $derived(payments.filter((p) => p.id !== report?.id));
  const status = $derived(order ? orderStatus(order.status) : null);
  const pay = $derived(order ? paymentStatus(order.paymentStatus) : null);
  // CQ-15: "UPI expected" while the guest's pay-at-counter choice is unpaid.
  const expected = $derived(
    order && ['pending', 'partial'].includes(order.paymentStatus)
      ? expectedTenderLabel(order.expectedTender)
      : null,
  );
  const late = $derived(
    order && !['completed', 'cancelled', 'refunded'].includes(order.status)
      ? lateByMinutes(order.targetAt, now.current)
      : null,
  );
  const settled = $derived(
    !!order && SETTLED_ORDER_PAYMENT_STATUSES.includes(order.paymentStatus as OrderPaymentStatus),
  );
  const lockedForStaff = $derived(settled && access.role === 'staff');
  const closed = $derived(
    !!order && ['completed', 'cancelled', 'refunded', 'pending_approval'].includes(order.status),
  );
  const payable = $derived(
    !!order &&
      access.pay &&
      order.balanceDueMinor > 0n &&
      order.status !== 'cancelled' &&
      order.status !== 'pending_approval',
  );
  // While the guard holds, nothing offers payment (POS-FR-44); an unread
  // attempt (loading) also holds it, so a stale page can't charge twice.
  const canPay = $derived(
    payable && !guard && (!access.gatewayAttempt || attemptQ.isSuccess || attemptQ.isError),
  );
  const verb = $derived(
    order && access.changeStatus
      ? nextOrderVerb({
          status: order.status,
          orderType: order.orderType,
          items: order.lines,
          kitchenDisplay: access.kitchenDisplay,
        })
      : null,
  );
  const name = $derived(order ? order.customerName : null);
  const source = $derived(order ? sourceLabel(order) : null);
  const tableMoves = $derived(
    !!order && access.tables && order.orderType === 'dine_in' && !!order.tableId && !closed,
  );

  // ── Activity (ORD-FR-24): server names only, never a raw id ─────────
  const activity = $derived<ActivityEntry[]>(
    (order?.audit ?? []).map((e, i) => {
      const line = describeActivity(e, order!, (v) =>
        typeof v === 'number' || typeof v === 'string'
          ? money(minorFromApi(v, order!.currency), order!.currency)
          : '',
      );
      return {
        id: `${e.at}-${i}`,
        time: timeLabel(e.at, o.timezone),
        at: e.at,
        text: line.text,
        detail: line.detail,
        emphasis: line.money,
      };
    }),
  );

  // ── Payment (shared with the till, ORD-FR-22) ───────────────────────
  let payOpen = $state(false);
  let posOrder = $state<PosOrder | null>(null);
  let payLoading = $state(false);
  let overrideOpen = $state(false);
  async function openPayment() {
    if (!order) return;
    payLoading = true;
    try {
      posOrder = await fetchPosOrder(client, o.businessId, order.id);
      payOpen = true;
    } catch (e) {
      toast.error(m.orders_detail_couldnt_open_payment(), {
        description: toPresentedError(e).message,
      });
    } finally {
      payLoading = false;
    }
  }
  function takePayment() {
    if (report) overrideOpen = true;
    else void openPayment();
  }
  // ?print=true (e.g. from a list's Print) prints the receipt once, then
  // leaves the URL (ORD-FR-67).
  const printParam = $derived(page.url.searchParams.get('print') === 'true' && !!paymentsQ.data);
  function consumePrintParam() {
    const next = new URL(page.url);
    next.searchParams.delete('print');
    void goto(next.pathname + next.search, { replaceState: true, keepFocus: true, noScroll: true });
  }

  // ?pay=1 from a list opens payment once.
  let payParamUsed = false;
  $effect(() => {
    if (payParamUsed || !order || page.url.searchParams.get('pay') !== '1') return;
    // Wait for the guard read: a pending card charge must not be paid over.
    if (payable && access.gatewayAttempt && attemptQ.isPending) return;
    payParamUsed = true;
    void goto(page.url.pathname, { replaceState: true, keepFocus: true, noScroll: true });
    if (canPay) takePayment();
  });

  // ── Refunds ─────────────────────────────────────────────────────────
  let refundOpen = $state(false);
  let refundTarget = $state<{
    payment: PaymentView;
    remaining: bigint;
    suggested: bigint | null;
  } | null>(null);
  function startRefund(payment: PaymentView, state: RefundState, suggested: bigint | null) {
    refundTarget = { payment, remaining: state.remainingMinor, suggested };
    refundOpen = true;
    resumeCancel = false;
  }

  // ── Refund, then cancel (CQ-5, A-6) ─────────────────────────────────
  /** Payments still holding money: the cancel dialog's "refund first" list. */
  const heldPayments = $derived(
    payments.filter((p) => p.status === 'completed' || p.status === 'partially_refunded'),
  );
  /** A refund started from the cancel dialog: the cancel carries on after it. */
  let resumeCancel = $state(false);
  function refundForCancel(payment: PaymentView, state: RefundState) {
    cancelOpen = false;
    startRefund(payment, state, null);
    resumeCancel = true;
  }
  /**
   * After a refund from the cancel dialog: with money still held, back to
   * the list; with none, straight to the cancel and its reason (the server
   * cancels a fully refunded order, `status-cancel.ts`).
   */
  async function continueCancel() {
    if (!resumeCancel || !order) return;
    resumeCancel = false;
    const key = ordersKeys.payments(o.businessId, orderId);
    await queryClient.refetchQueries({ queryKey: key, exact: true });
    const held = queryClient.getQueryData<OrderPayments>(key)?.totalPaidMinor ?? 0n;
    if (held > 0n) {
      refundFirst ??= m.orders_refund_first_title();
    } else {
      refundFirst = null;
      cancelReason = '';
    }
    cancelOpen = true;
  }

  // ── Void ────────────────────────────────────────────────────────────
  let voidTarget = $state<PaymentView | null>(null);
  let voidOpen = $state(false);
  let voidBusy = $state(false);
  async function doVoid() {
    if (!voidTarget) return;
    voidBusy = true;
    try {
      await voidPayment(client, o.businessId, voidTarget.id);
      toast.success(
        m.orders_detail_payment_voided({
          amount: money(voidTarget.amountMinor, voidTarget.currency),
        }),
      );
      voidOpen = false;
    } catch (e) {
      voidOpen = false;
      toast.error(m.orders_detail_couldnt_void(), { description: classifyWrite(e).message });
    } finally {
      voidBusy = false;
      refresh();
    }
  }

  // ── Status: complete / cancel / delete ──────────────────────────────
  let statusBusy = $state(false);
  let completeOpen = $state(false);
  async function moveTo(to: 'preparing' | 'serving' | 'completed', closeUnpaid = false) {
    if (!order) return;
    statusBusy = true;
    try {
      // QA P0-1: an unpaid bill closes only when a manager says so.
      await setOrderStatus(client, o.businessId, order.id, to, undefined, { closeUnpaid });
      completeOpen = false;
      toast.success(
        to === 'completed'
          ? m.orders_detail_completed_toast({ number: shortNumber(order) })
          : m.orders_detail_updated_toast({ number: shortNumber(order) }),
      );
    } catch (e) {
      completeOpen = false;
      const f = classifyWrite(e);
      if (f.kind === 'changed') toast.info(f.message);
      else toast.error(m.orders_detail_couldnt_update(), { description: f.message });
    } finally {
      statusBusy = false;
      refresh();
    }
  }
  function runVerb() {
    if (!order || !verb) return;
    if (verb.to === 'completed' && order.balanceDueMinor > 0n) completeOpen = true;
    else void moveTo(verb.to as 'preparing' | 'serving' | 'completed');
  }

  let cancelOpen = $state(false);
  // QA-5: ?cancel=1 from the delivery board's "Cancel order" opens the cancel
  // dialog once (the usual rules: refund first, a manager's approval).
  let cancelParamUsed = false;
  $effect(() => {
    if (cancelParamUsed || !order || page.url.searchParams.get('cancel') !== '1') return;
    cancelParamUsed = true;
    void goto(page.url.pathname, { replaceState: true, keepFocus: true, noScroll: true });
    if (access.changeStatus && canMoveOrder(order.status, 'cancelled')) {
      cancelReason = '';
      refundFirst = null;
      cancelOpen = true;
    }
  });
  let cancelReason = $state('');
  let cancelBusy = $state(false);
  let refundFirst = $state<string | null>(null);
  /** QA P1-7: a STAFF cancel of a sent or paid order waits for a manager's PIN. */
  let cancelApprovalOpen = $state(false);
  async function cancelOrder(managerApprovalToken?: string) {
    if (!order) return;
    cancelBusy = true;
    try {
      await setOrderStatus(
        client,
        o.businessId,
        order.id,
        'cancelled',
        cancelReason.trim() || undefined,
        { managerApprovalToken },
      );
      cancelOpen = false;
      toast.success(m.orders_detail_cancelled_toast({ number: shortNumber(order) }));
    } catch (e) {
      const f = classifyWrite(e);
      if (
        e instanceof ApiError &&
        e.code === 'MANAGER_APPROVAL_REQUIRED' &&
        access.managerApproval &&
        !managerApprovalToken
      ) {
        cancelOpen = false;
        cancelApprovalOpen = true;
      } else if (f.kind === 'refund-required') {
        refundFirst = f.message;
      } else {
        cancelOpen = false;
        toast.error(m.orders_detail_couldnt_cancel(), { description: f.message });
      }
    } finally {
      cancelBusy = false;
      refresh();
    }
  }

  let deleteOpen = $state(false);
  let deleteBusy = $state(false);
  let deleteBlocked = $state(false);
  async function remove() {
    if (!order) return;
    deleteBusy = true;
    try {
      await deleteOrder(client, o.businessId, order.id);
      deleteOpen = false;
      toast.success(m.orders_detail_deleted_toast({ number: shortNumber(order) }));
      await goto(`${o.tenant}/orders/history`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'ORDER_HAS_PAYMENTS') deleteBlocked = true;
      else {
        deleteOpen = false;
        toast.error(m.orders_detail_couldnt_delete(), { description: classifyWrite(e).message });
      }
    } finally {
      deleteBusy = false;
    }
  }

  // ── Discount (ORD-FR-40, -71) ───────────────────────────────────────
  let discountOpen = $state(false);
  let approvalOpen = $state(false);
  let heldDiscount = $state<CartDiscount | null>(null);
  async function applyDiscount(d: CartDiscount | null, approval?: Approval) {
    if (!order || !d) return;
    try {
      await applyOrderDiscount(client, o.businessId, order.id, d, approval?.token);
      toast.success(
        approval
          ? m.orders_detail_discount_approved_by({ name: approval.approverName })
          : m.orders_detail_discount_applied(),
      );
      heldDiscount = null;
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.code === 'DISCOUNT_REQUIRES_MANAGER' &&
        access.managerApproval
      ) {
        heldDiscount = d;
        approvalOpen = true;
      } else
        toast.error(m.orders_detail_couldnt_discount(), { description: classifyWrite(e).message });
    } finally {
      refresh();
    }
  }

  // ── Table moves ─────────────────────────────────────────────────────
  let moveOpen = $state(false);
  let moveMode = $state<'transfer' | 'split' | 'merge'>('transfer');

  // ── KOT / e-invoice ─────────────────────────────────────────────────
  async function kot() {
    if (!order) return;
    try {
      await reprintKot(client, o.businessId, order.id);
      toast.success(m.orders_detail_kot_sent());
    } catch (e) {
      toast.error(m.orders_detail_couldnt_reprint(), { description: toPresentedError(e).message });
    }
  }
  // Add items: while active, or when the kitchen has nothing on the order
  // (only ready-to-serve lines so far); the server's own rule.
  const addable = $derived(
    !!order &&
      canAddItems({
        status: order.status,
        items: order.lines.map((l) => ({ status: l.status, readyToServe: l.readyToServe })),
        invoiced: invoiceIssued({
          invoiceNumber: order.invoiceNumber,
          invoicedAt: order.invoicedAt,
          total: Number(order.pricing.totalMinor),
          paymentStatus: order.paymentStatus,
        }),
      }),
  );
  const liveCount = $derived(
    order ? order.lines.filter((l) => l.status !== 'cancelled').length : 0,
  );
  const readyCount = $derived(
    order ? order.lines.filter((l) => l.status === 'ready' || l.status === 'served').length : 0,
  );
  // The header's `status` snippet shadows `status` inside PageHeader.
  const orderState = $derived(status);
  // UI-4d: kitchen words only where there is a kitchen (a shop's sale has none).
  const kitchenOn = $derived(o.access.kitchen !== null);
  // Prices that already include GST: the tax lines are not added to the total.
  const taxIncluded = $derived.by(() => {
    if (!order) return false;
    const p = order.pricing;
    const taxes = p.taxLines.reduce((a, t) => a + t.amountMinor, 0n);
    if (taxes === 0n) return false;
    return p.subtotalMinor - p.discountMinor + p.serviceChargeMinor + taxes !== p.totalMinor;
  });
  const VERB_LABEL = {
    start: m.orders_verb_start,
    serve: m.orders_verb_serve,
    complete: m.orders_verb_complete,
  } as const;
  const tenderList = useTenders(() => ({ businessId: o.businessId, enabled: o.access.pay }));
  const tenders = $derived(tenderList.current as ManualTender[]);
</script>

<svelte:head>
  <title
    >{order ? m.orders_order_number({ number: shortNumber(order) }) : m.orders_order()} · {o.businessName}</title
  >
</svelte:head>

<div class="flex flex-col gap-8 pb-60 md:pb-28 lg:pb-0">
  {#if !(order && status && pay)}
    <PageHeader
      title={m.orders_order()}
      back={{ href: `${o.tenant}/orders`, label: m.orders_back_to_orders() }}
    />
  {/if}

  {#if orderQ.isPending}
    <div class="flex flex-col gap-3" aria-busy="true">
      <span class="sr-only">{m.orders_detail_loading()}</span>
      <div class="grid gap-10 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div class="flex flex-col gap-3">
          {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-12 w-full" />{/each}
        </div>
        <div class="flex flex-col gap-3">
          {#each [0, 1, 2] as i (i)}<Skeleton class="h-8 w-full" />{/each}
        </div>
      </div>
    </div>
  {:else if orderQ.isError}
    {#if orderQ.error instanceof ApiError && orderQ.error.status === 404}
      <PageEmpty
        kind="filtered"
        icon="not-found"
        title={m.orders_detail_missing_title()}
        description={m.orders_detail_missing_body()}
        action={{ label: m.orders_history_link(), href: `${o.tenant}/orders/history` }}
      />
    {:else}
      <ErrorState
        title={m.orders_detail_load_failed()}
        message={toPresentedError(orderQ.error).message}
        onRetry={() => orderQ.refetch()}
        class="items-start text-left"
      />
    {/if}
  {:else if order && status && pay}
    <!-- Header (O05): number, state, one primary, the rest in menus. -->
    <PageHeader
      title={m.orders_order_number({ number: shortNumber(order) })}
      back={{ href: `${o.tenant}/orders`, label: m.orders_back_to_orders() }}
    >
      {#snippet status()}
        <StatusBadge
          tone={orderState!.tone === 'primary' ? 'info' : orderState!.tone}
          label={orderState!.label}
        />
        <StatusBadge tone={pay!.tone === 'primary' ? 'info' : pay!.tone} label={pay!.label} />
        {#if expected}
          <StatusBadge tone="info" label={expected} />
        {/if}
        {#if late}
          <StatusBadge tone="destructive" label={m.orders_late_by({ min: late })} />
        {/if}
      {/snippet}
      {#snippet meta()}
        {#if order!.tableNumber || order!.orderType !== 'dine_in'}<span>{placeLabel(order!)}</span
          ><span aria-hidden="true">·</span>{/if}
        {#if source}<Badge tone="info" class="h-5 px-1.5">{source}</Badge>{/if}
        {#if order!.channel}<AppOrderChip
            channel={order!.channel}
            externalOrderId={order!.externalOrderId}
            size="sm"
          />{/if}
        <span>{m.orders_detail_placed({ when: dateTimeLabel(order!.createdAt, o.timezone) })}</span>
        {#if order!.invoiceNumber}<span aria-hidden="true">·</span><span
            >{m.orders_u4_invoice({ number: order!.invoiceNumber })}</span
          >{/if}
        {#if order!.staffName}<span aria-hidden="true">·</span><span
            >{m.orders_detail_by({ name: order!.staffName })}</span
          >{/if}
        {#if name}<span aria-hidden="true">·</span><span>{name}</span>{/if}
        {#if order!.targetAt && !closed}<span aria-hidden="true">·</span><span
            >{m.orders_detail_target({ time: timeLabel(order!.targetAt, o.timezone) })}</span
          >{/if}
      {/snippet}
      {#snippet actions()}
        <div class="flex flex-wrap items-center gap-2 max-lg:hidden">
          {#if access.cancelItem || access.transfer || access.merge || access.remove || access.discount || access.changeStatus}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <Button {...props} variant="outline" size="touch"
                    >{m.common_more()}<Icon name="chevron-down" /></Button
                  >
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                {@render moreItems()}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          {/if}
          {#if access.reprintKot && !closed}
            <Button variant="outline" size="touch" onclick={kot}
              ><Icon name="printer" />{m.orders_reprint_kot()}</Button
            >
          {/if}
          {@render primary('touch')}
        </div>
      {/snippet}
    </PageHeader>

    {#snippet moreItems()}
      {#if access.discount && !closed && !lockedForStaff}
        <DropdownMenu.Item onSelect={() => (discountOpen = true)}
          >{m.orders_more_discount()}</DropdownMenu.Item
        >
      {/if}
      {#if tableMoves && access.transfer}
        <DropdownMenu.Item
          onSelect={() => {
            moveMode = 'transfer';
            moveOpen = true;
          }}>{m.orders_more_move_table()}</DropdownMenu.Item
        >
      {/if}
      {#if tableMoves && access.split && ['active', 'preparing', 'ready'].includes(order!.status)}
        <DropdownMenu.Item
          onSelect={() => {
            moveMode = 'split';
            moveOpen = true;
          }}>{m.orders_more_split()}</DropdownMenu.Item
        >
      {/if}
      {#if access.merge && !closed}
        <DropdownMenu.Item
          onSelect={() => {
            moveMode = 'merge';
            moveOpen = true;
          }}>{m.orders_more_merge()}</DropdownMenu.Item
        >
      {/if}
      {#if access.reprintKot && !closed}
        <DropdownMenu.Item class="lg:hidden" onSelect={kot}
          >{m.orders_reprint_kot()}</DropdownMenu.Item
        >
      {/if}
      {#if access.changeStatus && canMoveOrder(order!.status, 'cancelled')}
        <DropdownMenu.Separator />
        <DropdownMenu.Item
          class="text-destructive"
          onSelect={() => {
            cancelReason = '';
            refundFirst = null;
            cancelOpen = true;
          }}>{m.orders_more_cancel()}</DropdownMenu.Item
        >
      {/if}
      {#if access.remove && closed && order!.status !== 'pending_approval'}
        <DropdownMenu.Item
          class="text-destructive"
          onSelect={() => {
            deleteBlocked = false;
            deleteOpen = true;
          }}>{m.orders_more_delete()}</DropdownMenu.Item
        >
      {/if}
    {/snippet}

    {#snippet primary(size: 'md' | 'touch')}
      {#if report && access.selfReport}
        <Button
          {size}
          onclick={() =>
            document
              .querySelector('[data-self-report]')
              ?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
        >
          {size === 'touch' ? m.orders_review_payment_short() : m.orders_review_payment_long()}
        </Button>
      {:else if guard && payable}
        <Button
          {size}
          variant="outline"
          onclick={() =>
            document
              .querySelector('[data-gateway-guard]')
              ?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
        >
          <Icon name="warning" />{size === 'touch'
            ? m.orders_check_payment()
            : m.orders_payment_not_confirmed()}
        </Button>
      {:else if canPay}
        <Button {size} disabled={payLoading} aria-busy={payLoading} onclick={takePayment}>
          {m.orders_take_payment_amount({ amount: money(order!.balanceDueMinor, order!.currency) })}
        </Button>
      {:else if verb}
        <Button {size} disabled={statusBusy} aria-busy={statusBusy} onclick={runVerb}
          >{VERB_LABEL[verb.verb]()}</Button
        >
      {/if}
    {/snippet}

    {#if order.status === 'pending_approval'}
      <p
        class="flex items-center gap-2 rounded-lg bg-warning-soft px-4 py-3 text-sm text-warning-soft-foreground"
      >
        <Icon name="approval" class="size-5" />
        {order.orderSource === 'customer_qr' ? m.orders_waiting_qr() : m.orders_waiting_manager()}
        {#if access.approve}<a
            class="font-medium underline"
            href="{o.tenant}/orders/pending-approval">{m.orders_review_in_approval()}</a
          >{/if}
      </p>
    {/if}

    <div class="grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <!-- Kitchen plane -->
      <div class="flex min-w-0 flex-col gap-10">
        <Section
          title={m.orders_detail_items()}
          count={liveCount}
          description={kitchenOn && !closed
            ? m.orders_detail_ready_of({ ready: readyCount, total: liveCount })
            : undefined}
          id="items"
        >
          {#snippet actions()}
            {#if access.editItems && addable && !lockedForStaff}
              <Button variant="ghost" href="{o.tenant}/pos?addTo={order!.id}"
                ><Icon name="plus" />{m.orders_add_items()}</Button
              >
            {/if}
          {/snippet}
          <OrderLines
            {order}
            images={lineImages}
            businessId={o.businessId}
            {client}
            canItemStatus={access.itemStatus}
            canEdit={access.cancelItem}
            canAskManager={access.managerApproval}
            canAskRemote={access.remoteApproval}
            {lockedForStaff}
            showKitchen={kitchenOn}
            onChanged={refresh}
          />
          {#snippet footnote()}
            {#if lockedForStaff}{m.orders_paid_locked()}{/if}
          {/snippet}
        </Section>

        <Section title={m.orders_activity_title()} id="activity">
          {#if activity.length === 0}
            <p class="text-sm text-muted-foreground">{m.orders_activity_none()}</p>
          {:else}
            <ActivityList entries={activity} label={m.orders_activity_label()} />
          {/if}
        </Section>
      </div>

      <!-- Money plane -->
      <aside aria-label={m.orders_bill_and_payments()} class="flex min-w-0 flex-col gap-8">
        <Section title={m.orders_bill()} id="bill">
          <div class="flex flex-col gap-2 text-sm">
            <p class="flex justify-between text-muted-foreground">
              <span>{m.orders_subtotal()}</span><span class="text-foreground tabular-nums"
                >{money(order.pricing.subtotalMinor, order.currency)}</span
              >
            </p>
            {#if order.pricing.discountMinor > 0n}
              <p class="flex justify-between text-muted-foreground">
                <span>{m.orders_discount()}</span><span class="text-success tabular-nums"
                  >−{money(order.pricing.discountMinor, order.currency)}</span
                >
              </p>
            {/if}
            {#if order.pricing.serviceChargeMinor > 0n}
              <p class="flex justify-between text-muted-foreground">
                <span
                  >{order.pricing.serviceChargeRate
                    ? m.orders_service_charge_rate({ rate: order.pricing.serviceChargeRate })
                    : m.orders_service_charge()}</span
                ><span class="text-foreground tabular-nums"
                  >{money(order.pricing.serviceChargeMinor, order.currency)}</span
                >
              </p>
            {/if}
            {#each order.pricing.taxLines as t (t.label)}
              <p class="flex justify-between text-muted-foreground">
                <span
                  >{taxIncluded ? m.orders_u4_tax_included_line({ label: t.label }) : t.label}</span
                ><span class="text-foreground tabular-nums"
                  >{money(t.amountMinor, order.currency)}</span
                >
              </p>
            {/each}
            <p class="mt-1 flex items-baseline justify-between border-t border-dashed pt-3">
              <span class="font-semibold text-foreground">{m.orders_total()}</span>
              <span class="text-xl font-semibold tracking-tight text-foreground tabular-nums"
                >{money(order.pricing.totalMinor, order.currency)}</span
              >
            </p>
          </div>
          {#snippet footnote()}
            {#if taxIncluded}{m.orders_u4_tax_included_note()}{/if}
          {/snippet}
        </Section>

        <Section title={m.orders_payments()} id="payments">
          <div class="flex flex-col gap-3">
            {#if paymentsQ.isPending}
              <Skeleton class="h-14 w-full" />
            {:else if paymentsQ.isError}
              <ErrorState
                level={3}
                title={m.orders_payments_load_failed()}
                message={toPresentedError(paymentsQ.error).message}
                onRetry={() => paymentsQ.refetch()}
                class="items-start text-left"
              />
            {:else}
              {#if report}
                <SelfReport
                  {report}
                  businessId={o.businessId}
                  {client}
                  timezone={o.timezone}
                  canDecide={access.selfReport}
                  onChanged={refresh}
                />
              {/if}
              {#if visiblePayments.length > 0}
                <ul class="flex flex-col divide-y">
                  {#each visiblePayments as p (p.id)}
                    <PaymentRow
                      payment={p}
                      businessId={o.businessId}
                      {client}
                      timezone={o.timezone}
                      canRefund={access.refund}
                      canVoid={access.voidPayment}
                      onRefund={startRefund}
                      onVoid={(x) => {
                        voidTarget = x;
                        voidOpen = true;
                      }}
                    />
                  {/each}
                </ul>
              {:else if !report}
                <p class="text-sm text-muted-foreground">{m.orders_no_payments()}</p>
              {/if}
              <p class="flex items-baseline justify-between border-t pt-3 text-sm">
                {#if order.balanceDueMinor > 0n}
                  <span class="text-muted-foreground">{m.orders_due()}</span>
                  <span class="text-lg font-semibold text-foreground tabular-nums"
                    >{money(order.balanceDueMinor, order.currency)}</span
                  >
                {:else if order.paymentStatus === 'partially_refunded' || order.paymentStatus === 'refunded'}
                  <span class="text-muted-foreground">{m.orders_net_paid()}</span>
                  <span class="font-semibold text-foreground tabular-nums"
                    >{money(paymentsQ.data?.totalPaidMinor ?? 0n, order.currency)}</span
                  >
                {:else if order.paymentStatus === 'paid'}
                  <span class="flex items-center gap-1.5 font-medium text-success"
                    ><Icon name="check-circle" class="size-4" />{m.orders_paid_in_full()}</span
                  >
                {/if}
              </p>
              {#if guard && payable}
                <div data-gateway-guard>
                  <GatewayGuard
                    attempt={guard}
                    businessId={o.businessId}
                    {client}
                    timezone={o.timezone}
                    canClear={access.clearGuard}
                    onChanged={refresh}
                  />
                </div>
              {:else if canPay}
                {#if report}
                  <div class="flex flex-col gap-1.5 text-[0.8125rem] text-muted-foreground">
                    <p>{m.orders_confirm_report_first()}</p>
                    <Button
                      variant="link"
                      class="min-h-10 w-fit px-0"
                      onclick={() => (overrideOpen = true)}>{m.orders_collect_different()}</Button
                    >
                  </div>
                {:else}
                  <Button
                    variant="outline"
                    size="touch"
                    class="lg:hidden"
                    disabled={payLoading}
                    onclick={takePayment}>{m.orders_take_payment()}</Button
                  >
                {/if}
              {/if}
            {/if}
          </div>
        </Section>

        {#if access.returnsRead}
          <OrderReturnsSection
            businessId={o.businessId}
            businessName={o.businessName}
            orderId={order.id}
            {client}
            tenant={o.tenant}
            timezone={o.timezone}
            returnable={order.status === 'completed' &&
              (order.paymentStatus === 'paid' || order.paymentStatus === 'partially_refunded')}
            canCreate={access.returns}
            canSell={access.tillSale}
            onChanged={refresh}
          />
        {/if}

        {#if access.estimatesRead}
          <!-- RX-70: the estimate this order was made from, if any. -->
          <OrderEstimateLink
            {client}
            businessId={o.businessId}
            orderId={order.id}
            tenant={o.tenant}
          />
        {/if}

        {#if access.alterationsRead}
          <!-- RX-49: the garments from this bill in for alteration. -->
          <OrderAlterationsSection
            {client}
            businessId={o.businessId}
            businessName={o.businessName}
            timezone={o.timezone}
            tenant={o.tenant}
            order={{
              id: order.id,
              status: order.status,
              customerId: order.customerId ?? null,
              lines: order.lines.map((l) => ({
                id: l.id,
                name: l.name,
                menuItemId: l.menuItemId,
                cancelled: l.status === 'cancelled',
              })),
            }}
            serviceItems={alterationServiceItems(menuQ.data?.items ?? [], (minor) =>
              money(minor, o.currency),
            )}
            canCreate={access.alterationsCreate}
          />
        {/if}

        <ReceiptSection
          businessId={o.businessId}
          orderId={order.id}
          {client}
          timezone={o.timezone}
          hasPayment={payments.some(
            (p) =>
              p.status === 'completed' ||
              p.status === 'partially_refunded' ||
              p.status === 'refunded',
          )}
          canSend={access.sendReceipt}
          autoPrint={printParam}
          onAutoPrinted={consumePrintParam}
        />

        {#if access.einvoiceRead && order.invoiceNumber}
          <Section title={m.orders_einvoice()} id="einvoice">
            <div class="flex flex-col gap-3 text-sm">
              {#if einvoiceQ.isPending}
                <Skeleton class="h-10 w-full" />
              {:else if einvoiceQ.isError}
                <ErrorState
                  level={3}
                  title={m.orders_einvoice_load_failed()}
                  message={toPresentedError(einvoiceQ.error).message}
                  onRetry={() => einvoiceQ.refetch()}
                  class="items-start text-left"
                />
              {:else if einvoiceQ.data}
                {@const ei = einvoiceQ.data}
                <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
                  <dt class="text-muted-foreground">{m.orders_einvoice_status()}</dt>
                  <dd>
                    {#if ei.documentStatus || ei.status}<Badge
                        tone={einvoiceStatusTone(ei.documentStatus ?? ei.status ?? '')}
                        >{einvoiceStatusLabel(ei.documentStatus ?? ei.status ?? '')}</Badge
                      >
                    {:else}<span class="text-muted-foreground"
                        >{m.orders_einvoice_not_generated()}</span
                      >{/if}
                  </dd>
                  <dt class="text-muted-foreground">{m.orders_einvoice_invoice()}</dt>
                  <dd class="font-mono text-[0.8125rem]">{order.invoiceNumber}</dd>
                  {#if ei.irn}
                    <!-- IRN: the GST acronym, read as is. -->
                    <!-- i18n-ignore-start -->
                    <dt class="text-muted-foreground">IRN</dt>
                    <!-- i18n-ignore-end -->
                    <dd class="flex min-w-0 items-center gap-1">
                      <span class="truncate font-mono text-[0.8125rem]">{ei.irn}</span><CopyButton
                        value={ei.irn}
                        label={m.orders_einvoice_copy_irn()}
                      />
                    </dd>
                  {/if}
                  {#if ei.ackNo}<dt class="text-muted-foreground">{m.orders_einvoice_ack()}</dt>
                    <dd class="font-mono text-[0.8125rem]">{ei.ackNo}</dd>{/if}
                </dl>
                {#if ei.lastError && (ei.documentStatus ?? ei.status) === 'failed'}
                  <p class="text-xs text-destructive">{ei.lastError}</p>
                {/if}
                {#if access.einvoiceFiles}
                  <div class="flex flex-wrap gap-2">
                    <!-- RX-24: an IRN comes only from the e-invoice portal (bulk file). -->
                    {#if access.einvoiceFiles && !ei.irn && ei.status && ei.status !== 'not_required'}<Button
                        variant="outline"
                        href={`${o.tenant}/gst/einvoice`}>{m.orders_einvoice_open_files()}</Button
                      >{/if}
                  </div>
                {/if}
              {/if}
            </div>
          </Section>
        {/if}

        {#if access.ewayBillRead && order.invoiceNumber}
          <Section title={m.orders_einvoice_eway()} id="eway-bill">
            <div class="flex flex-col gap-3 text-sm">
              {#if ewayQ.isPending}
                <Skeleton class="h-10 w-full" />
              {:else if ewayQ.isError}
                <ErrorState
                  title={m.orders_eway_load_failed()}
                  message={toPresentedError(ewayQ.error).message}
                  onRetry={() => ewayQ.refetch()}
                  class="items-start text-left"
                />
              {:else if ewayQ.data}
                {@const ew = ewayQ.data}
                <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
                  <dt class="text-muted-foreground">{m.orders_einvoice_status()}</dt>
                  <dd>
                    {#if ew.document}<Badge tone={ewayStatusTone(ew.document.status)}
                        >{ewayStatusLabel(ew.document.status)}</Badge
                      >{:else if ew.ewayBillNumber}<Badge tone="success"
                        >{ewayStatusLabel('generated')}</Badge
                      >{:else}<span class="text-muted-foreground">{m.orders_eway_none()}</span>{/if}
                  </dd>
                  {#if ew.ewayBillNumber}<dt class="text-muted-foreground">
                      {m.finance_eway_number()}
                    </dt>
                    <dd class="font-mono text-[0.8125rem]">{ew.ewayBillNumber}</dd>{/if}
                  {#if ew.document?.validUntil}<dt class="text-muted-foreground">
                      {m.orders_eway_valid_until()}
                    </dt>
                    <dd class="tabular-nums">{fmtEwayTime(ew.document.validUntil)}</dd>{/if}
                </dl>
                {#if ew.document?.lastError && ew.document.status === 'failed'}
                  <p class="text-xs text-destructive">{ew.document.lastError}</p>
                {/if}
                {#if (access.ewayBillWrite && !ew.ewayBillNumber) || access.ewayBillFiles}
                  <div class="flex flex-wrap gap-2">
                    {#if access.ewayBillFiles}<Button
                        variant="outline"
                        href={`${o.tenant}/gst/eway-bill`}>{m.orders_eway_open_files()}</Button
                      >{/if}
                    {#if access.ewayBillWrite && !ew.ewayBillNumber && ew.document?.status !== 'cancel_requested'}<Button
                        variant="outline"
                        onclick={() => (ewayRecordOpen = true)}>{m.orders_eway_record()}</Button
                      >{/if}
                  </div>
                {/if}
              {/if}
            </div>
          </Section>
        {/if}
      </aside>
    </div>

    <!-- Phone and tablet: the money and the primary stay at the thumb. -->
    <div
      class="fixed inset-x-0 bottom-0 z-30 flex items-start justify-between gap-3 border-t bg-background px-4 pt-3 pb-[calc(6rem+env(safe-area-inset-bottom))] md:items-center md:pb-3 lg:hidden"
    >
      <span class="flex flex-col">
        <span class="text-[0.8125rem] text-muted-foreground"
          >{order.balanceDueMinor > 0n ? m.orders_due() : pay.label}</span
        >
        <span class="text-lg font-semibold tabular-nums"
          >{money(
            order.balanceDueMinor > 0n ? order.balanceDueMinor : order.pricing.totalMinor,
            order.currency,
          )}</span
        >
      </span>
      <span class="flex items-center gap-2">
        {#if access.changeStatus || access.transfer || access.discount}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="outline"
                  size="touch"
                  aria-label={m.orders_more_actions()}><Icon name="more" /></Button
                >
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" side="top">{@render moreItems()}</DropdownMenu.Content
            >
          </DropdownMenu.Root>
        {/if}
        {@render primary('touch')}
      </span>
    </div>

    <!-- Dialogs -->
    {#if access.closeUnpaid}
      <ConfirmDialog
        bind:open={completeOpen}
        title={m.orders_complete_due_title({
          amount: money(order.balanceDueMinor, order.currency),
        })}
        description={m.orders_complete_due_body()}
        confirmLabel={m.orders_complete_unpaid()}
        tone="destructive"
        secondaryLabel={access.pay ? m.orders_take_payment() : undefined}
        onSecondary={access.pay ? takePayment : undefined}
        busy={statusBusy}
        onConfirm={() => moveTo('completed', true)}
      />
    {:else if access.pay}
      <!-- STAFF: the bill closes when it is paid (QA P0-1). -->
      <ConfirmDialog
        bind:open={completeOpen}
        title={m.orders_complete_due_title({
          amount: money(order.balanceDueMinor, order.currency),
        })}
        description={m.orders_due_staff_body({ number: shortNumber(order) })}
        confirmLabel={m.orders_take_payment()}
        onConfirm={() => {
          completeOpen = false;
          takePayment();
        }}
      />
    {:else}
      <Dialog.Root bind:open={completeOpen}>
        <Dialog.Content class="max-w-sm">
          <Dialog.Header>
            <Dialog.Title
              >{m.orders_complete_due_title({
                amount: money(order.balanceDueMinor, order.currency),
              })}</Dialog.Title
            >
            <Dialog.Description
              >{m.orders_due_staff_body({ number: shortNumber(order) })}</Dialog.Description
            >
          </Dialog.Header>
          <Dialog.Footer>
            <Button size="touch" onclick={() => (completeOpen = false)}>{m.common_ok()}</Button>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Root>
    {/if}
    <ConfirmDialog
      bind:open={overrideOpen}
      title={m.orders_override_title()}
      description={m.orders_override_body({
        amount: report ? money(report.amountMinor, report.currency) : '',
      })}
      confirmLabel={m.orders_collect_anyway()}
      cancelLabel={m.common_back()}
      tone="destructive"
      onConfirm={() => {
        overrideOpen = false;
        void openPayment();
      }}
    />
    <ConfirmDialog
      bind:open={cancelOpen}
      title={refundFirst
        ? m.orders_refund_first_title()
        : m.orders_cancel_title({ number: shortNumber(order) })}
      description={refundFirst
        ? m.orders_refund_first_body({
            amount: money(paymentsQ.data?.totalPaidMinor ?? 0n, order.currency),
          })
        : order.tableId
          ? m.orders_cancel_body()
          : m.orders_cancel_body_no_table()}
      confirmLabel={m.orders_cancel_order()}
      cancelLabel={m.orders_keep_order()}
      tone="destructive"
      busy={cancelBusy}
      confirmDisabled={!!refundFirst}
      onConfirm={() => void cancelOrder()}
    >
      {#if refundFirst}
        <ul class="flex flex-col divide-y" data-refund-first>
          {#each heldPayments as p (p.id)}
            <RefundFirstRow
              payment={p}
              businessId={o.businessId}
              {client}
              canRefund={access.refund}
              onRefund={refundForCancel}
            />
          {/each}
        </ul>
      {:else}
        <ReasonField
          bind:value={cancelReason}
          chips={[
            m.orders_cancel_chip_left(),
            m.orders_cancel_chip_mistake(),
            m.orders_cancel_chip_kitchen(),
          ]}
          max={500}
        />
      {/if}
    </ConfirmDialog>
    <ConfirmDialog
      bind:open={deleteOpen}
      title={deleteBlocked
        ? m.orders_delete_blocked_title()
        : m.orders_delete_title({ number: shortNumber(order) })}
      description={deleteBlocked ? m.orders_delete_blocked_body() : m.orders_delete_body()}
      confirmLabel={deleteBlocked ? m.common_ok() : m.orders_delete_order()}
      tone={deleteBlocked ? 'primary' : 'destructive'}
      busy={deleteBusy}
      onConfirm={() => (deleteBlocked ? (deleteOpen = false) : remove())}
    />
    <ConfirmDialog
      bind:open={voidOpen}
      title={m.orders_void_title({
        amount: voidTarget ? money(voidTarget.amountMinor, voidTarget.currency) : '',
      })}
      description={m.orders_void_body()}
      confirmLabel={m.orders_void_payment()}
      tone="destructive"
      busy={voidBusy}
      onConfirm={doVoid}
    />
    <RecordEwayBillDialog
      bind:open={ewayRecordOpen}
      orderId={order.id}
      invoiceNumber={order.invoiceNumber ?? null}
      businessId={o.businessId}
      {client}
      onSaved={() => {
        void ewayQ.refetch();
        void queryClient.invalidateQueries({ queryKey: ordersKeys.order(o.businessId, orderId) });
      }}
    />
    {#if refundTarget}
      <RefundDialog
        bind:open={refundOpen}
        payment={refundTarget.payment}
        remainingMinor={refundTarget.remaining}
        suggestedMinor={refundTarget.suggested}
        businessId={o.businessId}
        {client}
        onDone={refresh}
        onRefunded={continueCancel}
        restockOrderId={access.restock ? (order?.id ?? null) : null}
        credentialsHref={isOwner(access.role) ? `${o.tenant}/settings/payments/credentials` : null}
      />
    {/if}
    {#if tableMoves || access.merge}
      <TableMoveSheet
        bind:open={moveOpen}
        bind:mode={moveMode}
        {order}
        businessId={o.businessId}
        {client}
        onDone={(to) => {
          refresh();
          if (to) void goto(`${o.tenant}/orders/${to}`);
        }}
      />
    {/if}
    {#if access.managerApproval}
      <ApprovalDialog
        open={cancelApprovalOpen}
        businessId={o.businessId}
        discount={null}
        action={{
          kind: 'cancel_order',
          orderId: order.id,
          summary: m.pos_approval_for_cancel({ number: shortNumber(order) }),
        }}
        currency={order.currency}
        remote={access.remoteApproval}
        onApproved={(a) => {
          cancelApprovalOpen = false;
          void cancelOrder(a.token);
        }}
        onOpenChange={(v) => (cancelApprovalOpen = v)}
      />
    {/if}
    {#if access.discount}
      <DiscountDialog
        open={discountOpen}
        current={null}
        currency={order.currency}
        staffCap={access.staffDiscountCap}
        canAskManager={access.managerApproval}
        onApply={(d) => {
          discountOpen = false;
          void applyDiscount(d);
        }}
        onOpenChange={(v) => (discountOpen = v)}
      />
      {#if access.managerApproval}
        <ApprovalDialog
          open={approvalOpen}
          businessId={o.businessId}
          discount={heldDiscount}
          currency={order.currency}
          onApproved={(a) => {
            approvalOpen = false;
            void applyDiscount(heldDiscount, a);
          }}
          onOpenChange={(v) => (approvalOpen = v)}
        />
      {/if}
    {/if}

    <Sheet.Root bind:open={payOpen}>
      <Sheet.Content
        side="right"
        class="flex w-[min(32rem,100%)] flex-col p-0"
        closeLabel={m.orders_close_payment()}
      >
        <Sheet.Title class="sr-only">{m.orders_take_payment()}</Sheet.Title>
        {#if posOrder}
          <div class="min-h-0 flex-1 overflow-y-auto">
            <PaymentPanel
              order={posOrder}
              businessId={o.businessId}
              {tenders}
              initialTender={payOpensOn(tenders, order.expectedTender)}
              upiQr={access.upiQr && tenderList.upiQrReady}
              businessName={o.businessName}
              quotedTotalMinor={null}
              tenant={o.tenant}
              timezone={o.timezone}
              showKeys={false}
              onUpdate={(next) => (posOrder = next)}
              onPaid={(_, change) => {
                payOpen = false;
                toast.success(m.orders_payment_recorded(), {
                  description:
                    change && change > 0n
                      ? m.orders_change_to_give({ amount: money(change, order!.currency) })
                      : undefined,
                });
                refresh();
              }}
              onPayLater={() => {
                payOpen = false;
                refresh();
              }}
            />
          </div>
        {/if}
      </Sheet.Content>
    </Sheet.Root>
  {/if}
</div>
