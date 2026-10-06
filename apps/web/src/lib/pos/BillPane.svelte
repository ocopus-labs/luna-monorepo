<script lang="ts">
  import {
    formatMoney,
    lineView,
    needsChoices,
    type CartLine,
    type PosCart,
    type PosCustomer,
    type PosMenu,
    type PosTable,
  } from '@ocopus/client-core';
  import type { OrderType } from '@ocopus/domain';
  import {
    Alert,
    Button,
    Icon,
    IconButton,
    Kbd,
    QuantityStepper,
    SegmentedControl,
    cn,
  } from '@ocopus/ui';
  import type { Snippet } from 'svelte';
  import { ORDER_TYPE_LABELS } from './access';
  import BillTotals from './BillTotals.svelte';
  import { money, type QuoteView } from './money';

  /**
   * The bill (design-refs R03 order panel): order type and table first, the
   * customer, the lines with their picks and a stepper, the discount, the
   * server's totals, then Park and Charge. One surface with hairlines, no
   * nested cards. Each line is one tab stop: `+`/`-` change the quantity,
   * Delete removes it (with undo), Enter edits its picks (POS-FR-57).
   */
  interface Props {
    cart: PosCart;
    menu: PosMenu;
    currency: string;
    orderTypes: readonly OrderType[];
    table: PosTable | null;
    customer: PosCustomer | null;
    customerLoading: boolean;
    showCustomer: boolean;
    quote: QuoteView;
    /** The quote's own line totals (by line index) when it is for this cart. */
    serverLines: readonly bigint[] | null;
    locked: boolean;
    canCharge: boolean;
    charging: boolean;
    /** Shown above the actions: restore notices, manager-required, create errors. */
    notices?: Snippet;
    onOrderType: (t: OrderType) => void;
    onPickTable: () => void;
    onCustomer: () => void;
    onQuantity: (lineId: string, q: number) => void;
    onRemove: (lineId: string) => void;
    onEdit: (line: CartLine) => void;
    onDiscount: () => void;
    onRetryQuote: () => void;
    onClear: () => void;
    onHold: () => void;
    onCharge: () => void;
    heldCount: number;
    onShowHeld: () => void;
  }

  let {
    cart,
    menu,
    currency,
    orderTypes,
    table,
    customer,
    customerLoading,
    showCustomer,
    quote,
    serverLines,
    locked,
    canCharge,
    charging,
    notices,
    onOrderType,
    onPickTable,
    onCustomer,
    onQuantity,
    onRemove,
    onEdit,
    onDiscount,
    onRetryQuote,
    onClear,
    onHold,
    onCharge,
    heldCount,
    onShowHeld,
  }: Props = $props();

  const uid = $props.id();
  const views = $derived(cart.lines.map((l) => lineView(l, menu)));
  const count = $derived(cart.lines.reduce((n, l) => n + l.quantity, 0));
  const total = $derived(
    quote.status === 'ready' ? money(quote.pricing.totalMinor, currency) : null,
  );
  const discountLabel = $derived(
    cart.discount
      ? cart.discount.type === 'percentage'
        ? `${Number(cart.discount.value)}% off`
        : `${formatMoney(cart.discount.value, currency)} off`
      : null,
  );
  const masked = (phone: string | null) => (phone ? `•••• ${phone.slice(-4)}` : null);

  function lineKeys(event: KeyboardEvent, line: CartLine) {
    if (event.target !== event.currentTarget || locked) return;
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      onQuantity(line.lineId, line.quantity + 1);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      if (line.quantity > 1) onQuantity(line.lineId, line.quantity - 1);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      const rows = [
        ...(event.currentTarget as HTMLElement).parentElement!.children,
      ] as HTMLElement[];
      const i = rows.indexOf(event.currentTarget as HTMLElement);
      onRemove(line.lineId);
      queueMicrotask(() => (rows[i + 1] ?? rows[i - 1])?.focus());
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onEdit(line);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const el = event.currentTarget as HTMLElement;
      const next = event.key === 'ArrowDown' ? el.nextElementSibling : el.previousElementSibling;
      if (next instanceof HTMLElement) next.focus();
    }
  }
</script>

<section class="flex h-full min-h-0 flex-col" aria-labelledby="{uid}-heading">
  <header class="flex flex-col gap-3 border-b px-4 pt-4 pb-3 sm:px-5">
    <div class="flex items-center justify-between gap-2">
      <h2 id="{uid}-heading" class="text-base font-semibold text-foreground">
        Current sale
        {#if count > 0}<span class="font-normal text-muted-foreground">
            · {count} {count === 1 ? 'item' : 'items'}</span
          >{/if}
      </h2>
      <div class="flex items-center gap-1">
        {#if heldCount > 0}
          <Button variant="ghost" size="sm" onclick={onShowHeld} aria-keyshortcuts="F6">
            <Icon name="hold" /> Parked · {heldCount}
          </Button>
        {/if}
        {#if cart.lines.length > 0 && !locked}
          <Button variant="ghost" size="sm" onclick={onClear}>Clear</Button>
        {/if}
      </div>
    </div>

    {#if orderTypes.length > 1}
      <SegmentedControl
        aria-label="Order type"
        size="touch"
        block
        value={cart.orderType}
        disabled={locked}
        onValueChange={(v) => onOrderType(v as OrderType)}
        options={orderTypes.map((t) => ({
          value: t,
          label: ORDER_TYPE_LABELS[t],
          icon: t === 'dine_in' ? 'tables' : t === 'takeaway' ? 'takeaway' : 'delivery',
        }))}
      />
    {/if}

    <div class="flex flex-wrap gap-2">
      {#if cart.orderType === 'dine_in'}
        <Button
          variant="outline"
          size="touch"
          class={cn(
            'min-w-0 flex-1 justify-start px-3 text-sm',
            !table && 'border-dashed text-muted-foreground',
          )}
          disabled={locked}
          onclick={onPickTable}
          aria-label={table ? table.name : 'Choose a table'}
        >
          <Icon name="tables" class="size-5" />
          <span class="truncate">{table ? table.name : 'Table'}</span>
        </Button>
      {/if}
      {#if showCustomer}
        <Button
          variant="outline"
          size="touch"
          class={cn(
            'min-w-0 flex-1 justify-start px-3 text-sm',
            !customer && 'border-dashed text-muted-foreground',
          )}
          disabled={locked}
          onclick={onCustomer}
          aria-label={customer ? `Customer: ${customer.name}` : 'Add customer'}
        >
          <Icon name="customer" class="size-5" />
          <span class="truncate">
            {#if customer}
              {customer.name}
              {#if customer.phone}<span class="text-muted-foreground">
                  {masked(customer.phone)}</span
                >{/if}
            {:else if customerLoading}
              Loading customer…
            {:else}
              Customer
            {/if}
          </span>
        </Button>
      {/if}
    </div>
  </header>

  <div class="min-h-0 flex-1 overflow-y-auto">
    {#if cart.lines.length === 0}
      <div class="flex h-full min-h-40 flex-col items-start justify-center gap-1 px-5 py-8">
        <span
          class="mb-2 flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground"
          aria-hidden="true"
        >
          <Icon name="cart" variant="duotone" size={24} />
        </span>
        <p class="text-sm font-medium text-foreground">No items yet</p>
        <p class="text-sm text-muted-foreground">
          Tap an item, or search with <Kbd>F2</Kbd>. A barcode scan adds it too.
        </p>
      </div>
    {:else}
      <ul class="divide-y" aria-label="Items on the bill">
        {#each views as v, index (v.line.lineId)}
          {@const line = v.line}
          {@const serverAmount = serverLines?.[index] ?? null}
          <!-- A bill line is one tab stop that takes +/-/Delete/Enter (POS-FR-57);
               its stepper and edit buttons stay ordinary buttons inside it. -->
          <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
          <li
            tabindex="0"
            class="flex flex-col gap-2 px-4 py-3 outline-none focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-5"
            aria-label="{line.quantity} × {line.name}{v.menuAmountMinor !== null
              ? `, ${money(v.menuAmountMinor, currency)}`
              : ''}{line.issue ? '. Needs attention' : ''}"
            aria-keyshortcuts="+ - Delete Enter"
            onkeydown={(e) => lineKeys(e, line)}
            data-bill-line
          >
            <div class="flex items-start justify-between gap-3">
              <div class="flex min-w-0 flex-col gap-0.5">
                <span class="text-sm font-medium text-foreground">{line.name}</span>
                {#if v.labels.length > 0}
                  <span class="text-xs text-muted-foreground">{v.labels.join(' · ')}</span>
                {/if}
                {#if line.notes}
                  <span class="flex items-center gap-1 text-xs text-muted-foreground">
                    <Icon name="note" class="size-3.5" />{line.notes}
                  </span>
                {/if}
              </div>
              <!-- The server's line total once quoted; the menu figure, muted, until then. -->
              <span
                class={cn(
                  'shrink-0 text-sm font-medium tabular-nums',
                  serverAmount !== null ? 'text-foreground' : 'text-muted-foreground',
                )}
                data-line-total={serverAmount !== null ? 'server' : 'menu'}
              >
                {serverAmount !== null
                  ? money(serverAmount, currency)
                  : v.menuAmountMinor !== null
                    ? money(v.menuAmountMinor, currency)
                    : '—'}
              </span>
            </div>
            {#if line.issue}
              <p class="flex items-start gap-1.5 text-xs font-medium text-warning-soft-foreground">
                <Icon name="warning" class="mt-px size-3.5 shrink-0" />{line.issue}
              </p>
            {/if}
            <div class="flex items-center justify-between gap-2">
              <QuantityStepper
                value={line.quantity}
                label={line.name}
                disabled={locked}
                onValueChange={(q) => onQuantity(line.lineId, q)}
                onRemove={() => onRemove(line.lineId)}
              />
              {#if v.item && (needsChoices(v.item) || line.issue)}
                <Button
                  variant={line.issue ? 'outline' : 'ghost'}
                  size="sm"
                  disabled={locked}
                  onclick={() => onEdit(line)}
                  aria-label="{line.issue ? 'Choose again' : 'Edit'} {line.name}"
                >
                  <Icon name="edit" />{line.issue ? 'Choose again' : 'Edit'}
                </Button>
              {:else}
                <IconButton
                  label="Remove {line.name}"
                  icon="trash"
                  size="sm"
                  disabled={locked}
                  onclick={() => onRemove(line.lineId)}
                />
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  <footer class="flex flex-col gap-3 border-t px-4 pt-3 pb-4 sm:px-5">
    {#if notices}{@render notices()}{/if}

    {#if cart.lines.length > 0}
      <Button
        variant="ghost"
        class="-mx-2 h-11 justify-between px-2"
        disabled={locked}
        onclick={onDiscount}
        aria-keyshortcuts="F9"
      >
        <span class="flex items-center gap-2 text-sm">
          <Icon name="percent" class="size-4" />
          {discountLabel ?? 'Add discount'}
        </span>
        <span class="flex items-center gap-2 text-xs text-muted-foreground">
          {discountLabel ? 'Change' : ''}<Kbd>F9</Kbd>
        </span>
      </Button>
      <BillTotals {quote} {currency} onRetry={onRetryQuote} />
    {/if}

    {#if locked}
      <Alert tone="warning" title="Checking the last order" role="status">
        The till didn't hear back about this order. Retry sends the same order again, so it can't be
        placed twice.
      </Alert>
    {/if}

    <div class="flex gap-2">
      <Button
        variant="outline"
        size="touch"
        class="px-4"
        disabled={cart.lines.length === 0 || locked}
        onclick={onHold}
        aria-keyshortcuts="F4"
      >
        <Icon name="hold" class="size-5" />Park
      </Button>
      <Button
        size="touch"
        class="flex-1 justify-between"
        disabled={!canCharge || charging}
        onclick={onCharge}
        aria-keyshortcuts="F10"
      >
        <span>{charging ? 'Placing order…' : locked ? 'Retry order' : 'Charge'}</span>
        <span class="tabular-nums">{total ?? ''}</span>
      </Button>
    </div>
  </footer>
</section>

<span class="sr-only" aria-live="polite" aria-atomic="true">
  {#if quote.status === 'ready'}Total {money(
      quote.pricing.totalMinor,
      currency,
    )}{:else if quote.status === 'error'}Total unavailable. {quote.message}{/if}
</span>
