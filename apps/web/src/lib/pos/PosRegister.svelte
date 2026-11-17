<script lang="ts">
  import ClockControl from '$lib/team/ClockControl.svelte';
  import type { ClockAccess } from '$lib/team/access';
  import {
    ApiError,
    reservedTableBooking,
    type ReservedTableBooking,
    CartNotSendableError,
    searchPosItems,
    localSeats,
    addItemsToOrder,
    browserStorage,
    buildOrderItems,
    cartHash,
    createBody,
    createOrder,
    couponKeys,
    drawerClosedRefusal,
    instantSale,
    instantSaleExpectedTotal,
    instantSaleSettle,
    returnCreditTender,
    onAccountTender,
    invalidateStoredValue,
    storedValueTenders,
    type StoredValueSpendDraft,
    invalidateReceivables,
    offlineSaleTenders,
    saleChangeMinor,
    currencyMinorDigits,
    toMinorUnits,
    type InstantSaleBody,
    type SaleTenderDraft,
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
    fetchSalespeople,
    fetchOpenOrdersRaw,
    fetchPosCustomer,
    type PosCustomer,
    fetchPosMenuRawSince,
    type PosMenuRaw,
    fetchPosOrder,
    attachOrderCustomer,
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
    findByCode,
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
    onAccountMinor,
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
    formatMoney,
    isKitchenItem,
    localOrderHints,
    localOrderLabel,
    offlineTakingsTotal,
    promotionHintText,
    parsePricing,
    type PosSalesperson,
    uiDateLocale,
    UserInputError,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { persisted } from '$lib/local/persisted';
  import { useSavedLabel } from '$lib/local/saved-label.svelte';
  import {
    Alert,
    Button,
    ConfirmDialog,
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
  import { onMount, tick, untrack } from 'svelte';
  import { afterNavigate, goto, replaceState } from '$app/navigation';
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
  import { money, quoteHasServiceCharge, type QuoteView } from './money';
  import OpenOrdersPanel from './OpenOrdersPanel.svelte';
  import HeldSalesPanel from './HeldSalesPanel.svelte';
  import OnlineAppDialog from './OnlineAppDialog.svelte';
  import PaymentPanel from '$lib/payment/PaymentPanel.svelte';
  import CounterPayPanel from './CounterPayPanel.svelte';
  import DrawerOpenSheet from './DrawerOpenSheet.svelte';
  import { drawerBannerShown, drawerStatusQuery } from './drawer-status';
  import {
    attemptAfterRefusal,
    counterFailureKind,
    counterRequest,
    type PendingCounterSale,
  } from './counter-attempt';
  import { createPlan, roundFailureKind, roundKey } from './round-attempt';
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
  import { Register, approvalDiscountOf, discountKey } from './register.svelte';
  import { posDefersUpdate } from './update-guard';
  import InstallHint from '$lib/pwa/InstallHint.svelte';
  import OfflineBanner from '$lib/offline/OfflineBanner.svelte';
  import { offlineMode } from '$lib/offline/read-only.svelte';
  import { useLocalFigures } from '$lib/offline/local-figures.svelte';
  import { markBoot } from '$lib/local/telemetry';
  import { useFullscreenAvailable } from '$lib/pwa/fullscreen.svelte';
  import { deferUpdatesWhile } from '$lib/pwa/update-guard.svelte';
  import { usePickerVariantStock, usePosStock } from './stock.svelte';
  import ShortcutsDialog from './ShortcutsDialog.svelte';
  import ClockInPrompt from './ClockInPrompt.svelte';
  import SuccessPanel from './SuccessPanel.svelte';
  import TablesPanel from './TablesPanel.svelte';
  import { tenderOptions, type TenderChoice } from './tenders';
  import Ticket from './Ticket.svelte';
  import PayingOrderTicket from './PayingOrderTicket.svelte';
  import TillNavSheet from './TillNavSheet.svelte';
  import CameraScanSheet from '$lib/scan/CameraScanSheet.svelte';
  import {
    addProductHref,
    looksLikeCode,
    offersAddProduct,
    resolveTillScan,
    type PendingTillScan,
  } from './scan-to-add';
  import ReturnSheet from '$lib/returns/ReturnSheet.svelte';
  import IssueVoucherDialog from '$lib/stored-value/IssueVoucherDialog.svelte';
  import { alterationServiceItems } from '$lib/alterations/format';
  import { clockLabel } from '$lib/settings/notifications/present';
  import CallsButton from '$lib/service-calls/CallsButton.svelte';
  import WaitingOrdersChip from '$lib/orders/WaitingOrdersChip.svelte';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import {
    compactInvoiceNumber,
    counterSaleRule,
    financialYearAt,
    firstNameOf,
    grantCashDrawerRequired,
    posLayoutFor,
    offlineDiscountVerdict,
    orderUsesKitchen,
    type LocalOrder,
    type OfflineApproval,
    type PromotionHint,
    type TableSeatChoice,
  } from '@ocopus/domain/browser';
  import { OfflineBlockedError, captureLines, offlineOutbox } from '$lib/offline/outbox.svelte';
  import { reachability } from '$lib/offline/reachability.svelte';
  import { offlineWrite } from '$lib/offline/write-gate.svelte';
  import SyncIndicator from '$lib/offline/SyncIndicator.svelte';
  import SyncSheet from '$lib/offline/SyncSheet.svelte';
  import ManagerApprovalSheet from '$lib/offline/ManagerApprovalSheet.svelte';
  import { IS_SPA } from '$lib/platform';
  import OfflineCashPanel, {
    type OfflinePaymentInput,
    type OfflineTender,
  } from './OfflineCashPanel.svelte';
  import OfflineOrdersPanel from './OfflineOrdersPanel.svelte';
  import OfflineOrderDialog from './OfflineOrderDialog.svelte';
  import { track } from '$lib/analytics/gate';
  import {
    captureOrderFromCart,
    captureRound,
    printOfflineKot,
    printProvisionalBill,
    type TillContext,
  } from './offline-till';
  import { businessVertical } from '$lib/i18n/vertical';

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
    /** ORD-5 `?credit=<id>`: an exchange; the payment panels offer this return credit. */
    initialCreditId?: string | null;
    /** QA-F2 (POS-5): UPI is on with a VPA; the UPI tender asks for a QR only then. */
    upiQrReady?: boolean;
    /** QA-F2 (POS-7): the stored invoice series, for the Return sheet's example number. */
    invoiceSeries?: { prefix: string | null; financialYearStart: number } | null;
    /** Scan to add: the product just made from an unknown code, for the cart. */
    initialScan?: PendingTillScan | null;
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
    initialCreditId = null,
    upiQrReady = false,
    invoiceSeries = null,
    initialScan = null,
  }: Props = $props();
  /** The exchange's return credit, offered at payment until a sale spends it. */
  // svelte-ignore state_referenced_locally
  let exchangeCredit = $state<string | null>(
    initialCreditId && page.access.returnCredit ? initialCreditId : null,
  );
  onMount(() => {
    if (exchangeCredit) toast.info(m.pay_credit_exchange_ready());
  });
  /**
   * QA-F2 (POS-2): "Start exchange sale" in the till's own Return sheet. The
   * sheet has closed; the credit is held here and applied by Pay now (the
   * server checks its balance again when the sale is recorded).
   */
  function startExchange(creditId: string) {
    returnOpen = false;
    exchangeCredit = creditId;
    toast.info(m.pay_credit_exchange_ready());
  }
  /** QA-F2 (POS-7): an example number in this store's own invoice series. */
  const invoiceExample = $derived.by(() => {
    if (!invoiceSeries) return null;
    try {
      const fy = financialYearAt(invoiceSeries.financialYearStart, new Date(), page.timezone);
      return compactInvoiceNumber(invoiceSeries.prefix, fy, 123);
    } catch {
      return null;
    }
  });
  const vertical = $derived(businessVertical());
  // svelte-ignore state_referenced_locally
  const { businessId, currency, access } = page;
  /**
   * RX-19: the shop counter (retail) or the food till. The counter fixes the
   * order type (`access.orderTypes`), searches by SKU / style code, shows SKUs
   * on the cart, offers the camera scan and Return, and never offers app
   * orders or KOTs.
   */
  const posLayout = $derived(posLayoutFor(page.businessType));
  let cameraOpen = $state(false);
  // A "Scan" shortcut, widget or tile in the Android app (`/start?go=scan`)
  // lands on `?scan=1`: open the camera once, then drop the flag. On every
  // arrival, not only mount: the till may already be on screen.
  afterNavigate(() => {
    const url = new URL(location.href);
    if (url.searchParams.get('scan') !== '1') return;
    url.searchParams.delete('scan');
    replaceState(url, {});
    if (posLayout.codeSearch && !readOnly) cameraOpen = true;
  });
  let returnOpen = $state(false);
  /** CQ-14: the bill a return starts from (Today's bills), or null to find one. */
  let returnOrderId = $state<string | null>(null);
  function openReturn(orderId: string | null) {
    returnOrderId = orderId;
    returnOpen = true;
  }
  /** RX-48: "Sell gift voucher" from the till's menu (online only). */
  let voucherSaleOpen = $state(false);
  const stock = usePosStock(
    () => businessId,
    () => stockOn,
  );

  /**
   * Stock says it's out (D5): the till asks once, then the line carries
   * `stockOverride`. `run` is what happens on "Sell anyway".
   */
  let stockConfirm = $state.raw<{ what: string; run: () => void } | null>(null);
  /**
   * QA P1-6: the table is reserved for a booking that is due. Staff choose
   * to seat that booking or a walk-in; the send is retried with the choice.
   */
  let bookingChoice = $state.raw<{
    tableId: string;
    booking: ReservedTableBooking;
    retry: () => void;
  } | null>(null);
  /** The choice made for this table, sent with the order until it goes through. */
  let tableChoice = $state.raw<{ tableId: string; choice: TableSeatChoice } | null>(null);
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
        // RX-17: only what changed since the held copy (full on a gap).
        queryFn: () =>
          fetchPosMenuRawSince(
            client,
            businessId,
            queryClient.getQueryData<PosMenuRaw>(posKeys.menu(businessId)),
          ),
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

  type Panel =
    | 'menu'
    | 'modifiers'
    | 'payment'
    | 'counter-pay'
    | 'offline-pay'
    | 'success'
    | 'tables'
    | 'orders'
    | 'held';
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

  // ── Cash drawer (CQ-3) ────────────────────────────────────────────────
  /**
   * Is a drawer open, and does cash need one. Cash taken online with none
   * open is refused (409 `CASH_DRAWER_CLOSED`); the banner asks for the
   * drawer before Charge, so a takeaway order isn't created (and its KOT
   * sent) only for its cash to be refused at the payment screen (QA RE-5).
   */
  const drawerQuery = createQuery(() =>
    drawerStatusQuery(client, businessId, !!access.cashDrawer && access.pay),
  );
  let drawerSheetOpen = $state(false);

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
    posLayout.kitchen &&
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
  const readOnlyStart = $derived(offlineMode.readOnly);

  // ── Offline selling (OFF-04, offline-write-brief §2.2, §12) ───────────
  // The apps on a shared till keep an outbox: when the server can't be
  // reached (the Wi-Fi may still be up) and the person unlocked with their
  // device PIN is in the grant (`canWriteOffline`), a sale is captured on
  // this device and sent when the connection is back. Online, nothing
  // changes: server quotes, customers, coupons, card and UPI.
  const outboxOn = $derived(offlineOutbox.capturing);
  const netOffline = $derived(IS_SPA && (!reachability.online || readOnlyStart));
  const sellOffline = $derived(outboxOn && netOffline && offlineOutbox.canSell);
  const offlineCaps = $derived(offlineWrite.gate?.ok ? offlineWrite.gate.caps : null);
  /** Read only: a cold offline start, or offline without the right to sell. */
  const readOnly = $derived(readOnlyStart && !sellOffline);

  const tillCtx = $derived<TillContext>({
    client,
    businessId,
    businessName: page.businessName,
    timezone: page.timezone,
    staffName: offlineWrite.gate?.ok ? offlineWrite.gate.staff.name : page.staffName,
  });
  let syncOpen = $state(false);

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
      toast.warning(m.pos_entry_blocked_title(), {
        description: m.pos_entry_blocked_body(),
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
    if (!menu) throw new UserInputError(m.pos_menu_still_loading({ vertical }));
    const { discount: _discount, ...body } = quoteBody(register.cart, menu, null);
    const priced = await quoteOrder(client, businessId, body);
    // RX-20: with line discounts the approval is for all of them on the gross lines.
    return toApiAmount(priced.pricing.subtotalMinor + priced.pricing.lineDiscountMinor, currency);
  }

  /**
   * RX-20: what the STAFF cap and a manager's approval are for: the bill's
   * discount, or with line discounts one fixed figure for all of them.
   */
  /**
   * RX-21: what schemes took off each cart line in the last quote: the STAFF
   * cap judges discounts on the bill after schemes, as the server does.
   */
  let lastPromotionMinor = $state.raw<bigint[] | null>(null);
  const approvalDiscount = $derived(approvalDiscountOf(register.cart, menu, lastPromotionMinor));

  // ── Line discounts and the salesperson (RX-20, shop till) ─────────────
  /** The line whose discount dialog is open. */
  let lineDiscountFor = $state<string | null>(null);
  /** Kept apart from the line, so the dialog keeps its line while it animates out. */
  let lineDiscountOpen = $state(false);
  const lineDiscountLine = $derived(
    lineDiscountFor
      ? (register.cart.lines.find((l) => l.lineId === lineDiscountFor) ?? null)
      : null,
  );
  const salespeopleQuery = createQuery(() => ({
    queryKey: posKeys.salespeople(businessId),
    queryFn: () => fetchSalespeople(client, businessId),
    enabled: posLayout.salesperson && access.sell,
    staleTime: 5 * 60_000,
  }));
  /**
   * Who the sale can name: the team from the server, else (offline, or
   * before it loads) the people in this device's offline grant.
   */
  const salespeople = $derived.by((): PosSalesperson[] => {
    // The till names only who is on the team today.
    if (salespeopleQuery.data) return salespeopleQuery.data.filter((s) => s.active);
    void offlineOutbox.version;
    return (offlineOutbox.claims?.staff ?? []).map((s) => ({
      userId: s.uid,
      firstName: firstNameOf(s.name),
      name: s.name || firstNameOf(s.name),
      // QA POS-8: an HQ owner in the grant doesn't sell at this till.
      sells: s.role !== 'franchise_owner',
      active: true,
    }));
  });
  const approvalToken = $derived(
    register.approval && register.approval.discountKey === discountKey(approvalDiscount)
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
    enabled: !!settledBody && !!sendable && !('blocked' in sendable) && !sellOffline,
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
  // RX-21: the scheme amounts of the quote (or offline, the estimate) for
  // exactly this cart, never a stale or misaligned one.
  $effect(() => {
    let promos: bigint[] | null = null;
    if (sellOffline) {
      const est = offlineEstimate;
      const key = `${hash}|${register.cart.discount ? discountKey(register.cart.discount) : ''}`;
      if (est?.order && est.key === key && est.order.items.length === register.cart.lines.length) {
        promos = est.order.items.map((i) =>
          minorFromApi(
            (i.promotions ?? []).reduce((s, p) => s + p.amount, 0),
            currency,
          ),
        );
      }
    } else if (current && quoteQuery.data) {
      promos = quoteQuery.data.lines.map((l) => l.promotionMinor);
    }
    lastPromotionMinor = promos && promos.some((p) => p > 0n) ? promos : null;
  });
  const quoteError = $derived(current && quoteQuery.isError ? quoteQuery.error : null);
  const quoteCode = $derived(quoteError instanceof ApiError ? (quoteError.code ?? null) : null);
  // Offline the bill is this till's estimate (the shared pricing over the
  // saved menu and pricing kit); the server prices it again at sync.
  let offlineEstimate = $state.raw<{ key: string; order: LocalOrder | null } | null>(null);
  $effect(() => {
    if (!sellOffline || !menu || register.cart.lines.length === 0) return;
    const cart = register.cart;
    let items;
    try {
      items = captureLines(buildOrderItems(cart, menu));
    } catch {
      return;
    }
    const key = `${hash}|${cart.discount ? discountKey(cart.discount) : ''}`;
    const d = cart.discount;
    void offlineOutbox
      .estimate({
        orderType: cart.orderType,
        items,
        ...(d ? { discount: { type: d.type, value: Number(d.value) } } : {}),
      })
      .then((order) => (offlineEstimate = { key, order }));
  });
  const quote = $derived.by((): QuoteView => {
    if (register.cart.lines.length === 0) return { status: 'empty' };
    if (sendable && 'blocked' in sendable) {
      return { status: 'blocked', message: m.pos_quote_fix_lines() };
    }
    if (sellOffline) {
      const est = offlineEstimate?.order;
      return est
        ? {
            status: 'ready',
            pricing: parsePricing(est.pricing, currency),
            taxNote: m.pos_offline_estimate_note(),
          }
        : { status: 'updating', previous: lastPricing, taxNote: null };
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
  const serverLines = $derived.by(() => {
    if (quote.status !== 'ready') return null;
    if (sellOffline) {
      // RX-21: offline the estimate's lines (cart order) carry the schemes.
      const est = offlineEstimate?.order;
      if (!est || est.items.length !== register.cart.lines.length) return null;
      // CQ-6A: the breakdown keeps the lines' order (a taxed fee comes last).
      const breakdown = est.pricing.taxBreakdown?.items;
      return est.items.map((i, idx) => ({
        taxRule: breakdown?.[idx]?.taxRule ?? null,
        totalMinor: minorFromApi(i.totalPrice, currency),
        unitMinor: minorFromApi(i.quantity > 0 ? i.totalPrice / i.quantity : 0, currency),
        lineDiscountMinor: minorFromApi(i.lineDiscount?.amount ?? 0, currency),
        promotion: i.promotionId
          ? {
              id: i.promotionId,
              name: i.promotions?.find((p) => p.id === i.promotionId)?.name ?? '',
            }
          : null,
        promotionMinor: minorFromApi(
          (i.promotions ?? []).reduce((s, p) => s + p.amount, 0),
          currency,
        ),
      }));
    }
    return quoteQuery.data ? quoteQuery.data.lines : null;
  });
  /**
   * RX-22: "add 1 more to get 1 free": the quote's hints for exactly this
   * cart online; offline the shared domain rule over this till's estimate
   * (the same answer the server would give).
   */
  const promotionHints = $derived.by(() => {
    if (quote.status !== 'ready' && quote.status !== 'updating') return [];
    let hints: readonly PromotionHint[] = [];
    if (sellOffline) {
      const est = offlineEstimate;
      const key = `${hash}|${register.cart.discount ? discountKey(register.cart.discount) : ''}`;
      if (est?.order && est.key === key) hints = localOrderHints(est.order);
    } else if (current && quoteQuery.data) {
      hints = quoteQuery.data.promotionHints;
    }
    return hints.map((h) => ({
      id: `${h.promotionId}:${h.kind}`,
      name: h.name,
      text: promotionHintText(h, currency),
    }));
  });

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
    if (!menu) return m.pos_menu_still_loading_full({ vertical });
    let body;
    try {
      body = quoteBody(setContext(register.cart, patch), menu, approvalToken);
    } catch (e) {
      if (e instanceof CartNotSendableError) return m.pos_fix_lines_first();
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
      priceNotice = m.pos_price_changed_notice({ vertical });
      void queryClient.invalidateQueries({ queryKey: posKeys.menu(businessId) });
      return true;
    }
    const group =
      e.groupId && menu
        ? menu.items.flatMap((i) => i.groups).find((g) => g.id === e.groupId)
        : null;
    if (e.lineIndex !== null) {
      register.replace(
        flagLine(register.cart, e.lineIndex, lineErrorMessage(e, group?.name, vertical)),
      );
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
  // QA-F2 (POS-4): a split was for that one bill; the next sale starts on
  // the first tender again.
  $effect.pre(() => {
    if (register.cart.lines.length === 0 && untrack(() => tender) === 'split')
      tender = (tenderTiles[0]?.value ?? 'cash') as TenderChoice;
  });

  // CQ-22 (V-26): the owner's optional "clock in before the first sale".
  let clockPrompt = $state<ReturnType<typeof ClockInPrompt> | null>(null);

  let creating = $state(false);
  let createError = $state<string | null>(null);
  let paying = $state.raw<PosOrder | null>(null);
  /**
   * Tables this till just seated. `GET …/tables` is cached for 10 s on the
   * server (BE-46), so the picker could still offer one; they show occupied
   * until the server's list agrees.
   */
  let seatedHere = $state.raw<Record<string, PosOrder>>({});
  // OFF-04b: a table this device seated offline (an order not sent yet).
  const localOrders = useLocalFigures(
    () => businessId,
    () => page.timezone,
  );
  const offlineSeats = $derived(localSeats(localOrders.views));
  const tablesView = $derived(
    tablesQuery.data?.map((t) => {
      if (seatedHere[t.id] && t.status === 'available') {
        return {
          ...t,
          status: 'occupied',
          session: {
            orderId: seatedHere[t.id]!.id,
            orderNumber: seatedHere[t.id]!.orderNumber,
            startedAt: seatedHere[t.id]!.createdAt || null,
            totalMinor: seatedHere[t.id]!.pricing.totalMinor,
            itemCount: seatedHere[t.id]!.lines.length,
          },
        };
      }
      const seat = t.status === 'available' ? offlineSeats.get(t.id) : undefined;
      return seat
        ? {
            ...t,
            status: 'occupied',
            session: {
              orderId: seat.orderId,
              orderNumber: seat.label,
              startedAt: seat.startedAt,
              totalMinor: seat.totalMinor,
              itemCount: seat.itemCount,
            },
          }
        : t;
    }),
  );
  /** The order being paid came from the ticket (so success clears the ticket). */
  let payingFromCart = $state(false);

  // ── Paying an existing order (CQ-26): its own customer and points ─────
  /** The order being paid that isn't this till's cart (online, QR, sent earlier). */
  const payingOrder = $derived(paying && !payingFromCart ? paying : null);
  const payingCustomerId = $derived(payingOrder?.customerId ?? null);
  const payingCustomerQuery = createQuery(() => ({
    queryKey: posKeys.customer(businessId, payingCustomerId ?? ''),
    queryFn: () => fetchPosCustomer(client, businessId, payingCustomerId!),
    enabled: access.customers && !!payingCustomerId,
  }));
  const payingCustomer = $derived(payingCustomerId ? (payingCustomerQuery.data ?? null) : null);
  const payingLoyaltyQuery = createQuery(() => ({
    queryKey: loyaltyKeys.summary(businessId, payingCustomerId ?? ''),
    queryFn: () => fetchLoyaltySummary(client, businessId, payingCustomerId!),
    enabled: access.loyalty && !!payingCustomerId,
    staleTime: 30_000,
  }));
  /** Attach is online only (`order.attachCustomer` is refused offline). */
  const attachOffline = $derived(netOffline || !online);
  const canAttachToPaying = $derived(
    !!payingOrder &&
      access.customers &&
      !payingOrder.customerId &&
      payingOrder.paymentStatus === 'pending' &&
      !attachOffline &&
      !readOnly,
  );
  /** Whose customer the sheet sets: the cart's, or the order being paid. */
  let customerFor = $state<'cart' | 'paying'>('cart');
  let attachingCustomer = $state(false);

  async function attachToPaying(c: PosCustomer | null) {
    const order = payingOrder;
    if (!c || !order || attachingCustomer) return;
    attachingCustomer = true;
    try {
      await attachOrderCustomer(client, businessId, order.id, c.id);
      queryClient.setQueryData(posKeys.customer(businessId, c.id), c);
      // The bill changed (customer, updatedAt): pay against the fresh copy.
      const fresh = await fetchPosOrder(client, businessId, order.id);
      if (paying?.id === order.id) paying = fresh;
      toast.success(m.pos_paying_attached({ name: shortName(c.name) }));
    } catch (e) {
      toast.error(m.pos_paying_attach_failed(), { description: toPresentedError(e).message });
    } finally {
      attachingCustomer = false;
    }
  }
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
      toast.success(m.pos_drawer_opened(), { description: m.pos_drawer_opened_body() });
    } catch (e) {
      toast.error(m.pos_drawer_open_failed(), { description: failureMessage(e) });
    }
  }

  /** A cash payment was recorded: kick the drawer (best effort; the sale stands). */
  async function cashTendered() {
    const problem = await kickDrawerOnCash(page.timezone);
    if (problem) toast.error(m.pos_drawer_didnt_open(), { description: problem });
  }

  let kotPrinted = $state.raw<string[]>([]);
  let kot = $state.raw<PosKot | null>(null);
  let kotElement = $state<HTMLElement | null>(null);
  let printingKot = $state(false);

  const mode = $derived(
    register.cart.appendTo
      ? 'round'
      : register.cart.orderType === 'dine_in' && !access.eatHere
        ? 'dine_in'
        : 'takeaway',
  );
  /** What the cart has that the offline path can't take (§2.2). */
  const offlineCartBlock = $derived.by((): string | null => {
    if (!sellOffline) return null;
    // Without its tax settings the till would bill short (money review M1/M2).
    if (offlineOutbox.pricingProblem === 'missing') {
      return m.pos_offline_no_tax();
    }
    if (offlineOutbox.pricingProblem === 'stale') {
      return m.pos_offline_tax_stale();
    }
    const c = register.cart;
    if (c.customerId || c.couponCode || c.pointsToRedeem || c.app) {
      return m.pos_offline_extras_blocked();
    }
    // ORD-3b: a counter sale goes through offline too, paid as it is captured.
    if (c.orderType !== 'dine_in' && c.orderType !== 'takeaway' && c.orderType !== 'counter') {
      return m.pos_offline_types_only();
    }
    const v = cartDiscountVerdict;
    if (v?.needsApproval) {
      if (v.beyondApproval !== null) {
        return m.pos_offline_discount_beyond();
      }
      if (!cartApproval) {
        return m.pos_offline_discount_over_limit();
      }
    }
    return null;
  });

  // ── Manager approvals offline (OFF-07, offline-write-brief §9) ────────
  /** Discounts above 20 % this device gave under its grant (re-read on capture). */
  const approvedUsed = $derived.by(() => {
    void offlineOutbox.version;
    return offlineOutbox.approvedDiscountsUsed(
      offlineWrite.gate?.ok ? offlineWrite.gate.grantId : null,
    );
  });
  /** The cart's discount judged against this person's caps and the grant's limits. */
  const cartDiscountVerdict = $derived.by(() => {
    const d = approvalDiscount;
    if (!sellOffline || !d || !offlineCaps || !(Number(d.value) > 0)) return null;
    const p = offlineEstimate?.order?.pricing;
    return offlineDiscountVerdict({
      discount: { type: d.type, value: Number(d.value) },
      // RX-20: the gross lines (a line discount is part of what comes off).
      subtotal: (p?.subtotal ?? 0) + (p?.lineDiscountAmount ?? 0),
      actorCaps: offlineCaps,
      limits: offlineOutbox.claims?.limits,
      usedThisPeriod: approvedUsed,
    });
  });
  /** A manager's device-PIN approval for exactly this cart discount. */
  let offlineApproval = $state.raw<{ key: string; approval: OfflineApproval } | null>(null);
  const cartApproval = $derived(
    offlineApproval && approvalDiscount && offlineApproval.key === discountKey(approvalDiscount)
      ? offlineApproval.approval
      : null,
  );
  /** What the approval sheet is for: the cart's discount or a payment over a cap. */
  let approvalFor = $state<null | 'discount' | 'tender'>(null);
  /** A manager's approval for the next payment over a cap on the order being paid. */
  let tenderApproval = $state.raw<{ orderId: string; approval: OfflineApproval } | null>(null);
  const approvalSummary = $derived(
    approvalFor === 'tender'
      ? m.pos_approval_summary_tender()
      : approvalDiscount
        ? m.pos_approval_summary_discount({
            discount:
              approvalDiscount.type === 'percentage'
                ? `${Number(approvalDiscount.value)}%`
                : formatMoney(Number(approvalDiscount.value).toFixed(2), currency),
          })
        : '',
  );
  /** What the cart's order.create carries for its discount (OFF-07). */
  function cartDiscountCapture(): { approval?: OfflineApproval; aboveStaff?: number } {
    const v = cartDiscountVerdict;
    if (!v?.aboveStaff) return {};
    return {
      ...(v.needsApproval && cartApproval ? { approval: cartApproval } : {}),
      aboveStaff: v.amount,
    };
  }

  function offlineApproved(approval: OfflineApproval) {
    if (approvalFor === 'discount' && approvalDiscount) {
      offlineApproval = { key: discountKey(approvalDiscount), approval };
    } else if (approvalFor === 'tender' && payingLocal) {
      tenderApproval = { orderId: payingLocal.id, approval };
    }
    approvalFor = null;
  }
  /** Offline on a till with an outbox, but nobody may sell right now. */
  const offlineGateReason = $derived.by((): string | null => {
    if (!outboxOn || !netOffline || sellOffline) return null;
    const g = offlineWrite.gate;
    if (g && !g.ok && g.reason === 'grant-expired') {
      return m.pos_offline_grant_expired();
    }
    if (g && !g.ok && g.reason === 'clock-back') {
      return m.pos_offline_clock_back();
    }
    return m.pos_offline_unlock();
  });
  const blockedReason = $derived(
    offlineGateReason
      ? offlineGateReason
      : readOnly
        ? m.pos_offline_read_only()
        : sellOffline
          ? offlineCartBlock
          : offlineLong
            ? m.pos_offline_waiting()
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

  /**
   * The order this cart already created (a reload on the payment screen),
   * read back instead of created again: its key is never re-derived from the
   * menu, so a menu change after the reload can't mint a second order. A
   * cancelled one releases the cart for a new order.
   */
  async function resumePlaced(placed: { orderId: string; orderNumber: string | null }) {
    creating = true;
    createError = null;
    try {
      const order = await fetchPosOrder(client, businessId, placed.orderId);
      if (order.status === 'cancelled') {
        register.replace({ ...register.cart, attempt: null });
        createError = m.pos_placed_cancelled({ number: placed.orderNumber ?? callNumber(order) });
        return null;
      }
      return order;
    } catch (failure) {
      createError = toPresentedError(failure).message;
      return null;
    } finally {
      creating = false;
    }
  }

  /** Create the order with one attempt key, resent on retry (POS-FR-32). */
  async function create(retry?: () => void): Promise<PosOrder | null> {
    if (!menu || creating) return null;
    const cart = register.cart;
    const plan = createPlan(cart, hash, newAttemptKey);
    if (plan.kind === 'resume') return resumePlaced(plan);
    /** This resends the key of an earlier try whose outcome was unknown. */
    const { key, retrying } = plan;
    let body;
    try {
      buildOrderItems(cart, menu);
      body = createBody(cart, menu, key, {
        tableNumber: table?.number ?? null,
        managerApprovalToken: approvalToken,
      });
      if (tableChoice && body.tableId === tableChoice.tableId) {
        body = { ...body, tableChoice: tableChoice.choice };
      }
      register.replace({ ...cart, attempt: { key, hash, unresolved: true } });
    } catch (e) {
      createError = e instanceof Error ? e.message : String(e);
      return null;
    }
    creating = true;
    createError = null;
    try {
      const { order } = await createOrder(client, businessId, body);
      track('pos_order_submitted', { order_type: cart.orderType, offline: false });
      tableChoice = null;
      // The cart remembers its order: until it is paid (or cleared), Charge
      // resumes this order, after a reload too, and the cart can't be edited.
      register.replace({
        ...register.cart,
        attempt: {
          ...register.cart.attempt!,
          unresolved: false,
          orderId: order.id,
          orderNumber: callNumber(order),
        },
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
        createError = m.pos_create_unknown();
        return null;
      }
      if (retrying && failure instanceof ApiError && failure.code === 'IDEMPOTENCY_KEY_REUSED') {
        // The key holds an order from the earlier try (rebuilt after a reload
        // from a changed menu, the body differs): it went through. Keep the
        // key, so Charge can never mint a second order for this cart.
        createError = m.pos_create_went_through();
        refreshRoom();
        return null;
      }
      register.replace({ ...register.cart, attempt: null });
      if (retry && applyStockError(failure, retry)) return null;
      if (applyLineError(failure)) return null;
      const booking = reservedTableBooking(failure);
      if (booking && retry) {
        bookingChoice = { tableId: booking.tableId, booking: booking.reservation, retry };
        return null;
      }
      if (failure instanceof ApiError && failure.code === 'MANAGER_APPROVAL_EXPIRED') {
        register.approval = null;
        createError = m.pos_approval_expired();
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
    if (outboxOn && (netOffline || ((await offlineOutbox.order(orderId))?.pendingCount ?? 0) > 0)) {
      // Offline the till prints from what it holds (KOTs always print at the
      // till offline, default 19); a reprint after the grant ended still works.
      const local = (await offlineOutbox.order(orderId))?.order ?? (await adoptSaved(orderId));
      if (!local) {
        toast.error(m.pos_order_not_saved_here());
        return;
      }
      const fresh = local.items.some((i) => isKitchenItem(i) && !i.kotPrintedAt);
      return void offlinePrintKot(local, { reprint: !fresh, quiet });
    }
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
        toast.success(ticket.isReprint ? m.pos_kot_reprinted_long() : m.pos_kot_sent_long());
    } catch (e) {
      toast.error(m.pos_kot_print_failed(), {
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
    // A sale already captured or paid (its stored copy is gone) is never sent again.
    if (!menu || !ready() || payingLocal || register.consumed) return;
    if (clockPrompt?.gate(() => void send())) return;
    if (mode === 'round') return void sendRound();
    if (sellOffline) return void offlineSend();
    if (dineInNeedsTable) {
      openPanel('tables');
      return;
    }
    const tableName = table?.name ?? null;
    const tableId = register.cart.tableId;
    const order = await create(() => void send());
    if (!order) return;
    // The order exists: the stored cart goes before the KOT prints.
    register.consume();
    if (tableId) seatedHere = { ...seatedHere, [tableId]: order };
    const forKitchen = hasKitchenLines(order);
    await kitchenTicket(order.id, true, order);
    register.reset();
    sheetOpen = false;
    toast.success(
      tableName
        ? m.pos_sent_toast_table({ number: callNumber(order), table: tableName })
        : m.pos_sent_toast({ number: callNumber(order) }),
      {
        description: !forKitchen
          ? m.pos_sent_no_kitchen()
          : access.printKot
            ? m.pos_sent_kot_printing()
            : undefined,
        ...(access.pay && !leavesAfterSend
          ? { action: { label: m.pos_pay(), onClick: () => void openPay(order.id) } }
          : {}),
      },
    );
    lastUnpaid = order;
    focusSearch();
    onSent?.(order, 'order');
  }

  /** A later round for an open order (`POST …/orders/:id/items`). */
  async function sendRound() {
    const round = register.cart.appendTo;
    if (!menu || !round || creating) return;
    // Offline, or an order this till still has unsent commands for: the
    // round goes through the outbox, after them (§3.5).
    if (
      sellOffline ||
      (outboxOn && ((await offlineOutbox.order(round.orderId))?.pendingCount ?? 0) > 0)
    ) {
      return void offlineRoundSend();
    }
    const cart = register.cart;
    // One key per round, stored with the cart while the answer is unknown
    // (it survives a reload): a retry after a lost response is replayed by
    // the server, never added twice. `retrying` = an earlier try is unresolved.
    const { key, retrying } = roundKey(cart, newAttemptKey);
    let items;
    try {
      items = buildOrderItems(cart, menu);
      register.replace({ ...cart, attempt: { key, hash, unresolved: true } });
    } catch (e) {
      createError = e instanceof Error ? e.message : String(e);
      return;
    }
    creating = true;
    createError = null;
    try {
      const order = await addItemsToOrder(client, businessId, round.orderId, items, key);
      register.replace({
        ...register.cart,
        attempt: { ...register.cart.attempt!, unresolved: false },
      });
      // The round is on the bill: a reload while the KOT prints must not add it again.
      register.consume();
      await kitchenTicket(order.id, true, order);
      register.reset();
      sheetOpen = false;
      refreshRoom();
      toast.success(m.pos_round_added({ number: callNumber(order) }), {
        description: m.pos_now_due({ amount: money(order.balanceDueMinor, order.currency) }),
      });
      focusSearch();
      onSent?.(order, 'round');
    } catch (failure) {
      const kind = roundFailureKind(failure, retrying);
      if (kind === 'unknown') {
        // Keep the key and the lock: Retry resends this same round.
        createError = m.pos_round_unknown();
        return;
      }
      if (kind === 'went-through') {
        // An earlier try added it (the lines were rebuilt since): done.
        register.replace({
          ...register.cart,
          attempt: { ...register.cart.attempt!, unresolved: false },
        });
        register.consume();
        register.reset();
        sheetOpen = false;
        refreshRoom();
        toast.warning(m.pos_round_went_through({ number: shortOrderNumber(round.orderNumber) }));
        focusSearch();
        return;
      }
      if (kind === 'retry-later') {
        // Refused before the key was checked (session, rate limit): the
        // earlier try may still have gone in, so the key stays.
        createError = toPresentedError(failure).message;
        return;
      }
      // Refused, and nothing was added under the key: a new try gets a new key.
      register.replace({ ...register.cart, attempt: null });
      if (applyStockError(failure, () => void sendRound())) return;
      if (!applyLineError(failure)) createError = toPresentedError(failure).message;
    } finally {
      creating = false;
    }
  }

  /** Charge: create (or reuse the order this cart already made), then pay in place. */
  async function charge() {
    if (!menu || !ready() || paying || payingLocal || register.consumed) return;
    if (clockPrompt?.gate(() => void charge())) return;
    if (dineInNeedsTable) {
      openPanel('tables');
      return;
    }
    if (!access.pay) return void send();
    // ORD-3b: a counter sale is paid before it exists (one instant sale).
    if (register.cart.orderType === 'counter' && !register.cart.app) return void openCounterPay();
    if (sellOffline) return void offlineCharge();
    quotedForPay = quote.status === 'ready' ? quote.pricing.totalMinor : null;
    const seatedId = register.cart.tableId;
    // Resuming the order this cart already created: its KOT went with it.
    const resumed = register.placed;
    const order = await create(() => void charge());
    if (!order) return;
    if (seatedId) seatedHere = { ...seatedHere, [seatedId]: order };
    // An app order always goes to the kitchen: the rider is on the way.
    if (!resumed && mode === 'takeaway' && (printKotOnCreate || order.channel)) {
      void kitchenTicket(order.id, true, order);
    }
    sheetOpen = false;
    if (order.balanceDueMinor <= 0n) {
      paying = order;
      payingFromCart = true;
      paidChange = null;
      // Settled already (points, a zero bill): never stored to ring up again.
      register.consume();
      panel = 'success';
      return;
    }
    paying = order;
    payingFromCart = true;
    panel = 'payment';
  }

  async function openPay(orderId: string) {
    if (paying || payingLocal) return;
    if (outboxOn) {
      // Offline, or still unsent from this till: cash through the outbox.
      const local = await offlineOutbox.order(orderId);
      if (sellOffline || (local?.pendingCount ?? 0) > 0) {
        const order = local?.order ?? (await adoptSaved(orderId));
        if (order) return openOfflinePay(order, false);
        toast.error(m.pos_order_not_saved_here());
        return;
      }
    }
    try {
      const fresh = await fetchPosOrder(client, businessId, orderId);
      if (fresh.balanceDueMinor <= 0n) {
        toast.info(m.pos_already_paid({ number: callNumber(fresh) }));
        return;
      }
      quotedForPay = null;
      paying = fresh;
      payingFromCart = false;
      sheetOpen = false;
      panel = 'payment';
    } catch (e) {
      toast.error(m.pos_open_order_failed(), { description: toPresentedError(e).message });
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
      toast.info(m.pos_saved_unpaid({ number: callNumber(order) }), {
        description: m.pos_saved_unpaid_body({
          amount: money(order.balanceDueMinor, order.currency),
        }),
        action: { label: m.pos_pay(), onClick: () => void openPay(order.id) },
      });
    }
    focusSearch();
  }

  function paid(order: PosOrder, change: bigint | null) {
    // CQ-26 (CE-6): the settling payment earned points (and spent any
    // redeemed): the balance shown comes from the server again, not from
    // the last quote's offer.
    const owner = order.customerId ?? (payingFromCart ? register.cart.customerId : null);
    if (owner && access.loyalty) {
      lastOffer = null;
      void invalidateLoyalty(queryClient, businessId, owner);
    }
    // The sale is settled: its stored cart goes now, not on New order, so
    // leaving the Paid screen any other way can't bring it back (double sale).
    if (payingFromCart) register.consume();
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

  // ── Counter sale, paid now (ORD-3b) ──────────────────────────────────
  /**
   * Food businesses only ever sell over the counter paid (ORD-3
   * `counterSaleRule`): nothing at the counter goes to a kitchen, so an
   * unpaid counter order could sit open unnoticed. Other verticals may
   * still open one and take the payment later.
   */
  const counterRule = $derived(counterSaleRule(page.businessType));
  /** The bill being paid now: the quote (or offline estimate), or the server's figure after a 409. */
  let counterPay = $state.raw<{
    totalMinor: bigint;
    mode: 'online' | 'offline';
    mismatch: { expectedMinor: bigint; tenderedMinor: bigint } | null;
  } | null>(null);
  let counterBusy = $state(false);
  let counterError = $state<string | null>(null);
  let counterUnknown = $state(false);
  let counterDrawer = $state.raw<{ canRecordLate: boolean } | null>(null);
  /** The key holds a sale from an earlier try (409 `IDEMPOTENCY_KEY_REUSED`): never charge again. */
  let counterWentThrough = $state(false);
  /** The exact request sent under the cart's attempt key, resent unchanged on a retry. */
  let pendingCounterSale: PendingCounterSale<InstantSaleBody> | null = null;

  function openCounterPay() {
    let totalMinor: bigint;
    let saleMode: 'online' | 'offline';
    if (sellOffline) {
      // An online try of this sale may have gone through: never capture it
      // again offline under a new id (it would be a second sale at sync).
      if (register.locked) {
        createError = m.pay_counter_unresolved_offline();
        return;
      }
      const est = offlineEstimate?.order;
      if (!est) return;
      totalMinor = toMinorUnits(
        est.pricing.total.toFixed(currencyMinorDigits(currency) ?? 2),
        currency,
      );
      saleMode = 'offline';
      offlineOutbox.refreshTakings();
    } else {
      if (quote.status !== 'ready') return;
      totalMinor = quote.pricing.totalMinor;
      saleMode = 'online';
    }
    counterPay = { totalMinor, mode: saleMode, mismatch: null };
    counterError = null;
    // Reopened while an earlier try is unresolved and its request is still
    // held here: only a resend of it is offered. After a reload the request
    // is gone, so the cashier picks the tenders again; the key is still the
    // cart's, so a try that did go through comes back as went-through.
    counterUnknown = saleMode === 'online' && register.locked && pendingCounterSale !== null;
    counterWentThrough = false;
    counterDrawer = null;
    createError = null;
    sheetOpen = false;
    panel = 'counter-pay';
  }

  function closeCounterPay() {
    if (counterBusy || counterUnknown || counterWentThrough) return;
    counterPay = null;
    counterError = null;
    counterDrawer = null;
    panel = 'menu';
    focusSearch();
  }

  /**
   * Send the counter sale with its tenders as one instant sale (online) or
   * one outbox command (offline). Online the cart's attempt key is the
   * sale's idempotency key, kept across a retry whose outcome was unknown,
   * so a lost response never charges twice.
   */
  async function submitCounterSale(
    rows: SaleTenderDraft[],
    opts: {
      lateCash: boolean;
      credit?: { creditId: string; amountMinor: bigint } | null;
      onAccountMinor?: bigint;
      storedValue?: StoredValueSpendDraft;
    },
  ) {
    const sale = counterPay;
    if (!menu || !sale || counterBusy || counterWentThrough) return;
    if (sale.mode === 'offline') return void offlineCounterSale(rows);
    const cart = register.cart;
    /** This resends the key of an earlier try whose outcome was unknown. */
    const retrying = !!cart.attempt?.unresolved;
    let request: PendingCounterSale<InstantSaleBody>;
    try {
      const key =
        cart.attempt && (cart.attempt.unresolved || cart.attempt.hash === hash)
          ? cart.attempt.key
          : newAttemptKey();
      request = counterRequest(retrying ? pendingCounterSale : null, key, (k) => {
        buildOrderItems(cart, menu!);
        return {
          ...createBody(cart, menu!, k, { tableNumber: null, managerApprovalToken: approvalToken }),
          settle: withReturnCredit(
            withStoredValue(
              opts.onAccountMinor && opts.onAccountMinor > 0n
                ? // RX-31: what is due goes on the customer's account (online only).
                  { payments: [onAccountTender(toApiAmount(opts.onAccountMinor, currency))] }
                : instantSaleSettle(rows, currency, { lateCash: opts.lateCash }),
              opts.storedValue ?? null,
            ),
            opts.credit ?? null,
          ),
        };
      });
      pendingCounterSale = request;
      register.replace({ ...cart, attempt: { key, hash, unresolved: true } });
    } catch (e) {
      counterError = e instanceof Error ? e.message : String(e);
      return;
    }
    const sent = request.body.settle.payments;
    const hasCash = sent.some((p) => p.method === 'cash');
    counterBusy = true;
    counterError = null;
    counterDrawer = null;
    try {
      const result = await instantSale(client, businessId, request.body);
      track('pos_order_submitted', { order_type: 'counter', offline: false });
      track('pos_payment_completed', {
        method: sent.length > 1 ? 'split' : (sent[0]?.method ?? 'cash'),
      });
      pendingCounterSale = null;
      register.replace({
        ...register.cart,
        attempt: { ...register.cart.attempt!, unresolved: false },
      });
      register.approval = null;
      counterUnknown = false;
      if (cart.pointsToRedeem && cart.customerId) {
        void invalidateLoyalty(queryClient, businessId, cart.customerId);
      }
      if (cart.couponCode) {
        void queryClient.invalidateQueries({ queryKey: couponKeys.all(businessId) });
      }
      if (hasCash) void cashTendered();
      if (result.drawerWarning) toast.warning(result.drawerWarning);
      if (sent.some((p) => p.method === 'return_credit')) exchangeCredit = null;
      if (sent.some((p) => p.method === 'on_account'))
        void invalidateReceivables(queryClient, businessId);
      if (sent.some((p) => p.method === 'store_credit' || p.method === 'gift_voucher'))
        void invalidateStoredValue(queryClient, businessId);
      counterPay = null;
      payingFromCart = true;
      paid(result.order, hasCash ? minorFromApi(result.change, currency) : null);
    } catch (failure) {
      const kind = counterFailureKind(failure, retrying);
      if (kind === 'unknown') {
        counterUnknown = true;
        counterError = m.pay_unknown_outcome();
        return;
      }
      if (kind === 'went-through') {
        // The key already holds this sale: it was recorded on an earlier try.
        counterWentThrough = true;
        counterUnknown = false;
        if (sent.some((p) => p.method === 'return_credit')) exchangeCredit = null;
        counterError = m.pay_counter_went_through();
        refreshRoom();
        return;
      }
      if (kind === 'retry-later') {
        // Refused before the key was checked (session, rate limit…): the
        // earlier try may still have gone through, so the key stays.
        counterUnknown = true;
        counterError = toPresentedError(failure).message;
        return;
      }
      // Refused, and nothing was recorded under the key.
      counterUnknown = false;
      pendingCounterSale = null;
      // CQ-3 (RE-5): a closed drawer keeps the key: the cashier opens the
      // drawer here and the same sale goes again under it. Any other
      // refusal: a new try gets a new key.
      register.replace({
        ...register.cart,
        attempt: attemptAfterRefusal(register.cart.attempt, failure),
      });
      const drawer = drawerClosedRefusal(failure);
      if (drawer) {
        counterDrawer = drawer;
        void drawerQuery.refetch();
        return;
      }
      const expected = instantSaleExpectedTotal(failure);
      if (expected !== null) {
        // The server priced the bill differently: show its figure and let
        // the cashier take the payment again for it.
        const expectedMinor = minorFromApi(expected, currency);
        counterPay = {
          ...sale,
          totalMinor: expectedMinor,
          mismatch: {
            expectedMinor,
            tenderedMinor: sent.reduce((sum, p) => sum + minorFromApi(p.amount, currency), 0n),
          },
        };
        void quoteQuery.refetch();
        return;
      }
      if (applyStockError(failure, () => void submitCounterSale(rows, opts))) return;
      if (applyLineError(failure)) {
        // A line to fix on the ticket: back to it.
        counterPay = null;
        panel = 'menu';
        return;
      }
      if (failure instanceof ApiError && failure.code === 'MANAGER_APPROVAL_EXPIRED') {
        register.approval = null;
        counterPay = null;
        panel = 'menu';
        createError = m.pos_approval_expired();
        approvalOpen = true;
        return;
      }
      counterError = toPresentedError(failure).message;
    } finally {
      counterBusy = false;
    }
  }

  /** RX-48: store credit and a gift voucher go before the other tenders; the server re-checks each. */
  function withStoredValue(
    settle: InstantSaleBody['settle'],
    draft: StoredValueSpendDraft | null,
  ): InstantSaleBody['settle'] {
    const first = storedValueTenders(draft, (minor) => toApiAmount(minor, currency));
    if (first.length === 0) return settle;
    return { ...settle, payments: [...first, ...settle.payments] };
  }

  /** ORD-5: the return credit goes first, as its own tender; the server re-checks its balance. */
  function withReturnCredit(
    settle: InstantSaleBody['settle'],
    credit: { creditId: string; amountMinor: bigint } | null,
  ): InstantSaleBody['settle'] {
    if (!credit || credit.amountMinor <= 0n) return settle;
    return {
      ...settle,
      payments: [
        returnCreditTender(credit.creditId, toApiAmount(credit.amountMinor, currency)),
        ...settle.payments,
      ],
    };
  }

  /** The sale went through on an earlier try: clear the till for the next one. */
  function counterStartNext() {
    counterWentThrough = false;
    counterUnknown = false;
    counterError = null;
    pendingCounterSale = null;
    counterPay = null;
    panel = 'menu';
    register.reset();
    toast.info(m.pay_counter_check_orders());
    focusSearch();
  }

  /** Offline: the sale and its tenders as one command; the server invoices it at sync. */
  async function offlineCounterSale(rows: SaleTenderDraft[]) {
    if (!menu || counterBusy) return;
    if (register.locked) {
      counterError = m.pay_counter_unresolved_offline();
      return;
    }
    counterBusy = true;
    counterError = null;
    try {
      const order = await captureOrderFromCart(register.cart, menu, null, cartDiscountCapture(), {
        payments: offlineSaleTenders(rows, currency),
      });
      track('pos_order_submitted', { order_type: 'counter', offline: true });
      track('pos_payment_completed', { method: rows.length > 1 ? 'split' : rows[0]!.method });
      offlineApproval = null; // used once (OFF-07)
      if (rows.some((r) => r.method === 'cash')) void cashTendered();
      const changeMinor = saleChangeMinor(rows);
      counterPay = null;
      panel = 'menu';
      register.reset();
      toast.success(m.pay_counter_saved_offline({ number: localOrderLabel(order) }), {
        description:
          changeMinor > 0n
            ? m.pos_give_change({ amount: money(changeMinor, currency) })
            : m.pos_sends_later(),
        action: { label: m.pos_print_bill(), onClick: () => void printBill(order) },
      });
      focusSearch();
    } catch (e) {
      counterError = offlineMessage(e);
    } finally {
      counterBusy = false;
    }
  }

  /** Other verticals: open the counter sale unpaid, as before ORD-3b. */
  async function counterPayLater() {
    if (counterRule !== 'open' || counterBusy || register.locked) return;
    counterPay = null;
    panel = 'menu';
    const order = await create(() => void counterPayLater());
    if (!order) return;
    payingFromCart = true;
    payLater(order);
  }

  // ── Offline flows (OFF-04) ────────────────────────────────────────────
  /** The order being paid offline (this till's projection). */
  let payingLocal = $state.raw<LocalOrder | null>(null);
  let payingLocalFromCart = $state(false);
  let recordingCash = $state(false);
  /** The offline order open in the dialog, and whether this till made it. */
  let offlineOpen = $state.raw<{ order: LocalOrder; mine: boolean } | null>(null);
  /** "Another till may be changing this order" before a round on it (§4.4, default 11). */
  let roundConfirm = $state.raw<LocalOrder | null>(null);
  let roundConfirmOpen = $state(false);

  function offlineMessage(e: unknown): string {
    if (e instanceof OfflineBlockedError) return e.message;
    return e instanceof Error ? e.message : String(e);
  }

  /** The open orders this device saved before the outage (raw server DTOs). */
  const savedOpenOrders = $derived.by((): unknown[] => {
    void openOrdersQuery.dataUpdatedAt;
    const raw = queryClient.getQueryData(posKeys.openOrders(businessId)) as
      { orders?: unknown[] } | unknown[] | undefined;
    return Array.isArray(raw) ? raw : Array.isArray(raw?.orders) ? raw.orders : [];
  });

  /** Put a saved server order into the outbox projection so it can be acted on. */
  async function adoptSaved(orderId: string): Promise<LocalOrder | null> {
    const raw = savedOpenOrders.find((o) => (o as { id?: unknown } | null)?.id === orderId);
    return raw ? ((await offlineOutbox.adopt(raw))?.order ?? null) : null;
  }

  /** Print a KOT from this till's projection and record it; browser print for the rest. */
  async function offlinePrintKot(
    order: LocalOrder,
    opts: { reprint?: boolean; quiet?: boolean } = {},
  ) {
    printingKot = true;
    try {
      const out = await printOfflineKot(order, tillCtx, { reprint: opts.reprint });
      if (!out.printed) {
        if (!opts.quiet) toast.info(m.pos_nothing_new_kitchen());
        return;
      }
      kotPrinted = [...kotPrinted, order.id];
      if (out.fallback) {
        kot = out.fallback;
        await tick();
        printElement(kotElement);
      }
      if (out.problem) toast.error(out.problem);
      else if (!opts.quiet)
        toast.success(
          opts.reprint
            ? m.pos_kot_reprinted()
            : out.atTill === false
              ? m.pos_kot_to_screens()
              : m.pos_kot_sent(),
        );
    } catch (e) {
      toast.error(m.pos_kot_print_failed(), { description: offlineMessage(e) });
    } finally {
      printingKot = false;
    }
  }

  /** Dine-in offline: capture the order (seated on its table), print the KOT, clear. */
  async function offlineSend() {
    if (!menu || creating) return;
    if (dineInNeedsTable) {
      openPanel('tables');
      return;
    }
    // An online try of this sale may have gone through: never capture it again offline.
    if (register.locked) {
      createError = m.pay_counter_unresolved_offline();
      return;
    }
    creating = true;
    createError = null;
    try {
      const order = await captureOrderFromCart(
        register.cart,
        menu,
        table ? { id: table.id, number: table.number } : null,
        cartDiscountCapture(),
      );
      // In the outbox now: the stored cart goes before the KOT prints.
      register.consume();
      track('pos_order_submitted', { order_type: register.cart.orderType, offline: true });
      offlineApproval = null; // used once (OFF-07)
      const forKitchen = order.items.some(isKitchenItem);
      if (forKitchen) await offlinePrintKot(order, { quiet: true });
      register.reset();
      sheetOpen = false;
      toast.success(
        table
          ? m.pos_offline_saved_table({ number: localOrderLabel(order), table: table.name })
          : m.pos_offline_saved({ number: localOrderLabel(order) }),
        {
          description: forKitchen ? m.pos_offline_saved_kot() : m.pos_offline_sends_later(),
          ...(access.pay && !leavesAfterSend
            ? { action: { label: m.pos_take_cash(), onClick: () => openOfflinePay(order, false) } }
            : {}),
        },
      );
      focusSearch();
    } catch (e) {
      createError = offlineMessage(e);
    } finally {
      creating = false;
    }
  }

  /** A round offline (or behind unsent commands): capture, print the new lines. */
  async function offlineRoundSend() {
    const round = register.cart.appendTo;
    if (!menu || !round || creating) return;
    creating = true;
    createError = null;
    try {
      const view = await offlineOutbox.order(round.orderId);
      if (!view && !(await adoptSaved(round.orderId))) {
        createError = m.pos_offline_round_not_saved();
        return;
      }
      const order = await captureRound(round.orderId, register.cart, menu, true);
      // In the outbox now: a reload while the KOT prints must not capture the round again.
      register.consume();
      if (order.items.some((i) => isKitchenItem(i) && !i.kotPrintedAt)) {
        await offlinePrintKot(order, { quiet: true });
      }
      register.reset();
      sheetOpen = false;
      toast.success(m.pos_round_added({ number: localOrderLabel(order) }), {
        description: netOffline ? m.pos_offline_sends_later() : undefined,
      });
      focusSearch();
    } catch (e) {
      createError = offlineMessage(e);
    } finally {
      creating = false;
    }
  }

  /** Takeaway offline: capture the order, print the KOT, take cash. */
  async function offlineCharge() {
    if (!menu || creating || payingLocal || register.consumed) return;
    // An online try of this sale may have gone through: never capture it again offline.
    if (register.locked) {
      createError = m.pay_counter_unresolved_offline();
      return;
    }
    creating = true;
    createError = null;
    try {
      const order = await captureOrderFromCart(register.cart, menu, null, cartDiscountCapture());
      // The order is in the outbox now (Offline orders reopens it): the
      // stored cart must not come back after a reload to be captured twice.
      register.consume();
      track('pos_order_submitted', { order_type: register.cart.orderType, offline: true });
      offlineApproval = null; // used once (OFF-07)
      if (order.items.some(isKitchenItem)) await offlinePrintKot(order, { quiet: true });
      sheetOpen = false;
      openOfflinePay(order, true);
    } catch (e) {
      createError = offlineMessage(e);
    } finally {
      creating = false;
    }
  }

  function openOfflinePay(order: LocalOrder, fromCart: boolean) {
    if (order.balanceDue <= 0.004) {
      toast.info(m.pos_already_paid({ number: localOrderLabel(order) }));
      if (fromCart) register.reset();
      return;
    }
    offlineOpen = null;
    payingLocal = order;
    payingLocalFromCart = fromCart;
    sheetOpen = false;
    offlineOutbox.refreshTakings();
    panel = 'offline-pay';
  }

  function closeOfflinePay() {
    if (payingLocalFromCart) register.reset();
    payingLocal = null;
    payingLocalFromCart = false;
    tenderApproval = null;
    panel = 'menu';
    focusSearch();
  }

  /**
   * One part of an offline payment (OFF-06, §8.1): cash, a card on the
   * terminal or UPI on the QR, each its own command. The panel stays open
   * while this till's estimate still shows a balance (a split).
   */
  async function recordOfflinePayment(p: OfflinePaymentInput) {
    const order = payingLocal;
    if (!order || recordingCash) return;
    recordingCash = true;
    const label =
      p.method === 'cash'
        ? m.pos_tender_cash()
        : p.method === 'card'
          ? m.pos_tender_card()
          : m.pos_tender_upi();
    try {
      await offlineOutbox.capture(
        {
          kind: 'payment.record',
          payload: {
            orderId: order.id,
            amount: p.amount,
            method: p.method,
            ...(p.method === 'cash' && p.received !== undefined && { cashReceived: p.received }),
            ...(p.cardLast4 && { cardLast4: p.cardLast4 }),
            ...(p.approvalCode && { approvalCode: p.approvalCode }),
            ...(p.upiReference && { upiReference: p.upiReference }),
            // §4.1: this part pays the till's bill in full.
            ...(p.amount >= Math.round(order.balanceDue * 100) / 100 - 0.005 && {
              settles: true,
            }),
          },
          // OFF-07: a manager approved this payment over a cap on the device.
          ...(tenderApproval?.orderId === order.id ? { approval: tenderApproval.approval } : {}),
        },
        { orderPending: true },
      );
      tenderApproval = null; // used once
      track('pos_payment_completed', { method: p.method });
      if (p.method === 'cash') void cashTendered();
      const change =
        p.method === 'cash' && p.received !== undefined
          ? Math.max(0, Math.round((p.received - p.amount) * 100) / 100)
          : 0;
      const after = (await offlineOutbox.order(order.id))?.order ?? order;
      if (after.balanceDue > 0.005) {
        // A split: take the rest another way.
        payingLocal = after;
        toast.success(
          m.pos_tender_recorded_left({
            method: label,
            amount: formatMoney(after.balanceDue.toFixed(2), currency),
          }),
        );
        return;
      }
      closeOfflinePay();
      toast.success(m.pos_tender_recorded({ method: label, number: localOrderLabel(after) }), {
        description:
          change > 0
            ? m.pos_give_change({ amount: formatMoney(change.toFixed(2), currency) })
            : m.pos_sends_later(),
        action: {
          label: m.pos_print_bill(),
          onClick: () => void printBill(after),
        },
      });
    } catch (e) {
      toast.error(
        p.method === 'cash'
          ? m.pos_record_failed_cash()
          : p.method === 'card'
            ? m.pos_record_failed_card()
            : m.pos_record_failed_upi(),
        {
          description: offlineMessage(e),
        },
      );
    } finally {
      recordingCash = false;
    }
  }

  /** The tenders this person's grant allows offline, as payment methods. */
  const offlineTenders = $derived<OfflineTender[]>(
    (
      [
        ['cash', 'cash'],
        ['card', 'card_terminal'],
        ['upi', 'upi_unverified'],
      ] as const
    )
      .filter(([, grant]) => offlineCaps?.tenders.includes(grant))
      .map(([method]) => method),
  );

  async function printBill(order: LocalOrder) {
    const ok = await printProvisionalBill(order, tillCtx).catch(() => false);
    if (ok) toast.success(m.pos_bill_printed(), { description: m.pos_bill_printed_body() });
    else
      toast.warning(m.pos_no_receipt_printer(), {
        description: m.pos_no_receipt_printer_body(),
      });
  }

  /** "Add items" on an offline order: confirm when another till may be on it (§4.4). */
  function offlineRound(order: LocalOrder, mine: boolean) {
    if (!mine) {
      roundConfirm = order;
      roundConfirmOpen = true;
      return;
    }
    offlineOpen = null;
    startRound({
      id: order.id,
      orderNumber: order.orderNumber ?? localOrderLabel(order),
      tableNumber: order.tableNumber ?? null,
    });
  }

  // ── Lines ─────────────────────────────────────────────────────────────
  let picking = $state.raw<{
    item: PosItem;
    line: CartLine | null;
    focusNote: boolean;
    /** CAT-9: the starting picks of a new line (a scanned variant). */
    choices?: LineChoices;
  } | null>(null);
  // CQ-20 (V-29): "2 left" on each size / colour in the picker.
  const pickerStock = usePickerVariantStock(
    () => businessId,
    () => picking?.item.id ?? null,
    () => stockOn && !netOffline && (picking?.item.variants?.length ?? 0) > 0,
  );

  function takeQty(): number {
    const q = pendingQty ?? 1;
    pendingQty = null;
    return q;
  }

  /**
   * Tap a tile or scan a code. CAT-9: a scanned variant code names the
   * variant, so it is added straight away unless the item still needs other
   * choices; a tapped item with variants opens the picker.
   */
  function pick(item: PosItem, variantId: string | null = null) {
    if (panel === 'success') startNext();
    if (register.locked || paying || payingLocal || register.consumed || readOnly) return;
    if (!item.isAvailable) {
      toast.warning(m.pos_item_sold_out({ item: item.name }));
      return;
    }
    const choices = defaultChoices(item, variantId);
    if (variantId ? needsChoices({ ...item, variants: [] }) : needsChoices(item)) {
      picking = { item, line: null, focusNote: false, choices };
      panel = 'modifiers';
      return;
    }
    add(item, choices, takeQty());
  }

  function add(item: PosItem, choices: LineChoices, quantity: number, overridden = false) {
    if (!menu) return;
    const what = overridden ? null : outReason(stock.states, item, choices);
    if (what) {
      stockConfirm = { what, run: () => add(item, choices, quantity, true) };
      return;
    }
    if (panel === 'success') startNext();
    // Taking payment for a captured sale: its lines are fixed (and no longer stored).
    if (payingLocal || register.consumed) return;
    const r = register.add(item, choices, menu, quantity);
    if (r.ok && overridden) register.replace(overrideLines(register.cart, [r.lineId]));
    if (!r.ok) {
      toast.warning(
        r.reason === 'full'
          ? m.pos_order_full()
          : r.reason === 'unavailable'
            ? m.pos_item_sold_out({ item: item.name })
            : r.reason === 'locked'
              ? m.pos_finish_checking()
              : m.pos_choose_options_first(),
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
    toast.info(m.pos_removed({ item: removed.line.name }), {
      duration: 5000,
      action: { label: m.common_undo(), onClick: () => register.undoRemove(removed) },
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
      toast.error(m.pos_favourites_failed(), { description: toPresentedError(e).message });
    }
  }

  async function toggleAvailability(item: PosItem) {
    try {
      await toggleItemAvailability(client, businessId, item.id);
      await invalidateCatalog(queryClient, businessId);
      toast.success(
        item.isAvailable
          ? m.pos_marked_sold_out({ item: item.name })
          : m.pos_available_again({ item: item.name }),
      );
    } catch (e) {
      toast.error(m.pos_availability_failed(), { description: toPresentedError(e).message });
    }
  }

  // ── Panels and overlays ───────────────────────────────────────────────
  let customerOpen = $state(false);
  let discountOpen = $state(false);
  let approvalOpen = $state(false);
  let helpOpen = $state(false);
  let navOpen = $state(false);
  let sheetOpen = $state(false);

  // ── Held sales (QA P2-2) ──────────────────────────────────────────────
  function holdSale() {
    const outcome = register.hold();
    if (outcome === 'ok') {
      toast.success(m.pos_held_toast(), { description: m.pos_held_toast_body() });
      focusSearch();
    } else if (outcome === 'full') {
      toast.error(m.pos_held_full());
    }
  }

  function recallHeld(id: string) {
    const outcome = register.recall(id);
    if (outcome === 'ok') {
      panel = 'menu';
      if (!desk.current) sheetOpen = true;
    } else if (outcome === 'busy') {
      toast.warning(m.pos_held_busy());
    }
  }

  function openPanel(p: 'tables' | 'orders' | 'held') {
    if (paying || counterPay) return;
    picking = null;
    sheetOpen = false;
    panel = panel === p ? 'menu' : p;
    if (p === 'orders') void openOrdersQuery.refetch();
  }

  function closePanel() {
    if (panel === 'modifiers') return closePicker();
    if (panel === 'success') return startNext();
    if (panel === 'payment' && paying) return payLater(paying);
    if (panel === 'offline-pay') return closeOfflinePay();
    if (panel === 'counter-pay') return closeCounterPay();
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
        .catch(() => toast.error(m.pos_round_open_failed()));
    }
  }

  function startRound(order: { id: string; orderNumber: string; tableNumber: string | null }) {
    // An unresolved round keeps its key until it is retried or cleared:
    // switching away would drop it (and a round that did go in could be rung again).
    if ((register.cart.lines.length > 0 && !register.cart.appendTo) || register.unresolved) {
      toast.warning(m.pos_send_or_clear_first());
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
        F10: () => !event.shiftKey && !paying && !payingLocal && primary(),
      };
      const handler = run[event.key];
      // F5 and the browser's own keys pass through.
      if (!handler || (dialogOpen && event.key !== 'F1')) return;
      if ((panel === 'payment' || panel === 'counter-pay') && event.key !== 'F1') return;
      event.preventDefault();
      handler();
      return;
    }
    if (overlay || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape' && !isTextField(event.target)) {
      if (panel === 'tables' || panel === 'orders' || panel === 'held') {
        event.preventDefault();
        closePanel();
      } else if (register.selected) {
        register.select(null);
      }
      return;
    }
    if (
      isTextField(event.target) ||
      panel === 'payment' ||
      panel === 'counter-pay' ||
      panel === 'modifiers'
    )
      return;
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
    // CAT-9: an item's or a variant's barcode, or a SKU.
    const hit = menu ? findByCode(menu, code) : null;
    if (!hit) {
      // Scan to add: a manager may make it a product (STAFF just see "not found").
      const add = offersAddProduct(access, online);
      toast.warning(m.pos_no_barcode({ code }), {
        ...(add && {
          duration: 10_000,
          action: {
            label: m.pos_scan_add_product(),
            style: 'button' as const,
            onClick: () => void goto(addProductHref(page.tenant, code)),
          },
        }),
      });
      // RX-19: the shop till opens the search with the code in it, so the
      // cashier can find the piece by name or style instead.
      if (posLayout.codeSearch) {
        query = code;
        if (panel !== 'menu' && panel !== 'success') closePanel();
        queueMicrotask(() => searchRef?.focus());
      }
      return;
    }
    pick(hit.item, hit.variantId);
  }

  // Scan to add: back from the new-item page with the product for the cart.
  // A cached menu may predate it: one refetch, then it goes in or is dropped.
  // svelte-ignore state_referenced_locally
  let pendingScan = $state<PendingTillScan | null>(initialScan);
  let pendingRefetched = false;
  $effect(() => {
    if (!pendingScan || !menu) return;
    const hit = resolveTillScan(menu, pendingScan);
    if (hit || pendingRefetched) {
      pendingScan = null;
      if (hit) untrack(() => pick(hit.item, hit.variantId));
      return;
    }
    pendingRefetched = true;
    void menuQuery.refetch();
  });

  // ── Notices (one at a time, brief §6) ─────────────────────────────────
  type NoticeKind =
    | 'lock'
    | 'placed'
    | 'manager'
    | 'offline-approval'
    | 'offline-approved'
    | 'offline-refused'
    | 'menu'
    | 'price'
    | 'error'
    | 'table'
    | 'drawer'
    | 'approved'
    | null;
  /**
   * CQ-3: "Drawer not open" before Charge, while cash is a tender and the
   * business needs a drawer for it (online; offline the payment screen warns).
   */
  const drawerBanner = $derived(
    !readOnly &&
      register.cart.lines.length > 0 &&
      mode === 'takeaway' &&
      !register.placed &&
      drawerBannerShown({
        status: drawerQuery.data,
        cashOffered: tenders.includes('cash'),
        online: !sellOffline,
      }),
  );
  /** Offline: the grant's drawer rule and the drawer state last read online. */
  const offlineDrawer = $derived({
    required: grantCashDrawerRequired(offlineOutbox.claims?.limits),
    open: drawerQuery.data ? drawerQuery.data.open : null,
  });
  const noticeKind = $derived.by((): NoticeKind => {
    if (register.locked && createError) return 'lock';
    if (register.placed && !paying) return 'placed';
    if (quoteCode === 'DISCOUNT_REQUIRES_MANAGER') return 'manager';
    if (cartDiscountVerdict?.needsApproval && cartDiscountVerdict.beyondApproval === null) {
      return cartApproval ? 'offline-approved' : 'offline-approval';
    }
    if (cartDiscountVerdict?.needsApproval) {
      return 'offline-refused';
    }
    if (register.notices.length > 0) return 'menu';
    if (priceNotice) return 'price';
    if (createError) return 'error';
    if (dineInNeedsTable && register.cart.lines.length > 0) return 'table';
    if (drawerBanner) return 'drawer';
    if (register.approval && approvalToken) return 'approved';
    return null;
  });

  const count = $derived(register.cart.lines.reduce((n, l) => n + l.quantity, 0));
  const total = $derived(
    quote.status === 'ready' ? money(quote.pricing.totalMinor, currency) : null,
  );
  const payingLabel = $derived(
    counterPay
      ? m.pay_counter_ticket_locked()
      : paying
        ? panel === 'success'
          ? onAccountMinor(paying) > 0n
            ? m.pos_on_account_order({ number: callNumber(paying) })
            : m.pos_paid_order({ number: callNumber(paying) })
          : m.pos_paying_order({ number: callNumber(paying) })
        : payingLocal
          ? m.pos_paying_order({ number: localOrderLabel(payingLocal) })
          : null,
  );
  const dateLabel = $derived(
    new Intl.DateTimeFormat(uiDateLocale(), {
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
      label: m.pos_rail_till(),
      icon: 'pos',
      active: panel !== 'tables' && panel !== 'orders' && panel !== 'held',
      onSelect: () =>
        panel === 'tables' || panel === 'orders' || panel === 'held' ? closePanel() : undefined,
    },
    ...(access.tables
      ? [
          {
            id: 'tables',
            label: m.pos_rail_tables(),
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
            label: m.pos_rail_open_orders(),
            icon: 'open-orders' as const,
            shortcut: 'F6',
            badge: openCount || null,
            active: panel === 'orders',
            disabled: !!paying,
            onSelect: () => openPanel('orders'),
          },
        ]
      : []),
    // QA P2-2: sales held on this till.
    ...(access.sell
      ? [
          {
            id: 'held',
            label: m.pos_rail_held(),
            icon: 'hold' as const,
            badge: register.parked.length || null,
            active: panel === 'held',
            disabled: !!paying,
            onSelect: () => openPanel('held'),
          },
        ]
      : []),
    // RX-19: the shop till's Return (online only: the server holds the bill).
    ...(access.returns
      ? [
          {
            id: 'return',
            label: m.pos_rail_return(),
            icon: 'refund' as const,
            active: returnOpen,
            disabled: !!paying || readOnly || sellOffline,
            onSelect: () => openReturn(null),
          },
        ]
      : []),
  ]);
  const railFooter = $derived<TillRailItem[]>([
    {
      id: 'keys',
      label: m.pos_rail_shortcuts(),
      icon: 'keyboard',
      shortcut: '?',
      onSelect: () => (helpOpen = true),
    },
    { id: 'menu', label: m.pos_rail_menu(), icon: 'drag', onSelect: () => (navOpen = true) },
  ]);

  // An update reload waits for the sale (pwa-brief §5.2): a ticket, an open
  // payment, or (once FND §10 lands) an offline replay.
  deferUpdatesWhile(() =>
    posDefersUpdate({
      cartLines: register.cart.lines.length,
      paymentOpen: paying !== null || panel === 'payment' || panel === 'offline-pay',
      syncing: (offlineOutbox.status?.pending ?? 0) > 0,
    }),
  );
  const canFullscreen = useFullscreenAvailable();

  async function fullScreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      toast.info(m.pos_fullscreen_unavailable());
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
          label={m.pos_view_options()}
          icon="columns"
          variant="ghost"
          class="shrink-0"
        />
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end" class="min-w-60">
      <DropdownMenu.Group>
        <DropdownMenu.GroupHeading>{m.pos_tiles_heading()}</DropdownMenu.GroupHeading>
        {#each [['auto', m.pos_density_auto()], ['photo', m.pos_density_photo()], ['compact', m.pos_density_compact()]] as const as [value, label] (value)}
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
          {m.pos_print_kot_on_charge()}
        </DropdownMenu.CheckboxItem>
      {/if}
      {#if canFullscreen.current}
        <DropdownMenu.Separator />
        <DropdownMenu.Item onSelect={fullScreen}
          ><Icon name="fullscreen" />{m.pos_fullscreen()}</DropdownMenu.Item
        >
      {/if}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/snippet}

{#snippet notice()}
  {#if noticeKind === 'lock'}
    <Alert tone="warning" title={m.pos_notice_checking()} role="alert">{createError}</Alert>
  {:else if noticeKind === 'placed'}
    <Alert
      tone="info"
      title={m.pos_placed_title({ number: register.cart.attempt?.orderNumber ?? '' })}
      role="status">{m.pos_placed_body()}</Alert
    >
  {:else if noticeKind === 'manager'}
    <div class="flex flex-col gap-2" role="alert">
      <p class="text-sm text-foreground">
        {#if approvalDiscount?.type === 'percentage'}{m.pos_discount_over_pct({
            percent: Number(approvalDiscount.value),
            limit: STAFF_MAX_DISCOUNT_PERCENT,
          })}{:else}{m.pos_discount_over()}{/if}
      </p>
      <div class="grid auto-cols-fr grid-flow-col gap-2">
        {#if access.managerApproval}
          <Button class="h-12 px-2" onclick={() => (approvalOpen = true)}
            >{access.remoteApproval ? m.pos_ask_manager() : m.pos_manager_pin()}</Button
          >
        {/if}
        <Button
          variant="outline"
          class="h-12 px-2"
          onclick={() => register.capDiscounts(STAFF_MAX_DISCOUNT_PERCENT, lastPromotionMinor)}
          >{m.pos_set_to_pct({ percent: STAFF_MAX_DISCOUNT_PERCENT })}</Button
        >
        <Button variant="outline" class="h-12 px-2" onclick={() => register.clearDiscounts()}
          >{m.common_remove()}</Button
        >
      </div>
    </div>
  {:else if noticeKind === 'offline-approval'}
    <div class="flex flex-col gap-2" role="alert" data-offline-approval-notice>
      <p class="text-sm text-foreground">
        {m.pos_offline_discount_over_limit()}
      </p>
      <div class="grid auto-cols-fr grid-flow-col gap-2">
        <Button
          size="touch"
          class="px-2"
          data-ask-manager="cart"
          onclick={() => (approvalFor = 'discount')}>{m.pos_ask_manager()}</Button
        >
        <Button
          variant="outline"
          size="touch"
          class="px-2"
          onclick={() => register.capDiscounts(STAFF_MAX_DISCOUNT_PERCENT, lastPromotionMinor)}
          >{m.pos_set_to_pct({ percent: STAFF_MAX_DISCOUNT_PERCENT })}</Button
        >
        <Button
          variant="outline"
          size="touch"
          class="px-2"
          onclick={() => register.clearDiscounts()}>{m.common_remove()}</Button
        >
      </div>
    </div>
  {:else if noticeKind === 'offline-refused'}
    <div class="flex flex-col gap-2" role="alert" data-offline-refused-notice>
      <p class="text-sm text-foreground">
        {m.pos_offline_refused_notice()}
      </p>
      <div class="grid auto-cols-fr grid-flow-col gap-2">
        <Button
          variant="outline"
          size="touch"
          class="px-2"
          onclick={() => register.capDiscounts(STAFF_MAX_DISCOUNT_PERCENT, lastPromotionMinor)}
          >{m.pos_set_to_pct({ percent: STAFF_MAX_DISCOUNT_PERCENT })}</Button
        >
        <Button
          variant="outline"
          size="touch"
          class="px-2"
          onclick={() => register.clearDiscounts()}>{m.common_remove()}</Button
        >
      </div>
    </div>
  {:else if noticeKind === 'offline-approved'}
    <p class="flex items-center gap-1.5 text-sm text-muted-foreground" data-offline-approved>
      <Icon name="check-circle" size={16} class="text-success" />{m.pos_discount_approved_here({
        name:
          offlineOutbox.claims?.staff.find((s) => s.uid === cartApproval?.approverUserId)?.name ??
          m.pos_a_manager(),
      })}
    </p>
  {:else if noticeKind === 'menu'}
    <Alert tone="info" title={m.pos_menu_changed({ vertical })} role="status">
      <ul class="flex flex-col gap-0.5">
        {#each register.notices as n, i (i)}
          <li>
            {#if n.kind === 'removed'}{n.reason === 'gone'
                ? m.pos_notice_removed_gone({ vertical, item: n.name })
                : m.pos_notice_removed_sold_out({ item: n.name })}
            {:else if n.kind === 'choose-again'}{m.pos_notice_choose_again({ item: n.name })}
            {:else}{m.pos_notice_price({
                item: n.name,
                from: money(n.fromMinor, currency),
                to: money(n.toMinor, currency),
              })}{/if}
          </li>
        {/each}
      </ul>
      {#snippet actions()}<Button
          variant="ghost"
          size="sm"
          onclick={() => register.dismissNotices()}>{m.common_got_it()}</Button
        >{/snippet}
    </Alert>
  {:else if noticeKind === 'price'}
    <Alert tone="info" role="status">
      {priceNotice}
      {#snippet actions()}<Button variant="ghost" size="sm" onclick={() => (priceNotice = null)}
          >{m.common_got_it()}</Button
        >{/snippet}
    </Alert>
  {:else if noticeKind === 'error'}
    <Alert tone="destructive" role="alert">
      {createError}
      {#snippet actions()}<Button variant="ghost" size="sm" onclick={() => (createError = null)}
          >{m.common_dismiss()}</Button
        >{/snippet}
    </Alert>
  {:else if noticeKind === 'table'}
    <p class="flex items-center gap-2 text-sm text-muted-foreground">
      <Icon name="tables" size={16} />{m.pos_choose_table()}
    </p>
  {:else if noticeKind === 'drawer'}
    <Alert tone="warning" title={m.pos_drawer_banner_title()} role="status">
      <span data-drawer-banner>{m.pos_drawer_banner_body()}</span>
      {#snippet actions()}<Button
          variant="outline"
          size="sm"
          onclick={() => (drawerSheetOpen = true)}
          data-drawer-banner-open>{m.pay_drawer_open()}</Button
        >{/snippet}
    </Alert>
  {:else if noticeKind === 'approved'}
    <p class="flex items-center gap-1.5 text-sm text-muted-foreground">
      <Icon name="check-circle" size={16} class="text-success" />{m.pos_discount_approved({
        name: register.approval?.approverName ?? '',
      })}
    </p>
  {/if}
{/snippet}

{#snippet ticket(variant: 'panel' | 'sheet')}
  {#if payingOrder && payingLabel}
    <!-- CQ-26 (CE-2): an existing order's own bill and customer, read only. -->
    <PayingOrderTicket
      order={payingOrder}
      customer={payingCustomer}
      customerLoading={payingCustomerQuery.isFetching && !payingCustomer}
      points={payingCustomer && access.loyalty
        ? {
            balance: payingLoyaltyQuery.data?.balance ?? null,
            tierName: payingLoyaltyQuery.data?.tier?.name ?? null,
          }
        : null}
      showCustomer={access.customers}
      canAttach={canAttachToPaying}
      offline={attachOffline}
      attaching={attachingCustomer}
      {payingLabel}
      paid={panel === 'success'}
      onAttach={() => {
        customerFor = 'paying';
        customerOpen = true;
      }}
    />
  {:else if menu}
    <Ticket
      cart={register.cart}
      {menu}
      {currency}
      orderTypes={access.orderTypes}
      eatHere={access.eatHere}
      {table}
      {customer}
      customerLoading={customerQuery.isFetching && !customer}
      showCustomer={access.customers}
      {quote}
      {serverLines}
      {promotionHints}
      selected={register.selected}
      justAdded={register.justAdded}
      locked={register.locked || readOnly}
      placed={register.placed}
      {payingLabel}
      paid={panel === 'success' && !!paying}
      paidOnAccount={panel === 'success' && !!paying && onAccountMinor(paying) > 0n}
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
      showSku={posLayout.cartShowsSku}
      kitchen={posLayout.kitchen}
      salespeople={posLayout.salesperson ? salespeople : null}
      onSalesperson={(id) => register.setSalesperson(id)}
      onLineSoldBy={(lineId, id) => register.setLineSoldBy(lineId, id)}
      onLineDiscount={posLayout.lineDiscounts
        ? (line) => {
            lineDiscountFor = line.lineId;
            lineDiscountOpen = true;
          }
        : null}
      {notice}
      onDone={() => (sheetOpen = false)}
      onOrderType={(t) => register.setOrderType(t)}
      onOnlineApp={offerApps ? () => (appOpen = true) : null}
      onTable={() => openPanel('tables')}
      onCustomer={() => {
        customerFor = 'cart';
        customerOpen = true;
      }}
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
      onHold={access.sell && !readOnly ? holdSale : null}
      heldCount={register.parked.length}
      onHeld={() => openPanel('held')}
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
        start={picking.choices ?? null}
        initialQuantity={picking.line?.quantity ?? 1}
        focusNote={picking.focusNote}
        onSubmit={submitChoices}
        onBack={closePicker}
        optionOut={(id) => optionStock(stock.states, picking!.item.id, id)?.state === 'out'}
        variantLeft={(id) => pickerStock.left(id)}
      />
    {/key}
  {:else if panel === 'payment' && paying}
    {#key paying.id}
      <PaymentPanel
        order={paying}
        {businessId}
        {tenders}
        initialTender={tender}
        upiQr={access.upiQr && upiQrReady}
        businessName={page.businessName}
        quotedTotalMinor={quotedForPay}
        tenant={page.tenant}
        timezone={page.timezone}
        {showKeys}
        onUpdate={(o) => (paying = o)}
        onCashTendered={cashTendered}
        onPaid={paid}
        onPayLater={payLater}
        returnCredit={access.returnCredit}
        initialCreditId={exchangeCredit}
        onReturnCreditUsed={() => (exchangeCredit = null)}
        onAccount={access.onAccount
          ? {
              customer: paying.customerId
                ? {
                    id: paying.customerId,
                    name:
                      customer && customer.id === paying.customerId
                        ? shortName(customer.name)
                        : m.pay_on_account_this_customer(),
                  }
                : null,
            }
          : null}
        storedValue={access.storeCredit || access.giftVoucher
          ? {
              wallet: access.storeCredit,
              voucher: access.giftVoucher,
              timeZone: page.timezone,
              customer: paying.customerId
                ? {
                    id: paying.customerId,
                    name:
                      customer && customer.id === paying.customerId
                        ? shortName(customer.name)
                        : m.pay_on_account_this_customer(),
                  }
                : null,
            }
          : null}
      />
    {/key}
  {:else if panel === 'counter-pay' && counterPay}
    <CounterPayPanel
      totalMinor={counterPay.totalMinor}
      {currency}
      tenders={counterPay.mode === 'offline' ? offlineTenders : tenders}
      initialTender={tender}
      mode={counterPay.mode}
      {businessId}
      businessName={page.businessName}
      upiQr={access.upiQr && upiQrReady}
      busy={counterBusy}
      error={counterError}
      unknown={counterUnknown}
      mismatch={counterPay.mismatch}
      drawerClosed={counterDrawer}
      {offlineDrawer}
      offlineCaps={counterPay.mode === 'offline'
        ? {
            manager: offlineCaps?.approveOffline ?? false,
            limits: offlineOutbox.claims?.limits ?? null,
            usedThisPeriod: offlineTakingsTotal(
              offlineOutbox.takings ?? { grantId: '', cash: 0, card: 0, upi: 0 },
            ),
          }
        : null}
      canPayLater={counterRule === 'open' && counterPay.mode === 'online' && !register.locked}
      wentThrough={counterWentThrough}
      onStartNext={counterStartNext}
      {showKeys}
      returnCredit={access.returnCredit}
      initialCreditId={exchangeCredit}
      customerId={register.cart.customerId ?? null}
      onAccount={access.onAccount && counterPay.mode === 'online'
        ? {
            customer:
              customer && register.cart.customerId
                ? { id: register.cart.customerId, name: shortName(customer.name) }
                : null,
          }
        : null}
      storedValue={access.storeCredit || access.giftVoucher
        ? {
            wallet: access.storeCredit,
            voucher: access.giftVoucher,
            timeZone: page.timezone,
            customer:
              customer && register.cart.customerId
                ? { id: register.cart.customerId, name: shortName(customer.name) }
                : null,
          }
        : null}
      onSubmit={(rows, opts) => void submitCounterSale(rows, opts)}
      onBack={closeCounterPay}
      onPayLater={() => void counterPayLater()}
    />
  {:else if panel === 'success' && paying}
    <SuccessPanel
      order={paying}
      {businessId}
      changeMinor={paidChange}
      customer={payingFromCart ? customer : payingCustomer}
      timezone={page.timezone}
      canSend={access.sendReceipt}
      canPrintKot={access.printKot &&
        (paying.orderType !== 'dine_in' || access.eatHere) &&
        orderUsesKitchen(paying.orderType)}
      kotPrinted={kotPrinted.includes(paying.id)}
      {printingKot}
      {showKeys}
      onPrintKot={() => paying && kitchenTicket(paying.id)}
      onNewOrder={startNext}
      canAlter={access.alterations && online}
      serviceItems={menu
        ? alterationServiceItems(menu.items, (minor) => money(minor, currency))
        : []}
      tenant={page.tenant}
      businessName={page.businessName}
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
  {:else if panel === 'offline-pay' && payingLocal}
    {#key payingLocal.id}
      <OfflineCashPanel
        order={payingLocal}
        {currency}
        tenders={offlineTenders}
        manager={offlineCaps?.approveOffline ?? false}
        limits={offlineOutbox.claims?.limits ?? null}
        {offlineDrawer}
        usedThisPeriod={offlineTakingsTotal(
          offlineOutbox.takings ?? { grantId: '', cash: 0, card: 0, upi: 0 },
        )}
        busy={recordingCash}
        approved={tenderApproval?.orderId === payingLocal.id}
        onRequestApproval={() => (approvalFor = 'tender')}
        onRecord={(p) => void recordOfflinePayment(p)}
        onPrintBill={() => payingLocal && void printBill(payingLocal)}
        onPayLater={closeOfflinePay}
      />
    {/key}
  {:else if panel === 'held'}
    <HeldSalesPanel
      sales={register.parked}
      {menu}
      {now}
      busy={register.cart.lines.length > 0 || !!register.cart.appendTo}
      onRecall={recallHeld}
      onDiscard={(id) => {
        const sale = register.discardHeld(id);
        if (sale) {
          toast.info(m.pos_held_discarded(), {
            action: { label: m.common_undo(), onClick: () => register.restoreHeld(sale) },
          });
        }
      }}
      onClose={closePanel}
    />
  {:else if panel === 'orders' && outboxOn && netOffline}
    <OfflineOrdersPanel
      saved={savedOpenOrders}
      {currency}
      {now}
      onOpen={(order, mine) => (offlineOpen = { order, mine })}
      onClose={closePanel}
    />
  {:else if panel === 'orders'}
    <OpenOrdersPanel
      orders={openOrdersQuery.data}
      loading={openOrdersQuery.isFetching}
      error={openOrdersQuery.isError ? openOrdersQuery.error : null}
      {now}
      tenant={page.tenant}
      orderTypes={access.orderTypes}
      canAddRound={access.addRounds && !readOnly}
      canPrintKot={access.printKot && !readOnly}
      canPay={!readOnly}
      onRetry={() => openOrdersQuery.refetch()}
      onPay={(id) => void openPay(id)}
      onKot={(id) => void kitchenTicket(id)}
      onRound={(o) => startRound(o)}
      onClose={closePanel}
      {businessId}
      timezone={page.timezone}
      onReturn={access.returns && !readOnly && !sellOffline
        ? (id) => {
            closePanel();
            openReturn(id);
          }
        : null}
    />
  {/if}
{/snippet}

{#snippet searchBox(cls: string)}
  <div class={cn('flex min-w-0 items-center gap-2', cls)}>
    {@render searchField()}
    {#if posLayout.codeSearch && !readOnly}
      <IconButton
        label={m.pos_scan_camera_open()}
        icon="barcode"
        variant="outline"
        size="touch"
        class="shrink-0 rounded-full"
        onclick={() => (cameraOpen = true)}
        data-camera-scan-open
      />
    {/if}
  </div>
{/snippet}

{#snippet searchField()}
  <div class="relative min-w-0 flex-1">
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
        if (panel === 'tables' || panel === 'orders' || panel === 'held') panel = 'menu';
      }}
      onfocus={() => panel === 'success' && startNext()}
      onkeydown={(e) => {
        if (e.key === 'Enter' && menu) {
          e.preventDefault();
          // Any of the item's names, English or Hindi / Marathi (i18n PR 4).
          const first = query.trim()
            ? searchPosItems(menu, query, { codes: posLayout.codeSearch }).find(
                (i) => i.isAvailable,
              )
            : null;
          const exact = findByCode(menu, query);
          if (exact) {
            pick(exact.item, exact.variantId);
            query = '';
          } else if (first) {
            pick(first);
            query = '';
          } else if (posLayout.codeSearch && looksLikeCode(query)) {
            scanned(query.trim());
          }
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          gridRef?.querySelector<HTMLElement>('[data-tile-button]')?.focus();
        } else if (e.key === 'Escape' && query) {
          e.preventDefault();
          query = '';
        }
      }}
      aria-label={m.pos_search_label({ vertical })}
      aria-keyshortcuts="F2"
      placeholder={desk.current || !wide.current
        ? m.pos_search_placeholder_long()
        : m.pos_search_placeholder()}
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
    <TillRail items={railItems} footer={railFooter} label={m.pos_rail_till()}>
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
          label={m.pos_open_menu()}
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
        <!-- CQ-12: QR/online orders waiting, even with the rail collapsed. -->
        <WaitingOrdersChip tenant={page.tenant} touch />
        <CallsButton />
        {#if clock?.enabled}
          <ClockControl
            businessId={page.businessId}
            timezone={page.timezone}
            access={clock}
            showRecent={clock.history}
            variant="till"
            compact={!desk.current}
          />
        {/if}
        {#if outboxOn}
          <SyncIndicator
            timeZone={page.timezone}
            touch
            compact={!wide.current}
            onOpen={() => (syncOpen = true)}
          />
        {:else if desk.current || !online || saved.current}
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
            {saved.current?.text ?? (online ? m.pos_status_online() : m.pos_status_offline())}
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
    {#if readOnlyStart}
      <OfflineBanner touch />
    {:else if outboxOn && netOffline && sellOffline}
      <div
        class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-warning-soft px-5 py-2.5 text-sm text-warning-soft-foreground"
        role="status"
        data-offline-selling
      >
        <Icon name="wifi-off" size={16} class="shrink-0" />
        <span class="min-w-0 flex-1"
          ><span class="font-medium">{m.pos_offline_selling_title()}</span>
          {m.pos_offline_selling_body()}</span
        >
      </div>
    {:else if outboxOn && netOffline && offlineGateReason}
      <div
        class="shrink-0 border-b bg-warning-soft px-5 py-2.5 text-sm text-warning-soft-foreground"
        role="status"
      >
        <Icon name="wifi-off" size={16} class="mr-1.5 inline" />{offlineGateReason}
      </div>
    {:else if offlineLong}
      <div
        class="shrink-0 border-b bg-warning-soft px-5 py-2.5 text-sm text-warning-soft-foreground"
        role="status"
      >
        <Icon name="wifi-off" size={16} class="mr-1.5 inline" />{m.pos_offline_build()}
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
        {#if menuQuery.isError && !menu && (netOffline || !online)}
          <!-- Offline with nothing saved (OFF-04): say what fixes it, not "can't reach". -->
          <div data-menu-not-saved>
            <EmptyState
              align="start"
              icon="wifi-off"
              title={m.pos_menu_not_saved_title({ vertical })}
              description={m.pos_menu_not_saved_body()}
            >
              {#snippet actions()}
                <Button
                  variant="outline"
                  size="touch"
                  loading={menuQuery.isFetching}
                  onclick={() => menuQuery.refetch()}>{m.common_try_again()}</Button
                >
              {/snippet}
            </EmptyState>
          </div>
        {:else if menuQuery.isError && !menu}
          <ErrorState
            title={m.pos_menu_load_failed({ vertical })}
            message={toPresentedError(menuQuery.error).message}
            onRetry={() => menuQuery.refetch()}
            retrying={menuQuery.isFetching}
            class="items-start text-left"
          />
        {:else if !menu}
          <div class="flex flex-col gap-4" aria-busy="true">
            <span class="sr-only">{m.pos_menu_loading_sr({ vertical })}</span>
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
            title={m.pos_menu_empty_title({ vertical })}
            description={access.editLayout
              ? m.pos_menu_empty_editor({ vertical })
              : m.pos_menu_empty_staff({ vertical })}
          >
            {#snippet actions()}
              {#if access.editLayout}<Button href="{page.tenant}/menu/items/new"
                  >{m.pos_add_item()}</Button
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
            codeSearch={posLayout.codeSearch}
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
      aria-label={m.pos_order_label()}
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
          >{count === 0 ? m.pos_no_items_yet() : m.pos_items_view_order({ count })}</span
        >
        <span class="text-lg leading-6 font-bold whitespace-nowrap text-foreground tabular-nums"
          >{count === 0 ? '—' : quote.status === 'ready' ? total : m.pos_updating()}</span
        >
      </span>
    </Button>
    <!-- Longer Hindi/Marathi labels wrap to two lines instead of squeezing the total. -->
    <Button
      class="h-14 max-w-[55%] shrink rounded-2xl px-4 text-center text-base leading-5 font-semibold whitespace-normal shadow-sm disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
      disabled={!ready() || !!paying}
      onclick={primary}
    >
      {creating
        ? m.pos_sending()
        : mode === 'takeaway'
          ? m.pos_charge()
          : mode === 'round'
            ? m.pos_send_round()
            : m.pos_send_kitchen()}
    </Button>
  </div>
  <Sheet.Root open={sheetOpen} onOpenChange={(o) => (sheetOpen = o)}>
    <Sheet.Content side="bottom" class="h-[calc(100dvh-0.5rem)] gap-0 p-0" showClose={false}>
      <Sheet.Title class="sr-only">{m.pos_order_label()}</Sheet.Title>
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
        >{panel === 'payment' || panel === 'offline-pay'
          ? m.pos_take_payment()
          : panel === 'counter-pay'
            ? m.pay_counter_title()
            : panel === 'held'
              ? m.pos_rail_held()
              : panel === 'success'
                ? m.pos_paid()
                : panel === 'tables'
                  ? m.pos_rail_tables()
                  : panel === 'orders'
                    ? m.pos_rail_open_orders()
                    : m.pos_choices()}</Sheet.Title
      >
      {@render panelBody()}
    </Sheet.Content>
  </Sheet.Root>
{/if}

{#if posLayout.codeSearch}
  <CameraScanSheet
    open={cameraOpen}
    onOpenChange={(o) => (cameraOpen = o)}
    onCode={(code) => scanned(code)}
  />
{/if}
{#if access.returns}
  <ReturnSheet
    bind:open={returnOpen}
    {businessId}
    businessName={page.businessName}
    {client}
    orderId={returnOrderId}
    tenant={page.tenant}
    timezone={page.timezone}
    canSell={access.sell && access.pay}
    limit={access.returnLimit}
    canScan
    {invoiceExample}
    onStartExchange={access.returnCredit ? startExchange : null}
  />
{/if}
{#if access.sellVoucher}
  <IssueVoucherDialog
    bind:open={voucherSaleOpen}
    {client}
    {businessId}
    businessName={page.businessName}
    {currency}
    timezone={page.timezone}
    onIssued={(r) => {
      if (r.voucher.method === 'cash') void cashTendered();
      void invalidateStoredValue(queryClient, businessId);
    }}
  />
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
                label: m.pos_rail_tables(),
                icon: 'tables' as const,
                onSelect: () => openPanel('tables'),
              },
            ]
          : []),
        ...(access.openOrders
          ? [
              {
                id: 'orders',
                label: m.pos_rail_open_orders(),
                icon: 'open-orders' as const,
                badge: openCount,
                onSelect: () => openPanel('orders'),
              },
            ]
          : []),
        ...(access.sell
          ? [
              {
                id: 'held',
                label: m.pos_rail_held(),
                icon: 'hold' as const,
                badge: register.parked.length,
                onSelect: () => openPanel('held'),
              },
            ]
          : []),
        ...(access.returns && !readOnly && !sellOffline
          ? [
              {
                id: 'return',
                label: m.pos_rail_return(),
                icon: 'refund' as const,
                onSelect: () => openReturn(null),
              },
            ]
          : []),
        ...(access.sellVoucher && !readOnly && !netOffline
          ? [
              {
                id: 'sell-voucher',
                label: m.finance_sv_issue_button(),
                icon: 'gift' as const,
                onSelect: () => (voucherSaleOpen = true),
              },
            ]
          : []),
        ...(access.openDrawer && drawerHere && !readOnly
          ? [
              {
                id: 'drawer',
                label: m.pos_open_drawer(),
                icon: 'cash' as const,
                onSelect: () => void openDrawerNow(),
              },
            ]
          : []),
        {
          id: 'keys',
          label: m.pos_rail_shortcuts(),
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
    current={customerFor === 'paying' ? payingCustomer : customer}
    onAttach={(c) =>
      customerFor === 'paying' && payingOrder ? void attachToPaying(c) : register.setCustomer(c)}
    onOpenChange={(o) => (customerOpen = o)}
  />
{/if}
{#if posLayout.lineDiscounts}
  <!-- RX-20: a discount on the selected line, before the bill's. -->
  <DiscountDialog
    open={lineDiscountOpen && lineDiscountLine !== null}
    current={lineDiscountLine?.discount ?? null}
    {currency}
    staffCap={access.staffDiscountCap}
    canAskManager={access.managerApproval}
    lineName={lineDiscountLine?.name ?? null}
    onApply={(d) => {
      if (lineDiscountFor) register.setLineDiscount(lineDiscountFor, d);
    }}
    onOpenChange={(o) => (lineDiscountOpen = o)}
  />
{/if}
<DiscountDialog
  open={discountOpen}
  current={register.cart.discount}
  {currency}
  staffCap={access.staffDiscountCap}
  canAskManager={access.managerApproval}
  lockedByCoupon={register.cart.couponCode ?? null}
  serviceCharge={quoteHasServiceCharge(quote)}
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
    serviceCharge={quoteHasServiceCharge(quote)}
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
    serviceCharge={quoteHasServiceCharge(quote)}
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
    discount={approvalDiscount}
    onApproved={(a) => {
      register.approval = {
        token: a.token,
        approverName: a.approverName,
        discountKey: discountKey(approvalDiscount),
      };
      createError = null;
    }}
    onOpenChange={(o) => (approvalOpen = o)}
  />
{/if}
<KotTicket {kot} timezone={page.timezone} bind:ref={kotElement} />
{#if outboxOn}
  <ManagerApprovalSheet
    open={approvalFor !== null}
    summary={approvalSummary}
    onApproved={offlineApproved}
    onClose={() => (approvalFor = null)}
  />
  <SyncSheet
    open={syncOpen}
    timeZone={page.timezone}
    role={page.role ?? null}
    onOpenChange={(o) => (syncOpen = o)}
  />
  <OfflineOrderDialog
    order={offlineOpen?.order ?? null}
    mine={offlineOpen?.mine ?? false}
    {currency}
    ctx={tillCtx}
    onRound={(o) => offlineRound(o, offlineOpen?.mine ?? false)}
    onPay={(o) => openOfflinePay(o, false)}
    onFallback={async (k) => {
      kot = k;
      await tick();
      printElement(kotElement);
    }}
    onClose={() => (offlineOpen = null)}
  />
  <ClockInPrompt
    bind:this={clockPrompt}
    businessId={page.businessId}
    timezone={page.timezone}
    enabled={!!page.clockInBeforeSale && !!clock?.enabled && !readOnly}
  />
  <ConfirmDialog
    bind:open={roundConfirmOpen}
    title={m.pos_round_confirm_title()}
    description={m.pos_round_confirm_body()}
    confirmLabel={m.pos_add_items()}
    onCancel={() => (roundConfirm = null)}
    onConfirm={() => {
      const o = roundConfirm;
      roundConfirm = null;
      roundConfirmOpen = false;
      if (o) offlineRound(o, true);
    }}
  />
{/if}
<ShortcutsDialog open={helpOpen} onOpenChange={(o) => (helpOpen = o)} />

<Dialog.Root open={!!entryConfirm} onOpenChange={(o) => !o && (entryConfirm = null)}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>{m.pos_entry_discard_title()}</Dialog.Title>
      <Dialog.Description>
        {register.cart.appendTo
          ? m.pos_entry_discard_body_round({
              count: entryConfirm?.lines ?? 0,
              number: shortOrderNumber(register.cart.appendTo.orderNumber),
            })
          : m.pos_entry_discard_body({ count: entryConfirm?.lines ?? 0 })}
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer>
      <Button variant="outline" size="touch" onclick={() => (entryConfirm = null)}
        >{m.pos_keep_them()}</Button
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
        }}>{m.common_discard()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root open={!!bookingChoice} onOpenChange={(o) => !o && (bookingChoice = null)}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title
        >{m.pos_booking_choice_title({
          table:
            tablesQuery.data?.find((x) => x.id === bookingChoice?.tableId)?.name ??
            table?.name ??
            '',
        })}</Dialog.Title
      >
      <Dialog.Description>
        {m.pos_booking_choice_body({
          name: bookingChoice?.booking.customerName ?? '',
          time: clockLabel(bookingChoice?.booking.time ?? ''),
          guests: bookingChoice?.booking.partySize ?? 0,
        })}
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer>
      <Button
        variant="outline"
        size="touch"
        data-testid="booking-choice-walk-in"
        onclick={() => {
          const c = bookingChoice;
          bookingChoice = null;
          if (!c) return;
          tableChoice = { tableId: c.tableId, choice: 'walk_in' };
          c.retry();
        }}>{m.pos_booking_choice_walk_in()}</Button
      >
      <Button
        size="touch"
        data-testid="booking-choice-seat"
        onclick={() => {
          const c = bookingChoice;
          bookingChoice = null;
          if (!c) return;
          tableChoice = { tableId: c.tableId, choice: 'seat_booking' };
          c.retry();
        }}>{m.pos_booking_choice_seat({ name: bookingChoice?.booking.customerName ?? '' })}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root open={!!stockConfirm} onOpenChange={(o) => !o && (stockConfirm = null)}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>{m.pos_stock_confirm_title()}</Dialog.Title>
      <Dialog.Description>
        {m.pos_stock_confirm_body({ item: stockConfirm?.what ?? '' })}
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer>
      <Button variant="outline" size="touch" onclick={() => (stockConfirm = null)}
        >{m.pos_dont_add()}</Button
      >
      <Button
        size="touch"
        onclick={() => {
          const run = stockConfirm?.run;
          stockConfirm = null;
          run?.();
        }}>{m.pos_sell_anyway()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root open={confirmClear} onOpenChange={(o) => (confirmClear = o)}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title
        >{register.cart.appendTo
          ? m.pos_clear_round_title()
          : m.pos_clear_order_title({ vertical })}</Dialog.Title
      >
      <Dialog.Description>
        {m.pos_clear_body({ count })}
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer>
      <Button variant="outline" class="h-12" onclick={() => (confirmClear = false)}
        >{m.common_keep()}</Button
      >
      <Button
        variant="destructive"
        class="h-12"
        onclick={() => {
          register.reset();
          confirmClear = false;
          sheetOpen = false;
        }}>{m.common_clear()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

{#if access.cashDrawer}
  <DrawerOpenSheet
    bind:open={drawerSheetOpen}
    {businessId}
    {currency}
    onReady={() => toast.success(m.pos_drawer_opened())}
  />
{/if}
