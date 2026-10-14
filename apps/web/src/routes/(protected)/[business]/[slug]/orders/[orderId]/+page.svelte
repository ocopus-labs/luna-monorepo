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
    generateEinvoice,
    generateEwayBill,
    minorFromApi,
    openSelfReport,
    ordersKeys,
    reprintKot,
    setOrderStatus,
    toPresentedError,
    voidPayment,
    fetchPosMenuRaw,
    posKeys,
    posMenuSelect,
    type Approval,
    type CartDiscount,
    type ManualTender,
    type PaymentView,
    type PosOrder,
    type RefundState,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    POLL_INTERVALS,
    SETTLED_ORDER_PAYMENT_STATUSES,
    canAddItems,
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
    DropdownMenu,
    ErrorState,
    Icon,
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
  import SelfReport from '$lib/orders/detail/SelfReport.svelte';
  import TableMoveSheet from '$lib/orders/detail/TableMoveSheet.svelte';
  import ReceiptSection from '$lib/orders/detail/ReceiptSection.svelte';
  import { describeActivity } from '$lib/orders/activity';
  import { classifyWrite } from '$lib/orders/errors';
  import {
    dateTimeLabel,
    orderStatus,
    paymentStatus,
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
  import StateNotice from '$lib/section/StateNotice.svelte';
  import type { PageProps } from './$types';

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
        queryFn: () => fetchPosMenuRaw(client, o.businessId),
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
        text: line.actor ? `${line.actor} ${line.text}` : line.text,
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
      toast.error("Couldn't open payment", { description: toPresentedError(e).message });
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
      toast.success(`${money(voidTarget.amountMinor, voidTarget.currency)} payment voided`);
      voidOpen = false;
    } catch (e) {
      voidOpen = false;
      toast.error("Couldn't void the payment", { description: classifyWrite(e).message });
    } finally {
      voidBusy = false;
      refresh();
    }
  }

  // ── Status: complete / cancel / delete ──────────────────────────────
  let statusBusy = $state(false);
  let completeOpen = $state(false);
  async function moveTo(to: 'preparing' | 'serving' | 'completed') {
    if (!order) return;
    statusBusy = true;
    try {
      await setOrderStatus(client, o.businessId, order.id, to);
      completeOpen = false;
      toast.success(
        to === 'completed'
          ? `Order ${shortNumber(order)} completed`
          : `Order ${shortNumber(order)} updated`,
      );
    } catch (e) {
      completeOpen = false;
      const f = classifyWrite(e);
      if (f.kind === 'changed') toast.info(f.message);
      else toast.error("Couldn't update the order", { description: f.message });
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
  let cancelReason = $state('');
  let cancelBusy = $state(false);
  let refundFirst = $state<string | null>(null);
  async function cancelOrder() {
    if (!order) return;
    cancelBusy = true;
    try {
      await setOrderStatus(
        client,
        o.businessId,
        order.id,
        'cancelled',
        cancelReason.trim() || undefined,
      );
      cancelOpen = false;
      toast.success(`Order ${shortNumber(order)} cancelled`);
    } catch (e) {
      const f = classifyWrite(e);
      if (f.kind === 'refund-required') {
        refundFirst = f.message;
      } else {
        cancelOpen = false;
        toast.error("Couldn't cancel the order", { description: f.message });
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
      toast.success(`Order ${shortNumber(order)} deleted`);
      await goto(`${o.tenant}/orders/history`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'ORDER_HAS_PAYMENTS') deleteBlocked = true;
      else {
        deleteOpen = false;
        toast.error("Couldn't delete the order", { description: classifyWrite(e).message });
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
        approval ? `Discount approved by ${approval.approverName}` : 'Discount applied',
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
      } else toast.error("Couldn't apply the discount", { description: classifyWrite(e).message });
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
      toast.success('KOT sent to the kitchen printer');
    } catch (e) {
      toast.error("Couldn't reprint the KOT", { description: toPresentedError(e).message });
    }
  }
  let einvoiceBusy = $state(false);
  async function generate(kind: 'irn' | 'eway') {
    if (!order) return;
    einvoiceBusy = true;
    try {
      if (kind === 'irn') await generateEinvoice(client, o.businessId, order.id);
      else await generateEwayBill(client, o.businessId, order.id);
      toast.success(kind === 'irn' ? 'E-invoice generated' : 'E-way bill generated');
    } catch (e) {
      toast.error("Couldn't generate it", { description: toPresentedError(e).message });
    } finally {
      einvoiceBusy = false;
      void einvoiceQ.refetch();
    }
  }

  // Add items: while active, or when the kitchen has nothing on the order
  // (only ready-to-serve lines so far); the server's own rule.
  const addable = $derived(
    !!order &&
      canAddItems({
        status: order.status,
        items: order.lines.map((l) => ({ status: l.status, readyToServe: l.readyToServe })),
      }),
  );
  const liveCount = $derived(
    order ? order.lines.filter((l) => l.status !== 'cancelled').length : 0,
  );
  const readyCount = $derived(
    order ? order.lines.filter((l) => l.status === 'ready' || l.status === 'served').length : 0,
  );
  const VERB_LABEL = { start: 'Start', serve: 'Mark served', complete: 'Complete' } as const;
  const tenders = $derived((data.tenders ?? []) as ManualTender[]);
</script>

<svelte:head>
  <title>{order ? `Order ${shortNumber(order)}` : 'Order'} · {o.businessName}</title>
</svelte:head>

<div class="flex flex-col gap-6 pb-60 md:pb-28 lg:pb-0">
  <a
    href="{o.tenant}/orders"
    class="inline-flex w-fit items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
    ><Icon name="arrow-left" class="size-4" />Orders</a
  >

  {#if orderQ.isPending}
    <div class="flex flex-col gap-3" aria-busy="true">
      <span class="sr-only">Loading the order…</span>
      <Skeleton class="h-9 w-56" /><Skeleton class="h-4 w-80" />
      <div class="mt-6 grid gap-10 lg:grid-cols-[minmax(0,1fr)_24rem]">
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
      <StateNotice
        icon="not-found"
        title="This order doesn't exist"
        body="It may have been deleted, or the link is wrong."
        href="{o.tenant}/orders/history"
        action="Order history"
      />
    {:else}
      <ErrorState
        title="Couldn't load the order"
        message={toPresentedError(orderQ.error).message}
        onRetry={() => orderQ.refetch()}
        class="items-start text-left"
      />
    {/if}
  {:else if order && status && pay}
    <!-- Header (O05): number, state, one primary, the rest in menus. -->
    <header class="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
      <div class="flex min-w-0 flex-col gap-2">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.02em] text-foreground">
            Order <span class="tabular-nums">{shortNumber(order)}</span>
          </h1>
          <StatusBadge
            tone={status.tone === 'primary' ? 'info' : status.tone}
            label={status.label}
          />
          <StatusBadge tone={pay.tone === 'primary' ? 'info' : pay.tone} label={pay.label} />
          {#if late}
            <span
              class="inline-flex h-6 items-center gap-1 rounded-full bg-destructive-soft px-2.5 text-xs font-semibold text-destructive-soft-foreground"
              ><Icon name="late" class="size-3.5" />Late by {late} min</span
            >
          {/if}
        </div>
        <p class="flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-muted-foreground">
          <span>{placeLabel(order)}</span>
          {#if source}<Badge tone="info" class="h-5 px-1.5">{source}</Badge>{/if}
          {#if order.channel}<AppOrderChip
              channel={order.channel}
              externalOrderId={order.externalOrderId}
              size="sm"
            />{/if}
          <span aria-hidden="true">·</span><span
            >Placed {dateTimeLabel(order.createdAt, o.timezone)}</span
          >
          {#if order.staffName}<span aria-hidden="true">·</span><span>by {order.staffName}</span
            >{/if}
          {#if name}<span aria-hidden="true">·</span><span>{name}</span>{/if}
          {#if order.targetAt && !closed}<span aria-hidden="true">·</span><span
              >Target {timeLabel(order.targetAt, o.timezone)}</span
            >{/if}
          <span class="font-mono text-[0.75rem]">{order.orderNumber}</span>
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2 max-lg:hidden">
        {#if access.cancelItem || access.transfer || access.merge || access.remove || access.discount || access.changeStatus}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button {...props} variant="outline">More<Icon name="chevron-down" /></Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              {@render moreItems()}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}
        {#if access.reprintKot && !closed}
          <Button variant="outline" onclick={kot}><Icon name="printer" />Reprint KOT</Button>
        {/if}
        {@render primary('md')}
      </div>
    </header>

    {#snippet moreItems()}
      {#if access.discount && !closed && !lockedForStaff}
        <DropdownMenu.Item onSelect={() => (discountOpen = true)}>Discount…</DropdownMenu.Item>
      {/if}
      {#if tableMoves && access.transfer}
        <DropdownMenu.Item
          onSelect={() => {
            moveMode = 'transfer';
            moveOpen = true;
          }}>Move to another table</DropdownMenu.Item
        >
      {/if}
      {#if tableMoves && access.split && ['active', 'preparing', 'ready'].includes(order!.status)}
        <DropdownMenu.Item
          onSelect={() => {
            moveMode = 'split';
            moveOpen = true;
          }}>Split items to a table</DropdownMenu.Item
        >
      {/if}
      {#if access.merge && !closed}
        <DropdownMenu.Item
          onSelect={() => {
            moveMode = 'merge';
            moveOpen = true;
          }}>Merge another order in</DropdownMenu.Item
        >
      {/if}
      {#if access.reprintKot && !closed}
        <DropdownMenu.Item class="lg:hidden" onSelect={kot}>Reprint KOT</DropdownMenu.Item>
      {/if}
      {#if access.changeStatus && canMoveOrder(order!.status, 'cancelled')}
        <DropdownMenu.Separator />
        <DropdownMenu.Item
          class="text-destructive"
          onSelect={() => {
            cancelReason = '';
            refundFirst = null;
            cancelOpen = true;
          }}>Cancel order…</DropdownMenu.Item
        >
      {/if}
      {#if access.remove && closed && order!.status !== 'pending_approval'}
        <DropdownMenu.Item
          class="text-destructive"
          onSelect={() => {
            deleteBlocked = false;
            deleteOpen = true;
          }}>Delete order…</DropdownMenu.Item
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
          {size === 'touch' ? 'Review payment' : "Review customer's payment"}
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
          <Icon name="warning" />{size === 'touch' ? 'Check payment' : 'Payment not confirmed'}
        </Button>
      {:else if canPay}
        <Button {size} disabled={payLoading} aria-busy={payLoading} onclick={takePayment}>
          Take payment {money(order!.balanceDueMinor, order!.currency)}
        </Button>
      {:else if verb}
        <Button {size} disabled={statusBusy} aria-busy={statusBusy} onclick={runVerb}
          >{VERB_LABEL[verb.verb]}</Button
        >
      {/if}
    {/snippet}

    {#if order.status === 'pending_approval'}
      <p
        class="flex items-center gap-2 rounded-lg bg-warning-soft px-4 py-3 text-sm text-warning-soft-foreground"
      >
        <Icon name="approval" class="size-5" />
        {order.orderSource === 'customer_qr'
          ? 'This QR order is waiting to be accepted.'
          : 'This order is waiting for a manager.'}
        {#if access.approve}<a
            class="font-medium underline"
            href="{o.tenant}/orders/pending-approval">Review it in Approval</a
          >{/if}
      </p>
    {/if}

    <div class="grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <!-- Kitchen plane -->
      <div class="flex min-w-0 flex-col gap-10">
        <section aria-labelledby="items-h" class="flex flex-col">
          <div class="flex items-baseline justify-between gap-4 border-b pb-3">
            <h2 id="items-h" class="text-base font-semibold text-foreground">
              Items <span class="font-normal text-muted-foreground"
                >· {readyCount} of {liveCount} ready</span
              >
            </h2>
            {#if access.editItems && addable && !lockedForStaff}
              <Button variant="ghost" size="sm" href="{o.tenant}/pos?addTo={order.id}"
                ><Icon name="plus" />Add items</Button
              >
            {/if}
          </div>
          <OrderLines
            {order}
            images={lineImages}
            businessId={o.businessId}
            {client}
            canItemStatus={access.itemStatus}
            canEdit={access.cancelItem}
            {lockedForStaff}
            onChanged={refresh}
          />
          {#if lockedForStaff}
            <p class="pt-3 text-[0.8125rem] text-muted-foreground">
              This order is paid, so a manager must change its items.
            </p>
          {/if}
        </section>

        <section aria-labelledby="activity-h" class="flex flex-col gap-4">
          <h2 id="activity-h" class="border-b pb-3 text-base font-semibold text-foreground">
            Activity
          </h2>
          {#if activity.length === 0}
            <p class="text-sm text-muted-foreground">No activity recorded yet.</p>
          {:else}
            <ActivityList entries={activity} label="Order activity" />
          {/if}
        </section>
      </div>

      <!-- Money plane -->
      <aside aria-label="Bill and payments" class="flex min-w-0 flex-col gap-8">
        <section aria-labelledby="bill-h" class="flex flex-col gap-2 text-sm">
          <h2 id="bill-h" class="border-b pb-3 text-base font-semibold text-foreground">Bill</h2>
          <p class="flex justify-between text-muted-foreground">
            <span>Subtotal</span><span class="text-foreground tabular-nums"
              >{money(order.pricing.subtotalMinor, order.currency)}</span
            >
          </p>
          {#if order.pricing.discountMinor > 0n}
            <p class="flex justify-between text-muted-foreground">
              <span>Discount</span><span class="text-success tabular-nums"
                >−{money(order.pricing.discountMinor, order.currency)}</span
              >
            </p>
          {/if}
          {#if order.pricing.serviceChargeMinor > 0n}
            <p class="flex justify-between text-muted-foreground">
              <span
                >Service charge{order.pricing.serviceChargeRate
                  ? ` ${order.pricing.serviceChargeRate}%`
                  : ''}</span
              ><span class="text-foreground tabular-nums"
                >{money(order.pricing.serviceChargeMinor, order.currency)}</span
              >
            </p>
          {/if}
          {#each order.pricing.taxLines as t (t.label)}
            <p class="flex justify-between text-muted-foreground">
              <span>{t.label}</span><span class="text-foreground tabular-nums"
                >{money(t.amountMinor, order.currency)}</span
              >
            </p>
          {/each}
          <p class="mt-1 flex items-baseline justify-between border-t border-dashed pt-3">
            <span class="font-semibold text-foreground">Total</span>
            <span class="text-xl font-semibold tracking-tight text-foreground tabular-nums"
              >{money(order.pricing.totalMinor, order.currency)}</span
            >
          </p>
        </section>

        <section aria-labelledby="payments-h" class="flex flex-col gap-3">
          <h2 id="payments-h" class="border-b pb-3 text-base font-semibold text-foreground">
            Payments
          </h2>
          {#if paymentsQ.isPending}
            <Skeleton class="h-14 w-full" />
          {:else if paymentsQ.isError}
            <ErrorState
              level={3}
              title="Couldn't load payments"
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
              <p class="text-sm text-muted-foreground">No payments yet.</p>
            {/if}
            <p class="flex items-baseline justify-between border-t pt-3 text-sm">
              {#if order.balanceDueMinor > 0n}
                <span class="text-muted-foreground">Due</span>
                <span class="text-lg font-semibold text-foreground tabular-nums"
                  >{money(order.balanceDueMinor, order.currency)}</span
                >
              {:else if order.paymentStatus === 'partially_refunded' || order.paymentStatus === 'refunded'}
                <span class="text-muted-foreground">Net paid after refunds</span>
                <span class="font-semibold text-foreground tabular-nums"
                  >{money(paymentsQ.data?.totalPaidMinor ?? 0n, order.currency)}</span
                >
              {:else if order.paymentStatus === 'paid'}
                <span class="flex items-center gap-1.5 font-medium text-success"
                  ><Icon name="check-circle" class="size-4" />Paid in full</span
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
                  <p>Confirm or reject the customer's report first.</p>
                  <Button
                    variant="link"
                    size="sm"
                    class="h-auto w-fit px-0"
                    onclick={() => (overrideOpen = true)}>Collect a different payment</Button
                  >
                </div>
              {:else}
                <Button
                  variant="outline"
                  size="md"
                  class="lg:hidden"
                  disabled={payLoading}
                  onclick={takePayment}>Take payment</Button
                >
              {/if}
            {/if}
          {/if}
        </section>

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
          <section aria-labelledby="einvoice-h" class="flex flex-col gap-3 text-sm">
            <h2 id="einvoice-h" class="border-b pb-3 text-base font-semibold text-foreground">
              E-invoice
            </h2>
            {#if einvoiceQ.isPending}
              <Skeleton class="h-10 w-full" />
            {:else if einvoiceQ.isError}
              <ErrorState
                level={3}
                title="Couldn't load the e-invoice"
                message={toPresentedError(einvoiceQ.error).message}
                onRetry={() => einvoiceQ.refetch()}
                class="items-start text-left"
              />
            {:else if einvoiceQ.data}
              {@const ei = einvoiceQ.data}
              <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
                <dt class="text-muted-foreground">Status</dt>
                <dd>
                  {#if ei.status === 'simulated'}<Badge tone="warning">Simulated — not valid</Badge>
                  {:else if ei.status}<Badge
                      tone={ei.status === 'failed' ? 'destructive' : 'success'}
                      >{ei.status.replace(/^./, (c) => c.toUpperCase())}</Badge
                    >
                  {:else}<span class="text-muted-foreground">Not generated</span>{/if}
                </dd>
                <dt class="text-muted-foreground">Invoice</dt>
                <dd class="font-mono text-[0.8125rem]">{order.invoiceNumber}</dd>
                {#if ei.irn}
                  <dt class="text-muted-foreground">IRN</dt>
                  <dd class="flex min-w-0 items-center gap-1">
                    <span class="truncate font-mono text-[0.8125rem]">{ei.irn}</span><CopyButton
                      value={ei.irn}
                      label="Copy IRN"
                    />
                  </dd>
                {/if}
                {#if ei.ewayBill}<dt class="text-muted-foreground">E-way bill</dt>
                  <dd class="font-mono text-[0.8125rem]">{ei.ewayBill}</dd>{/if}
              </dl>
              {#if access.einvoiceWrite}
                <div class="flex flex-wrap gap-2">
                  {#if !ei.irn}<Button
                      variant="outline"
                      size="sm"
                      disabled={einvoiceBusy}
                      onclick={() => generate('irn')}>Generate e-invoice</Button
                    >{/if}
                  {#if order.orderType === 'delivery' && !ei.ewayBill}<Button
                      variant="outline"
                      size="sm"
                      disabled={einvoiceBusy}
                      onclick={() => generate('eway')}>Generate e-way bill</Button
                    >{/if}
                </div>
              {/if}
            {/if}
          </section>
        {/if}
      </aside>
    </div>

    <!-- Phone and tablet: the money and the primary stay at the thumb. -->
    <div
      class="fixed inset-x-0 bottom-0 z-30 flex items-start justify-between gap-3 border-t bg-background px-4 pt-3 pb-[calc(6rem+env(safe-area-inset-bottom))] md:items-center md:pb-3 lg:hidden"
    >
      <span class="flex flex-col">
        <span class="text-[0.8125rem] text-muted-foreground"
          >{order.balanceDueMinor > 0n ? 'Due' : pay.label}</span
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
                <Button {...props} variant="outline" size="touch" aria-label="More actions"
                  ><Icon name="more" /></Button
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
    <ConfirmDialog
      bind:open={completeOpen}
      title="{money(order.balanceDueMinor, order.currency)} is still due"
      description="This order hasn't been paid in full. Take the payment first, or complete it unpaid."
      confirmLabel="Complete unpaid"
      secondaryLabel={access.pay ? 'Take payment' : undefined}
      onSecondary={access.pay ? takePayment : undefined}
      busy={statusBusy}
      onConfirm={() => moveTo('completed')}
    />
    <ConfirmDialog
      bind:open={overrideOpen}
      title="Collect a different payment?"
      description="The customer says they already paid {report
        ? money(report.amountMinor, report.currency)
        : ''}. Collecting again may charge them twice."
      confirmLabel="Collect anyway"
      cancelLabel="Back"
      tone="destructive"
      onConfirm={() => {
        overrideOpen = false;
        void openPayment();
      }}
    />
    <ConfirmDialog
      bind:open={cancelOpen}
      title={refundFirst ? 'Refund the payments first' : `Cancel order ${shortNumber(order)}?`}
      description={refundFirst
        ? `${money(paymentsQ.data?.totalPaidMinor ?? 0n, order.currency)} has been paid. Refund each payment, then cancel.`
        : "The kitchen stops it and the table is freed. This can't be undone."}
      confirmLabel={refundFirst ? 'Done' : 'Cancel order'}
      cancelLabel="Keep order"
      tone={refundFirst ? 'primary' : 'destructive'}
      busy={cancelBusy}
      onConfirm={() => (refundFirst ? (cancelOpen = false) : cancelOrder())}
    >
      {#if refundFirst}
        <ul class="flex flex-col divide-y text-sm">
          {#each payments.filter((p) => p.status === 'completed' || p.status === 'partially_refunded') as p (p.id)}
            <li class="flex items-center justify-between py-2">
              <span>{p.method.toUpperCase()} · {money(p.amountMinor, p.currency)}</span>
              {#if access.refund}<span class="text-[0.8125rem] text-muted-foreground"
                  >Refund it from Payments</span
                >{/if}
            </li>
          {/each}
        </ul>
      {:else}
        <ReasonField
          bind:value={cancelReason}
          chips={['Customer left', 'Ordered by mistake', "Kitchen can't make it"]}
          max={500}
        />
      {/if}
    </ConfirmDialog>
    <ConfirmDialog
      bind:open={deleteOpen}
      title={deleteBlocked
        ? 'This order stays in your records'
        : `Delete order ${shortNumber(order)}?`}
      description={deleteBlocked
        ? "It has payments or an invoice. Cancel it instead if it shouldn't count."
        : "It disappears from every list. Orders with payments can't be deleted."}
      confirmLabel={deleteBlocked ? 'OK' : 'Delete order'}
      tone={deleteBlocked ? 'primary' : 'destructive'}
      busy={deleteBusy}
      onConfirm={() => (deleteBlocked ? (deleteOpen = false) : remove())}
    />
    <ConfirmDialog
      bind:open={voidOpen}
      title="Void {voidTarget ? money(voidTarget.amountMinor, voidTarget.currency) : ''} payment?"
      description="Use this for a payment recorded by mistake. The balance goes back up."
      confirmLabel="Void payment"
      tone="destructive"
      busy={voidBusy}
      onConfirm={doVoid}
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
        closeLabel="Close payment"
      >
        <Sheet.Title class="sr-only">Take payment</Sheet.Title>
        {#if posOrder}
          <div class="min-h-0 flex-1 overflow-y-auto">
            <PaymentPanel
              order={posOrder}
              businessId={o.businessId}
              {tenders}
              initialTender={tenders[0] ?? 'cash'}
              upiQr={access.upiQr}
              businessName={o.businessName}
              quotedTotalMinor={null}
              tenant={o.tenant}
              timezone={o.timezone}
              showKeys={false}
              onUpdate={(next) => (posOrder = next)}
              onPaid={(_, change) => {
                payOpen = false;
                toast.success('Payment recorded', {
                  description:
                    change && change > 0n
                      ? `Change to give ${money(change, order!.currency)}`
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
