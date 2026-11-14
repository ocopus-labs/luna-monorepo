<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { formatMoney, kitchenKnows, localOrderLabel, type PosKot } from '@ocopus/client-core';
  import {
    ORDER_ITEM_CANCEL_REASONS,
    ORDER_ITEM_CANCEL_REASON_LABELS,
    getRoleRank,
    billDiscountForApproval,
    cancelNeedsApproval,
    offlineDiscountVerdict,
    voidNeedsApproval,
    USER_ROLES,
    type LocalOrder,
    type OfflineApproval,
    type LocalOrderItem,
    type OrderItemCancelReason,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Badge,
    Button,
    Dialog,
    Field,
    Icon,
    Input,
    MoneyInput,
    OptionGroup,
    QuantityStepper,
    SegmentedControl,
    toast,
  } from '@ocopus/ui';
  import { hubLink } from '$lib/hub/hub.svelte';
  import { hubReplica } from '$lib/hub/replica.svelte';
  import ManagerApprovalSheet from '$lib/offline/ManagerApprovalSheet.svelte';
  import { OfflineBlockedError, offlineOutbox } from '$lib/offline/outbox.svelte';
  import { offlineWrite } from '$lib/offline/write-gate.svelte';
  import { cancelReasonLabel, orderTypeLabel } from '$lib/i18n/labels';
  import {
    printOfflineKot,
    printProvisionalBill,
    printVoidSlip,
    type TillContext,
  } from './offline-till';

  /**
   * One order on an offline till (OFF-04, offline-write-brief §2.2, §4.4,
   * §4.5): its lines and the bill this till estimates, and what can be done
   * without the internet: add items, print the KOT (or reprint it), print
   * the provisional bill, take cash, void a line (a VOID slip when the
   * kitchen had it), a discount within the person's offline caps, complete
   * or cancel. A drawer on tablets, a dialog on desktop. Every action is a
   * command in the outbox; the server re-checks it at sync.
   *
   * LAN-02 (§10.4): while the outlet hub is authority it sees every till's
   * orders, so moving the order to another table and merging another order
   * into it (a manager) become possible offline; both go through the hub.
   */
  interface Props {
    order: LocalOrder | null;
    /** This till created it, or acted on it during the outage. */
    mine: boolean;
    currency: string;
    ctx: TillContext;
    onRound: (order: LocalOrder) => void;
    onPay: (order: LocalOrder) => void;
    /** Lines no device printer took: print them with the browser. */
    onFallback: (kot: PosKot) => void;
    onClose: () => void;
  }
  let { order, mine, currency, ctx, onRound, onPay, onFallback, onClose }: Props = $props();

  let current = $state.raw<LocalOrder | null>(null);
  let pending = $state(0);
  $effect(() => {
    current = order;
    if (!order) return;
    void offlineOutbox.version;
    void offlineOutbox
      .order(order.id)
      .then((v) => {
        if (v && order && v.order.id === order.id) {
          current = v.order;
          pending = v.pendingCount;
        }
      })
      .catch((e) =>
        toast.error(m.offline_order_read_failed(), { description: (e as Error)?.message }),
      );
  });

  const gate = $derived(offlineWrite.gate);
  const canSell = $derived(gate?.ok === true);
  const caps = $derived(gate?.ok ? gate.caps : null);
  const isManager = $derived(
    gate?.ok === true && getRoleRank(gate.staff.role) >= getRoleRank(USER_ROLES.MANAGER),
  );
  const active = $derived((current?.items ?? []).filter((i) => i.status !== 'cancelled'));
  const sentToKitchen = $derived(active.some((i) => kitchenKnows(i)));
  const paid = $derived((current?.amountPaid ?? 0) > 0);
  const fmt = (n: number) => formatMoney(n.toFixed(2), currency);
  let billPrinted = $state(false);
  let busy = $state<string | null>(null);

  /** `label` names the action (the busy state); `failed` is the toast when it fails. */
  async function run(label: string, failed: () => string, fn: () => Promise<void>) {
    busy = label;
    try {
      await fn();
    } catch (e) {
      toast.error(e instanceof OfflineBlockedError ? e.message : failed(), {
        description: e instanceof OfflineBlockedError ? undefined : (e as Error)?.message,
      });
    } finally {
      busy = null;
    }
  }

  const kot = (reprint: boolean) =>
    run(
      reprint ? 'reprint the KOT' : 'print the KOT',
      reprint ? m.offline_fail_reprint_kot : m.offline_fail_print_kot,
      async () => {
        if (!current) return;
        const out = await printOfflineKot(current, ctx, { reprint, orderPending: true });
        if (!out.printed) {
          toast.info(m.offline_kot_nothing_new());
          return;
        }
        if (out.fallback) onFallback(out.fallback);
        if (out.problem) toast.error(out.problem);
        else
          toast.success(
            reprint
              ? m.offline_kot_reprinted()
              : out.atTill === false
                ? m.offline_kot_sent_screens()
                : m.offline_kot_sent_printer(),
          );
      },
    );

  const bill = () =>
    run('print the bill', m.offline_fail_print_bill, async () => {
      if (!current) return;
      const ok = await printProvisionalBill(current, ctx, billPrinted);
      if (!ok) {
        toast.warning(m.offline_no_printer(), {
          description: m.offline_no_printer_body(),
        });
        return;
      }
      billPrinted = true;
      toast.success(m.offline_bill_printed(), { description: m.offline_bill_printed_body() });
    });

  // ── Void ──────────────────────────────────────────────────────────────
  let voiding = $state<LocalOrderItem | null>(null);
  let voidReason = $state<OrderItemCancelReason>('customer_changed_mind');
  let voidNote = $state('');
  /** CQ-8: how many of a line the kitchen has to void (all unless lowered). */
  let voidCount = $state(1);
  const voidsPart = $derived(!!voiding && kitchenKnows(voiding) && voiding.quantity > 1);
  function startVoid(line: LocalOrderItem) {
    voiding = line;
    voidReason = 'customer_changed_mind';
    voidNote = '';
    voidCount = line.quantity;
  }
  // Printed on the VOID slip, so it stays English (decision D1; printing is PR 3).
  const voidLabel = $derived(
    `${ORDER_ITEM_CANCEL_REASON_LABELS[voidReason] ?? voidReason}${voidNote.trim() ? `: ${voidNote.trim()}` : ''}`,
  );
  // One rule with the online till and the API (QA P1-7, `@ocopus/domain`).
  const voidNeedsManager = $derived(
    voidNeedsApproval({
      sentToKitchen: !!voiding && kitchenKnows(voiding),
      mayVoidAfterKot: caps?.voidAfterKot === true,
    }),
  );
  const doVoid = (approval?: OfflineApproval) =>
    run('void the line', m.offline_fail_void, async () => {
      const line = voiding;
      if (!current || !line) return;
      // A VOID slip only for a line the kitchen makes and already had (§4.5).
      const knew = kitchenKnows(line) && line.readyToServe !== true;
      // CQ-8: part of the line: the cancelled part's id is minted here, so
      // the server makes the same line when the command syncs.
      const partId = voidsPart && voidCount < line.quantity ? crypto.randomUUID() : null;
      await offlineOutbox.capture(
        {
          kind: 'order.voidItem',
          payload: {
            orderId: current.id,
            itemId: line.id,
            reason: voidReason,
            ...(voidNote.trim() ? { note: voidNote.trim() } : {}),
            ...(partId ? { quantity: voidCount, cancelledLineId: partId } : {}),
          },
          ...(approval ? { approval } : {}),
        },
        { orderPending: true },
      );
      const after = (await offlineOutbox.order(current.id))?.order ?? current;
      if (knew) {
        const slip = await printVoidSlip(after, partId ?? line.id, voidLabel, ctx);
        if (slip.fallback) onFallback(slip.fallback);
        if (slip.problem) toast.error(slip.problem);
      }
      if (billPrinted) await printProvisionalBill(after, ctx, true).catch(() => false);
      toast.success(
        m.offline_voided({ name: partId ? `${voidCount} × ${line.name}` : line.name }),
        {
          description: knew ? m.offline_void_slip_sent() : undefined,
        },
      );
      voiding = null;
      voidNote = '';
    });

  // ── Discount ──────────────────────────────────────────────────────────
  let discounting = $state(false);
  let dType = $state<'percentage' | 'fixed'>('percentage');
  let dValue = $state('');
  let dReason = $state('');
  const dNum = $derived(Number(dValue) || 0);
  /** Up to 20 % for anyone; a manager's own offline cap above it (grant caps). */
  const discountCap = $derived(caps?.discountPct ?? 20);
  /** Discounts above 20 % this device gave under the grant (re-read on every capture). */
  const usedPeriod = $derived.by(() => {
    void offlineOutbox.version;
    return offlineOutbox.approvedDiscountsUsed(gate?.ok ? gate.grantId : null);
  });
  /**
   * OFF-07 (§9): the actor's own caps, else a manager's approval within the
   * grant's approval limits (50 %, ₹2 000 per order, ₹10 000 per period by
   * default). Beyond those nothing on the device can approve it.
   */
  /**
   * RX-20: with line discounts on the order, the discount is judged with
   * them (one fixed figure on the gross lines), as the server does.
   */
  const dBill = $derived(
    current && dNum > 0
      ? billDiscountForApproval(
          current.items.filter((i) => i.status !== 'cancelled'),
          { type: dType, value: dNum },
        )
      : null,
  );
  const dVerdict = $derived(
    current && caps && dNum > 0 && dBill
      ? offlineDiscountVerdict({
          discount: dBill.discount,
          subtotal: dBill.subtotal,
          actorCaps: caps,
          limits: offlineOutbox.claims?.limits,
          usedThisPeriod: usedPeriod,
        })
      : null,
  );
  const dOk = $derived(!!dVerdict && dVerdict.ownOk);
  const dNeedsApproval = $derived(
    !!dVerdict && dVerdict.needsApproval && dVerdict.beyondApproval === null,
  );
  const dRefused = $derived(!!dVerdict && dVerdict.needsApproval && !dNeedsApproval);
  const doDiscount = (approval?: OfflineApproval) =>
    run('apply the discount', m.offline_fail_discount, async () => {
      if (!current || !dVerdict || (!dOk && !approval)) return;
      await offlineOutbox.capture(
        {
          kind: 'order.discount',
          payload: {
            orderId: current.id,
            type: dType,
            value: dNum,
            ...(dReason.trim() ? { reason: dReason.trim() } : {}),
          },
          ...(approval ? { approval } : {}),
        },
        {
          orderPending: true,
          ...(dVerdict.aboveStaff && { discountAboveStaff: dVerdict.amount }),
        },
      );
      toast.success(approval ? m.offline_discount_approved() : m.offline_discount_applied());
      discounting = false;
    });

  // ── Manager approval on this device (OFF-07, §9) ──────────────────────
  let asking = $state<null | 'discount' | 'void' | 'cancel'>(null);
  const askSummary = $derived(
    !current
      ? ''
      : asking === 'discount'
        ? m.offline_ask_discount({
            discount: dType === 'percentage' ? `${dNum}%` : fmt(dNum),
            label: localOrderLabel(current),
          })
        : asking === 'void'
          ? voiding
            ? m.offline_ask_void({ name: voiding.name })
            : m.offline_ask_void_line()
          : m.offline_ask_cancel({ label: localOrderLabel(current) }),
  );
  function approved(approval: OfflineApproval) {
    const what = asking;
    asking = null;
    if (what === 'discount') void doDiscount(approval);
    else if (what === 'void') void doVoid(approval);
    else if (what === 'cancel') void doCancel(approval);
  }

  // ── Move and merge under the hub (LAN-02) ─────────────────────────────
  const underHub = $derived(hubLink.hubAuthority && !!hubLink.client?.hubDeviceId);
  let moving = $state(false);
  let moveTo = $state<string>('');
  let merging = $state(false);
  let mergeFrom = $state<string>('');
  /** Free tables as the hub sees them (no open order on them, any till). */
  const freeTables = $derived.by(() => {
    void hubReplica.version;
    if (!underHub || !current) return [];
    return Object.values(hubReplica.tables)
      .flatMap((t) => {
        const id = typeof t.id === 'string' ? t.id : null;
        if (!id || id === current?.tableId) return [];
        const status = typeof t.status === 'string' ? t.status : 'available';
        if (status !== 'available' && status !== 'reserved') return [];
        if (hubReplica.tableTaken(id)) return [];
        const name = String(t.tableNumber ?? t.displayName ?? t.name ?? '');
        return [{ id, name }];
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  });
  /** Open, unpaid orders that could fold into this one (as the server allows). */
  let mergeSources = $state.raw<LocalOrder[]>([]);
  $effect(() => {
    void offlineOutbox.version;
    void hubReplica.version;
    if (!merging || !current) return;
    const id = current.id;
    void offlineOutbox.openOrders().then((list) => {
      mergeSources = list
        .map((v) => v.order)
        .filter(
          (o) =>
            o.id !== id &&
            o.status !== 'completed' &&
            o.status !== 'cancelled' &&
            o.amountPaid <= 0 &&
            o.paymentIds.length === 0,
        );
    });
  });
  const doMove = () =>
    run('move the order', m.offline_fail_move, async () => {
      const hub = hubLink.client?.hubDeviceId;
      const table = freeTables.find((t) => t.id === moveTo);
      if (!current || !hub || !table) return;
      await offlineOutbox.capture(
        {
          kind: 'order.transfer',
          payload: {
            orderId: current.id,
            targetTableId: table.id,
            targetTableNumber: table.name,
            hub,
          },
        },
        { orderPending: true },
      );
      toast.success(m.offline_moved({ label: localOrderLabel(current), table: table.name }));
      moving = false;
    });
  const doMerge = () =>
    run('merge the orders', m.offline_fail_merge, async () => {
      const hub = hubLink.client?.hubDeviceId;
      const source = mergeSources.find((o) => o.id === mergeFrom);
      if (!current || !hub || !source || !isManager) return;
      await offlineOutbox.capture(
        {
          kind: 'order.merge',
          payload: { orderId: current.id, sourceOrderId: source.id, hub },
        },
        { orderPending: true },
      );
      toast.success(m.offline_merged({ label: localOrderLabel(source) }), {
        description: m.offline_merged_body(),
      });
      merging = false;
    });

  // ── Complete / cancel ─────────────────────────────────────────────────
  const settled = $derived(!!current && current.balanceDue <= 0.004);
  const doComplete = () =>
    run('complete the order', m.offline_fail_complete, async () => {
      if (!current) return;
      await offlineOutbox.capture(
        { kind: 'order.status', payload: { orderId: current.id, status: 'completed' } },
        { orderPending: true },
      );
      toast.success(m.offline_completed({ label: localOrderLabel(current) }));
      onClose();
    });
  let cancelling = $state(false);
  let cancelReason = $state('');
  const cancelNeedsManager = $derived(cancelNeedsApproval({ sentToKitchen, paid, isManager }));
  const doCancel = (approval?: OfflineApproval) =>
    run('cancel the order', m.offline_fail_cancel, async () => {
      if (!current || !cancelReason.trim()) return;
      if (cancelNeedsManager && !approval) return;
      await offlineOutbox.capture(
        {
          kind: 'order.status',
          payload: { orderId: current.id, status: 'cancelled', reason: cancelReason.trim() },
          ...(approval ? { approval } : {}),
        },
        { orderPending: true },
      );
      toast.success(m.offline_cancelled({ label: localOrderLabel(current) }));
      cancelling = false;
      onClose();
    });
</script>

<Dialog.Root open={!!order} onOpenChange={(o) => !o && onClose()}>
  <Dialog.Content class="max-w-xl" data-offline-order-dialog>
    {#if current}
      <Dialog.Header>
        <Dialog.Title>
          {m.offline_order_title({ label: localOrderLabel(current) })}
          {#if pending > 0}<Badge tone="warning" class="ml-2 align-middle"
              >{m.offline_not_sent()}</Badge
            >{/if}
        </Dialog.Title>
        <Dialog.Description>
          {orderTypeLabel(current.orderType)}{current.tableNumber
            ? ` · ${current.tableNumber}`
            : ''}{current.localRef ? ` · ${m.offline_ref({ ref: current.localRef })}` : ''}
          <span class="block">{m.offline_order_note()}</span>
        </Dialog.Description>
      </Dialog.Header>

      {#if !canSell}
        <Alert tone="warning" role="none">
          {offlineOutbox.afterExpiry ? m.offline_order_after_expiry() : m.offline_order_unlock()}
        </Alert>
      {/if}

      <ul class="divide-y border-y" aria-label={m.offline_lines()}>
        {#each current.items as line (line.id)}
          {@const cancelled = line.status === 'cancelled'}
          <li class="flex items-center gap-3 py-2.5">
            <span class="w-8 text-sm text-muted-foreground tabular-nums">{line.quantity}×</span>
            <span
              class="min-w-0 flex-1 truncate text-[0.9375rem] {cancelled
                ? 'text-muted-foreground line-through'
                : 'text-foreground'}">{line.name}</span
            >
            {#if line.kotPrintedAt && !cancelled}<Badge tone="neutral">KOT</Badge>{/if}
            <span class="w-20 text-right text-sm text-foreground tabular-nums"
              >{cancelled ? m.offline_kind_void() : fmt(line.totalPrice)}</span
            >
            {#if !cancelled}
              <Button
                variant="destructive-ghost"
                size="touch"
                aria-label={m.offline_void_name({ name: line.name })}
                disabled={!canSell || !!busy}
                onclick={() => startVoid(line)}>{m.offline_kind_void()}</Button
              >
            {/if}
          </li>
        {/each}
      </ul>

      <dl class="flex flex-col gap-1 text-sm">
        <div class="flex justify-between">
          <dt class="text-muted-foreground">{m.offline_subtotal()}</dt>
          <dd class="tabular-nums">{fmt(current.pricing.subtotal)}</dd>
        </div>
        {#if current.pricing.discountAmount > 0}
          <div class="flex justify-between">
            <dt class="text-muted-foreground">{m.offline_kind_discount()}</dt>
            <dd class="tabular-nums">−{fmt(current.pricing.discountAmount)}</dd>
          </div>
        {/if}
        {#if current.pricing.taxAmount > 0}
          <div class="flex justify-between">
            <dt class="text-muted-foreground">{m.offline_tax()}</dt>
            <dd class="tabular-nums">{fmt(current.pricing.taxAmount)}</dd>
          </div>
        {/if}
        <div class="flex justify-between text-base font-semibold">
          <dt>{m.offline_total()}</dt>
          <dd class="tabular-nums">{fmt(current.pricing.total)}</dd>
        </div>
        {#if paid}
          <div class="flex justify-between">
            <dt class="text-muted-foreground">{m.offline_paid_cash()}</dt>
            <dd class="tabular-nums">{fmt(current.amountPaid)}</dd>
          </div>
        {/if}
        <div class="flex justify-between font-medium">
          <dt>{m.offline_due()}</dt>
          <dd class="tabular-nums" data-offline-order-due>
            {fmt(Math.max(0, current.balanceDue))}
          </dd>
        </div>
      </dl>

      {#if voiding}
        <form
          class="flex flex-col gap-3 border-t pt-4"
          onsubmit={(e) => {
            e.preventDefault();
            void doVoid();
          }}
        >
          {#if voidsPart}
            <div class="flex items-center justify-between gap-4">
              <span class="flex flex-col">
                <span class="text-[0.9375rem] font-medium text-foreground"
                  >{m.orders_line_cancel_how_many()}</span
                >
                <span class="text-[0.8125rem] text-muted-foreground"
                  >{m.orders_line_cancel_how_many_hint({
                    kept: voiding.quantity - voidCount,
                    total: voiding.quantity,
                  })}</span
                >
              </span>
              <QuantityStepper
                value={voidCount}
                min={1}
                max={voiding.quantity}
                size="touch"
                label={voiding.name}
                onValueChange={(q: number) => (voidCount = q)}
              />
            </div>
          {/if}
          <OptionGroup
            mode="single"
            aria-label={m.offline_void_why({ name: voiding.name })}
            layout="grid"
            options={ORDER_ITEM_CANCEL_REASONS.map((r) => ({
              value: r,
              label: cancelReasonLabel(r),
            }))}
            value={voidReason}
            onChange={(v) => (voidReason = v as OrderItemCancelReason)}
          />
          <Field.Root>
            <Field.Label>{m.offline_note_optional()}</Field.Label>
            <Input bind:value={voidNote} maxlength={200} class="h-12 text-base" />
            {#if voidNeedsManager}
              <Field.Description>{m.offline_void_needs_manager()}</Field.Description>
            {:else if kitchenKnows(voiding)}
              <Field.Description>{m.offline_void_slip_prints()}</Field.Description>
            {/if}
          </Field.Root>
          <div class="flex justify-end gap-2">
            <Button variant="outline" size="touch" onclick={() => (voiding = null)}
              >{m.offline_keep()}</Button
            >
            {#if voidNeedsManager}
              <Button
                variant="destructive"
                size="touch"
                disabled={!!busy}
                loading={busy === 'void the line'}
                data-ask-manager="void"
                onclick={() => (asking = 'void')}>{m.offline_pay_ask_manager()}</Button
              >
            {:else}
              <Button
                type="submit"
                variant="destructive"
                size="touch"
                disabled={!!busy}
                loading={busy === 'void the line'}>{m.offline_void_it()}</Button
              >
            {/if}
          </div>
        </form>
      {:else if discounting}
        <form
          class="flex flex-col gap-3 border-t pt-4"
          onsubmit={(e) => {
            e.preventDefault();
            void doDiscount();
          }}
        >
          <SegmentedControl
            aria-label={m.offline_discount_type()}
            size="touch"
            value={dType}
            onValueChange={(v) => (dType = v === 'fixed' ? 'fixed' : 'percentage')}
            options={[
              { value: 'percentage', label: m.offline_discount_percent() },
              { value: 'fixed', label: m.offline_discount_amount() },
            ]}
          />
          <Field.Root required invalid={dRefused}>
            <Field.Label
              >{dType === 'percentage'
                ? m.offline_percent_off()
                : m.offline_amount_off()}</Field.Label
            >
            {#if dType === 'percentage'}
              <Input bind:value={dValue} inputmode="decimal" class="h-12 text-base" />
            {:else}
              <MoneyInput bind:value={dValue} {currency} class="h-12 text-base" />
            {/if}
            {#if dRefused}
              <Field.Error message={m.offline_discount_refused()} />
            {:else if dNeedsApproval}
              <Field.Description>{m.offline_discount_over({ cap: discountCap })}</Field.Description>
            {:else}
              <Field.Description>{m.offline_discount_up_to({ cap: discountCap })}</Field.Description
              >
            {/if}
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.common_reason()}</Field.Label>
            <Input bind:value={dReason} maxlength={120} class="h-12 text-base" />
          </Field.Root>
          <div class="flex justify-end gap-2">
            <Button variant="outline" size="touch" onclick={() => (discounting = false)}
              >{m.common_cancel()}</Button
            >
            {#if dNeedsApproval}
              <Button
                size="touch"
                disabled={!!busy}
                data-ask-manager="discount"
                onclick={() => (asking = 'discount')}>{m.offline_pay_ask_manager()}</Button
              >
            {:else}
              <Button type="submit" size="touch" disabled={!dOk || !!busy}
                >{m.common_apply()}</Button
              >
            {/if}
          </div>
        </form>
      {:else if moving}
        <form
          class="flex flex-col gap-3 border-t pt-4"
          onsubmit={(e) => {
            e.preventDefault();
            void doMove();
          }}
          data-offline-move
        >
          <p id="offline-move-label" class="text-sm font-medium text-foreground">
            {m.offline_move_which()}
          </p>
          {#if freeTables.length === 0}
            <p class="text-sm text-muted-foreground">{m.offline_move_none()}</p>
          {:else}
            <OptionGroup
              mode="single"
              aria-labelledby="offline-move-label"
              layout="grid"
              options={freeTables.map((t) => ({ value: t.id, label: t.name }))}
              value={moveTo}
              onChange={(v) => (moveTo = String(v))}
            />
          {/if}
          <p class="text-sm text-muted-foreground">
            {m.offline_move_note()}
          </p>
          <div class="flex justify-end gap-2">
            <Button variant="outline" size="touch" onclick={() => (moving = false)}
              >{m.common_back()}</Button
            >
            <Button
              type="submit"
              size="touch"
              disabled={!moveTo || !!busy}
              loading={busy === 'move the order'}>{m.offline_move()}</Button
            >
          </div>
        </form>
      {:else if merging}
        <form
          class="flex flex-col gap-3 border-t pt-4"
          onsubmit={(e) => {
            e.preventDefault();
            void doMerge();
          }}
          data-offline-merge
        >
          <p id="offline-merge-label" class="text-sm font-medium text-foreground">
            {m.offline_merge_which()}
          </p>
          {#if mergeSources.length === 0}
            <p class="text-sm text-muted-foreground">{m.offline_merge_none()}</p>
          {:else}
            <OptionGroup
              mode="single"
              aria-labelledby="offline-merge-label"
              options={mergeSources.map((o) => ({
                value: o.id,
                label: `${localOrderLabel(o)}${o.tableNumber ? ` · ${o.tableNumber}` : ''}`,
              }))}
              value={mergeFrom}
              onChange={(v) => (mergeFrom = String(v))}
            />
          {/if}
          <p class="text-sm text-muted-foreground">
            {m.offline_merge_note()}
          </p>
          <div class="flex justify-end gap-2">
            <Button variant="outline" size="touch" onclick={() => (merging = false)}
              >{m.common_back()}</Button
            >
            <Button
              type="submit"
              size="touch"
              disabled={!mergeFrom || !!busy}
              loading={busy === 'merge the orders'}>{m.offline_merge()}</Button
            >
          </div>
        </form>
      {:else if cancelling}
        <form
          class="flex flex-col gap-3 border-t pt-4"
          onsubmit={(e) => {
            e.preventDefault();
            void doCancel();
          }}
        >
          <Field.Root required>
            <Field.Label>{m.offline_cancel_why()}</Field.Label>
            <Input bind:value={cancelReason} maxlength={120} class="h-12 text-base" />
            {#if cancelNeedsManager}
              <Field.Description>{m.offline_cancel_needs_manager()}</Field.Description>
            {/if}
          </Field.Root>
          <div class="flex justify-end gap-2">
            <Button variant="outline" size="touch" onclick={() => (cancelling = false)}
              >{m.offline_keep_it()}</Button
            >
            {#if cancelNeedsManager}
              <Button
                variant="destructive"
                size="touch"
                disabled={!cancelReason.trim() || !!busy}
                data-ask-manager="cancel"
                onclick={() => (asking = 'cancel')}>{m.offline_pay_ask_manager()}</Button
              >
            {:else}
              <Button
                type="submit"
                variant="destructive"
                size="touch"
                disabled={!cancelReason.trim() || !!busy}>{m.offline_cancel_order()}</Button
              >
            {/if}
          </div>
        </form>
      {:else}
        <div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Button
            size="touch"
            variant="outline"
            disabled={!canSell || !!busy || current.orderType !== 'dine_in'}
            onclick={() => current && onRound(current)}
            ><Icon name="plus" size={20} />{m.offline_add_items()}</Button
          >
          <Button size="touch" variant="outline" disabled={!!busy} onclick={() => kot(false)}
            ><Icon name="printer" size={20} />KOT</Button
          >
          <Button size="touch" variant="outline" disabled={!!busy} onclick={() => kot(true)}
            >{m.offline_reprint_kot()}</Button
          >
          <Button size="touch" variant="outline" disabled={!!busy} onclick={bill}
            ><Icon name="receipts" size={20} />{m.offline_print_bill()}</Button
          >
          <Button
            size="touch"
            variant="outline"
            disabled={!canSell || !!busy}
            onclick={() => (discounting = true)}>{m.offline_kind_discount()}</Button
          >
          <Button
            size="touch"
            variant="outline"
            disabled={!canSell || !!busy}
            onclick={() => {
              cancelling = true;
              cancelReason = '';
            }}>{m.offline_cancel_order()}</Button
          >
          {#if underHub && current.orderType === 'dine_in'}
            <Button
              size="touch"
              variant="outline"
              disabled={!canSell || !!busy}
              data-offline-move-start
              onclick={() => {
                moving = true;
                moveTo = '';
              }}>{m.offline_move_table()}</Button
            >
            {#if isManager}
              <Button
                size="touch"
                variant="outline"
                disabled={!canSell || !!busy}
                data-offline-merge-start
                onclick={() => {
                  merging = true;
                  mergeFrom = '';
                }}>{m.offline_merge_order()}</Button
              >
            {/if}
          {/if}
        </div>
        {#if !mine && !underHub}
          <p class="text-sm text-muted-foreground">
            {m.offline_saved_before()}
          </p>
        {/if}
        <!-- OFF-05a (offline-write-brief §7.5): B2B needs the buyer's GSTIN, a customer read that never happens offline. -->
        <p class="text-sm text-muted-foreground" data-offline-b2b-note>
          {m.offline_b2b_note()}
        </p>
      {/if}

      <Dialog.Footer>
        {#if settled}
          <Button size="touch" disabled={!canSell || !!busy} onclick={doComplete}
            >{m.offline_complete_free()}</Button
          >
        {:else}
          <Button
            size="touch"
            disabled={!canSell || !!busy}
            onclick={() => current && onPay(current)}
            ><Icon name="cash" size={20} />{m.offline_pay_title()}</Button
          >
        {/if}
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<ManagerApprovalSheet
  open={asking !== null}
  summary={askSummary}
  onApproved={approved}
  onClose={() => (asking = null)}
/>
