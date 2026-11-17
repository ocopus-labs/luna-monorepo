<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    choiceLabels,
    lineSku,
    formatMoney,
    lineView,
    needsChoices,
    shortOrderNumber,
    categoryGlyph,
    type CartLine,
    type PosCart,
    type PosCustomer,
    type PosItem,
    type PosMenu,
    type PosPricing,
    type PosSalesperson,
    type PosTable,
    formatPoints,
    isCouponErrorCode,
    isLoyaltyErrorCode,
  } from '@ocopus/client-core';
  import type { OrderPriority, OrderType } from '@ocopus/domain/browser';
  import {
    Button,
    DropdownMenu,
    Icon,
    IconButton,
    Img,
    Kbd,
    QuantityStepper,
    Spinner,
    TenderTiles,
    TILE_TONES,
    Badge,
    type IconName,
    type TileTone,
    cn,
    type TenderOption,
  } from '@ocopus/ui';
  import ReadyToServeMark from '$lib/orders/ReadyToServeMark.svelte';
  import { cloudImage } from '$lib/media/image';
  import type { Snippet } from 'svelte';
  import {
    AGGREGATOR_CHANNEL_INFO,
    explainTaxRule,
    formatSlabAmount,
  } from '@ocopus/domain/browser';
  import AppOrderChip from '$lib/orders/AppOrderChip.svelte';
  import { m } from '@ocopus/i18n/messages';
  import { orderTypeLabel as typeLabel } from '$lib/i18n/labels';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { money, type QuoteView } from './money';
  import type { TicketPromotions } from './promotions';

  /**
   * The ticket (pos-redesign-brief §6): who and where in one row of chips,
   * the lines as single rows (tap one to edit it), the server's totals, the
   * tender tiles and the action the order type calls for. Nothing is boxed.
   */
  interface Props {
    cart: PosCart;
    menu: PosMenu;
    currency: string;
    orderTypes: readonly OrderType[];
    /** CQ-23 (PD-15): dine-in here is a café's "Eat here": no table, charged at once. */
    eatHere?: boolean;
    table: PosTable | null;
    customer: PosCustomer | null;
    customerLoading: boolean;
    showCustomer: boolean;
    quote: QuoteView;
    /** The quote's own lines (by index) when it is for this cart. */
    serverLines:
      | readonly {
          totalMinor: bigint;
          unitMinor: bigint;
          lineDiscountMinor?: bigint;
          /** RX-21: the scheme on the line and what schemes take off it. */
          promotion?: { readonly id: string; readonly name: string } | null;
          promotionMinor?: bigint;
          /** CQ-6A: the rate rule that set the line's GST (the apparel slab), or null. */
          taxRule?: string | null;
        }[]
      | null;
    /** RX-22: "add 1 more to get 1 free" nudges, already in words (first two shown). */
    promotionHints?: readonly {
      readonly id: string;
      readonly name: string;
      readonly text: string;
    }[];
    selected: string | null;
    justAdded: string | null;
    /** Waiting for a keyed create to resolve (POS-FR-32), or the cart's order already exists. */
    locked: boolean;
    /** The cart's order already exists (unpaid): Charge takes its payment, not a retry. */
    placed?: boolean;
    /** The order is being paid; the ticket is read-only ("Paying order C2D4"). */
    payingLabel: string | null;
    /** The order is settled: the ticket shows a Paid stamp. */
    paid?: boolean;
    /** QA-F1 (RCP-3): the settled bill went on the customer's account: the stamp says so, not "Paid". */
    paidOnAccount?: boolean;
    /** The placed order's number, once it exists (paying or paid). */
    orderNumber?: string | null;
    busy: boolean;
    /** Offline, grace read-only…: why Send and Charge are off. */
    blockedReason: string | null;
    tenders: readonly TenderOption[];
    tender: string;
    canPay: boolean;
    /** Small thumbnails on lines (photo mode, ≥ 1024). */
    thumbnails: boolean;
    /** Collapse GST components into one line with a disclosure (narrow ticket). */
    narrow: boolean;
    showKeys: boolean;
    variant?: 'panel' | 'sheet';
    /** RX-19: the shop till shows each line's SKU (`posLayoutFor(type).cartShowsSku`). */
    showSku?: boolean;
    /** False on the shop till: nothing goes to a kitchen, so no "ready to serve" mark. */
    kitchen?: boolean;
    /**
     * RX-20 (shop till): who the sale and each line can name as the
     * salesperson. Absent/null = no salesperson chip (the food till).
     */
    salespeople?: readonly PosSalesperson[] | null;
    onSalesperson?: (userId: string | null) => void;
    onLineSoldBy?: (lineId: string, userId: string | null) => void;
    /** RX-20: each line can take its own discount (shop till); absent = no line discounts. */
    onLineDiscount?: ((line: CartLine) => void) | null;
    notice?: Snippet;
    onDone?: () => void;
    onOrderType: (t: OrderType) => void;
    /**
     * AG-05: "Online app" in the order type menu (Swiggy, Zomato); absent
     * when the caller can't sell or no app is switched on.
     */
    onOnlineApp?: (() => void) | null;
    onTable: () => void;
    onCustomer: () => void;
    onSelect: (lineId: string | null) => void;
    onQuantity: (lineId: string, q: number) => void;
    onRemove: (lineId: string) => void;
    onEdit: (line: CartLine, focusNote?: boolean) => void;
    onDiscount: () => void;
    /**
     * Coupon and points on the bill (customers-brief §5.3). Absent = neither
     * feature is on, and the bill is exactly as before.
     */
    promotions?: TicketPromotions | null;
    onCoupon?: () => void;
    onRemoveCoupon?: () => void;
    onRedeem?: () => void;
    onRemovePoints?: () => void;
    onRetryQuote: () => void;
    onClear: () => void;
    /** QA P2-2: park this sale on the till (absent = holding isn't offered). */
    onHold?: (() => void) | null;
    /** Sales held on this till; with `onHeld`, a "Held" button opens them. */
    heldCount?: number;
    onHeld?: (() => void) | null;
    onPriority: (p: OrderPriority) => void;
    onTender: (t: string) => void;
    onSend: () => void;
    onCharge: () => void;
  }

  let {
    cart,
    menu,
    currency,
    orderTypes,
    eatHere = false,
    table,
    customer,
    customerLoading,
    showCustomer,
    quote,
    serverLines,
    promotionHints = [],
    selected,
    justAdded,
    locked,
    placed = false,
    payingLabel,
    paid = false,
    paidOnAccount = false,
    orderNumber = null,
    busy,
    blockedReason,
    tenders,
    tender,
    canPay,
    thumbnails,
    narrow,
    showKeys,
    variant = 'panel',
    showSku = false,
    kitchen = true,
    salespeople = null,
    onSalesperson,
    onLineSoldBy,
    onLineDiscount = null,
    notice,
    onDone,
    onOrderType,
    onOnlineApp = null,
    onTable,
    onCustomer,
    onSelect,
    onQuantity,
    onRemove,
    onEdit,
    onDiscount,
    promotions = null,
    onCoupon,
    onRemoveCoupon,
    onRedeem,
    onRemovePoints,
    onRetryQuote,
    onClear,
    onHold = null,
    heldCount = 0,
    onHeld = null,
    onPriority,
    onTender,
    onSend,
    onCharge,
  }: Props = $props();

  const uid = $props.id();
  const toneOf = $derived(
    Object.fromEntries(menu.categories.map((c, i) => [c.id, ((i % 8) + 1) as TileTone])) as Record<
      string,
      TileTone
    >,
  );
  const glyphOf = (item: PosItem | null) =>
    categoryGlyph(menu.categories.find((c) => c.id === item?.categoryId)?.name ?? '') as IconName;
  const views = $derived(cart.lines.map((l) => lineView(l, menu)));
  const count = $derived(cart.lines.reduce((n, l) => n + l.quantity, 0));
  const round = $derived(cart.appendTo ?? null);
  const mode = $derived(
    round ? 'round' : cart.orderType === 'dine_in' && !eatHere ? 'dine_in' : 'takeaway',
  );
  const orderTypeLabel = (t: string) =>
    t === 'dine_in' && eatHere ? m.orders_type_eat_here() : typeLabel(t);
  const readOnly = $derived(locked || !!payingLabel);
  const pricing = $derived<PosPricing | null>(
    quote.status === 'ready' ? quote.pricing : quote.status === 'updating' ? quote.previous : null,
  );
  const total = $derived(
    quote.status === 'ready' ? money(quote.pricing.totalMinor, currency) : null,
  );
  const ready = $derived(quote.status === 'ready' && !busy && !blockedReason);
  const dineInNeedsTable = $derived(mode === 'dine_in' && !cart.tableId);
  let gstOpen = $state(false);
  /** AG-05: an app order (Swiggy/Zomato): paid to the app, no GST, none of our promotions. */
  const app = $derived(round ? null : (cart.app ?? null));
  const appLabel = $derived(app ? AGGREGATOR_CHANNEL_INFO[app.channel].label : null);
  /** The server's s.9(5) line: shown in place of GST, only when the quote says so. */
  const taxNote = $derived(
    quote.status === 'ready' || quote.status === 'updating' ? (quote.taxNote ?? null) : null,
  );
  const couponsOn = $derived(!!promotions?.couponsOn && !round && !app);
  const pointsInfo = $derived(round || app ? null : (promotions?.points ?? null));
  /** The coupon on the cart; its amount is the quote's. */
  const couponCode = $derived(cart.couponCode ?? null);
  const pointsOnBill = $derived(cart.pointsToRedeem ?? null);
  const offer = $derived(pointsInfo?.offer ?? null);
  const canRedeem = $derived(!!offer && offer.enabled && offer.maxPoints > 0);
  /** Why Redeem is off, in a few words (the sheet says the rest). */
  const redeemWhy = $derived(
    !offer || canRedeem || !offer.enabled
      ? null
      : offer.redeemedToday
        ? m.pos_ticket_redeemed_today()
        : offer.balance < Math.max(1, offer.minimumRedemption)
          ? m.pos_ticket_redeem_from({ points: formatPoints(Math.max(1, offer.minimumRedemption)) })
          : m.pos_ticket_redeem_none(),
  );
  /** The quote was refused because of the coupon or the points on it. */
  const promoError = $derived(
    quote.status !== 'error'
      ? null
      : (isCouponErrorCode(quote.code) || quote.code === 'FEATURE_DISABLED') && couponCode
        ? ('coupon' as const)
        : isLoyaltyErrorCode(quote.code) && pointsOnBill
          ? ('points' as const)
          : null,
  );
  const fmt = (minor: bigint) => money(minor, currency);
  /** RX-20: a salesperson's first name from the till's list (or "someone not on this till"). */
  const sellerName = (userId: string | null | undefined) =>
    userId
      ? (salespeople?.find((s) => s.userId === userId)?.firstName ?? m.pos_salesperson_unknown())
      : null;
  const salesperson = $derived(sellerName(cart.salesStaffId));
  /** QA POS-8: the pickers offer only who sells (full names); lookups use everyone. */
  const sellers = $derived((salespeople ?? []).filter((s) => s.sells));
  /** A line's discount as typed: "15%" or "₹200.00". */
  const lineDiscountLabel = (line: CartLine) =>
    line.discount
      ? line.discount.type === 'percentage'
        ? `${Number(line.discount.value)}%`
        : formatMoney(line.discount.value, currency)
      : null;
  const masked = (phone: string | null) => (phone ? `••${phone.slice(-4)}` : '');
  const disabledWhy = $derived(
    blockedReason ??
      (quote.status === 'error'
        ? m.pos_ticket_total_unavailable()
        : quote.status === 'blocked'
          ? m.pos_ticket_fix_lines()
          : quote.status === 'updating'
            ? m.pos_ticket_updating_total()
            : null),
  );

  /** Who an app order was paid to: Swiggy / Zomato by name, else "the app" in words. */
  const payee = (channel: string) =>
    channel !== 'other' && channel in AGGREGATOR_CHANNEL_INFO
      ? AGGREGATOR_CHANNEL_INFO[channel as keyof typeof AGGREGATOR_CHANNEL_INFO].label
      : m.pos_app_the_app();

  /** The selected line's picks as label / value rows (U01). */
  function detailRows(item: PosItem, line: CartLine): [string, string][] {
    const name = (list: readonly { id: string; name: string }[], id: string | null) =>
      id ? (list.find((o) => o.id === id)?.name ?? '') : '';
    const rows: [string, string][] = [];
    if (item.sizes.length > 0 && line.sizeId)
      rows.push([m.pos_ticket_size(), name(item.sizes, line.sizeId)]);
    if (line.spiceLevelId)
      rows.push([m.pos_ticket_spice(), name(item.spiceLevels, line.spiceLevelId)]);
    for (const g of item.groups) {
      const picks = (line.groups[g.id] ?? []).map((id) => name(g.options, id)).filter(Boolean);
      if (picks.length) rows.push([g.name, picks.join(', ')]);
    }
    if (line.addOnIds.length) {
      rows.push([
        m.pos_ticket_add_ons(),
        line.addOnIds.map((id) => name(item.addOns, id)).join(', '),
      ]);
    }
    if (line.removals.length) rows.push([m.pos_ticket_leave_out(), line.removals.join(', ')]);
    if (line.notes) rows.push([m.common_note(), line.notes]);
    return rows;
  }

  function lineKeys(event: KeyboardEvent, line: CartLine, index: number) {
    if (readOnly) return;
    const rows = [
      ...(event.currentTarget as HTMLElement)
        .closest('[data-ticket-lines]')!
        .querySelectorAll<HTMLElement>('[data-line-button]'),
    ];
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = rows[index + (event.key === 'ArrowDown' ? 1 : -1)];
      next?.focus();
      const id = next?.dataset.lineId;
      if (id && selected) onSelect(id);
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      onQuantity(line.lineId, line.quantity + 1);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      if (line.quantity > 1) onQuantity(line.lineId, line.quantity - 1);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      onRemove(line.lineId);
      queueMicrotask(() => (rows[index + 1] ?? rows[index - 1])?.focus());
    } else if (event.key === 'Enter' && selected === line.lineId) {
      const item = menu.byId.get(line.menuItemId);
      if (item && (needsChoices(item) || line.issue)) {
        event.preventDefault();
        onEdit(line);
      }
    }
  }

  // Swipe left on a line opens its edits (Remove is there).
  let swipeX = 0;
  function swipeStart(e: PointerEvent) {
    swipeX = e.pointerType === 'mouse' ? Number.NaN : e.clientX;
  }
  function swipeEnd(e: PointerEvent, line: CartLine) {
    if (Number.isFinite(swipeX) && swipeX - e.clientX > 56 && selected !== line.lineId) {
      onSelect(line.lineId);
    }
    swipeX = Number.NaN;
  }
</script>

{#snippet chip(
  label: string,
  value: string | null,
  icon: 'tables' | 'customer' | 'takeaway',
  onclick: () => void,
  aria: string,
)}
  <!-- On a narrow ticket an unset customer chip is its icon alone, so Table never truncates. -->
  <Button
    variant="outline"
    class={cn(
      'h-12 min-w-0 justify-start gap-1.5 rounded-xl px-2.5 text-sm shadow-none',
      !value && 'text-muted-foreground',
      icon === 'customer' && !value && cart.orderType === 'dine_in'
        ? 'flex-1 @max-[24rem]:w-12 @max-[24rem]:flex-none @max-[24rem]:justify-center'
        : icon === 'customer'
          ? // QA POS-6: on a narrow ticket the customer wraps to its own row
            // rather than shrinking to "Custo…".
            'min-w-30 flex-1'
          : 'flex-1',
    )}
    disabled={readOnly || !!round}
    aria-label={aria}
    {onclick}
  >
    <Icon name={icon} size={20} class="shrink-0" />
    <span
      class={cn(
        'truncate',
        icon === 'customer' && !value && cart.orderType === 'dine_in' && '@max-[24rem]:sr-only',
      )}>{value ?? label}</span
    >
  </Button>
{/snippet}

<section
  class={cn(
    '@container flex h-full min-h-0 flex-col bg-card',
    // Dark: the shadow that lifts the panel in light disappears on near-black,
    // so the panel sits one surface up, with a visible edge.
    variant === 'panel' && 'border-l dark:border-l-foreground/10 dark:bg-popover',
  )}
  aria-labelledby="{uid}-title"
>
  <header class="flex flex-col gap-2 px-4 pt-3 pb-3">
    {#if variant === 'sheet'}
      <span aria-hidden="true" class="mx-auto mb-1 h-1 w-10 rounded-full bg-border"></span>
    {/if}
    <div class="flex h-11 items-center justify-between gap-2">
      <h2
        id="{uid}-title"
        class="min-w-0 truncate text-[1.0625rem] leading-6 font-semibold text-foreground"
      >
        {#if round}
          {m.pos_order_short({ number: shortOrderNumber(round.orderNumber) })}
          <span class="font-normal text-muted-foreground">{m.pos_ticket_new_round()}</span>
        {:else if orderNumber}
          {m.pos_order_short({ number: shortOrderNumber(orderNumber) })}
        {:else}
          {m.pos_new_order({ vertical: businessVertical() })}
        {/if}
        {#if count > 0}<span class="sr-only">{m.pos_ticket_count_sr({ count })}</span>{/if}
      </h2>
      <div class="flex shrink-0 items-center gap-1">
        {#if paid && paidOnAccount}
          <Badge tone="warning">{m.pos_ticket_on_account_stamp()}</Badge>
        {:else if paid}
          <Badge tone="success">{m.pos_success_paid()}</Badge>
        {:else if round}
          <Badge tone="primary" class="font-mono">#{shortOrderNumber(round.orderNumber)}</Badge>
        {:else if count > 0}
          <Badge class="tabular-nums">{m.pos_items_count({ count })}</Badge>
        {/if}
        {#if onHeld && heldCount > 0 && !round && !orderNumber}
          <Button
            variant="outline"
            size="sm"
            class="h-11 gap-1.5 rounded-xl shadow-none"
            onclick={onHeld}
            data-held-button
          >
            <Icon name="hold" size={20} />{m.pos_held_count({ count: heldCount })}
          </Button>
        {/if}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <IconButton
                {...props}
                label={m.pos_ticket_options()}
                icon="more"
                disabled={readOnly}
              />
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" class="min-w-56">
            <!-- A heading needs its Group (Bits UI throws without one). -->
            <DropdownMenu.Group>
              <DropdownMenu.GroupHeading>{m.pos_ticket_priority()}</DropdownMenu.GroupHeading>
              {#each ['normal', 'high', 'urgent'] as const as p (p)}
                <DropdownMenu.Item onSelect={() => onPriority(p)}>
                  <Icon
                    name="check"
                    class={(cart.priority ?? 'normal') === p ? 'opacity-100' : 'opacity-0'}
                  />
                  {p === 'normal'
                    ? m.pos_priority_normal()
                    : p === 'high'
                      ? m.pos_priority_high()
                      : m.pos_priority_urgent()}
                </DropdownMenu.Item>
              {/each}
            </DropdownMenu.Group>
            <DropdownMenu.Separator />
            {#if onHold && !round}
              <DropdownMenu.Item disabled={cart.lines.length === 0} onSelect={onHold}>
                <Icon name="hold" />
                {m.pos_hold_sale()}
              </DropdownMenu.Item>
            {/if}
            <DropdownMenu.Item disabled={cart.lines.length === 0} onSelect={onClear}>
              <Icon name="trash" />
              {round
                ? m.pos_ticket_discard_round()
                : m.pos_ticket_clear_order({ vertical: businessVertical() })}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
        {#if variant === 'sheet' && onDone}
          <Button variant="ghost" class="h-11 px-3 font-semibold" onclick={onDone}
            >{m.common_done()}</Button
          >
        {/if}
      </div>
    </div>

    <div class="flex flex-wrap gap-2">
      {#if round}
        <p class="flex h-12 items-center gap-2 text-sm text-muted-foreground">
          <Icon name="tables" size={20} />
          {round.tableNumber
            ? m.pos_ticket_round_table({ table: round.tableNumber })
            : m.pos_ticket_round_dine_in()}
        </p>
      {:else}
        {#if orderTypes.length > 1}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="outline"
                  class="h-12 shrink-0 gap-2 rounded-xl px-3 text-sm shadow-none"
                  disabled={readOnly}
                  aria-label={m.pos_ticket_order_type({
                    type: app ? m.orders_source_aggregator() : orderTypeLabel(cart.orderType),
                  })}
                >
                  {app ? m.orders_source_aggregator() : orderTypeLabel(cart.orderType)}
                  <Icon name="chevron-down" size={16} class="text-muted-foreground" />
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start" class="min-w-52">
              {#each orderTypes as t (t)}
                <DropdownMenu.Item class="min-h-12" onSelect={() => onOrderType(t)}>
                  <Icon
                    name="check"
                    class={!app && cart.orderType === t ? 'opacity-100' : 'opacity-0'}
                  />
                  {orderTypeLabel(t)}
                </DropdownMenu.Item>
              {/each}
              {#if onOnlineApp}
                <DropdownMenu.Separator />
                <DropdownMenu.Item
                  class="min-h-12 py-1.5"
                  onSelect={onOnlineApp}
                  data-online-app-item
                >
                  <Icon name="check" class={app ? 'opacity-100' : 'opacity-0'} />
                  <span class="flex flex-col">
                    <span>{m.orders_source_aggregator()}</span>
                    <span class="text-xs text-muted-foreground">{m.pos_ticket_app_hint()}</span>
                  </span>
                </DropdownMenu.Item>
              {/if}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {:else}
          <span class="flex h-12 shrink-0 items-center gap-2 px-1 text-sm text-muted-foreground">
            <Icon name="takeaway" size={20} />{orderTypeLabel(cart.orderType)}
          </span>
        {/if}
        {#if app}
          <!-- The app and its order id; tap to change either. -->
          <Button
            variant="outline"
            class="h-12 min-w-0 flex-1 justify-start gap-2 rounded-xl px-2.5 text-sm shadow-none"
            disabled={readOnly || !onOnlineApp}
            aria-label={m.pos_ticket_app_chip({ app: appLabel ?? '', id: app.externalOrderId })}
            onclick={() => onOnlineApp?.()}
            data-app-chip
          >
            <AppOrderChip
              channel={app.channel}
              externalOrderId={app.externalOrderId}
              class="border-0 bg-transparent px-0"
            />
            <Icon name="edit" size={16} class="ml-auto shrink-0 text-muted-foreground" />
          </Button>
        {/if}
        {#if cart.orderType === 'dine_in' && !eatHere}
          {@render chip(
            m.pos_ticket_table(),
            table ? table.name : null,
            'tables',
            onTable,
            table ? m.pos_ticket_table_aria({ table: table.name }) : m.pos_ticket_choose_table(),
          )}
        {/if}
        {#if onSalesperson && (salespeople?.length || cart.salesStaffId)}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="outline"
                  class={cn(
                    'h-12 min-w-30 flex-1 justify-start gap-1.5 rounded-xl px-2.5 text-sm shadow-none',
                    !salesperson && 'text-muted-foreground',
                  )}
                  disabled={readOnly}
                  aria-label={salesperson
                    ? m.pos_salesperson_aria({ name: salesperson })
                    : m.pos_salesperson_choose()}
                  data-salesperson-chip
                >
                  <Icon name="customer" size={20} class="shrink-0" />
                  <span class="truncate">{salesperson ?? m.pos_salesperson()}</span>
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start" class="max-h-80 min-w-52 overflow-y-auto">
              <DropdownMenu.RadioGroup
                value={cart.salesStaffId ?? ''}
                onValueChange={(v) => onSalesperson(v || null)}
              >
                <DropdownMenu.GroupHeading>{m.pos_salesperson()}</DropdownMenu.GroupHeading>
                <DropdownMenu.RadioItem value="" class="min-h-12"
                  >{m.pos_salesperson_none()}</DropdownMenu.RadioItem
                >
                {#each sellers as s (s.userId)}
                  <DropdownMenu.RadioItem value={s.userId} class="min-h-12"
                    >{s.name}</DropdownMenu.RadioItem
                  >
                {/each}
              </DropdownMenu.RadioGroup>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}
        {#if showCustomer && !app}
          {@render chip(
            customerLoading ? m.pos_loading() : m.pos_customer_title(),
            customer ? `${customer.name} ${masked(customer.phone)}`.trim() : null,
            'customer',
            onCustomer,
            customer
              ? m.pos_ticket_customer_aria({
                  customer: `${customer.name} ${masked(customer.phone)}`.trim(),
                })
              : m.pos_ticket_add_customer(),
          )}
        {/if}
      {/if}
    </div>
    {#if customer && pointsInfo && pointsInfo.balance !== null}
      <p
        class="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground"
        data-customer-loyalty
      >
        <Icon name="loyalty" size={16} class="shrink-0 text-primary" />
        <span class="truncate">
          {pointsInfo.shortName} ·
          <span class="text-foreground tabular-nums">{formatPoints(pointsInfo.balance)}</span
          >{#if pointsInfo.tierName}&nbsp;· {pointsInfo.tierName}{/if}
        </span>
      </p>
    {/if}
  </header>

  <div class="relative min-h-0 flex-1 overflow-y-auto">
    {#if cart.lines.length === 0}
      <div
        class="flex h-full min-h-48 flex-col items-center justify-center gap-3 px-6 py-10 text-center"
      >
        <span
          class="flex size-16 items-center justify-center rounded-full bg-primary/10 text-primary"
          aria-hidden="true"
        >
          <Icon name="dish" variant="duotone" size={24} class="size-8" />
        </span>
        <p class="text-[0.9375rem] font-semibold text-foreground">{m.pos_ticket_empty()}</p>
        <p class="max-w-64 text-sm text-muted-foreground">
          {#if round}{m.pos_ticket_round_hint()}{:else if showKeys}<RichText
              text={m.pos_ticket_search_key({ key: slot('key') })}
              >{#snippet part()}<Kbd>F2</Kbd>{/snippet}</RichText
            >{:else}{m.pos_ticket_search_box()}{/if}
        </p>
      </div>
    {:else}
      <ul class="divide-y" data-ticket-lines aria-label={m.pos_ticket_lines()}>
        {#each views as v, index (v.line.lineId)}
          {@const line = v.line}
          {@const serverLine = serverLines?.[index] ?? null}
          {@const serverAmount = serverLine?.totalMinor ?? null}
          {@const isSelected = selected === line.lineId}
          <li
            class={cn(
              'group/line relative',
              isSelected && 'bg-primary/5',
              justAdded === line.lineId && 'animate-line-in',
            )}
          >
            {#if isSelected}<span
                aria-hidden="true"
                class="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-primary-ink"
              ></span>{/if}
            <Button
              variant="ghost"
              class="h-auto min-h-14 w-full items-start justify-start gap-3 rounded-none px-4 py-2.5 text-left font-normal hover:bg-muted/40"
              aria-expanded={isSelected}
              aria-keyshortcuts="+ - Delete Enter"
              data-line-button
              data-line-id={line.lineId}
              disabled={readOnly && !isSelected}
              onclick={() => onSelect(line.lineId)}
              onkeydown={(e: KeyboardEvent) => lineKeys(e, line, index)}
              onpointerdown={swipeStart}
              onpointerup={(e: PointerEvent) => swipeEnd(e, line)}
            >
              <span
                class={cn(
                  'flex shrink-0 items-center justify-center overflow-hidden rounded-xl',
                  thumbnails ? 'size-11' : 'size-10',
                )}
              >
                <Img image={cloudImage(v.item?.image, 'thumb')} class="size-full object-cover">
                  {#snippet fallback()}
                    <span
                      class={cn(
                        'flex size-full items-center justify-center',
                        TILE_TONES[toneOf[v.item?.categoryId ?? ''] ?? 1],
                      )}
                    >
                      <Icon name={glyphOf(v.item)} variant="duotone" size={20} />
                    </span>
                  {/snippet}
                </Img>
              </span>
              <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span class="flex items-baseline justify-between gap-3">
                  <span class="truncate text-[0.9375rem] leading-5 font-medium text-foreground"
                    ><span class="text-muted-foreground tabular-nums">{line.quantity}×</span>
                    {line.name}</span
                  >
                  <span
                    class={cn(
                      'shrink-0 text-[0.9375rem] leading-5 font-semibold tabular-nums transition-opacity',
                      serverAmount !== null ? 'text-foreground' : 'text-muted-foreground',
                      !isSelected &&
                        !readOnly &&
                        'group-focus-within/line:opacity-0 [@media(hover:hover)]:group-hover/line:opacity-0',
                    )}
                    data-line-total={serverAmount !== null ? 'server' : 'menu'}
                  >
                    {serverAmount !== null
                      ? fmt(serverAmount)
                      : v.menuAmountMinor !== null
                        ? fmt(v.menuAmountMinor)
                        : '—'}
                  </span>
                </span>
                <!-- QA POS-6: the variant and choices stay in view when the line is open. -->
                {#if v.item}
                  {@const picks = choiceLabels(v.item, line)}
                  {#if picks.length || line.notes}
                    <span
                      class="truncate text-[0.8125rem] leading-[1.125rem] text-muted-foreground"
                    >
                      {[...picks, ...(line.notes ? [`“${line.notes}”`] : [])].join(' · ')}
                    </span>
                  {:else if !isSelected && line.quantity > 1 && v.menuAmountMinor !== null}
                    <span
                      class="text-[0.8125rem] leading-[1.125rem] text-muted-foreground tabular-nums"
                    >
                      {m.pos_each({
                        amount: fmt(
                          serverLine?.unitMinor ?? v.menuAmountMinor / BigInt(line.quantity),
                        ),
                      })}
                    </span>
                  {/if}
                {/if}
                {#if showSku}
                  {@const sku = lineSku(v.item, line)}
                  {#if sku}
                    <span
                      class="truncate font-mono text-xs leading-4 text-muted-foreground"
                      data-line-sku>{sku}</span
                    >
                  {/if}
                {/if}
                {#if serverLine?.promotion && serverLine.promotionMinor}
                  <!-- RX-21: the scheme the server (or offline, the shared
                       pricing) applied to this line. -->
                  <span
                    class="flex min-w-0 items-center gap-1 text-[0.8125rem] leading-[1.125rem] text-success tabular-nums"
                    data-line-promotion
                  >
                    <Icon name="tag" size={16} class="shrink-0" />
                    {#if serverLine.promotion.name}<span class="min-w-0 truncate"
                        >{serverLine.promotion.name}</span
                      ><span aria-hidden="true">·</span>{/if}
                    <span class="shrink-0"
                      >{m.pos_line_discount_amount({
                        amount: fmt(serverLine.promotionMinor),
                      })}</span
                    >
                  </span>
                {/if}
                {#if serverLine?.taxRule}
                  {@const slab = explainTaxRule(serverLine.taxRule)}
                  {#if slab?.side === 'gt'}
                    <!-- CQ-6A: the price slab picked the higher GST rate; say why. -->
                    <span
                      class="flex min-w-0 items-center gap-1 text-[0.8125rem] leading-[1.125rem] text-muted-foreground tabular-nums"
                      data-line-gst-slab
                    >
                      <Icon name="info" size={16} class="shrink-0" />
                      <span class="min-w-0 truncate"
                        >{m.pos_line_gst_slab({
                          rate: slab.rate,
                          threshold: formatSlabAmount(
                            slab.slab.threshold,
                            slab.slab.currencySymbol,
                          ),
                        })}</span
                      >
                    </span>
                  {/if}
                {/if}
                {#if line.discount}
                  <!-- RX-20: the line's own discount; the amount is the quote's. -->
                  <span
                    class="flex items-center gap-1 text-[0.8125rem] leading-[1.125rem] text-success tabular-nums"
                    data-line-discount
                  >
                    <Icon name="percent" size={16} class="shrink-0" />
                    {serverLine?.lineDiscountMinor
                      ? m.pos_line_discount_amount({ amount: fmt(serverLine.lineDiscountMinor) })
                      : m.pos_line_discount_value({ value: lineDiscountLabel(line) ?? '' })}
                  </span>
                {/if}
                {#if salespeople && line.soldBy}
                  <span
                    class="truncate text-[0.8125rem] leading-[1.125rem] text-muted-foreground"
                    data-line-sold-by
                    >{m.pos_line_sold_by_name({ name: sellerName(line.soldBy) ?? '' })}</span
                  >
                {/if}
                {#if kitchen && v.item && !v.item.requiresKitchen}
                  <!-- Handed over as sold: no kitchen ticket, ready at once. -->
                  <ReadyToServeMark />
                {/if}
                {#if line.issue}
                  <span
                    class="flex items-start gap-1.5 text-[0.8125rem] font-medium text-warning-soft-foreground"
                  >
                    <Icon name="warning" size={16} class="mt-px shrink-0" />{line.issue}
                  </span>
                {/if}
              </span>
            </Button>
            {#if !isSelected && !readOnly}
              <!-- A quick −/+ for the mouse. Keyboard and touch select the line
                   (one Tab stop per line) and use its own stepper. -->
              <div
                class="pointer-events-none absolute top-2 right-3 opacity-0 transition-opacity [@media(hover:hover)]:group-hover/line:pointer-events-auto [@media(hover:hover)]:group-hover/line:opacity-100"
              >
                <QuantityStepper
                  value={line.quantity}
                  label={line.name}
                  size="compact"
                  pointerOnly
                  onValueChange={(q) => onQuantity(line.lineId, q)}
                  onRemove={() => onRemove(line.lineId)}
                  class="rounded-xl bg-card px-1 shadow-sm ring-1 ring-border/60 dark:bg-popover"
                />
              </div>
            {/if}
            {#if isSelected && v.item}
              {@const rows = detailRows(v.item, line)}
              <div class="flex flex-col gap-2 px-4 pb-3 pl-[4.25rem]">
                {#if rows.length}
                  <dl
                    class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl bg-muted/60 px-3 py-2 text-[0.8125rem]"
                  >
                    {#each rows as [label, value] (label)}
                      <dt class="text-muted-foreground">{label}</dt>
                      <dd class="text-right text-foreground">{value}</dd>
                    {/each}
                  </dl>
                {/if}
                {#if !readOnly}
                  <div class="flex flex-wrap items-center gap-1">
                    <QuantityStepper
                      value={line.quantity}
                      label={line.name}
                      size="compact"
                      onValueChange={(q) => onQuantity(line.lineId, q)}
                    />
                    <span class="flex-1"></span>
                    {#if needsChoices(v.item) || line.issue}
                      <Button
                        variant={line.issue ? 'outline' : 'ghost'}
                        size="sm"
                        class={cn('h-12', line.issue && 'border-warning text-foreground')}
                        onclick={() => onEdit(line)}
                      >
                        <Icon name="tune" />{line.issue
                          ? m.pos_ticket_choose_again()
                          : m.pos_ticket_choices()}
                      </Button>
                    {/if}
                    <Button
                      variant="ghost"
                      size="sm"
                      class="h-12"
                      onclick={() => onEdit(line, true)}
                    >
                      <Icon name="note" />{m.common_note()}
                    </Button>
                    {#if onLineDiscount && !round}
                      <Button
                        variant="ghost"
                        size="sm"
                        class="h-12"
                        onclick={() => onLineDiscount(line)}
                        data-line-discount-button
                      >
                        <Icon name="percent" />{line.discount
                          ? m.pos_line_discount_change()
                          : m.pos_line_discount()}
                      </Button>
                    {/if}
                    {#if salespeople?.length && onLineSoldBy && !round}
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          {#snippet child({ props })}
                            <Button
                              {...props}
                              variant="ghost"
                              size="sm"
                              class="h-12"
                              aria-label={m.pos_line_sold_by_aria({
                                item: line.name,
                                name: sellerName(line.soldBy) ?? m.pos_line_sold_by_sale(),
                              })}
                              data-line-sold-by-button
                            >
                              <Icon name="customer" />{m.pos_line_sold_by()}
                            </Button>
                          {/snippet}
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end" class="max-h-80 min-w-52 overflow-y-auto">
                          <DropdownMenu.RadioGroup
                            value={line.soldBy ?? ''}
                            onValueChange={(v) => onLineSoldBy(line.lineId, v || null)}
                          >
                            <DropdownMenu.RadioItem value="" class="min-h-12"
                              >{m.pos_line_sold_by_sale()}</DropdownMenu.RadioItem
                            >
                            {#each sellers as s (s.userId)}
                              <DropdownMenu.RadioItem value={s.userId} class="min-h-12"
                                >{s.name}</DropdownMenu.RadioItem
                              >
                            {/each}
                          </DropdownMenu.RadioGroup>
                        </DropdownMenu.Content>
                      </DropdownMenu.Root>
                    {/if}
                    <Button
                      variant="ghost"
                      size="sm"
                      class="h-12 text-destructive hover:text-destructive"
                      onclick={() => onRemove(line.lineId)}
                    >
                      <Icon name="trash" />{m.common_remove()}
                    </Button>
                  </div>
                {/if}
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if paid}
      <!-- Settled: the ticket stays legible, with a stamp. -->
      <div
        class="pointer-events-none absolute inset-0 flex items-center justify-center"
        aria-hidden="true"
      >
        {#if paidOnAccount}
          <span
            class="-rotate-12 rounded-2xl border-[3px] border-warning/70 px-6 py-2 text-3xl font-black tracking-[0.2em] text-warning uppercase"
            data-stamp="on-account">{m.pos_ticket_on_account_stamp()}</span
          >
        {:else}
          <span
            class="-rotate-12 rounded-2xl border-[3px] border-success/70 px-6 py-2 text-3xl font-black tracking-[0.2em] text-success/80 uppercase"
            >{m.pos_success_paid()}</span
          >
        {/if}
      </div>
    {:else if payingLabel}
      <!-- The order exists now: the ticket is its read-only reference. -->
      <div
        class="pointer-events-none absolute inset-0 bg-card/50 dark:bg-popover/50"
        aria-hidden="true"
      ></div>
    {/if}
  </div>

  <footer
    class="flex flex-col gap-3 border-t border-border/70 px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]"
  >
    {#if notice}{@render notice()}{/if}

    {#if cart.lines.length > 0}
      <div class="flex flex-col gap-1.5" data-bill-totals>
        {#if quote.status === 'error' && quote.code === 'DISCOUNT_REQUIRES_MANAGER'}
          <!-- The manager notice above says it; the total isn't repeated as an error. -->
        {:else if quote.status === 'error' && promoError}
          <!-- The coupon or the points stopped fitting the bill (an item came
               off, the customer changed): say why, and offer the way out. -->
          <div class="flex flex-col gap-2" role="alert" data-promotion-error>
            <p class="text-sm font-semibold text-foreground">
              {promoError === 'coupon'
                ? m.pos_ticket_coupon_unusable({ code: couponCode ?? '' })
                : m.pos_ticket_points_unusable()}
            </p>
            <p class="text-sm text-muted-foreground">{quote.message}</p>
            <div class="flex gap-2">
              <Button
                variant="outline"
                size="touch"
                class="flex-1"
                disabled={readOnly}
                onclick={promoError === 'coupon' ? onRemoveCoupon : onRemovePoints}
                >{promoError === 'coupon' ? m.pos_coupon_remove() : m.pos_points_remove()}</Button
              >
              <Button
                variant="ghost"
                size="touch"
                disabled={readOnly}
                aria-label={promoError === 'coupon'
                  ? couponCode
                    ? m.pos_ticket_change_coupon({ code: couponCode })
                    : m.pos_ticket_change_coupon_none()
                  : m.pos_ticket_change_points()}
                onclick={promoError === 'coupon' ? onCoupon : onRedeem}
                >{m.pos_ticket_change()}</Button
              >
            </div>
          </div>
        {:else if quote.status === 'error'}
          <div class="flex flex-col gap-1" role="alert">
            <p class="text-sm font-semibold text-foreground">{m.pos_ticket_total_unavailable()}</p>
            {#if quote.code !== 'DISCOUNT_REQUIRES_MANAGER'}
              <p class="text-sm text-muted-foreground">
                {quote.message}
                <Button variant="link" class="h-auto p-0 align-baseline" onclick={onRetryQuote}
                  >{m.common_retry()}</Button
                >
              </p>
            {/if}
          </div>
        {:else if quote.status === 'blocked'}
          <p class="text-sm text-muted-foreground">{quote.message}</p>
        {:else if pricing}
          <dl
            class={cn(
              'flex flex-col gap-1 text-sm transition-opacity',
              quote.status === 'updating' && 'opacity-60',
            )}
          >
            {#if pricing.promotionMinor > 0n}
              <!-- RX-21: what schemes took off, already off the subtotal below. -->
              <div class="flex justify-between gap-3" data-bill-promotions>
                <dt class="text-muted-foreground">{m.pos_bill_promotions()}</dt>
                <dd class="font-semibold text-success tabular-nums">
                  −{fmt(pricing.promotionMinor)}
                </dd>
              </div>
            {/if}
            {#if pricing.lineDiscountMinor > 0n}
              <!-- RX-20: the line discounts, already off the subtotal below. -->
              <div class="flex justify-between gap-3" data-bill-line-discounts>
                <dt class="text-muted-foreground">{m.pos_bill_line_discounts()}</dt>
                <dd class="font-semibold text-success tabular-nums">
                  −{fmt(pricing.lineDiscountMinor)}
                </dd>
              </div>
            {/if}
            <div class="flex justify-between gap-3">
              <dt class="text-muted-foreground">
                {round
                  ? m.pos_ticket_round_items({ count })
                  : m.pos_ticket_subtotal_items({ count })}
              </dt>
              <dd class="text-foreground tabular-nums">{fmt(pricing.subtotalMinor)}</dd>
            </div>
            {#if couponsOn}
              <div class="flex items-center justify-between gap-3" data-bill-coupon>
                {#if couponCode}
                  <dt class="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                    <Icon name="coupons" size={16} class="shrink-0" />
                    <span class="truncate font-mono font-semibold text-foreground"
                      >{couponCode}</span
                    >
                  </dt>
                  <dd class="flex items-center gap-1">
                    <Button
                      variant="link"
                      class="h-12 px-1 text-sm"
                      disabled={readOnly}
                      aria-label={m.pos_ticket_remove_coupon_aria({ code: couponCode })}
                      onclick={onRemoveCoupon}>{m.common_remove()}</Button
                    >
                    {#if pricing.coupon && pricing.discountMinor > 0n}
                      <span class="font-semibold text-success tabular-nums"
                        >−{fmt(pricing.discountMinor)}</span
                      >
                    {/if}
                  </dd>
                {:else}
                  <dt class="text-muted-foreground">{m.pos_coupon_title()}</dt>
                  <dd class="flex min-w-0 items-center gap-2">
                    {#if cart.discount}
                      <span class="truncate text-xs text-muted-foreground" id="{uid}-coupon-lock"
                        >{m.pos_ticket_remove_discount_first()}</span
                      >
                    {/if}
                    <Button
                      variant="link"
                      class="h-12 px-1 text-sm"
                      disabled={readOnly || !!cart.discount}
                      aria-describedby={cart.discount ? `${uid}-coupon-lock` : undefined}
                      onclick={onCoupon}>{m.pos_ticket_apply_coupon()}</Button
                    >
                  </dd>
                {/if}
              </div>
            {/if}
            {#if !round}
              <div class="flex items-center justify-between gap-3">
                <dt class="text-muted-foreground">
                  {#if cart.discount}
                    {m.pos_ticket_discount_value({
                      value:
                        cart.discount.type === 'percentage'
                          ? `${Number(cart.discount.value)}%`
                          : formatMoney(cart.discount.value, currency),
                    })}
                  {:else}
                    {m.pos_discount_title()}
                  {/if}
                </dt>
                <dd class="flex min-w-0 items-center gap-2">
                  {#if couponCode}
                    <span class="truncate text-xs text-muted-foreground" id="{uid}-discount-lock"
                      >{m.pos_ticket_remove_coupon_first()}</span
                    >
                  {/if}
                  <Button
                    variant="link"
                    class="h-12 px-1 text-sm"
                    disabled={readOnly || !!couponCode}
                    aria-describedby={couponCode ? `${uid}-discount-lock` : undefined}
                    onclick={onDiscount}
                    aria-keyshortcuts="F9"
                  >
                    {cart.discount ? m.pos_ticket_change() : m.common_add()}
                  </Button>
                  {#if pricing.discountMinor > 0n && !couponCode}
                    <span class="font-semibold text-success tabular-nums"
                      >−{fmt(pricing.discountMinor)}</span
                    >
                  {/if}
                </dd>
              </div>
            {/if}
            {#if pointsInfo && (pointsOnBill || (offer && offer.enabled && offer.balance > 0))}
              <div class="flex items-center justify-between gap-3" data-bill-points>
                {#if pointsOnBill}
                  <dt class="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                    <Icon name="loyalty" size={16} class="shrink-0" />
                    <span class="truncate tabular-nums"
                      >{m.pos_ticket_points_value({
                        points: formatPoints(pricing.pointsRedeemed || pointsOnBill),
                      })}</span
                    >
                  </dt>
                  <dd class="flex items-center gap-1">
                    <Button
                      variant="link"
                      class="h-12 px-1 text-sm"
                      disabled={readOnly}
                      aria-label={m.pos_ticket_change_points()}
                      onclick={onRedeem}>{m.pos_ticket_change()}</Button
                    >
                    {#if pricing.pointsDiscountMinor > 0n}
                      <span class="font-semibold text-success tabular-nums"
                        >−{fmt(pricing.pointsDiscountMinor)}</span
                      >
                    {/if}
                  </dd>
                {:else}
                  <dt class="text-muted-foreground">{m.pos_ticket_points()}</dt>
                  <dd class="flex min-w-0 items-center gap-2">
                    {#if redeemWhy}
                      <span class="truncate text-xs text-muted-foreground" id="{uid}-redeem-why"
                        >{redeemWhy}</span
                      >
                    {/if}
                    <Button
                      variant="link"
                      class="h-12 px-1 text-sm"
                      disabled={readOnly || !canRedeem}
                      aria-describedby={redeemWhy ? `${uid}-redeem-why` : undefined}
                      onclick={onRedeem}>{m.pos_points_title()}</Button
                    >
                  </dd>
                {/if}
              </div>
            {/if}
            {#if pricing.serviceChargeMinor > 0n}
              <div class="flex justify-between gap-3">
                <dt class="text-muted-foreground">
                  {pricing.serviceChargeRate
                    ? m.pos_ticket_service_charge_rate({ rate: pricing.serviceChargeRate })
                    : m.pos_ticket_service_charge()}
                </dt>
                <dd class="text-foreground tabular-nums">{fmt(pricing.serviceChargeMinor)}</dd>
              </div>
            {/if}
            {#if taxNote && pricing.taxMinor === 0n}
              <!-- s.9(5): the app pays the GST on this sale; nothing is charged here. -->
              <div class="flex items-center justify-between gap-3" data-tax-95>
                <dt class="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  <Icon name="info" size={16} class="shrink-0" />
                  <span class="truncate">{taxNote}</span>
                </dt>
                <dd class="shrink-0 text-muted-foreground">{m.pos_ticket_no_gst()}</dd>
              </div>
            {:else if pricing.taxIncludedMinor > 0n}
              <!-- TAX-2: prices include GST; only GST on tax-exclusive lines is added. -->
              {#if pricing.taxMinor > pricing.taxIncludedMinor}
                <div class="flex justify-between gap-3">
                  <dt class="text-muted-foreground">{m.pos_ticket_gst_added()}</dt>
                  <dd class="text-foreground tabular-nums">
                    {fmt(pricing.taxMinor - pricing.taxIncludedMinor)}
                  </dd>
                </div>
              {/if}
              <div class="flex justify-between gap-3" data-tax-included>
                <dt class="text-muted-foreground">{m.pos_ticket_gst_included()}</dt>
                <dd class="text-muted-foreground tabular-nums">{fmt(pricing.taxIncludedMinor)}</dd>
              </div>
            {:else if narrow && pricing.taxLines.length > 1}
              <div class="flex items-center justify-between gap-3">
                <dt>
                  <Button
                    variant="link"
                    class="h-8 gap-1 px-0 text-sm font-normal text-muted-foreground"
                    aria-expanded={gstOpen}
                    onclick={() => (gstOpen = !gstOpen)}
                  >
                    {pricing.taxLines.map((t) => t.label).join(' + ')}
                    <Icon name={gstOpen ? 'chevron-down' : 'chevron-right'} size={16} />
                  </Button>
                </dt>
                <dd class="text-foreground tabular-nums">{fmt(pricing.taxMinor)}</dd>
              </div>
              {#if gstOpen}
                {#each pricing.taxLines as line (line.label)}
                  <div class="flex justify-between gap-3 pl-3">
                    <dt class="text-muted-foreground">{line.label}</dt>
                    <dd class="text-foreground tabular-nums">{fmt(line.amountMinor)}</dd>
                  </div>
                {/each}
              {/if}
            {:else}
              {#each pricing.taxLines as line (line.label)}
                <div class="flex justify-between gap-3">
                  <dt class="text-muted-foreground">{line.label}</dt>
                  <dd class="text-foreground tabular-nums">{fmt(line.amountMinor)}</dd>
                </div>
              {/each}
            {/if}
          </dl>
        {/if}
        {#if promotionHints.length > 0 && quote.status !== 'error' && quote.status !== 'blocked'}
          <!-- RX-22: what the cart is one step short of (the quote's, or
               offline the shared rule over this till's estimate). -->
          <ul
            class="mt-1 flex flex-col gap-1"
            aria-label={m.pos_hints_label()}
            data-promotion-hints
          >
            {#each promotionHints.slice(0, 2) as hint (hint.id)}
              <li
                class="flex min-w-0 items-start gap-1.5 text-[0.8125rem] leading-[1.125rem] text-info-soft-foreground"
                data-promotion-hint
              >
                <Icon name="tag" size={16} class="mt-px shrink-0" />
                <span class="flex min-w-0 flex-wrap items-baseline gap-x-1">
                  <span class="font-medium">{hint.name}</span>
                  <span aria-hidden="true">·</span>
                  <span class="sr-only">:</span>
                  <span>{hint.text}</span>
                </span>
              </li>
            {/each}
          </ul>
        {/if}
        <div
          class="mt-1.5 flex items-baseline justify-between gap-3 border-t-2 border-dashed border-border pt-3"
        >
          <span class="text-base font-semibold text-foreground">
            {m.pos_ticket_total()}{#if quote.status === 'updating'}<span
                class="ml-2 inline-flex items-center gap-1.5 text-sm font-normal text-muted-foreground"
                ><Spinner class="size-3.5" label="" />{m.pos_ticket_updating()}</span
              >{/if}
          </span>
          {#if quote.status === 'ready'}
            <span
              class="text-[1.75rem] leading-9 font-bold tracking-tight text-foreground tabular-nums"
              data-quote-total>{total}</span
            >
          {:else if quote.status === 'updating' && pricing}
            <span
              class="text-[1.75rem] leading-9 font-bold tracking-tight text-muted-foreground tabular-nums"
              >{fmt(pricing.totalMinor)}</span
            >
          {:else}
            <span class="text-base text-muted-foreground">—</span>
          {/if}
        </div>
      </div>
    {/if}

    {#if payingLabel}
      <p class="flex h-14 items-center gap-2 text-sm font-medium text-foreground" role="status">
        <Icon name="lock" size={16} class="text-muted-foreground" />{payingLabel}
      </p>
    {:else}
      {#if canPay && mode !== 'round' && !app && tenders.length > 0 && cart.lines.length > 0}
        <TenderTiles
          value={tender}
          options={tenders}
          disabled={readOnly}
          onValueChange={onTender}
          aria-label={m.pos_ticket_pay_by()}
        />
      {/if}

      <div class="flex flex-col gap-1.5" id="{uid}-actions">
        {#if mode === 'takeaway'}
          <Button
            class="h-14 w-full justify-between rounded-2xl px-4 text-base font-semibold shadow-sm disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none"
            disabled={(!ready && !locked) || !!payingLabel || cart.lines.length === 0}
            title={disabledWhy ?? undefined}
            aria-describedby={disabledWhy ? `${uid}-why` : undefined}
            aria-keyshortcuts="F10"
            onclick={onCharge}
          >
            <span class="flex min-w-0 items-center gap-2">
              <span class="truncate"
                >{busy
                  ? m.pos_ticket_placing()
                  : locked && !placed
                    ? m.pos_ticket_retry_order()
                    : app
                      ? m.pos_ticket_mark_paid_to({ app: payee(app.channel) })
                      : cart.orderType === 'counter'
                        ? m.pos_ticket_pay_now()
                        : m.pos_ticket_charge()}</span
              >
              {#if showKeys && !busy}<Kbd
                  class="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground"
                  >F10</Kbd
                >{/if}
            </span>
            <span class="tabular-nums">{total ?? ''}</span>
          </Button>
        {:else}
          <Button
            class="h-14 w-full justify-between gap-2 rounded-2xl px-4 text-base font-semibold shadow-sm disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none"
            disabled={(!ready && !locked) || !!payingLabel || cart.lines.length === 0}
            title={disabledWhy ?? undefined}
            aria-describedby={disabledWhy ? `${uid}-why` : undefined}
            aria-keyshortcuts="F10"
            onclick={onSend}
          >
            <span class="flex items-center gap-2 whitespace-nowrap">
              <Icon name="kitchen" size={20} />
              {busy
                ? m.pos_success_sending()
                : locked && !placed
                  ? m.common_retry()
                  : mode === 'round'
                    ? m.pos_ticket_send_round()
                    : m.pos_ticket_send_kitchen()}
              {#if showKeys && !busy}<Kbd
                  class="hidden border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground @[22.5rem]:inline-flex"
                  >F10</Kbd
                >{/if}
            </span>
            <span class="tabular-nums">{total ?? ''}</span>
          </Button>
        {/if}
        {#if mode === 'dine_in' && canPay}
          <!-- The quiet alternative to Send to kitchen: a text action, not a
               second bar (the total is right above). -->
          <Button
            variant="ghost"
            class="h-12 w-full justify-center gap-2 px-4 text-sm font-medium text-muted-foreground hover:bg-transparent hover:text-foreground"
            disabled={!ready || readOnly || cart.lines.length === 0 || dineInNeedsTable}
            title={disabledWhy ?? undefined}
            aria-describedby={disabledWhy ? `${uid}-why` : undefined}
            aria-keyshortcuts="F7"
            onclick={onCharge}
          >
            <Icon name="card" size={16} />{m.pos_ticket_charge_now()}
            {#if showKeys}<Kbd class="ml-1">F7</Kbd>{/if}
          </Button>
        {/if}
      </div>
    {/if}
    {#if disabledWhy && cart.lines.length > 0 && quote.status !== 'updating'}
      <p class="sr-only" id="{uid}-why">{disabledWhy}</p>
    {/if}
  </footer>
</section>

<span class="sr-only" aria-live="polite" aria-atomic="true">
  {#if quote.status === 'ready'}{m.pos_ticket_total_sr({
      amount: money(quote.pricing.totalMinor, currency),
    })}{:else if quote.status === 'error'}{m.pos_ticket_total_unavailable_sr({
      message: quote.message,
    })}{/if}
</span>
