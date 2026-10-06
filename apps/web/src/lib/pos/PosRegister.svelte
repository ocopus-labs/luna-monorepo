<script lang="ts">
  import {
    ApiError,
    CartNotSendableError,
    buildOrderItems,
    cartHash,
    createBody,
    createOrder,
    defaultChoices,
    defaultHoldLabel,
    fetchFavorites,
    fetchPosCustomer,
    fetchPosMenu,
    fetchPosOrder,
    fetchPosTables,
    fetchOrderReceipt,
    flagLine,
    flagLinesFromMessage,
    isPriceChange,
    lineErrorFrom,
    lineErrorMessage,
    printKot,
    invalidateCatalog,
    needsChoices,
    newAttemptKey,
    outcomeUnknown,
    posKeys,
    posTabs,
    quoteBody,
    quoteOrder,
    setFavorite,
    startTableSession,
    toPresentedError,
    toggleItemAvailability,
    POS_API,
    type CartLine,
    type LineChoices,
    type ManualTender,
    type PosItem,
    type PosKot,
    type PosOrder,
    type PosReceipt,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, EmptyState, ErrorState, Icon, Sheet, Skeleton, toast } from '@ocopus/ui';
  import { STAFF_MAX_DISCOUNT_PERCENT } from '@ocopus/validation';
  import { onMount, tick } from 'svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { ORDER_TYPE_LABELS, type PosPage } from './access';
  import ApprovalDialog from './ApprovalDialog.svelte';
  import BillPane from './BillPane.svelte';
  import ChoicesDialog from './ChoicesDialog.svelte';
  import CustomerSheet from './CustomerSheet.svelte';
  import DiscountDialog from './DiscountDialog.svelte';
  import HeldSales from './HeldSales.svelte';
  import MenuPane from './MenuPane.svelte';
  import { money, type QuoteView } from './money';
  import PaymentDialog from './PaymentDialog.svelte';
  import KotTicket from './KotTicket.svelte';
  import { printElement } from './print';
  import ReceiptDialog from './ReceiptDialog.svelte';
  import { Register, discountKey } from './register.svelte';
  import ShortcutsDialog from './ShortcutsDialog.svelte';
  import TablePicker from './TablePicker.svelte';

  /**
   * The till (PRD 03): menu on the left, the bill on the right (a sheet on
   * phones). Every total is the server quote for the current cart; Charge
   * creates the order with one attempt key and opens payment against the
   * order's own balance. See docs/frontend/design/pos.md.
   */
  interface Props {
    page: PosPage;
    tenders: readonly ManualTender[];
    /** `?table=<id>` preselects a table and switches to dine-in (POS-FR-28). */
    initialTableId: string | null;
  }

  let { page, tenders, initialTableId }: Props = $props();
  // svelte-ignore state_referenced_locally
  const { businessId, currency, access } = page;
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  // svelte-ignore state_referenced_locally
  const register = new Register(page);

  // ── Reads ─────────────────────────────────────────────────────────────
  const menuQuery = createQuery(() => ({
    queryKey: posKeys.menu(businessId),
    queryFn: () => fetchPosMenu(client, businessId, currency),
    staleTime: 30_000,
  }));
  const favoritesQuery = createQuery(() => ({
    queryKey: posKeys.favorites(businessId),
    queryFn: () => fetchFavorites(client, businessId),
    staleTime: 30_000,
  }));
  let tablesOpen = $state(false);
  const tablesQuery = createQuery(() => ({
    queryKey: posKeys.tables(businessId),
    queryFn: () => fetchPosTables(client, businessId),
    enabled: access.tables && (tablesOpen || register.cart.tableId !== null),
    staleTime: 0,
  }));
  // A restored cart carries only the customer id; their name is refetched (POS-FR-14).
  const customerQuery = createQuery(() => ({
    queryKey: posKeys.customer(businessId, register.cart.customerId ?? ''),
    queryFn: () => fetchPosCustomer(client, businessId, register.cart.customerId!),
    enabled:
      access.customers &&
      !!register.cart.customerId &&
      register.customer?.id !== register.cart.customerId,
  }));
  const customer = $derived(
    register.customer?.id === register.cart.customerId
      ? register.customer
      : (customerQuery.data ?? null),
  );

  const menu = $derived(menuQuery.data ?? null);
  // A new menu (first load, a publish, a catalog edit) re-checks the cart (POS-FR-11).
  $effect(() => {
    if (menu) register.resolveAgainst(menu);
  });

  const favorites = $derived(favoritesQuery.data ?? []);
  const table = $derived(
    (tablesQuery.data ?? []).find((t) => t.id === register.cart.tableId) ?? null,
  );
  const inCart = $derived.by(() => {
    const counts: Record<string, number> = {};
    for (const l of register.cart.lines)
      counts[l.menuItemId] = (counts[l.menuItemId] ?? 0) + l.quantity;
    return counts;
  });

  onMount(() => {
    if (initialTableId && access.tables) register.setTable(initialTableId);
  });

  // ── Tabs and search ───────────────────────────────────────────────────
  let tab = $state('all');
  let query = $state('');
  let searchRef = $state<HTMLInputElement | null>(null);

  function cycleTab(delta: number) {
    if (!menu) return;
    const tabs = posTabs(menu, favorites);
    const i = Math.max(
      0,
      tabs.findIndex((t) => t.key === tab),
    );
    tab = tabs[(i + delta + tabs.length) % tabs.length]!.key;
    query = '';
  }

  // ── Quote (POS-FR-16..18) ─────────────────────────────────────────────
  const hash = $derived(menu ? cartHash(register.cart, menu.version) : '');
  const approvalToken = $derived(
    register.approval && register.approval.discountKey === discountKey(register.cart.discount)
      ? register.approval.token
      : null,
  );
  // What can be sent right now; a line needing attention blocks the quote.
  const sendable = $derived.by(() => {
    if (!menu || register.cart.lines.length === 0) return null;
    try {
      return {
        hash: `${hash}|${approvalToken ?? ''}`,
        body: quoteBody(register.cart, menu, approvalToken),
      };
    } catch (e) {
      if (e instanceof CartNotSendableError) return { blocked: true as const };
      throw e;
    }
  });
  // Debounced 300 ms: typing 1 → 5 sends one or two quotes, not five.
  let settledKey = $state('');
  let settledBody = $state.raw<ReturnType<typeof quoteBody> | null>(null);
  $effect(() => {
    const s = sendable;
    if (!s || 'blocked' in s) return;
    const t = setTimeout(() => {
      settledKey = s.hash;
      settledBody = s.body;
    }, 300);
    return () => clearTimeout(t);
  });
  const quoteQuery = createQuery(() => ({
    queryKey: posKeys.quote(businessId, settledKey),
    queryFn: ({ signal }) => quoteOrder(client, businessId, settledBody!, signal),
    enabled: !!settledBody && !!sendable && !('blocked' in sendable),
    staleTime: 15_000,
    retry: (count: number, error: unknown) =>
      count < 2 && (!(error instanceof ApiError) || error.status >= 500 || error.status === 0),
  }));
  const current = $derived(!!sendable && !('blocked' in sendable) && settledKey === sendable.hash);
  let lastPricing = $state.raw<NonNullable<typeof quoteQuery.data>['pricing'] | null>(null);
  $effect(() => {
    if (quoteQuery.data) lastPricing = quoteQuery.data.pricing;
  });
  const quoteError = $derived(current && quoteQuery.isError ? quoteQuery.error : null);
  const quoteCode = $derived(quoteError instanceof ApiError ? (quoteError.code ?? null) : null);
  const quote = $derived.by((): QuoteView => {
    if (register.cart.lines.length === 0) return { status: 'empty' };
    if (sendable && 'blocked' in sendable) {
      return { status: 'blocked', message: 'Fix the lines marked below to see the total.' };
    }
    if (quoteError) {
      const p = toPresentedError(quoteError);
      return { status: 'error', message: p.message, code: quoteCode, retryAfter: null };
    }
    if (current && quoteQuery.isSuccess && !quoteQuery.isFetching)
      return { status: 'ready', pricing: quoteQuery.data.pricing };
    return { status: 'updating', previous: lastPricing };
  });
  // The server's own line totals, once the quote is for this cart.
  const serverLines = $derived(
    quote.status === 'ready' && quoteQuery.data
      ? quoteQuery.data.lines.map((l) => l.totalMinor)
      : null,
  );

  /**
   * A cart line the server refused (`ORDER_ITEM_INVALID`, POS-FR-19): a price
   * that moved refetches the menu and re-quotes (the lines hold references,
   * so they pick up the new price); anything else flags that line with what
   * to do, and Charge waits until it is fixed.
   */
  let handledError: unknown = null;
  function applyLineError(failure: unknown): boolean {
    if (!(failure instanceof ApiError) || failure.status !== 400) return false;
    const e = lineErrorFrom(failure.code, failure.details);
    if (!e) {
      if (failure.code) return false;
      register.replace(flagLinesFromMessage(register.cart, failure.message));
      return true;
    }
    if (isPriceChange(e)) {
      priceNotice =
        'A price changed on the menu since this was rung up. The bill shows the new price.';
      void queryClient.invalidateQueries({ queryKey: posKeys.menu(businessId) });
      return true;
    }
    const group =
      e.groupId && menu
        ? menu.items.flatMap((i) => i.groups).find((g) => g.id === e.groupId)
        : null;
    if (e.lineIndex !== null)
      register.replace(flagLine(register.cart, e.lineIndex, lineErrorMessage(e, group?.name)));
    if (
      e.reason === 'item_not_found' ||
      e.reason === 'item_unavailable' ||
      e.reason === 'option_unavailable'
    ) {
      void queryClient.invalidateQueries({ queryKey: posKeys.menu(businessId) });
    }
    return true;
  }
  let priceNotice = $state<string | null>(null);
  $effect(() => {
    const e = quoteError;
    if (e && e !== handledError) {
      handledError = e;
      applyLineError(e);
    }
  });

  const dineInNeedsTable = $derived(
    register.cart.orderType === 'dine_in' && !register.cart.tableId,
  );
  // ── Create, then pay (POS-FR-32..34, -20) ─────────────────────────────
  let creating = $state(false);
  const canCharge = $derived(quote.status === 'ready' && !dineInNeedsTable && !creating);
  let createError = $state<string | null>(null);
  /**
   * Tables this till just seated. `GET …/tables` is cached for 10 s on the
   * server (BE-46), so the picker could still offer one; these are shown
   * occupied until the server's list agrees.
   */
  let seatedHere = $state.raw<string[]>([]);
  let sessionNotice = $state<{ order: PosOrder; tableId: string; tableName: string } | null>(null);
  let paying = $state.raw<PosOrder | null>(null);
  let receipt = $state.raw<PosReceipt | null>(null);
  let kot = $state.raw<PosKot | null>(null);
  let kotElement = $state<HTMLElement | null>(null);
  let printingKot = $state(false);

  /** The kitchen ticket from the server (first print, then reprints), POS-FR-52. */
  async function kitchenTicket(orderId: string) {
    printingKot = true;
    try {
      kot = await printKot(client, businessId, orderId);
      await tick();
      printElement(kotElement);
      toast.success(kot.isReprint ? 'Kitchen ticket reprinted' : 'Kitchen ticket sent to print');
    } catch (e) {
      toast.error("Couldn't print the kitchen ticket", {
        description: toPresentedError(e).message,
      });
    } finally {
      printingKot = false;
    }
  }

  async function showReceipt(order: PosOrder) {
    try {
      receipt = await fetchOrderReceipt(client, businessId, order.id);
    } catch (e) {
      toast.success(`Order ${order.orderNumber} paid`, {
        description: `The receipt didn't load: ${toPresentedError(e).message}`,
      });
      queueMicrotask(() => searchRef?.focus());
    }
  }
  /** The last order closed with a balance (F8 reopens it, POS-FR-48). */
  let lastUnpaid = $state.raw<PosOrder | null>(null);

  async function charge() {
    if (!menu || creating) return;
    if (dineInNeedsTable) {
      tablesOpen = true;
      return;
    }
    if (quote.status !== 'ready' && !register.locked) return;
    const cart = register.cart;
    let body;
    try {
      buildOrderItems(cart, menu);
      // Reuse the key while the attempt is unresolved (or for the same cart).
      const key =
        cart.attempt && (cart.attempt.unresolved || cart.attempt.hash === hash)
          ? cart.attempt.key
          : newAttemptKey();
      body = createBody(cart, menu, key, {
        tableNumber: table?.number ?? null,
        managerApprovalToken: approvalToken,
      });
      register.replace({ ...cart, attempt: { key, hash, unresolved: true } });
    } catch (e) {
      createError = e instanceof Error ? e.message : String(e);
      return;
    }
    const quotedTotal = quote.status === 'ready' ? quote.pricing.totalMinor : null;
    billOpen = false;
    billReturn = false;
    creating = true;
    createError = null;
    try {
      const { order } = await createOrder(client, businessId, body);
      const tableId = register.cart.tableId;
      const tableName = table?.name ?? '';
      register.approval = null;
      register.reset();
      tab = 'all';
      query = '';
      void queryClient.invalidateQueries({ queryKey: posKeys.tables(businessId) });
      if (quotedTotal !== null && order.pricing.totalMinor !== quotedTotal) {
        toast.info(`Total updated to ${money(order.pricing.totalMinor, order.currency)}`, {
          description: 'The menu or a price changed while you were ringing this up.',
        });
      }
      if (tableId && !POS_API.tableSessionOnCreate) {
        await startTableSession(client, businessId, tableId, order)
          .then(() => (seatedHere = [...seatedHere, tableId]))
          .catch(() => {
            sessionNotice = { order, tableId, tableName };
          });
      } else if (tableId) {
        seatedHere = [...seatedHere, tableId];
      }
      if (access.pay && order.balanceDueMinor > 0n) paying = order;
      else toast.success(`Order ${order.orderNumber} placed`);
    } catch (failure) {
      if (outcomeUnknown(failure)) {
        createError =
          "Couldn't confirm the order was placed. Retry sends the same order, so it can't be placed twice.";
        return;
      }
      register.replace({ ...register.cart, attempt: null });
      const p = toPresentedError(failure);
      if (applyLineError(failure)) {
        createError = null;
        return;
      }
      if (failure instanceof ApiError && failure.code === 'MANAGER_APPROVAL_EXPIRED') {
        register.approval = null;
        createError = 'The approval expired. Ask the manager again.';
        approvalOpen = true;
        return;
      }
      createError = p.message;
    } finally {
      creating = false;
    }
  }

  async function retrySession() {
    if (!sessionNotice) return;
    const n = sessionNotice;
    try {
      await startTableSession(client, businessId, n.tableId, n.order);
      sessionNotice = null;
      toast.success(`${n.tableName || 'The table'} marked occupied`);
    } catch (e) {
      toast.error("Couldn't mark the table occupied", { description: toPresentedError(e).message });
    }
  }

  function paymentClosed(order: PosOrder) {
    paying = null;
    if (order.balanceDueMinor > 0n) {
      lastUnpaid = order;
      toast.info(`Order ${order.orderNumber} saved unpaid`, {
        description: `${money(order.balanceDueMinor, order.currency)} due. Press F8 to take payment.`,
        ...(POS_API.printKot
          ? { action: { label: 'Kitchen ticket', onClick: () => void kitchenTicket(order.id) } }
          : {}),
      });
    }
    queueMicrotask(() => searchRef?.focus());
  }

  async function reopenLastUnpaid() {
    if (!lastUnpaid) return;
    try {
      const fresh = await fetchPosOrder(client, businessId, lastUnpaid.id);
      if (fresh.balanceDueMinor <= 0n) {
        lastUnpaid = null;
        toast.info(`Order ${fresh.orderNumber} is already paid`);
        return;
      }
      paying = fresh;
    } catch (e) {
      toast.error("Couldn't open that order", { description: toPresentedError(e).message });
    }
  }

  // ── Lines ─────────────────────────────────────────────────────────────
  let picking = $state.raw<{ item: PosItem; line: CartLine | null } | null>(null);

  function pick(item: PosItem) {
    if (register.locked) return;
    if (!item.isAvailable) {
      toast.warning(`${item.name} is sold out`);
      return;
    }
    if (needsChoices(item)) {
      picking = { item, line: null };
      return;
    }
    add(item, defaultChoices(item), 1);
  }

  function add(item: PosItem, choices: LineChoices, quantity: number) {
    if (!menu) return;
    const r = register.add(item, choices, menu, quantity);
    if (!r.ok) {
      toast.warning(
        r.reason === 'full'
          ? 'A bill can have 200 lines at most'
          : r.reason === 'unavailable'
            ? `${item.name} is sold out`
            : r.reason === 'locked'
              ? 'Finish checking the last order first'
              : 'Choose the required options first',
      );
    }
  }

  function submitChoices(choices: LineChoices, quantity: number) {
    if (!picking || !menu) return;
    const { item, line } = picking;
    if (line) {
      register.editLine(line.lineId, item, choices, menu);
      if (quantity !== line.quantity) register.setQuantity(line.lineId, quantity);
    } else {
      add(item, choices, quantity);
    }
    picking = null;
    queueMicrotask(() => searchRef?.focus());
  }

  function edit(line: CartLine) {
    const item = menu?.byId.get(line.menuItemId);
    if (!item) return;
    picking = { item, line };
  }

  function remove(lineId: string) {
    const removed = register.remove(lineId);
    if (!removed) return;
    toast.info(`Removed ${removed.line.name}`, {
      duration: 5000,
      action: { label: 'Undo', onClick: () => register.undoRemove(removed) },
    });
  }

  let confirmClear = $state(false);

  // ── Favourites and availability (POS-FR-06, -75) ──────────────────────
  async function favorite(item: PosItem, on: boolean) {
    const key = posKeys.favorites(businessId);
    const before = queryClient.getQueryData<string[]>(key) ?? [];
    queryClient.setQueryData(
      key,
      on ? [...before, item.id] : before.filter((id) => id !== item.id),
    );
    try {
      const after = await setFavorite(client, businessId, item.id, on);
      if (after.length || !on) queryClient.setQueryData(key, after);
    } catch (e) {
      queryClient.setQueryData(key, before);
      toast.error("Couldn't update favourites", { description: toPresentedError(e).message });
    }
  }

  async function toggleAvailability(item: PosItem) {
    try {
      await toggleItemAvailability(client, businessId, item.id);
      await invalidateCatalog(queryClient, businessId);
      toast.success(
        item.isAvailable ? `${item.name} marked sold out` : `${item.name} is available again`,
      );
    } catch (e) {
      toast.error("Couldn't change availability", { description: toPresentedError(e).message });
    }
  }

  // ── Overlays ──────────────────────────────────────────────────────────
  let customerOpen = $state(false);
  let discountOpen = $state(false);
  let approvalOpen = $state(false);
  let holdOpen = $state(false);
  let heldOpen = $state(false);
  let helpOpen = $state(false);
  let billOpen = $state(false);

  /**
   * Phones: the bill is a sheet, and a second sheet or dialog opened from it
   * (table, customer, discount, a line's options…) would sit under it. Step
   * the bill aside while the other overlay is open, and bring it back after.
   */
  let billReturn = false;
  const fromBill = $derived(
    tablesOpen || customerOpen || discountOpen || approvalOpen || holdOpen || heldOpen ||
      confirmClear || !!picking,
  );
  $effect(() => {
    if (fromBill && billOpen) {
      billOpen = false;
      billReturn = true;
    } else if (!fromBill && billReturn) {
      billReturn = false;
      if (!paying && !receipt && register.cart.lines.length > 0) billOpen = true;
    }
  });

  const anyOverlay = $derived(
    !!picking ||
      !!paying ||
      !!receipt ||
      customerOpen ||
      discountOpen ||
      approvalOpen ||
      holdOpen ||
      heldOpen ||
      helpOpen ||
      tablesOpen ||
      confirmClear,
  );

  const holdLabel = $derived(
    defaultHoldLabel(
      register.cart,
      table?.name ?? null,
      ORDER_TYPE_LABELS[register.cart.orderType],
    ),
  );

  function hold(label: string) {
    const r = register.hold(label);
    holdOpen = false;
    billOpen = false;
    if (r.ok) toast.success(`Parked “${r.sale.label}”`);
    else
      toast.warning(
        r.reason === 'full'
          ? 'Twelve sales are parked already. Resume or discard one first.'
          : "This sale can't be parked right now",
      );
  }

  function resume(id: string) {
    const parked = register.resume(id, holdLabel, menu);
    heldOpen = false;
    if (parked) toast.info(`Parked “${parked.label}” to resume this one`);
  }

  function setMaxDiscount() {
    register.setDiscount({ type: 'percentage', value: String(STAFF_MAX_DISCOUNT_PERCENT) });
  }

  // ── Keyboard and scanner (POS-FR-57, -58) ─────────────────────────────
  let scan = { buffer: '', last: 0 };

  function isTextField(el: EventTarget | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
  }

  function onKeydown(event: KeyboardEvent) {
    const fn = /^F\d{1,2}$/.test(event.key);
    if (fn) {
      // F5 (reload) and the browser's own keys are never taken.
      const handled: Record<string, () => void> = {
        F1: () => (helpOpen = true),
        F2: () => {
          billOpen = false;
          searchRef?.focus();
          searchRef?.select();
        },
        F3: () => cycleTab(event.shiftKey ? -1 : 1),
        F4: () => register.cart.lines.length > 0 && !register.locked && (holdOpen = true),
        F6: () => (heldOpen = true),
        F8: () => void reopenLastUnpaid(),
        F9: () => register.cart.lines.length > 0 && !register.locked && (discountOpen = true),
        F10: () => !event.shiftKey && void charge(),
      };
      const run = handled[event.key];
      if (!run || (anyOverlay && event.key !== 'F1')) return;
      if (event.key === 'F10' && event.shiftKey) return;
      event.preventDefault();
      run();
      return;
    }
    if (anyOverlay || isTextField(event.target) || event.ctrlKey || event.metaKey || event.altKey)
      return;
    // A USB scanner types fast and ends with Enter; it never goes into the search box.
    const now = performance.now();
    if (event.key === 'Enter') {
      if (scan.buffer.length >= 4 && now - scan.last < 100) {
        event.preventDefault();
        scanned(scan.buffer);
      }
      scan = { buffer: '', last: 0 };
      return;
    }
    if (event.key.length === 1) {
      scan = { buffer: now - scan.last < 100 ? scan.buffer + event.key : event.key, last: now };
    }
  }

  function scanned(code: string) {
    const item = menu?.items.find((i) => i.barcode === code);
    if (!item) {
      toast.warning(`No item with barcode ${code}`);
      return;
    }
    pick(item);
  }

  const count = $derived(register.cart.lines.reduce((n, l) => n + l.quantity, 0));
</script>

<svelte:window onkeydown={onKeydown} />

{#snippet billNotices()}
  {#if register.notices.length > 0}
    <Alert tone="info" title="The menu changed" role="status">
      <ul class="flex flex-col gap-0.5">
        {#each register.notices as n, i (i)}
          <li>
            {#if n.kind === 'removed'}{n.name} was removed: it's {n.reason === 'gone'
                ? 'no longer on the menu'
                : 'sold out'}.
            {:else if n.kind === 'choose-again'}{n.name}: an option changed, choose again.
            {:else}{n.name}: {money(n.fromMinor, currency)} → {money(n.toMinor, currency)}.{/if}
          </li>
        {/each}
      </ul>
      {#snippet actions()}
        <Button variant="ghost" size="sm" onclick={() => register.dismissNotices()}>Got it</Button>
      {/snippet}
    </Alert>
  {/if}
  {#if quoteCode === 'DISCOUNT_REQUIRES_MANAGER'}
    <Alert tone="warning" title="This discount needs a manager" role="alert">
      Up to {STAFF_MAX_DISCOUNT_PERCENT}% you can give yourself. Choose what to do:
      {#snippet actions()}
        <div class="flex flex-wrap gap-2">
          {#if access.managerApproval}
            <Button size="sm" onclick={() => (approvalOpen = true)}>Manager approval</Button>
          {/if}
          <Button variant="outline" size="sm" onclick={setMaxDiscount}
            >Set to {STAFF_MAX_DISCOUNT_PERCENT}%</Button
          >
          <Button variant="ghost" size="sm" onclick={() => register.setDiscount(null)}
            >Remove discount</Button
          >
        </div>
      {/snippet}
    </Alert>
  {/if}
  {#if register.approval && approvalToken}
    <p class="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Icon name="check-circle" class="size-3.5 text-success" />Discount approved by {register
        .approval.approverName}
    </p>
  {/if}
  {#if dineInNeedsTable && register.cart.lines.length > 0}
    <p class="text-sm text-muted-foreground">Choose a table to place a dine-in order.</p>
  {/if}
  {#if priceNotice}
    <Alert tone="info" role="status">
      {priceNotice}
      {#snippet actions()}
        <Button variant="ghost" size="sm" onclick={() => (priceNotice = null)}>Got it</Button>
      {/snippet}
    </Alert>
  {/if}
  {#if createError}
    <Alert tone={register.locked ? 'warning' : 'destructive'} role="alert">{createError}</Alert>
  {/if}
  {#if sessionNotice}
    <Alert tone="warning" role="alert" title="Table not marked occupied">
      Order {sessionNotice.order.orderNumber} was placed, but {sessionNotice.tableName ||
        'the table'} still shows as free.
      {#snippet actions()}
        <Button variant="outline" size="sm" onclick={retrySession}>Retry</Button>
      {/snippet}
    </Alert>
  {/if}
{/snippet}

{#snippet bill()}
  {#if menu}
    <BillPane
      cart={register.cart}
      {menu}
      {currency}
      orderTypes={access.orderTypes}
      {table}
      {customer}
      customerLoading={customerQuery.isFetching && !customer}
      showCustomer={access.customers}
      {quote}
      {serverLines}
      locked={register.locked}
      canCharge={register.locked ? !creating : canCharge}
      charging={creating}
      notices={billNotices}
      heldCount={register.held.length}
      onShowHeld={() => (heldOpen = true)}
      onOrderType={(t) => register.setOrderType(t)}
      onPickTable={() => (tablesOpen = true)}
      onCustomer={() => (customerOpen = true)}
      onQuantity={(id, q) => register.setQuantity(id, q)}
      onRemove={remove}
      onEdit={edit}
      onDiscount={() => (discountOpen = true)}
      onRetryQuote={() => quoteQuery.refetch()}
      onClear={() => (confirmClear = true)}
      onHold={() => (holdOpen = true)}
      onCharge={charge}
    />
  {/if}
{/snippet}

<div
  class="flex h-[calc(100dvh-4rem)] min-h-0 sm:h-[calc(100dvh-5.5rem)] xl:h-[calc(100dvh-1.5rem)]"
>
  <div class="min-h-0 min-w-0 flex-1 overflow-y-auto pb-36 md:pb-0" data-menu-scroll>
    {#if menuQuery.isError && !menu}
      <div class="p-5">
        <ErrorState
          title="Couldn't load the menu"
          message={toPresentedError(menuQuery.error).message}
          onRetry={() => menuQuery.refetch()}
          retrying={menuQuery.isFetching}
          class="items-start text-left"
        />
      </div>
    {:else if !menu}
      <div class="flex flex-col gap-3 p-4 sm:p-5" aria-busy="true">
        <span class="sr-only">Loading the menu…</span>
        <Skeleton class="h-12 w-full rounded-lg" />
        <div class="flex gap-1.5">
          {#each [16, 20, 24, 18, 22] as w, i (i)}<Skeleton
              class="h-11 rounded-full"
              style="width: {w * 0.25}rem"
            />{/each}
        </div>
        <div class="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2.5 sm:gap-3 lg:grid-cols-[repeat(auto-fill,minmax(8.75rem,1fr))]">
          {#each Array.from({ length: 12 }, (_, i) => i) as i (i)}<Skeleton
              class="h-28 rounded-xl"
            />{/each}
        </div>
      </div>
    {:else if menu.items.length === 0}
      <div class="p-5">
        <EmptyState
          align="start"
          icon="menu"
          title="No items in this menu"
          description={access.editLayout
            ? 'Add items to the menu and they appear here, in the POS tabs you set.'
            : 'A manager adds items to the menu; they appear here.'}
        >
          {#snippet actions()}
            {#if access.editLayout}<Button href="{page.tenant}/menu/items/new">Add an item</Button
              >{/if}
          {/snippet}
        </EmptyState>
      </div>
    {:else}
      <MenuPane
        {menu}
        {favorites}
        {inCart}
        {tab}
        {query}
        bind:searchRef
        canFavorite={access.favorites}
        canToggleAvailability={access.toggleAvailability}
        editLayoutHref={access.editLayout ? `${page.tenant}/menu/pos-layout` : null}
        onTab={(k) => (tab = k)}
        onQuery={(q) => (query = q)}
        onPick={pick}
        onFavorite={favorite}
        onToggleAvailability={toggleAvailability}
      />
    {/if}
  </div>

  <aside
    class="hidden w-[18rem] shrink-0 border-l md:flex md:flex-col lg:w-[22rem] xl:w-[24rem]"
    aria-label="Bill"
  >
    {#if menu}{@render bill()}{:else}
      <div class="flex flex-col gap-3 p-5" aria-hidden="true">
        <Skeleton class="h-5 w-32" /><Skeleton class="h-12 w-full" /><Skeleton
          class="h-12 w-full"
        />
      </div>
    {/if}
  </aside>
</div>

<!-- Phones: the bill is a sheet behind a sticky bar above the bottom nav. -->
{#if menu}
  <div class="fixed inset-x-3 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-30 md:hidden">
    <Button
      size="touch"
      block
      variant={count === 0 ? 'outline' : 'primary'}
      class="justify-between shadow-lg"
      onclick={() => (billOpen = true)}
      aria-haspopup="dialog"
    >
      <span class="flex items-center gap-2">
        <Icon name="cart" class="size-5" />
        {count === 0 ? 'Bill is empty' : `View bill · ${count} ${count === 1 ? 'item' : 'items'}`}
      </span>
      <span class="tabular-nums"
        >{quote.status === 'ready' ? money(quote.pricing.totalMinor, currency) : ''}</span
      >
    </Button>
  </div>
  <Sheet.Root open={billOpen} onOpenChange={(o) => (billOpen = o)}>
    <Sheet.Content
      side="bottom"
      class="h-[min(44rem,calc(100dvh-2rem))] gap-0 p-0 md:hidden"
      closeLabel="Close bill"
    >
      <Sheet.Title class="sr-only">Bill</Sheet.Title>
      {@render bill()}
    </Sheet.Content>
  </Sheet.Root>
{/if}

<ChoicesDialog
  item={picking?.item ?? null}
  {currency}
  initial={picking?.line ?? null}
  initialQuantity={picking?.line?.quantity ?? 1}
  onSubmit={submitChoices}
  onClose={() => (picking = null)}
/>
<TablePicker
  open={tablesOpen}
  tables={tablesQuery.data?.map((t) =>
    seatedHere.includes(t.id) && t.status === 'available' ? { ...t, status: 'occupied' } : t,
  )}
  loading={tablesQuery.isFetching}
  error={tablesQuery.isError ? tablesQuery.error : null}
  selectedId={register.cart.tableId}
  onRetry={() => tablesQuery.refetch()}
  onPick={(t) => {
    register.setTable(t.id);
    tablesOpen = false;
  }}
  onOpenChange={(o) => (tablesOpen = o)}
/>
{#if access.customers}
  <CustomerSheet
    open={customerOpen}
    {businessId}
    current={customer}
    onAttach={(c) => register.setCustomer(c)}
    onOpenChange={(o) => (customerOpen = o)}
  />
{/if}
<DiscountDialog
  open={discountOpen}
  current={register.cart.discount}
  {currency}
  staffCap={access.staffDiscountCap}
  canAskManager={access.managerApproval}
  onApply={(d) => register.setDiscount(d)}
  onOpenChange={(o) => (discountOpen = o)}
/>
{#if access.managerApproval}
  <ApprovalDialog
    open={approvalOpen}
    {businessId}
    {currency}
    discount={register.cart.discount}
    onApproved={(a) => {
      register.approval = {
        token: a.token,
        approverName: a.approverName,
        discountKey: discountKey(register.cart.discount),
      };
      createError = null;
    }}
    onOpenChange={(o) => (approvalOpen = o)}
  />
{/if}
<HeldSales
  {holdOpen}
  listOpen={heldOpen}
  defaultLabel={holdLabel}
  held={register.held}
  timezone={page.timezone}
  onHold={hold}
  onResume={resume}
  onDiscard={(id) => register.discardHeld(id)}
  onHoldOpenChange={(o) => (holdOpen = o)}
  onListOpenChange={(o) => (heldOpen = o)}
/>
<PaymentDialog
  order={paying}
  {businessId}
  {tenders}
  upiQr={access.upiQr}
  businessName={page.businessName}
  onUpdate={(o) => (paying = o)}
  onPaid={(o) => {
    paying = null;
    lastUnpaid = null;
    void showReceipt(o);
  }}
  onClose={paymentClosed}
/>
<ReceiptDialog
  {receipt}
  timezone={page.timezone}
  canPrintKot={POS_API.printKot}
  {printingKot}
  onPrintKot={() => receipt && kitchenTicket(receipt.orderId)}
  onNewSale={() => {
    receipt = null;
    queueMicrotask(() => searchRef?.focus());
  }}
/>
<KotTicket {kot} timezone={page.timezone} bind:ref={kotElement} />
<ShortcutsDialog open={helpOpen} onOpenChange={(o) => (helpOpen = o)} />

<Sheet.Root open={confirmClear} onOpenChange={(o) => (confirmClear = o)}>
  <Sheet.Content side="bottom" class="mx-auto max-w-md sm:bottom-6 sm:rounded-2xl sm:border">
    <Sheet.Header>
      <Sheet.Title>Clear this sale?</Sheet.Title>
      <Sheet.Description
        >All {count}
        {count === 1 ? 'item' : 'items'}, the discount, table and customer come off.</Sheet.Description
      >
    </Sheet.Header>
    <Sheet.Footer>
      <Button variant="outline" size="touch" onclick={() => (confirmClear = false)}>Keep</Button>
      <Button
        variant="destructive"
        size="touch"
        onclick={() => {
          register.reset();
          confirmClear = false;
          billOpen = false;
        }}>Clear sale</Button
      >
    </Sheet.Footer>
  </Sheet.Content>
</Sheet.Root>
