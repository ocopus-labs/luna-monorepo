<script lang="ts">
  import {
    ApiError,
    cancelItem,
    setItemQuantity,
    setItemStatus,
    type OrderLine,
    type OrderView,
    type PolicyClient,
  } from '@ocopus/client-core';
  import {
    ORDER_ITEM_CANCEL_REASONS,
    canMoveItem,
    nextItemStep,
    previousItemStep,
    type OrderItemCancelReason,
    type SettableOrderItemStatus,
  } from '@ocopus/domain/browser';
  import {
    Button,
    ConfirmDialog,
    ItemStatusGlyph,
    OptionGroup,
    QuantityStepper,
    cn,
    toast,
  } from '@ocopus/ui';
  import { SvelteSet } from 'svelte/reactivity';
  import { money } from '$lib/pos/money';
  import { classifyWrite } from '../errors';
  import { itemStatus } from '../format';
  import ReadyToServeMark from '../ReadyToServeMark.svelte';
  import ItemThumb from '$lib/catalog/ItemThumb.svelte';
  import { m } from '@ocopus/i18n/messages';
  import { cancelReasonLabel } from '$lib/i18n/labels';
  import ApprovalDialog from '$lib/pos/ApprovalDialog.svelte';
  import { track } from '$lib/analytics/gate';

  /**
   * The order's lines with their kitchen state (orders-kds-brief §8.1; R04;
   * ORD-FR-38, -39, -51). Each line says its state in words with a glyph;
   * a ready line offers Mark served at rest. Selecting a line (one at a time)
   * reveals only its legal actions: the kitchen step, Back, quantity, Cancel
   * item with a reason. A paid order's lines are locked for STAFF with the
   * reason; a 403 from the server says the same. A ready-to-serve line
   * (bottled water) skips the kitchen: it carries a marker and offers only
   * Mark served, never Start / Mark ready / Back.
   */
  interface Props {
    order: OrderView;
    businessId: string;
    client: PolicyClient;
    canItemStatus: boolean;
    canEdit: boolean;
    /** Paid order and the caller is STAFF: edits need a manager (ORD-FR-39). */
    lockedForStaff: boolean;
    /** The caller may ask a manager to approve on this screen (QA P1-7). */
    canAskManager?: boolean;
    /** CQ-11: the void may be approved from a manager's phone too. */
    canAskRemote?: boolean;
    onChanged: () => void;
    /** Menu item id → its current photo, from the cached menu (decoration only). */
    images?: ReadonlyMap<string, string | null>;
    /** UI-4d: kitchen progress per line; off where there is no kitchen (a shop). */
    showKitchen?: boolean;
  }
  let {
    order,
    businessId,
    client,
    canItemStatus,
    canEdit,
    lockedForStaff,
    canAskManager = false,
    canAskRemote = false,
    onChanged,
    images = new Map(),
    showKitchen = true,
  }: Props = $props();

  const imageOf = (line: OrderLine) =>
    line.menuItemId ? (images.get(line.menuItemId) ?? null) : null;
  // Thumbnails only when the menu has a photo for at least one line.
  const withImages = $derived(order.lines.some((l) => imageOf(l)));

  let selected = $state<string | null>(null);
  const busy = new SvelteSet<string>();
  let cancelling = $state<OrderLine | null>(null);
  let cancelReason = $state<OrderItemCancelReason>('customer_changed_mind');
  let cancelOpen = $state(false);
  let cancelBusy = $state(false);
  /** CQ-8: how many of the line to cancel (all of it unless lowered). */
  let cancelCount = $state(1);
  /** CQ-8: the cancelled part's id, minted once per cancel so a retry cancels once. */
  let cancelPartId = $state('');

  /** The kitchen has the line (on a KOT, or started): fewer of it is a void. */
  const sent = (line: OrderLine) => line.kotRound > 0 || line.status !== 'pending';
  /** CQ-8: a line the kitchen has, of more than one, can be cancelled in part. */
  const partly = (line: OrderLine | null) => !!line && sent(line) && line.quantity > 1;

  function openCancel(line: OrderLine) {
    cancelling = line;
    cancelReason = 'customer_changed_mind';
    cancelCount = line.quantity;
    cancelPartId = crypto.randomUUID();
    cancelOpen = true;
  }

  /**
   * QA P1-7: the server refused with `MANAGER_APPROVAL_REQUIRED` (STAFF
   * voiding or lowering a line the kitchen has). A manager approves with
   * their PIN on this screen and the same change is sent again with the
   * single-use token.
   */
  let approval = $state<{
    summary: string;
    lineName: string;
    /** The line the approval is for: a void token is bound to it. */
    lineId: string;
    /** CQ-8: the units the void takes off (a token is bound to them); absent = the line. */
    quantity?: number;
    retry: (token: string) => Promise<unknown>;
    done: () => void;
  } | null>(null);
  let approvalOpen = $state(false);
  const needsManager = (e: unknown) =>
    canAskManager && e instanceof ApiError && e.code === 'MANAGER_APPROVAL_REQUIRED';

  async function approved(token: string) {
    const a = approval;
    if (!a) return;
    try {
      await a.retry(token);
      a.done();
    } catch (e) {
      toast.error(m.orders_line_couldnt_change({ name: a.lineName }), {
        description: classifyWrite(e).message,
      });
    } finally {
      approval = null;
      onChanged();
    }
  }

  const kitchen = $derived(['active', 'preparing', 'ready'].includes(order.status));
  const editable = $derived(canEdit && kitchen && !lockedForStaff);

  async function move(line: OrderLine, to: SettableOrderItemStatus) {
    if (busy.has(line.id)) return;
    busy.add(line.id);
    try {
      await setItemStatus(client, businessId, order.id, line.id, to);
      if (to === 'served') toast.success(m.orders_line_served({ name: line.name }));
    } catch (e) {
      const f = classifyWrite(e);
      if (f.kind === 'changed') toast.info(f.message);
      else
        toast.error(m.orders_line_couldnt_update({ name: line.name }), { description: f.message });
    } finally {
      busy.delete(line.id);
      onChanged();
    }
  }

  async function quantity(line: OrderLine, q: number) {
    if (q < 1 || busy.has(line.id)) return;
    busy.add(line.id);
    try {
      await setItemQuantity(client, businessId, order.id, line.id, q);
    } catch (e) {
      if (needsManager(e)) {
        approval = {
          summary: m.pos_approval_for_reduce({ item: line.name, count: q }),
          lineName: line.name,
          lineId: line.id,
          quantity: line.quantity - q,
          retry: (token) => setItemQuantity(client, businessId, order.id, line.id, q, token),
          done: () => undefined,
        };
        approvalOpen = true;
        return;
      }
      toast.error(m.orders_line_couldnt_change({ name: line.name }), {
        description: classifyWrite(e).message,
      });
    } finally {
      busy.delete(line.id);
      onChanged();
    }
  }

  /** How far the order had gone (product analytics: never the line or the reason). */
  function voidStage(line: OrderLine): 'draft' | 'sent' | 'paid' {
    if (order.paymentStatus === 'paid') return 'paid';
    return line.status === 'pending' ? 'draft' : 'sent';
  }

  /** CQ-8: fewer than the whole line: cancel that part (its id minted once). */
  const partOf = (line: OrderLine, count: number) =>
    count < line.quantity ? { quantity: count, cancelledLineId: cancelPartId } : undefined;

  const cancelledToast = (line: OrderLine, count: number) =>
    count < line.quantity
      ? m.orders_line_part_cancelled_toast({ count, name: line.name })
      : m.orders_line_cancelled_toast({ name: line.name });

  async function confirmCancel() {
    if (!cancelling) return;
    const line = cancelling;
    const count = partly(line) ? cancelCount : line.quantity;
    const part = partOf(line, count);
    cancelBusy = true;
    try {
      await cancelItem(
        client,
        businessId,
        order.id,
        line.id,
        cancelReason,
        undefined,
        undefined,
        part,
      );
      track('pos_order_voided', { stage: voidStage(line) });
      toast.success(cancelledToast(line, count));
      cancelOpen = false;
      selected = null;
    } catch (e) {
      cancelOpen = false;
      if (needsManager(e)) {
        const reason = cancelReason;
        approval = {
          summary: part
            ? m.pos_approval_for_void_part({ item: line.name, count })
            : m.pos_approval_for_void({ item: line.name }),
          lineName: line.name,
          lineId: line.id,
          ...(part && { quantity: part.quantity }),
          retry: (token) =>
            cancelItem(client, businessId, order.id, line.id, reason, undefined, token, part),
          done: () => {
            track('pos_order_voided', { stage: voidStage(line) });
            toast.success(cancelledToast(line, count));
            selected = null;
          },
        };
        approvalOpen = true;
        return;
      }
      toast.error(m.orders_line_couldnt_cancel({ name: line.name }), {
        description: classifyWrite(e).message,
      });
    } finally {
      cancelBusy = false;
      onChanged();
    }
  }
</script>

<ul class="flex flex-col divide-y">
  {#each order.lines as line (line.id)}
    {@const st = itemStatus(line.status)}
    {@const cancelled = line.status === 'cancelled'}
    {@const isSel = selected === line.id}
    {@const forward = line.readyToServe ? null : nextItemStep(line.status)}
    {@const back = line.readyToServe ? null : previousItemStep(line.status)}
    {@const canServe =
      canItemStatus && canMoveItem(line.status, 'served', order.status) && line.status === 'ready'}
    <li class={cn('relative', isSel && 'bg-muted/50')}>
      {#if isSel}<span
          class="absolute inset-y-0 left-0 w-[3px] rounded-r bg-primary-ink"
          aria-hidden="true"
        ></span>{/if}
      <div class="flex items-start gap-3 py-3 pr-1 pl-3">
        <Button
          variant="ghost"
          class="h-auto min-h-10 min-w-0 flex-1 items-start justify-start gap-3 rounded-md px-0 py-0 text-left font-normal whitespace-normal hover:bg-transparent disabled:opacity-100"
          aria-expanded={isSel}
          disabled={cancelled}
          onclick={() => (selected = isSel ? null : line.id)}
        >
          {#if withImages}
            <ItemThumb
              name={line.name}
              src={imageOf(line)}
              class={cancelled ? 'opacity-50 grayscale' : ''}
            />
          {/if}
          <span
            class="w-6 shrink-0 text-[0.9375rem] font-semibold tabular-nums {cancelled
              ? 'text-muted-foreground'
              : ''}">{line.quantity}</span
          >
          <span class="flex min-w-0 flex-1 flex-col">
            <span
              class="text-[0.9375rem] font-medium {cancelled
                ? 'text-muted-foreground line-through'
                : 'text-foreground'}">{line.name}</span
            >
            {#if line.options.length > 0}<span class="text-[0.8125rem] text-muted-foreground"
                >{line.options.join(' · ')}</span
              >{/if}
            {#if line.readyToServe && !cancelled}<ReadyToServeMark />{/if}
            {#if line.notes}<span class="text-[0.8125rem] font-medium text-warning"
                >{m.orders_line_note({ note: line.notes })}</span
              >{/if}
            {#if cancelled}
              <span class="text-[0.8125rem] text-destructive"
                >{line.cancellationReason
                  ? m.orders_line_cancelled_reason({
                      reason: cancelReasonLabel(line.cancellationReason),
                    })
                  : m.orders_line_cancelled()}</span
              >
            {/if}
          </span>
        </Button>
        <span class="flex shrink-0 flex-col items-end gap-1">
          <span
            class="text-[0.9375rem] tabular-nums {cancelled
              ? 'text-muted-foreground line-through'
              : 'text-foreground'}">{money(line.totalMinor, order.currency)}</span
          >
          {#if !cancelled && showKitchen}
            <span class="flex items-center gap-1.5 text-[0.8125rem] text-muted-foreground">
              <ItemStatusGlyph
                status={line.status}
                busy={busy.has(line.id)}
                class="size-4 [&_svg]:size-4 [&>span]:size-4"
              />{st.label}
            </span>
          {/if}
        </span>
        {#if canServe && !isSel}
          <Button
            variant="outline"
            size="sm"
            class="mt-0.5 shrink-0"
            disabled={busy.has(line.id)}
            onclick={() => move(line, 'served')}>{m.orders_verb_serve()}</Button
          >
        {/if}
      </div>
      {#if isSel && !cancelled}
        <div class="flex flex-wrap items-center gap-2 pb-3 pl-12">
          {#if editable && !sent(line)}
            <QuantityStepper
              value={line.quantity}
              min={1}
              max={99}
              label={m.ui_quantity_of({ item: line.name })}
              onValueChange={(q: number) => quantity(line, q)}
            />
          {/if}
          {#if canItemStatus && kitchen && forward}
            <Button
              variant="outline"
              size="md"
              disabled={busy.has(line.id)}
              onclick={() => move(line, forward)}
            >
              {forward === 'preparing' ? m.orders_verb_start() : m.orders_line_mark_ready()}
            </Button>
          {/if}
          {#if canServe}
            <Button size="md" disabled={busy.has(line.id)} onclick={() => move(line, 'served')}
              >{m.orders_verb_serve()}</Button
            >
          {/if}
          {#if canItemStatus && kitchen && back}
            <Button
              variant="ghost"
              size="md"
              disabled={busy.has(line.id)}
              onclick={() => move(line, back)}>{m.common_back()}</Button
            >
          {/if}
          {#if editable && line.status !== 'served'}
            <Button
              variant="ghost"
              size="md"
              class="text-destructive hover:bg-destructive-soft"
              onclick={() => openCancel(line)}>{m.orders_line_cancel_item()}</Button
            >
          {/if}
          {#if lockedForStaff}
            <span class="text-[0.8125rem] text-muted-foreground">{m.orders_err_manager_paid()}</span
            >
          {/if}
        </div>
      {/if}
    </li>
  {/each}
</ul>

<ConfirmDialog
  bind:open={cancelOpen}
  title={m.orders_line_cancel_title({
    quantity: (partly(cancelling) ? cancelCount : cancelling?.quantity) ?? '',
    name: cancelling?.name ?? m.orders_refund_item_fallback(),
  })}
  description={m.orders_line_cancel_body()}
  confirmLabel={m.orders_line_cancel_item()}
  cancelLabel={m.orders_line_keep()}
  tone="destructive"
  busy={cancelBusy}
  onConfirm={confirmCancel}
>
  {#if cancelling && partly(cancelling)}
    <div class="flex items-center justify-between gap-4 border-b pb-4">
      <span class="flex flex-col">
        <span class="text-[0.9375rem] font-medium text-foreground"
          >{m.orders_line_cancel_how_many()}</span
        >
        <span class="text-[0.8125rem] text-muted-foreground"
          >{m.orders_line_cancel_how_many_hint({
            kept: cancelling.quantity - cancelCount,
            total: cancelling.quantity,
          })}</span
        >
      </span>
      <QuantityStepper
        value={cancelCount}
        min={1}
        max={cancelling.quantity}
        size="touch"
        label={cancelling.name}
        onValueChange={(q: number) => (cancelCount = q)}
      />
    </div>
  {/if}
  <OptionGroup
    mode="single"
    aria-label={m.common_reason()}
    layout="grid"
    options={ORDER_ITEM_CANCEL_REASONS.map((r) => ({
      value: r,
      label: cancelReasonLabel(r),
    }))}
    value={cancelReason}
    onChange={(v) => (cancelReason = v as OrderItemCancelReason)}
  />
</ConfirmDialog>

<ApprovalDialog
  open={approvalOpen}
  {businessId}
  discount={null}
  action={approval
    ? {
        kind: 'void_after_kot',
        orderId: order.id,
        itemId: approval.lineId,
        ...(approval.quantity ? { quantity: approval.quantity } : {}),
        summary: approval.summary,
      }
    : null}
  currency={order.currency}
  remote={canAskRemote}
  onApproved={(a) => void approved(a.token)}
  onOpenChange={(o) => {
    approvalOpen = o;
  }}
/>
