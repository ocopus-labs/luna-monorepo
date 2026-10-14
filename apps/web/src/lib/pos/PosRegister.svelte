<script lang="ts">
  import ClockControl from '$lib/team/ClockControl.svelte';
  import type { ClockAccess } from '$lib/team/access';
  import {
    ApiError,
    CartNotSendableError,
    addItemsToOrder,
    browserStorage,
    buildOrderItems,
    cartHash,
    createBody,
    createOrder,
    couponKeys,
    defaultChoices,
    fetchApplicableCoupons,
    fetchLoyaltySummary,
    invalidateLoyalty,
    isCouponErrorCode,
    isLoyaltyErrorCode,
    loyaltyKeys,
    minorFromApi,
    promotionErrorMessage,
    setContext,
    fetchFavorites,
    fetchOpenOrdersRaw,
    fetchPosCustomer,
    fetchPosMenuRaw,
    fetchPosOrder,
    fetchPosTablesRaw,
    openOrdersSelect,
    posMenuSelect,
    posTablesSelect,
    fetchOnlineApps,
    settingsKeys,
    flagLine,
    flagLinesFromMessage,
    invalidateCatalog,
    isPriceChange,
    lineErrorFrom,
    lineErrorMessage,
    needsChoices,
    newAttemptKey,
    optionStock,
    outReason,
    outcomeUnknown,
    overrideLines,
    stockOutFrom,
    tileStock,
    posKeys,
    posTabs,
    printKot,
    quoteBody,
    quoteOrder,
    toApiAmount,
    readPrintKotOnCreate,
    readTileDensity,
    setFavorite,
    callNumber,
    shortOrderNumber,
    inventoryKeys,
    tileDensity,
    toPresentedError,
    toggleItemAvailability,
    writePrintKotOnCreate,
    writeTileDensity,
    type CartLine,
    type LineChoices,
    type ManualTender,
    type PosItem,
    type PosKot,
    hasKitchenLines,
    type PosOrder,
    type PosTable,
    type PosQuoteLoyalty,
    type ApplicableCoupon,
    type CartContextPatch,
    type TileDensitySetting,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { persisted } from '$lib/local/persisted';
  import { useSavedLabel } from '$lib/local/saved-label.svelte';
  import {
    Alert,
    Button,
    Dialog,
    DropdownMenu,
    EmptyState,
    ErrorState,
    Icon,
    IconButton,
    Input,
    Kbd,
    Sheet,
    Skeleton,
    TillRail,
    cn,
    toast,
    type TillRailItem,
  } from '@ocopus/ui';
  import { STAFF_MAX_DISCOUNT_PERCENT } from '@ocopus/validation';
  import { onMount, tick } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import type { ShellNav } from '$lib/nav/tenant-nav';
  import { browserStaffClient } from '$lib/session/staff';
  import UserMenu from '$lib/shell/UserMenu.svelte';
  import type { PosPage } from './access';
  import ApprovalDialog from './ApprovalDialog.svelte';
  import CouponSheet from './CouponSheet.svelte';
  import CustomerSheet from './CustomerSheet.svelte';
  import DiscountDialog from './DiscountDialog.svelte';
  import KotTicket from './KotTicket.svelte';
  import MenuArea, { type MenuLayout } from './MenuArea.svelte';
  import ModifierPanel from './ModifierPanel.svelte';
  import { money, type QuoteView } from './money';
  import OpenOrdersPanel from './OpenOrdersPanel.svelte';
  import OnlineAppDialog from './OnlineAppDialog.svelte';
  import PaymentPanel from '$lib/payment/PaymentPanel.svelte';
  import { planTillEntry, type TillEntry } from './entry';
  import { printElement } from './print';
  import { devicePrinting } from '$lib/print/device-printing.svelte';
  import {
    failureMessage,
    hasCashDrawer,
    kickDrawerOnCash,
    openDrawerAudited,
    printKotOnDevice,
  } from '$lib/print/till';
  import { shortName, type TicketPromotions } from './promotions';
  import RedeemPointsSheet from './RedeemPointsSheet.svelte';
  import { Register, discountKey } from './register.svelte';
  import { posDefersUpdate } from './update-guard';
  import InstallHint from '$lib/pwa/InstallHint.svelte';
  import OfflineBanner from '$lib/offline/OfflineBanner.svelte';
  import { offlineMode } from '$lib/offline/read-only.svelte';
  import { markBoot } from '$lib/local/telemetry';
  import { useFullscreenAvailable } from '$lib/pwa/fullscreen.svelte';
  import { deferUpdatesWhile } from '$lib/pwa/update-guard.svelte';
  import { usePosStock } from './stock.svelte';
  import ShortcutsDialog from './ShortcutsDialog.svelte';
  import SuccessPanel from './SuccessPanel.svelte';
  import TablesPanel from './TablesPanel.svelte';
  import { tenderOptions, type TenderChoice } from './tenders';
  import Ticket from './Ticket.svelte';
  import TillNavSheet from './TillNavSheet.svelte';
  import CallsButton from '$lib/service-calls/CallsButton.svelte';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';

  /**
   * The till (PRD 03; docs/frontend/design/pos.md). Till mode: its own rail,
   * the menu, and the ticket beside it; payment, choices, tables and open
   * orders take the menu's place so the ticket stays in view. Every total
   * is the server quote for the current cart; the order's balance is what
   * gets charged.
   */
  interface Props {
    page: PosPage;
    tenders: readonly ManualTender[];
    /** `?table=<id>` preselects a table and switches to dine-in (POS-FR-28). */
    initialTableId: string | null;
    /** `?addTo=<orderId>` from the order page: start a later round for it (ORD-FR-38). */
    initialRoundOrderId?: string | null;
    nav: ShellNav;
    user: { name: string; email: string; image?: string | null };
    roleLabel: string;
    /** The time clock in the till's top bar (team-brief §6.1). */
    clock?: ClockAccess | null;
    /** The `inventory` feature is on: stock states on tiles (inventory-brief §5.3). */
    stockOn?: boolean;
    /**
     * An order (or a later round) went to the kitchen. The Captain flow
     * (NAT-04) takes the waiter back to the floor from here.
     */
    onSent?: (order: PosOrder, kind: 'order' | 'round') => void;
    /**
     * The page leaves the till after a send (Captain): the "sent" toast then
     * offers no Pay action, which would point at a till that's gone.
     */
    leavesAfterSend?: boolean;
  }

  let {
    page,
    tenders,
    initialTableId,
    initialRoundOrderId = null,
    nav,
    user,
    roleLabel,
    clock = null,
    stockOn = false,
    onSent,
    leavesAfterSend = false,
  }: Props = $props();
  // svelte-ignore state_referenced_locally
  const { businessId, currency, access } = page;
  const stock = usePosStock(
    () => businessId,
    () => stockOn,
  );

  /**
   * Stock says it's out (D5): the till asks once, then the line carries
   * `stockOverride`. `run` is what happens on "Sell anyway".
   */
  let stockConfirm = $state.raw<{ what: string; run: () => void } | null>(null);
  /** Unsent lines on this device when the till is opened for another table or round. */
  let entryConfirm = $state.raw<{ lines: number; entry: TillEntry } | null>(null);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  // svelte-ignore state_referenced_locally
  const register = new Register(page);

  // ── Breakpoints (brief §4) ────────────────────────────────────────────
  const wide = new MediaQuery('min-width: 768px', true);
  const desk = new MediaQuery('min-width: 1024px', true);
  const xl = new MediaQuery('min-width: 1280px', true);
  const coarse = new MediaQuery('pointer: coarse', false);
  let usedKeyboard = $state(false);
  const showKeys = $derived(desk.current && (!coarse.current || usedKeyboard));

  // ── Reads ─────────────────────────────────────────────────────────────
  // Class A (read-layer-brief §3): the raw wire DTO is cached and persisted
  // on this device (projected: no guest contact or name, no cost), and the
  // till's view is parsed in `select`. A warm boot paints from the device
  // while the network refetches.
  const menuQuery = createQuery(() =>
    persisted(
      {
        queryKey: posKeys.menu(businessId),
        queryFn: () => fetchPosMenuRaw(client, businessId),
        select: posMenuSelect(currency),
        staleTime: 30_000,
      },
      queryClient,
    ),
  );
  const favoritesQuery = createQuery(() =>
    persisted(
      {
        queryKey: posKeys.favorites(businessId),
        queryFn: () => fetchFavorites(client, businessId),
        staleTime: 30_000,
      },
      queryClient,
    ),
  );

  type Panel = 'menu' | 'modifiers' | 'payment' | 'success' | 'tables' | 'orders';
  let panel = $state<Panel>('menu');

  const tablesQuery = createQuery(() =>
    persisted(
      {
        queryKey: posKeys.tables(businessId),
        queryFn: () => fetchPosTablesRaw(client, businessId),
        select: posTablesSelect(currency),
        enabled: access.tables && (panel === 'tables' || register.cart.tableId !== null),
        staleTime: 0,
      },
      queryClient,
    ),
  );
  const openOrdersQuery = createQuery(() =>
    persisted(
      {
        queryKey: posKeys.openOrders(businessId),
        queryFn: () => fetchOpenOrdersRaw(client, businessId),
        select: openOrdersSelect,
        enabled: access.openOrders,
        staleTime: 15_000,
        refetchInterval: 60_000,
      },
      queryClient,
    ),
  );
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

  // ── Online apps (Swiggy, Zomato; AG-05) ───────────────────────────────
  let appOpen = $state(false);
  const onlineAppsQuery = createQuery(() => ({
    queryKey: settingsKeys.onlineApps(businessId),
    queryFn: () => fetchOnlineApps(client, businessId),
    enabled: access.sell,
    staleTime: 60_000,
  }));
  const appChannels = $derived(
    onlineAppsQuery.data
      ? onlineAppsQuery.data.channels.filter((c) => c.enabled).map((c) => c.channel)
      : null,
  );
  /** "Online app" is offered while loading, when an app is on, or to a manager who can turn one on. */
  const offerApps = $derived(
    access.sell &&
      ((appChannels === null ? !onlineAppsQuery.isError : appChannels.length > 0) ||
        (onlineAppsQuery.data?.canEdit ?? false)),
  );

  // "Offline · saved 10:42" when the till shows device data (read-layer-brief §5.5).
  const saved = useSavedLabel(
    () => [
      { key: posKeys.menu(businessId), volatile: false, failed: menuQuery.isError },
      ...(access.openOrders
        ? [
            {
              key: posKeys.openOrders(businessId),
              volatile: true,
              failed: openOrdersQuery.isError,
            },
          ]
        : []),
    ],
    () => online,
    () => page.timezone,
  );

  const menu = $derived(menuQuery.data ?? null);
  $effect(() => {
    if (menu) register.resolveAgainst(menu);
  });
  // §10.2: navigation start → the menu grid painted (after this DOM update).
  $effect(() => {
    if (menu) markBoot('boot.pos_menu_visible_ms');
  });
  /** A cold offline start (READ-08): the till shows saved data, read only. */
  const readOnly = $derived(offlineMode.readOnly);

  const favorites = $derived(favoritesQuery.data ?? []);
  const table = $derived(
    (tablesQuery.data ?? []).find((t) => t.id === register.cart.tableId) ?? null,
  );
  const inCart = $derived.by(() => {
    const counts: Record<string, number> = {};
    for (const l of register.cart.lines) {
      counts[l.menuItemId] = (counts[l.menuItemId] ?? 0) + l.quantity;
    }
    return counts;
  });

  // ── Device settings (brief §5.2, §6) ──────────────────────────────────
  let densitySetting = $state<TileDensitySetting>('auto');
  let printKotOnCreate = $state(false);
  let now = $state(Date.now());
  let online = $state(true);
  let offlineLong = $state(false);

  onMount(() => {
    densitySetting = readTileDensity(browserStorage());
    printKotOnCreate = readPrintKotOnCreate(browserStorage());
    // Opened for a table or a round (the Captain floor, the order page): a
    // cart left on this device never moves silently onto another bill.
    const entry: TillEntry = {
      tableId: initialTableId && access.tables ? initialTableId : null,
      roundOrderId: initialRoundOrderId && access.addRounds ? initialRoundOrderId : null,
    };
    const plan = planTillEntry(register.cart, entry);
    if (plan.kind === 'apply') {
      register.reset();
      applyEntry(entry);
    } else if (plan.kind === 'confirm') {
      entryConfirm = { lines: plan.lines, entry };
    } else if (plan.kind === 'blocked') {
      toast.warning('An order is still being placed', {
        description: 'Finish it on the till before starting another.',
      });
    }
    const tickTimer = setInterval(() => (now = Date.now()), 30_000);
    let offlineTimer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      online = navigator.onLine;
      clearTimeout(offlineTimer);
      if (online) offlineLong = false;
      else offlineTimer = setTimeout(() => (offlineLong = true), 10_000);
    };
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      clearInterval(tickTimer);
      clearTimeout(offlineTimer);
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  });

  const density = $derived(menu ? tileDensity(menu, densitySetting) : 'compact');
  const layout = $derived<MenuLayout>(
    !wide.current ? 'list' : !desk.current ? (density === 'photo' ? 'row' : 'compact') : density,
  );

  function setDensity(s: TileDensitySetting) {
    densitySetting = s;
    writeTileDensity(browserStorage(), s);
  }

  // ── Tabs and search ───────────────────────────────────────────────────
  let tab = $state('all');
  let query = $state('');
  let searchRef = $state<HTMLInputElement | null>(null);
  let gridRef = $state<HTMLElement | null>(null);
  /** `3*` then an item adds three (brief §12). */
  let pendingQty = $state<number | null>(null);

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
  /**
   * The cart's subtotal from the server, priced without the discount (a
   * remote approval request is capped on it, BE-NAT-01). The quote that
   * failed on the manager cap has no total, so this asks again.
   */
  async function remoteSubtotal(): Promise<number> {
    if (!menu) throw new Error('The menu is still loading');
    const { discount: _discount, ...body } = quoteBody(register.cart, menu, null);
    const priced = await quoteOrder(client, businessId, body);
    return toApiAmount(priced.pricing.subtotalMinor, currency);
  }

  const approvalToken = $derived(
    register.approval && register.approval.discountKey === discountKey(register.cart.discount)
      ? register.approval.token
      : null,
  );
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
  let lastTaxNote = $state<string | null>(null);
  $effect(() => {
    if (quoteQuery.data) {
      lastPricing = quoteQuery.data.pricing;
      lastTaxNote = quoteQuery.data.taxNote;
    }
  });
  const quoteError = $derived(current && quoteQuery.isError ? quoteQuery.error : null);
  const quoteCode = $derived(quoteError instanceof ApiError ? (quoteError.code ?? null) : null);
  const quote = $derived.by((): QuoteView => {
    if (register.cart.lines.length === 0) return { status: 'empty' };
    if (sendable && 'blocked' in sendable) {
      return { status: 'blocked', message: 'Fix the lines marked above to see the total.' };
    }
    if (quoteError) {
      const message =
        isCouponErrorCode(quoteCode) || isLoyaltyErrorCode(quoteCode)
          ? promotionErrorMessage(quoteError, {
              currency,
              loyalty: offer,
              // The coupon's minimum, from the last bill it was priced on.
              minOrderMinor:
                lastPricing?.coupon && lastPricing.coupon.code === register.cart.couponCode
                  ? lastPricing.coupon.minOrderMinor
                  : null,
            })
          : toPresentedError(quoteError).message;
      return { status: 'error', message, code: quoteCode, retryAfter: null };
    }
    if (current && quoteQuery.isSuccess && !quoteQuery.isFetching) {
      return {
        status: 'ready',
        pricing: quoteQuery.data.pricing,
        taxNote: quoteQuery.data.taxNote,
      };
    }
    return {
      status: 'updating',
      previous: lastPricing,
      taxNote: register.cart.app ? lastTaxNote : null,
    };
  });
  const serverLines = $derived(
    quote.status === 'ready' && quoteQuery.data ? quoteQuery.data.lines : null,
  );

  // ── Coupon and points (customers-brief §5.3; POS only for points, D5) ──
  let couponOpen = $state(false);
  let redeemOpen = $state(false);
  const loyaltySummaryQuery = createQuery(() => ({
    queryKey: loyaltyKeys.summary(businessId, register.cart.customerId ?? ''),
    queryFn: () => fetchLoyaltySummary(client, businessId, register.cart.customerId!),
    enabled: access.loyalty && !!register.cart.customerId && !register.cart.appendTo,
    staleTime: 30_000,
  }));
  const couponsQuery = createQuery(() => ({
    queryKey: couponKeys.applicable(businessId),
    queryFn: () => fetchApplicableCoupons(client, businessId),
    enabled: access.coupons && couponOpen,
    staleTime: 60_000,
  }));
  /**
   * The quote's points offer for the attached customer. Kept from the last
   * quote that had one, so a refused redemption can still say the cap.
   */
  let lastOffer = $state.raw<{ customerId: string; offer: PosQuoteLoyalty } | null>(null);
  $effect(() => {
    const data = quoteQuery.data;
    const customerId = settledBody?.customerId;
    if (data?.loyalty && customerId) lastOffer = { customerId, offer: data.loyalty };
  });
  const offer = $derived(
    access.loyalty && lastOffer && lastOffer.customerId === register.cart.customerId
      ? lastOffer.offer
      : null,
  );
  const promotions = $derived.by((): TicketPromotions | null => {
    const pointsOn = access.loyalty && !!customer && !!register.cart.customerId;
    if (!access.coupons && !pointsOn) return null;
    const summary = loyaltySummaryQuery.data;
    return {
      couponsOn: access.coupons,
      points: pointsOn
        ? {
            shortName: shortName(customer!.name),
            balance: offer?.balance ?? summary?.balance ?? null,
            tierName: summary?.tier?.name ?? null,
            offer,
          }
        : null,
    };
  });

  /**
   * Price the cart with a coupon or points before putting them on it: the
   * server's refusal is shown in the sheet, and the bill only ever carries
   * what the server took. `null` = taken.
   */
  async function tryPromotion(
    patch: CartContextPatch,
    ctx: { minOrderMinor?: bigint | null } = {},
  ): Promise<string | null> {
    if (!menu) return 'The menu is still loading.';
    let body;
    try {
      body = quoteBody(setContext(register.cart, patch), menu, approvalToken);
    } catch (e) {
      if (e instanceof CartNotSendableError) return 'Fix the lines marked on the bill first.';
      throw e;
    }
    try {
      const priced = await quoteOrder(client, businessId, body);
      if (priced.loyalty && body.customerId) {
        lastOffer = { customerId: body.customerId, offer: priced.loyalty };
      }
      return null;
    } catch (error) {
      return promotionErrorMessage(error, { currency, loyalty: offer, ...ctx });
    }
  }

  async function applyCoupon(code: string, coupon: ApplicableCoupon | null) {
    const refusal = await tryPromotion(
      { couponCode: code },
      { minOrderMinor: coupon ? minorFromApi(coupon.minOrderValue, currency) : null },
    );
    if (!refusal) register.setCoupon(code);
    return refusal;
  }

  async function redeemPoints(points: number) {
    const refusal = await tryPromotion({ pointsToRedeem: points });
    if (!refusal) register.setPoints(points);
    return refusal;
  }

  /**
   * A cart line the server refused (`ORDER_ITEM_INVALID`, POS-FR-19): a price
   * that moved refetches the menu and re-quotes; anything else flags that
   * line with what to do.
   */
  let priceNotice = $state<string | null>(null);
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
      priceNotice = 'A price changed on the menu. The order shows the new price.';
      void queryClient.invalidateQueries({ queryKey: posKeys.menu(businessId) });
      return true;
    }
    const group =
      e.groupId && menu
        ? menu.items.flatMap((i) => i.groups).find((g) => g.id === e.groupId)
        : null;
    if (e.lineIndex !== null) {
      register.replace(flagLine(register.cart, e.lineIndex, lineErrorMessage(e, group?.name)));
    }
    if (['item_not_found', 'item_unavailable', 'option_unavailable'].includes(e.reason)) {
      void queryClient.invalidateQueries({ queryKey: posKeys.menu(businessId) });
    }
    return true;
  }
  $effect(() => {
    const e = quoteError;
    if (e && e !== handledError) {
      handledError = e;
      applyLineError(e);
    }
  });

  // ── Tender, create, send, pay ─────────────────────────────────────────
  const tenderTiles = $derived(tenderOptions(tenders));
  let tender = $state<TenderChoice>('cash');
  $effect.pre(() => {
    if (!tenderTiles.some((t) => t.value === tender))
      tender = (tenderTiles[0]?.value ?? 'cash') as TenderChoice;
  });

  let creating = $state(false);
  let createError = $state<string | null>(null);
  let paying = $state.raw<PosOrder | null>(null);
  /**
   * Tables this till just seated. `GET …/tables` is cached for 10 s on the
   * server (BE-46), so the picker could still offer one; they show occupied
   * until the server's list agrees.
   */
  let seatedHere = $state.raw<Record<string, PosOrder>>({});
  const tablesView = $derived(
    tablesQuery.data?.map((t) =>
      seatedHere[t.id] && t.status === 'available'
        ? {
            ...t,
            status: 'occupied',
            session: {
              orderId: seatedHere[t.id]!.id,
              orderNumber: seatedHere[t.id]!.orderNumber,
              startedAt: seatedHere[t.id]!.createdAt || null,
              totalMinor: seatedHere[t.id]!.pricing.totalMinor,
              itemCount: seatedHere[t.id]!.lines.length,
            },
          }
        : t,
    ),
  );
  /** The order being paid came from the ticket (so success clears the ticket). */
  let payingFromCart = $state(false);
  let paidChange = $state<bigint | null>(null);
  let quotedForPay = $state<bigint | null>(null);
  let lastUnpaid = $state.raw<PosOrder | null>(null);
  // This device's printers (app build only; the web build has none).
  devicePrinting.load();
  const drawerHere = $derived(hasCashDrawer(devicePrinting.config));

  /** A manager's "Open drawer": audited first, then the pulse. */
  async function openDrawerNow() {
    try {
      await openDrawerAudited(client, businessId, page.timezone);
      toast.success('Drawer opened', { description: 'Recorded with your name.' });
    } catch (e) {
      toast.error("Couldn't open the drawer", { description: failureMessage(e) });
    }
  }

  /** A cash payment was recorded: kick the drawer (best effort; the sale stands). */
  async function cashTendered() {
    const problem = await kickDrawerOnCash(page.timezone);
    if (problem) toast.error("The drawer didn't open", { description: problem });
  }

  let kotPrinted = $state.raw<string[]>([]);
  let kot = $state.raw<PosKot | null>(null);
  let kotElement = $state<HTMLElement | null>(null);
  let printingKot = $state(false);

  const mode = $derived(
    register.cart.appendTo
      ? 'round'
      : register.cart.orderType === 'dine_in'
        ? 'dine_in'
        : 'takeaway',
  );
  const blockedReason = $derived(
    readOnly
      ? 'Offline, read only. Orders and payments wait for the connection.'
      : offlineLong
        ? 'Offline. Sending and payments wait for the connection.'
        : null,
  );
  const dineInNeedsTable = $derived(mode === 'dine_in' && !register.cart.tableId);

  function refreshRoom() {
    void queryClient.invalidateQueries({ queryKey: posKeys.tables(businessId) });
    void queryClient.invalidateQueries({ queryKey: posKeys.openOrders(businessId) });
  }

  /**
   * The server's own stock gate: an out line not yet confirmed is a 409
   * `ITEM_OUT_OF_STOCK` (`overridable`). Ask, mark the line, run `retry`.
   */
  function applyStockError(failure: unknown, retry: () => void): boolean {
    if (!(failure instanceof ApiError) || failure.status !== 409) return false;
    const e = stockOutFrom(failure.code, failure.details);
    if (!e || e.lineIndex === null) return false;
    const line = register.cart.lines[e.lineIndex];
    if (!line) return false;
    if (!e.overridable) {
      createError = failure.message;
      return true;
    }
    const item = menu?.byId.get(line.menuItemId);
    stockConfirm = {
      what: item ? (outReason(stock.states, item, line) ?? line.name) : line.name,
      run: () => {
        register.replace(overrideLines(register.cart, [line.lineId]));
        retry();
      },
    };
    void queryClient.invalidateQueries({ queryKey: inventoryKeys.stockStates(businessId) });
    return true;
  }

  /** Create the order with one attempt key, resent on retry (POS-FR-32). */
  async function create(retry?: () => void): Promise<PosOrder | null> {
    if (!menu || creating) return null;
    const cart = register.cart;
    let body;
    try {
      buildOrderItems(cart, menu);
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
      return null;
    }
    creating = true;
    createError = null;
    try {
      const { order } = await createOrder(client, businessId, body);
      register.replace({
        ...register.cart,
        attempt: { ...register.cart.attempt!, unresolved: false },
      });
      register.approval = null;
      refreshRoom();
      if (cart.pointsToRedeem && cart.customerId) {
        void invalidateLoyalty(queryClient, businessId, cart.customerId);
      }
      if (cart.couponCode) {
        void queryClient.invalidateQueries({ queryKey: couponKeys.all(businessId) });
      }
      return order;
    } catch (failure) {
      if (outcomeUnknown(failure)) {
        createError =
          "Couldn't confirm the order went through. Retry sends the same order, so it can't be placed twice.";
        return null;
      }
      register.replace({ ...register.cart, attempt: null });
      if (retry && applyStockError(failure, retry)) return null;
      if (applyLineError(failure)) return null;
      if (failure instanceof ApiError && failure.code === 'MANAGER_APPROVAL_EXPIRED') {
        register.approval = null;
        createError = 'The approval expired. Ask the manager again.';
        approvalOpen = true;
        return null;
      }
      createError = toPresentedError(failure).message;
      return null;
    } finally {
      creating = false;
    }
  }

  async function kitchenTicket(orderId: string, quiet = false, order?: PosOrder) {
    if (!access.printKot) return;
    // Only ready-to-serve lines (a water bottle): nothing for the kitchen.
    if (order && !hasKitchenLines(order)) return;
    printingKot = true;
    try {
      const ticket = await printKot(client, businessId, orderId);
      kotPrinted = [...kotPrinted, orderId];
      // This device's kitchen printers first (TAURI-05 / NAT-05); whatever
      // they can't take goes through the browser print, as on the web.
      const native = await printKotOnDevice(ticket, {
        client,
        businessId,
        timezone: page.timezone,
      });
      if (native.fallback) {
        kot = native.fallback;
        await tick();
        printElement(kotElement);
      }
      if (native.problem) toast.error(native.problem);
      else if (!quiet)
        toast.success(
          ticket.isReprint ? 'Kitchen ticket reprinted' : 'Kitchen ticket sent to print',
        );
    } catch (e) {
      toast.error("Couldn't print the kitchen ticket", {
        description: toPresentedError(e).message,
      });
    } finally {
      printingKot = false;
    }
  }

  function ready(): boolean {
    if (register.cart.lines.length === 0 || blockedReason) return false;
    return quote.status === 'ready' || register.locked;
  }

  /** Dine-in: create, seat the table (the server does it), print the KOT, clear. */
  async function send() {
    if (!menu || !ready()) return;
    if (mode === 'round') return void sendRound();
    if (dineInNeedsTable) {
      openPanel('tables');
      return;
    }
    const tableName = table?.name ?? null;
    const tableId = register.cart.tableId;
    const order = await create(() => void send());
    if (!order) return;
    if (tableId) seatedHere = { ...seatedHere, [tableId]: order };
    const forKitchen = hasKitchenLines(order);
    await kitchenTicket(order.id, true, order);
    register.reset();
    sheetOpen = false;
    toast.success(`Order ${callNumber(order)} sent${tableName ? ` · ${tableName}` : ''}`, {
      description: !forKitchen
        ? 'Ready to serve. Nothing goes to the kitchen.'
        : access.printKot
          ? 'The kitchen ticket is printing.'
          : undefined,
      ...(access.pay && !leavesAfterSend
        ? { action: { label: 'Pay', onClick: () => void openPay(order.id) } }
        : {}),
    });
    lastUnpaid = order;
    focusSearch();
    onSent?.(order, 'order');
  }

  /** A later round for an open order (`POST …/orders/:id/items`). */
  async function sendRound() {
    const round = register.cart.appendTo;
    if (!menu || !round || creating) return;
    let items;
    try {
      items = buildOrderItems(register.cart, menu);
    } catch (e) {
      createError = e instanceof Error ? e.message : String(e);
      return;
    }
    creating = true;
    createError = null;
    try {
      const order = await addItemsToOrder(client, businessId, round.orderId, items);
      await kitchenTicket(order.id, true, order);
      register.reset();
      sheetOpen = false;
      refreshRoom();
      toast.success(`Added to order ${callNumber(order)}`, {
        description: `${money(order.balanceDueMinor, order.currency)} now due.`,
      });
      focusSearch();
      onSent?.(order, 'round');
    } catch (failure) {
      if (applyStockError(failure, () => void sendRound())) return;
      if (!applyLineError(failure)) createError = toPresentedError(failure).message;
    } finally {
      creating = false;
    }
  }

  /** Charge: create (or reuse the order this cart already made), then pay in place. */
  async function charge() {
    if (!menu || !ready() || paying) return;
    if (dineInNeedsTable) {
      openPanel('tables');
      return;
    }
    if (!access.pay) return void send();
    quotedForPay = quote.status === 'ready' ? quote.pricing.totalMinor : null;
    const seatedId = register.cart.tableId;
    const order = await create(() => void charge());
    if (!order) return;
    if (seatedId) seatedHere = { ...seatedHere, [seatedId]: order };
    // An app order always goes to the kitchen: the rider is on the way.
    if (mode === 'takeaway' && (printKotOnCreate || order.channel)) {
      void kitchenTicket(order.id, true, order);
    }
    sheetOpen = false;
    if (order.balanceDueMinor <= 0n) {
      paying = order;
      payingFromCart = true;
      paidChange = null;
      panel = 'success';
      return;
    }
    paying = order;
    payingFromCart = true;
    panel = 'payment';
  }

  async function openPay(orderId: string) {
    if (paying) return;
    try {
      const fresh = await fetchPosOrder(client, businessId, orderId);
      if (fresh.balanceDueMinor <= 0n) {
        toast.info(`Order ${callNumber(fresh)} is already paid`);
        return;
      }
      quotedForPay = null;
      paying = fresh;
      payingFromCart = false;
      sheetOpen = false;
      panel = 'payment';
    } catch (e) {
      toast.error("Couldn't open that order", { description: toPresentedError(e).message });
    }
  }

  function payLater(order: PosOrder) {
    const fromCart = payingFromCart;
    paying = null;
    panel = 'menu';
    if (fromCart) register.reset();
    refreshRoom();
    if (order.balanceDueMinor > 0n) {
      lastUnpaid = order;
      toast.info(`Order ${callNumber(order)} saved unpaid`, {
        description: `${money(order.balanceDueMinor, order.currency)} due. F8 takes payment.`,
        action: { label: 'Pay', onClick: () => void openPay(order.id) },
      });
    }
    focusSearch();
  }

  function paid(order: PosOrder, change: bigint | null) {
    paying = order;
    paidChange = change;
    lastUnpaid = null;
    panel = 'success';
    refreshRoom();
  }

  /** Start the next order from the success state (POS-FR-15). */
  function startNext() {
    if (payingFromCart) register.reset();
    paying = null;
    paidChange = null;
    payingFromCart = false;
    panel = 'menu';
  }

  // ── Lines ─────────────────────────────────────────────────────────────
  let picking = $state.raw<{ item: PosItem; line: CartLine | null; focusNote: boolean } | null>(
    null,
  );

  function takeQty(): number {
    const q = pendingQty ?? 1;
    pendingQty = null;
    return q;
  }

  function pick(item: PosItem) {
    if (panel === 'success') startNext();
    if (register.locked || paying || readOnly) return;
    if (!item.isAvailable) {
      toast.warning(`${item.name} is sold out`);
      return;
    }
    if (needsChoices(item)) {
      picking = { item, line: null, focusNote: false };
      panel = 'modifiers';
      return;
    }
    add(item, defaultChoices(item), takeQty());
  }

  function add(item: PosItem, choices: LineChoices, quantity: number, overridden = false) {
    if (!menu) return;
    const what = overridden ? null : outReason(stock.states, item, choices);
    if (what) {
      stockConfirm = { what, run: () => add(item, choices, quantity, true) };
      return;
    }
    if (panel === 'success') startNext();
    const r = register.add(item, choices, menu, quantity);
    if (r.ok && overridden) register.replace(overrideLines(register.cart, [r.lineId]));
    if (!r.ok) {
      toast.warning(
        r.reason === 'full'
          ? 'An order can have 200 lines at most'
          : r.reason === 'unavailable'
            ? `${item.name} is sold out`
            : r.reason === 'locked'
              ? 'Finish checking the last order first'
              : 'Choose the required options first',
      );
    } else if ('vibrate' in navigator && coarse.current) {
      navigator.vibrate?.(10);
    }
  }

  /** The phone list's inline stepper on a plain item. */
  function step(item: PosItem, delta: number) {
    const line = register.cart.lines.find((l) => l.menuItemId === item.id && !l.issue);
    if (!line) return add(item, defaultChoices(item), 1);
    if (line.quantity + delta <= 0) remove(line.lineId);
    else register.setQuantity(line.lineId, line.quantity + delta);
  }

  function submitChoices(choices: LineChoices, quantity: number) {
    if (!picking || !menu) return;
    const { item, line } = picking;
    if (line) {
      register.editLine(line.lineId, item, choices, menu);
      if (quantity !== line.quantity) register.setQuantity(line.lineId, quantity);
    } else {
      add(item, choices, quantity * (pendingQty ?? 1));
      pendingQty = null;
    }
    closePicker();
  }

  function closePicker() {
    picking = null;
    if (panel === 'modifiers') panel = 'menu';
    focusSearch();
  }

  function edit(line: CartLine, focusNote = false) {
    const item = menu?.byId.get(line.menuItemId);
    if (!item) return;
    sheetOpen = false;
    picking = { item, line, focusNote };
    panel = 'modifiers';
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

  // ── Panels and overlays ───────────────────────────────────────────────
  let customerOpen = $state(false);
  let discountOpen = $state(false);
  let approvalOpen = $state(false);
  let helpOpen = $state(false);
  let navOpen = $state(false);
  let sheetOpen = $state(false);

  function openPanel(p: 'tables' | 'orders') {
    if (paying) return;
    picking = null;
    sheetOpen = false;
    panel = panel === p ? 'menu' : p;
    if (p === 'orders') void openOrdersQuery.refetch();
  }

  function closePanel() {
    if (panel === 'modifiers') return closePicker();
    if (panel === 'success') return startNext();
    if (panel === 'payment' && paying) return payLater(paying);
    panel = 'menu';
    focusSearch();
  }

  function focusSearch() {
    if (wide.current) queueMicrotask(() => searchRef?.focus());
  }

  /** Apply a `?table=` / `?addTo=` entry to an empty cart. */
  function applyEntry(entry: TillEntry) {
    if (entry.tableId) register.setTable(entry.tableId);
    if (entry.roundOrderId) {
      void fetchPosOrder(client, businessId, entry.roundOrderId)
        .then((o) =>
          startRound({ id: o.id, orderNumber: o.orderNumber, tableNumber: o.tableNumber }),
        )
        .catch(() => toast.error("Couldn't open that order to add items"));
    }
  }

  function startRound(order: { id: string; orderNumber: string; tableNumber: string | null }) {
    if (register.cart.lines.length > 0 && !register.cart.appendTo) {
      toast.warning('Send or clear the order on the till first');
      return;
    }
    register.startRound(order);
    panel = 'menu';
    focusSearch();
  }

  function pickTable(t: PosTable) {
    register.setTable(t.id);
    panel = 'menu';
    focusSearch();
  }

  const dialogOpen = $derived(
    customerOpen ||
      discountOpen ||
      couponOpen ||
      redeemOpen ||
      approvalOpen ||
      helpOpen ||
      navOpen ||
      confirmClear,
  );
  // Phones: a dialog opened from the order sheet would sit under it; step the
  // sheet aside while the dialog is open and bring it back after.
  let sheetReturn = false;
  $effect(() => {
    if (dialogOpen && sheetOpen && !navOpen && !helpOpen) {
      sheetOpen = false;
      sheetReturn = true;
    } else if (!dialogOpen && sheetReturn) {
      sheetReturn = false;
      if (panel === 'menu' && register.cart.lines.length > 0) sheetOpen = true;
    }
  });
  // The phone order sheet still takes the till's F-keys; dialogs over it don't.
  const overlay = $derived(dialogOpen || sheetOpen);

  // ── Keyboard and scanner (brief §12) ──────────────────────────────────
  let scan = { buffer: '', last: 0 };

  function isTextField(el: EventTarget | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
  }

  function primary() {
    if (mode === 'takeaway') void charge();
    else void send();
  }

  function onKeydown(event: KeyboardEvent) {
    usedKeyboard = true;
    if (/^F\d{1,2}$/.test(event.key)) {
      const run: Record<string, () => void> = {
        F1: () => (helpOpen = true),
        F2: () => {
          if (panel !== 'menu' && panel !== 'success') closePanel();
          if (panel === 'success') startNext();
          sheetOpen = false;
          void tick().then(() => {
            searchRef?.focus();
            searchRef?.select();
          });
        },
        F3: () => panel === 'menu' && cycleTab(event.shiftKey ? -1 : 1),
        F4: () => access.tables && openPanel('tables'),
        F6: () => access.openOrders && openPanel('orders'),
        F7: () => mode === 'dine_in' && void charge(),
        F8: () => lastUnpaid && void openPay(lastUnpaid.id),
        F9: () =>
          register.cart.lines.length > 0 &&
          !register.locked &&
          !paying &&
          !register.cart.appendTo &&
          (discountOpen = true),
        F10: () => !event.shiftKey && !paying && primary(),
      };
      const handler = run[event.key];
      // F5 and the browser's own keys pass through.
      if (!handler || (dialogOpen && event.key !== 'F1')) return;
      if (panel === 'payment' && event.key !== 'F1') return;
      event.preventDefault();
      handler();
      return;
    }
    if (overlay || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape' && !isTextField(event.target)) {
      if (panel === 'tables' || panel === 'orders') {
        event.preventDefault();
        closePanel();
      } else if (register.selected) {
        register.select(null);
      }
      return;
    }
    if (isTextField(event.target) || panel === 'payment' || panel === 'modifiers') return;
    if (event.key === '?') {
      event.preventDefault();
      helpOpen = true;
      return;
    }
    if (
      panel === 'success' &&
      event.key === 'Enter' &&
      !(event.target instanceof HTMLButtonElement)
    ) {
      event.preventDefault();
      startNext();
      return;
    }
    const nowMs = performance.now();
    if (event.key === 'Enter') {
      if (scan.buffer.length >= 4 && nowMs - scan.last < 100) {
        event.preventDefault();
        scanned(scan.buffer);
      }
      scan = { buffer: '', last: 0 };
      return;
    }
    if (event.key === '*' && /^\d{1,3}$/.test(scan.buffer)) {
      event.preventDefault();
      const n = Number(scan.buffer);
      pendingQty = n >= 1 ? Math.min(n, 999) : null;
      scan = { buffer: '', last: 0 };
      return;
    }
    if (event.key.length === 1) {
      // Typed digits for a quantity are slow; a scanner is fast. Keep both.
      scan = {
        buffer: nowMs - scan.last < 1500 ? scan.buffer + event.key : event.key,
        last: nowMs,
      };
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

  // ── Notices (one at a time, brief §6) ─────────────────────────────────
  type NoticeKind = 'lock' | 'manager' | 'menu' | 'price' | 'error' | 'table' | 'approved' | null;
  const noticeKind = $derived.by((): NoticeKind => {
    if (register.locked && createError) return 'lock';
    if (quoteCode === 'DISCOUNT_REQUIRES_MANAGER') return 'manager';
    if (register.notices.length > 0) return 'menu';
    if (priceNotice) return 'price';
    if (createError) return 'error';
    if (dineInNeedsTable && register.cart.lines.length > 0) return 'table';
    if (register.approval && approvalToken) return 'approved';
    return null;
  });

  const count = $derived(register.cart.lines.reduce((n, l) => n + l.quantity, 0));
  const total = $derived(
    quote.status === 'ready' ? money(quote.pricing.totalMinor, currency) : null,
  );
  const payingLabel = $derived(
    paying
      ? panel === 'success'
        ? `Paid · order ${callNumber(paying)}`
        : `Paying order ${callNumber(paying)}`
      : null,
  );
  const dateLabel = $derived(
    new Intl.DateTimeFormat('en-IN', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: page.timezone,
    }).format(now),
  );
  const openCount = $derived(openOrdersQuery.data?.length ?? 0);
  const tillHref = $derived(`${page.tenant}/pos`);

  const railItems = $derived<TillRailItem[]>([
    {
      id: 'till',
      label: 'Till',
      icon: 'pos',
      active: panel !== 'tables' && panel !== 'orders',
      onSelect: () => (panel === 'tables' || panel === 'orders' ? closePanel() : undefined),
    },
    ...(access.tables
      ? [
          {
            id: 'tables',
            label: 'Tables',
            icon: 'tables' as const,
            shortcut: 'F4',
            active: panel === 'tables',
            disabled: !!paying,
            onSelect: () => openPanel('tables'),
          },
        ]
      : []),
    ...(access.openOrders
      ? [
          {
            id: 'orders',
            label: 'Open orders',
            icon: 'open-orders' as const,
            shortcut: 'F6',
            badge: openCount || null,
            active: panel === 'orders',
            disabled: !!paying,
            onSelect: () => openPanel('orders'),
          },
        ]
      : []),
  ]);
  const railFooter = $derived<TillRailItem[]>([
    {
      id: 'keys',
      label: 'Shortcuts',
      icon: 'keyboard',
      shortcut: '?',
      onSelect: () => (helpOpen = true),
    },
    { id: 'menu', label: 'Menu', icon: 'drag', onSelect: () => (navOpen = true) },
  ]);

  // An update reload waits for the sale (pwa-brief §5.2): a ticket, an open
  // payment, or (once FND §10 lands) an offline replay.
  deferUpdatesWhile(() =>
    posDefersUpdate({
      cartLines: register.cart.lines.length,
      paymentOpen: paying !== null || panel === 'payment',
      syncing: false,
    }),
  );
  const canFullscreen = useFullscreenAvailable();

  async function fullScreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      toast.info('Full screen is not available here');
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#snippet viewMenu()}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <IconButton
          {...props}
          label="View options"
          icon="columns"
          variant="ghost"
          class="shrink-0"
        />
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end" class="min-w-60">
      <DropdownMenu.Group>
        <DropdownMenu.GroupHeading>Tiles on this device</DropdownMenu.GroupHeading>
        {#each [['auto', 'Automatic'], ['photo', 'Photos'], ['compact', 'Compact']] as const as [value, label] (value)}
          <DropdownMenu.Item onSelect={() => setDensity(value)}>
            <Icon
              name="check"
              class={densitySetting === value ? 'opacity-100' : 'opacity-0'}
            />{label}
          </DropdownMenu.Item>
        {/each}
      </DropdownMenu.Group>
      {#if access.printKot}
        <DropdownMenu.Separator />
        <DropdownMenu.CheckboxItem
          checked={printKotOnCreate}
          onCheckedChange={(v) => {
            printKotOnCreate = v;
            writePrintKotOnCreate(browserStorage(), v);
          }}
        >
          Print KOT when a takeaway is charged
        </DropdownMenu.CheckboxItem>
      {/if}
      {#if canFullscreen.current}
        <DropdownMenu.Separator />
        <DropdownMenu.Item onSelect={fullScreen}
          ><Icon name="fullscreen" />Full screen</DropdownMenu.Item
        >
      {/if}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/snippet}

{#snippet notice()}
  {#if noticeKind === 'lock'}
    <Alert tone="warning" title="Checking the last order" role="alert">{createError}</Alert>
  {:else if noticeKind === 'manager'}
    <div class="flex flex-col gap-2" role="alert">
      <p class="text-sm text-foreground">
        {#if register.cart.discount?.type === 'percentage'}{Number(register.cart.discount.value)}%
          is over your {STAFF_MAX_DISCOUNT_PERCENT}% limit.{:else}This discount is over your limit.{/if}
      </p>
      <div class="grid auto-cols-fr grid-flow-col gap-2">
        {#if access.managerApproval}
          <Button class="h-12 px-2" onclick={() => (approvalOpen = true)}
            >{access.remoteApproval ? 'Ask a manager' : 'Manager PIN'}</Button
          >
        {/if}
        <Button
          variant="outline"
          class="h-12 px-2"
          onclick={() =>
            register.setDiscount({ type: 'percentage', value: String(STAFF_MAX_DISCOUNT_PERCENT) })}
          >Set to {STAFF_MAX_DISCOUNT_PERCENT}%</Button
        >
        <Button variant="outline" class="h-12 px-2" onclick={() => register.setDiscount(null)}
          >Remove</Button
        >
      </div>
    </div>
  {:else if noticeKind === 'menu'}
    <Alert tone="info" title="The menu changed" role="status">
      <ul class="flex flex-col gap-0.5">
        {#each register.notices as n, i (i)}
          <li>
            {#if n.kind === 'removed'}{n.name} came off: it's {n.reason === 'gone'
                ? 'no longer on the menu'
                : 'sold out'}.
            {:else if n.kind === 'choose-again'}{n.name}: an option changed, choose again.
            {:else}{n.name}: price changed {money(n.fromMinor, currency)} → {money(
                n.toMinor,
                currency,
              )}.{/if}
          </li>
        {/each}
      </ul>
      {#snippet actions()}<Button
          variant="ghost"
          size="sm"
          onclick={() => register.dismissNotices()}>Got it</Button
        >{/snippet}
    </Alert>
  {:else if noticeKind === 'price'}
    <Alert tone="info" role="status">
      {priceNotice}
      {#snippet actions()}<Button variant="ghost" size="sm" onclick={() => (priceNotice = null)}
          >Got it</Button
        >{/snippet}
    </Alert>
  {:else if noticeKind === 'error'}
    <Alert tone="destructive" role="alert">
      {createError}
      {#snippet actions()}<Button variant="ghost" size="sm" onclick={() => (createError = null)}
          >Dismiss</Button
        >{/snippet}
    </Alert>
  {:else if noticeKind === 'table'}
    <p class="flex items-center gap-2 text-sm text-muted-foreground">
      <Icon name="tables" size={16} />Choose a table to send a dine-in order.
    </p>
  {:else if noticeKind === 'approved'}
    <p class="flex items-center gap-1.5 text-sm text-muted-foreground">
      <Icon name="check-circle" size={16} class="text-success" />Discount approved by {register
        .approval?.approverName}
    </p>
  {/if}
{/snippet}

{#snippet ticket(variant: 'panel' | 'sheet')}
  {#if menu}
    <Ticket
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
      selected={register.selected}
      justAdded={register.justAdded}
      locked={register.locked || readOnly}
      {payingLabel}
      paid={panel === 'success' && !!paying}
      orderNumber={paying?.orderNumber ?? null}
      busy={creating}
      {blockedReason}
      tenders={tenderTiles}
      {tender}
      canPay={access.pay}
      thumbnails={density === 'photo' && desk.current}
      narrow={!xl.current}
      {showKeys}
      {variant}
      {notice}
      onDone={() => (sheetOpen = false)}
      onOrderType={(t) => register.setOrderType(t)}
      onOnlineApp={offerApps ? () => (appOpen = true) : null}
      onTable={() => openPanel('tables')}
      onCustomer={() => (customerOpen = true)}
      onSelect={(id) => register.select(id)}
      onQuantity={(id, q) => register.setQuantity(id, q)}
      onRemove={remove}
      onEdit={edit}
      onDiscount={() => (discountOpen = true)}
      {promotions}
      onCoupon={() => (couponOpen = true)}
      onRemoveCoupon={() => register.setCoupon(null)}
      onRedeem={() => (redeemOpen = true)}
      onRemovePoints={() => register.setPoints(null)}
      onRetryQuote={() => quoteQuery.refetch()}
      onClear={() => (confirmClear = true)}
      onPriority={(p) => register.setPriority(p)}
      onTender={(t) => (tender = t as TenderChoice)}
      onSend={send}
      onCharge={charge}
    />
  {/if}
{/snippet}

{#snippet panelBody()}
  {#if panel === 'modifiers' && picking}
    {#key picking}
      <ModifierPanel
        item={picking.item}
        {currency}
        initial={picking.line}
        initialQuantity={picking.line?.quantity ?? 1}
        focusNote={picking.focusNote}
        onSubmit={submitChoices}
        onBack={closePicker}
        optionOut={(id) => optionStock(stock.states, picking!.item.id, id)?.state === 'out'}
      />
    {/key}
  {:else if panel === 'payment' && paying}
    {#key paying.id}
      <PaymentPanel
        order={paying}
        {businessId}
        {tenders}
        initialTender={tender}
        upiQr={access.upiQr}
        businessName={page.businessName}
        quotedTotalMinor={quotedForPay}
        tenant={page.tenant}
        timezone={page.timezone}
        {showKeys}
        onUpdate={(o) => (paying = o)}
        onCashTendered={cashTendered}
        onPaid={paid}
        onPayLater={payLater}
      />
    {/key}
  {:else if panel === 'success' && paying}
    <SuccessPanel
      order={paying}
      {businessId}
      changeMinor={paidChange}
      customer={payingFromCart ? customer : null}
      timezone={page.timezone}
      canSend={access.sendReceipt}
      canPrintKot={access.printKot && paying.orderType !== 'dine_in'}
      kotPrinted={kotPrinted.includes(paying.id)}
      {printingKot}
      {showKeys}
      onPrintKot={() => paying && kitchenTicket(paying.id)}
      onNewOrder={startNext}
    />
  {:else if panel === 'tables'}
    <TablesPanel
      tables={tablesView}
      loading={tablesQuery.isFetching}
      error={tablesQuery.isError ? tablesQuery.error : null}
      {currency}
      selectedId={register.cart.tableId}
      warnAfter={60}
      canPick={!register.cart.appendTo && access.orderTypes.includes('dine_in') && !readOnly}
      canAddRound={access.addRounds && !readOnly}
      canPrintKot={access.printKot && !readOnly}
      canPay={!readOnly}
      {now}
      onRetry={() => tablesQuery.refetch()}
      onPick={pickTable}
      onPay={(id) => void openPay(id)}
      onKot={(id) => void kitchenTicket(id)}
      onRound={(t) =>
        t.session &&
        startRound({
          id: t.session.orderId,
          orderNumber: t.session.orderNumber,
          tableNumber: t.number,
        })}
      onClose={closePanel}
    />
  {:else if panel === 'orders'}
    <OpenOrdersPanel
      orders={openOrdersQuery.data}
      loading={openOrdersQuery.isFetching}
      error={openOrdersQuery.isError ? openOrdersQuery.error : null}
      {now}
      tenant={page.tenant}
      canAddRound={access.addRounds && !readOnly}
      canPrintKot={access.printKot && !readOnly}
      canPay={!readOnly}
      onRetry={() => openOrdersQuery.refetch()}
      onPay={(id) => void openPay(id)}
      onKot={(id) => void kitchenTicket(id)}
      onRound={(o) => startRound(o)}
      onClose={closePanel}
    />
  {/if}
{/snippet}

{#snippet searchBox(cls: string)}
  <div class={cn('relative min-w-0', cls)}>
    <Icon
      name="search"
      class="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-muted-foreground"
    />
    <Input
      bind:ref={searchRef}
      type="search"
      value={query}
      oninput={(e) => {
        query = e.currentTarget.value;
        if (panel === 'success') startNext();
        if (panel === 'tables' || panel === 'orders') panel = 'menu';
      }}
      onfocus={() => panel === 'success' && startNext()}
      onkeydown={(e) => {
        if (e.key === 'Enter' && menu) {
          e.preventDefault();
          const first = query.trim()
            ? menu.items.find(
                (i) =>
                  i.isAvailable &&
                  i.name.toLowerCase().includes(query.trim().toLowerCase().split(/\s+/)[0] ?? ''),
              )
            : null;
          const exact = menu.items.find((i) => i.barcode === query.trim());
          const hit = exact ?? first;
          if (hit) {
            pick(hit);
            query = '';
          }
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          gridRef?.querySelector<HTMLElement>('[data-tile-button]')?.focus();
        } else if (e.key === 'Escape' && query) {
          e.preventDefault();
          query = '';
        }
      }}
      aria-label="Search the menu"
      aria-keyshortcuts="F2"
      placeholder={desk.current || !wide.current
        ? 'Search items or scan a barcode'
        : 'Search or scan'}
      autocomplete="off"
      enterkeyhint="go"
      class={cn(
        'h-12 rounded-full border-transparent bg-card pl-11 text-base shadow-xs ring-1 ring-border/60 focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-primary/30 focus-visible:outline-0',
        showKeys ? 'pr-14' : 'pr-3',
        pendingQty && 'pl-20',
      )}
    />
    {#if pendingQty}
      <span
        class="pointer-events-none absolute top-1/2 left-10 -translate-y-1/2 rounded-md bg-primary px-1.5 text-sm font-semibold text-primary-foreground tabular-nums"
        >{pendingQty}×</span
      >
    {/if}
    {#if showKeys}<Kbd class="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2"
        >F2</Kbd
      >{/if}
  </div>
{/snippet}

<div class="flex h-dvh min-h-0 w-full overflow-hidden bg-canvas">
  {#if desk.current}
    <TillRail items={railItems} footer={railFooter} label="Till">
      {#snippet brand()}
        <BusinessMark
          name={page.businessName}
          logo={page.businessLogo}
          class="size-10 rounded-xl text-base"
        />
      {/snippet}
    </TillRail>
  {/if}

  <!-- Menu side: top bar, then the menu or the panel in its place. -->
  <div class="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
    <header
      class={cn(
        'flex shrink-0 items-center gap-3 px-4 md:h-[4.5rem] md:px-6',
        wide.current ? '' : 'h-14',
      )}
    >
      {#if !desk.current}
        <IconButton
          label="Open menu"
          icon="drag"
          class="-ml-2 shrink-0"
          aria-expanded={navOpen}
          onclick={() => (navOpen = true)}
        />
      {/if}
      {#if wide.current}
        {@render searchBox('max-w-[30rem] flex-1')}
      {:else}
        <span class="flex min-w-0 flex-1 items-center gap-2.5">
          <BusinessMark name={page.businessName} logo={page.businessLogo} size="sm" />
          <span class="min-w-0 truncate text-base font-semibold text-foreground"
            >{page.businessName}</span
          >
        </span>
      {/if}
      <div class="ml-auto flex shrink-0 items-center gap-3">
        <CallsButton />
        {#if clock?.enabled}
          <ClockControl
            businessId={page.businessId}
            timezone={page.timezone}
            access={clock}
            showRecent={clock.history}
            variant="till"
          />
        {/if}
        {#if desk.current || !online || saved.current}
          {@const healthy = online && !saved.current}
          <span
            class={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium',
              healthy
                ? 'bg-success-soft text-success-soft-foreground'
                : 'bg-warning-soft text-warning-soft-foreground',
            )}
            role="status"
          >
            <span
              class={cn('size-1.5 rounded-full', healthy ? 'bg-success' : 'bg-warning')}
              aria-hidden="true"
            ></span>
            {saved.current?.text ?? (online ? 'Online' : 'Offline')}
          </span>
        {/if}
        {#if desk.current}
          <span class="flex flex-col items-end leading-tight">
            <span class="text-sm font-semibold text-foreground">{user.name}</span>
            <span class="text-xs text-muted-foreground">{roleLabel} · {dateLabel}</span>
          </span>
        {/if}
        <UserMenu {user} {roleLabel} compact={desk.current || !wide.current ? true : !xl.current} />
      </div>
    </header>
    {#if readOnly}
      <OfflineBanner touch />
    {:else if offlineLong}
      <div
        class="shrink-0 border-b bg-warning-soft px-5 py-2.5 text-sm text-warning-soft-foreground"
        role="status"
      >
        <Icon name="wifi-off" size={16} class="mr-1.5 inline" />Offline. You can build the order.
        Sending and payments wait for the connection.
      </div>
    {/if}
    {#if saved.current?.note && !offlineLong && !readOnly}
      <p
        class="shrink-0 border-b bg-warning-soft px-5 py-2.5 text-sm text-warning-soft-foreground"
        role="status"
      >
        <Icon name="info" size={16} class="mr-1.5 inline" />{saved.current.note}
      </p>
    {/if}

    <!-- One-time install hint (pwa-brief §5.1): never over an open sale. -->
    <InstallHint
      size="touch"
      suppress={register.cart.lines.length > 0 || panel !== 'menu'}
      class="mx-4 mt-3 shrink-0 md:mx-6"
    />

    {#if wide.current && panel !== 'menu'}
      <div class="min-h-0 flex-1">{@render panelBody()}</div>
    {:else}
      <div class="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-28 md:px-6 md:pt-2 md:pb-8">
        {#if !wide.current}
          <div class="mb-3">{@render searchBox('w-full')}</div>
        {/if}
        {#if menuQuery.isError && !menu}
          <ErrorState
            title="Couldn't load the menu"
            message={toPresentedError(menuQuery.error).message}
            onRetry={() => menuQuery.refetch()}
            retrying={menuQuery.isFetching}
            class="items-start text-left"
          />
        {:else if !menu}
          <div class="flex flex-col gap-4" aria-busy="true">
            <span class="sr-only">Loading the menu…</span>
            <div class="flex gap-2">
              {#each [24, 20, 22, 18, 26] as w, i (i)}<Skeleton
                  class={cn('shrink-0', xl.current ? 'h-20 w-24 rounded-2xl' : 'h-12 rounded-full')}
                  style={xl.current ? undefined : `width: ${w * 0.25}rem`}
                />{/each}
            </div>
            <div
              class={cn(
                'grid gap-4',
                wide.current ? 'grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]' : 'grid-cols-1',
              )}
            >
              {#each Array.from({ length: wide.current ? 8 : 6 }, (_, i) => i) as i (i)}
                <Skeleton class={wide.current ? 'h-56 rounded-2xl' : 'h-16 rounded-xl'} />
              {/each}
            </div>
          </div>
        {:else if menu.items.length === 0}
          <EmptyState
            align="start"
            icon="menu"
            title="No items in this menu"
            description={access.editLayout
              ? 'Add items to the menu and they show up here, in the POS sections you set.'
              : 'A manager adds items to the menu; they show up here.'}
          >
            {#snippet actions()}
              {#if access.editLayout}<Button href="{page.tenant}/menu/items/new">Add an item</Button
                >{/if}
            {/snippet}
          </EmptyState>
        {:else}
          <MenuArea
            {menu}
            {favorites}
            {inCart}
            {tab}
            {query}
            {layout}
            bigChips={xl.current}
            canFavorite={access.favorites}
            canToggleAvailability={access.toggleAvailability}
            {viewMenu}
            bind:gridRef
            onTab={(k) => (tab = k)}
            onPick={pick}
            onAddSimple={(item, choices, qty) => add(item, choices, qty * takeQty())}
            onStep={step}
            onFavorite={favorite}
            onToggleAvailability={toggleAvailability}
            stockOf={(id) => tileStock(stock.states, id)}
          />
        {/if}
      </div>
    {/if}
  </div>

  {#if wide.current}
    <aside
      class="relative z-10 flex w-[21rem] shrink-0 flex-col shadow-md lg:w-[22.5rem] xl:w-[25rem]"
      aria-label="Order"
    >
      {#if menu}
        {@render ticket('panel')}
      {:else}
        <div class="flex h-full flex-col gap-3 border-l bg-card p-4" aria-hidden="true">
          <Skeleton class="h-6 w-32" />
          <div class="flex gap-2">
            <Skeleton class="h-12 flex-1" /><Skeleton class="h-12 flex-1" />
          </div>
          <div class="mt-auto flex flex-col gap-2">
            <Skeleton class="h-16 w-full" /><Skeleton class="h-14 w-full" />
          </div>
        </div>
      {/if}
    </aside>
  {/if}
</div>

<!-- Phones: a bottom bar with the total and the action; the ticket and panels are full-height sheets. -->
{#if !wide.current && menu}
  <div
    class="fixed inset-x-0 bottom-0 z-30 flex items-center gap-3 rounded-t-3xl bg-card px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-lg ring-1 ring-border/60"
  >
    <Button
      variant="ghost"
      class="h-14 min-w-0 flex-1 justify-start gap-3 rounded-2xl px-2 text-left"
      onclick={() => (sheetOpen = true)}
      aria-haspopup="dialog"
    >
      <span
        class="relative flex size-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary"
        aria-hidden="true"
      >
        <Icon name="cart" variant="duotone" size={24} />
        {#if count > 0}<span
            class="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[0.6875rem] font-bold text-primary-foreground tabular-nums ring-2 ring-card"
            >{count}</span
          >{/if}
      </span>
      <span class="flex min-w-0 flex-col">
        <span class="text-xs font-normal text-muted-foreground"
          >{count === 0
            ? 'No items yet'
            : `${count} ${count === 1 ? 'item' : 'items'} · view order`}</span
        >
        <span class="text-lg leading-6 font-bold text-foreground tabular-nums"
          >{count === 0 ? '—' : quote.status === 'ready' ? total : 'Updating…'}</span
        >
      </span>
    </Button>
    <Button
      class="h-14 shrink-0 rounded-2xl px-5 text-base font-semibold shadow-sm disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
      disabled={!ready() || !!paying}
      onclick={primary}
    >
      {creating
        ? 'Sending…'
        : mode === 'takeaway'
          ? 'Charge'
          : mode === 'round'
            ? 'Send round'
            : 'Send to kitchen'}
    </Button>
  </div>
  <Sheet.Root open={sheetOpen} onOpenChange={(o) => (sheetOpen = o)}>
    <Sheet.Content side="bottom" class="h-[calc(100dvh-0.5rem)] gap-0 p-0" showClose={false}>
      <Sheet.Title class="sr-only">Order</Sheet.Title>
      {@render ticket('sheet')}
    </Sheet.Content>
  </Sheet.Root>
  <Sheet.Root
    open={panel !== 'menu'}
    onOpenChange={(o) => {
      if (!o) closePanel();
    }}
  >
    <Sheet.Content side="bottom" class="h-[calc(100dvh-0.5rem)] gap-0 p-0" showClose={false}>
      <Sheet.Title class="sr-only"
        >{panel === 'payment'
          ? 'Take payment'
          : panel === 'success'
            ? 'Paid'
            : panel === 'tables'
              ? 'Tables'
              : panel === 'orders'
                ? 'Open orders'
                : 'Choices'}</Sheet.Title
      >
      {@render panelBody()}
    </Sheet.Content>
  </Sheet.Root>
{/if}

<TillNavSheet
  open={navOpen}
  businessName={page.businessName}
  businessLogo={page.businessLogo}
  groups={nav.groups}
  {tillHref}
  homeHref="{page.tenant}/dashboard"
  unsent={register.cart.lines.length > 0}
  destinations={desk.current
    ? []
    : [
        ...(access.tables
          ? [
              {
                id: 'tables',
                label: 'Tables',
                icon: 'tables' as const,
                onSelect: () => openPanel('tables'),
              },
            ]
          : []),
        ...(access.openOrders
          ? [
              {
                id: 'orders',
                label: 'Open orders',
                icon: 'open-orders' as const,
                badge: openCount,
                onSelect: () => openPanel('orders'),
              },
            ]
          : []),
        ...(access.openDrawer && drawerHere && !readOnly
          ? [
              {
                id: 'drawer',
                label: 'Open drawer',
                icon: 'cash' as const,
                onSelect: () => void openDrawerNow(),
              },
            ]
          : []),
        {
          id: 'keys',
          label: 'Shortcuts',
          icon: 'keyboard' as const,
          onSelect: () => (helpOpen = true),
        },
      ]}
  onOpenChange={(o) => (navOpen = o)}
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
  lockedByCoupon={register.cart.couponCode ?? null}
  onApply={(d) => register.setDiscount(d)}
  onOpenChange={(o) => (discountOpen = o)}
/>
<OnlineAppDialog
  open={appOpen}
  channels={appChannels}
  loadFailed={onlineAppsQuery.isError}
  onRetry={() => void onlineAppsQuery.refetch()}
  current={register.cart.app ?? null}
  settingsHref={onlineAppsQuery.data?.canEdit ? `${page.tenant}/settings/online-apps` : null}
  onApply={(app) => register.setApp(app)}
  onOpenChange={(o) => (appOpen = o)}
/>

{#if access.coupons}
  <CouponSheet
    open={couponOpen}
    {currency}
    current={register.cart.couponCode ?? null}
    lockedByDiscount={!!register.cart.discount}
    coupons={couponsQuery.data ?? null}
    couponsLoading={couponsQuery.isFetching}
    couponsFailed={couponsQuery.isError}
    onApply={applyCoupon}
    onRemove={() => register.setCoupon(null)}
    onOpenChange={(o) => (couponOpen = o)}
  />
{/if}
{#if access.loyalty && customer}
  <RedeemPointsSheet
    open={redeemOpen}
    {currency}
    {offer}
    current={register.cart.pointsToRedeem ?? null}
    customerName={shortName(customer.name)}
    onConfirm={redeemPoints}
    onRemove={() => register.setPoints(null)}
    onOpenChange={(o) => (redeemOpen = o)}
  />
{/if}
{#if access.managerApproval}
  <ApprovalDialog
    open={approvalOpen}
    {businessId}
    {currency}
    remote={access.remoteApproval}
    quoteSubtotal={remoteSubtotal}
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
<KotTicket {kot} timezone={page.timezone} bind:ref={kotElement} />
<ShortcutsDialog open={helpOpen} onOpenChange={(o) => (helpOpen = o)} />

<Dialog.Root open={!!entryConfirm} onOpenChange={(o) => !o && (entryConfirm = null)}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>Discard the unsent order?</Dialog.Title>
      <Dialog.Description>
        The till still has {entryConfirm?.lines}
        {entryConfirm?.lines === 1 ? 'item' : 'items'} that weren’t sent{register.cart.appendTo
          ? ` for order ${shortOrderNumber(register.cart.appendTo.orderNumber)}`
          : ''}. Discard them to start this one, or keep them and send them first.
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer>
      <Button variant="outline" size="touch" onclick={() => (entryConfirm = null)}>Keep them</Button
      >
      <Button
        variant="destructive"
        size="touch"
        onclick={() => {
          const entry = entryConfirm?.entry;
          entryConfirm = null;
          if (!entry) return;
          register.reset();
          applyEntry(entry);
        }}>Discard</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root open={!!stockConfirm} onOpenChange={(o) => !o && (stockConfirm = null)}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>Sell it anyway?</Dialog.Title>
      <Dialog.Description>
        Stock says {stockConfirm?.what} is out. The shelf may have more than the count. Selling it is
        recorded.
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer>
      <Button variant="outline" size="touch" onclick={() => (stockConfirm = null)}>Don't add</Button
      >
      <Button
        size="touch"
        onclick={() => {
          const run = stockConfirm?.run;
          stockConfirm = null;
          run?.();
        }}>Sell anyway</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root open={confirmClear} onOpenChange={(o) => (confirmClear = o)}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title
        >{register.cart.appendTo ? 'Discard this round?' : 'Clear this order?'}</Dialog.Title
      >
      <Dialog.Description>
        All {count}
        {count === 1 ? 'item' : 'items'}, the discount, table and customer come off. Nothing was
        sent.
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer>
      <Button variant="outline" class="h-12" onclick={() => (confirmClear = false)}>Keep</Button>
      <Button
        variant="destructive"
        class="h-12"
        onclick={() => {
          register.reset();
          confirmClear = false;
          sheetOpen = false;
        }}>Clear</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
