import {
  can,
  type CapabilityContext,
  type CapabilityRequirement,
  type CapabilityResult,
} from './can';
import { featureGrantedFor } from './feature-registry';
import {
  NAV_ITEMS,
  businessRootRoute,
  businessRoute,
  navCapabilityId,
} from './nav';
import { navRequirement } from './nav-capabilities';
import type { RouteRef } from './can';
import type {
  UiCapabilityDenials,
  UiCapabilityEvaluation,
} from './ui-capability-set';

/**
 * The UI capability map (TAURI-01, tauri-offline-brief §3.2): every UI
 * capability id the apps ask about, and the API route check behind it.
 *
 * It was the web's `$lib/server/*-access.ts` files, moved here verbatim (one
 * id per `can()` call they made) so the API can evaluate it for the caller
 * (`GET /business/:businessId/capabilities`) and every client (web SSR, the
 * SPA, Tauri, Capacitor) reads the same answers. The map and the manifest
 * under it are **server-only**: they stay out of `@ocopus/domain/browser`,
 * so a client gets the evaluated ids, never the rules.
 *
 * Ids are stable API: a client that asks for an id the server doesn't know
 * gets "denied" (fail closed). Add ids freely; rename or drop one only with
 * every client that reads it.
 */

interface UiCapabilityDefinition extends CapabilityRequirement {
  /**
   * Report a switched-off feature as `plan` when the business's tier
   * couldn't grant it even switched on (the web's old `denialReason`):
   * a Free business is told the plan lacks it, not to "turn it on".
   */
  readonly explainPlan?: boolean;
}

type Method = RouteRef['method'];

/** A route the surface calls; non-GET is a write (blocked in feature grace). */
const op = (
  rest: string,
  method: Method = 'GET',
  features: readonly string[] = [],
) =>
  ({
    route: businessRoute(rest, method),
    features,
    write: method !== 'GET',
  }) as const;

/** A plain gate: route roles and features only, never read-only in grace. */
const gate = (
  rest: string,
  method: Method = 'GET',
  features: readonly string[] = [],
) => ({ route: businessRoute(rest, method), features }) as const;

const explain = <T extends CapabilityRequirement>(def: T) =>
  ({ ...def, explainPlan: true }) as const;

const POS = ['pos'];
const ORD = ['orders'];
const TBL = ['tables'];
const RES = ['tables', 'reservations'];
const QRT = ['tables', 'qr-ordering'];
const MENU = ['menu'];
const KDS = ['kds'];
const TEAM = ['team'];
const QR = ['qr-ordering'];
const DLV = ['delivery'];
const ALT = ['alterations'];
const EST = ['estimates'];

export const UI_CAPABILITIES = {
  // ── Shared ───────────────────────────────────────────────────────────
  /** Whoever may switch a feature on (the "turn it on" offers). */
  'business.features.enable': gate('features/enable', 'POST'),

  // ── POS (PRD 03 §2) ──────────────────────────────────────────────────
  'pos.sell': op('orders', 'POST', POS),
  'pos.quote': op('orders/quote', 'POST', POS),
  'pos.tables.list': op('tables', 'GET', ['pos', 'tables']),
  'pos.tables.start': op('tables/:id/session/start', 'POST', ['pos', 'tables']),
  'pos.pay': op('payments', 'POST', POS),
  'pos.pay.split': op('payments/split', 'POST', POS),
  'pos.customers.lookup': op('customers/lookup', 'POST', POS),
  'pos.customers.create': op('customers', 'POST', POS),
  'pos.loyalty': op('loyalty/customers/:customerId', 'GET', ['pos', 'loyalty']),
  'pos.coupons': op('coupons/applicable', 'GET', ['pos', 'coupons']),
  'pos.approvals.request': op('manager-approvals', 'POST', POS),
  'pos.approvals.approvers': op('manager-pin/approvers', 'GET', POS),
  /** BE-NAT-01: ask a manager's phone instead of the PIN. */
  'pos.approvals.remote': op('manager-approvals/requests', 'POST', POS),
  'pos.favorites': op('menu/favorites', 'POST', POS),
  'pos.availability': op(
    'menu/items/:itemId/toggle-availability',
    'POST',
    MENU,
  ),
  'pos.layout.edit': op('menu/pos-layout', 'PUT', MENU),
  'pos.upiQr': op('qr/payment', 'POST', POS),
  'pos.openOrders': op('orders/active', 'GET', POS),
  'pos.addRounds': op('orders/:orderId/items', 'POST', POS),
  'pos.printKot': op('orders/:orderId/print-kot', 'POST', POS),
  /** A manager's audited "Open drawer" with no sale (tauri-offline-brief §3.10). */
  'pos.openDrawer': op('cash-drawer/no-sale', 'POST', POS),
  'pos.sendReceipt': op('orders/:orderId/send-receipt', 'POST', POS),
  /** ORD-5: read a return credit's balance to take it as a payment (STAFF+). */
  'pos.returnCredit': op('returns/credits/:creditId'),
  // RX-31: the till's "On account" tender (STAFF too: whether a bill fits,
  // never the room left).
  'pos.onAccount': op('receivables/customers/:customerId/credit-check', 'GET', POS),
  // RX-48: the till's "Store credit" (the customer's balance) and "Gift
  // voucher" (a balance by code) tenders, a top-up and selling a voucher
  // (STAFF too: they run the till).
  'pos.storeCredit': op('stored-value/wallets/:customerId', 'GET', POS),
  'pos.voucherCheck': op('stored-value/vouchers/check', 'POST', POS),
  'pos.walletTopUp': op('stored-value/wallets/:customerId/top-ups', 'POST', POS),
  'pos.voucherIssue': op('stored-value/vouchers', 'POST', POS),
  /** The till may record sales through the offline outbox (OFF-04, offline-write-brief §3.6). */
  'pos.offlineSync': op('sync/commands', 'POST', POS),
  /** Stock states on tiles and menus (D24). */
  'inventory.stockStates': gate('inventory/stock-states'),

  // ── Orders (PRD 04 §2) ───────────────────────────────────────────────
  'orders.list': op('orders', 'GET', ORD),
  /** Orders › Offline review (OFF-04, BE-OFF-09): MANAGER+. */
  'orders.offlineReview': op('sync/reviews', 'GET', POS),
  'orders.offlineReview.resolve': op('sync/reviews/:orderId/resolve', 'POST', POS),
  'orders.status': op('orders/:orderId/status', 'PATCH', ORD),
  'orders.approve': op('orders/:orderId/accept', 'POST', ORD),
  'orders.items.add': op('orders/:orderId/items', 'POST', ORD),
  'orders.items.status': op(
    'orders/:orderId/items/:itemId/status',
    'PATCH',
    ORD,
  ),
  'orders.items.cancel': op(
    'orders/:orderId/items/:itemId/cancel',
    'PATCH',
    ORD,
  ),
  'orders.discount': op('orders/:orderId/discount', 'POST', ORD),
  'orders.approvals.request': op('manager-approvals', 'POST'),
  'orders.transfer': op('orders/:orderId/transfer', 'POST', [
    'orders',
    'tables',
  ]),
  'orders.split': op('orders/:orderId/split', 'POST', ['orders', 'tables']),
  'orders.merge': op('orders/:orderId/merge', 'POST', ORD),
  'orders.remove': op('orders/:orderId', 'DELETE', ORD),
  'orders.pay': op('payments', 'POST'),
  'orders.upiQr': op('qr/payment', 'POST'),
  'orders.selfReport': op('payments/self-reports/:paymentId/confirm', 'POST'),
  'orders.refund': op('payments/:paymentId/refund', 'POST'),
  'orders.restock': op('inventory/orders/:orderId/restock'),
  'orders.voidPayment': op('payments/:paymentId', 'DELETE'),
  /** ORD-4/5: line returns and exchanges (MANAGER+), and the returns list. */
  'orders.returns.create': op('returns', 'POST'),
  'orders.returns.read': op('returns'),
  'orders.einvoice.read': op('tax/einvoice/status/:orderId'),
  /** RX-24: record the IRN the portal issued (the simulated generator is gone). */
  'orders.einvoice.write': op('tax/einvoice/irn/:orderId', 'POST'),
  /** RX-25: record an e-way bill number keyed on the portal (the simulated one is gone). */
  'orders.ewayBill.write': op(
    'tax/eway-bill/manual/:sourceKind/:sourceId',
    'POST',
    ['einvoice'],
  ),
  'orders.ewayBill.read': op('tax/eway-bill/status/:orderId'),
  'orders.reprintKot': op('orders/:orderId/reprint-kot', 'POST', ORD),
  'orders.sendReceipt': op('orders/:orderId/send-receipt', 'POST', ORD),
  'orders.export': op('orders/export', 'GET', ORD),
  'orders.tables': op('tables', 'GET', TBL),
  'orders.guard.clear': op('orders/:orderId/gateway-attempt/clear', 'POST'),
  'orders.guard.read': op('orders/:orderId/gateway-attempt'),

  // ── Kitchen display ──────────────────────────────────────────────────
  'kds.view': explain(gate('kitchen-stations', 'GET', KDS)),
  'kds.act': op('orders/:orderId/items/:itemId/status', 'PATCH', KDS),
  'kds.complete': op('orders/:orderId/status', 'PATCH', KDS),
  'kds.reprintKot': op('orders/:orderId/reprint-kot', 'POST'),

  // ── Tables, reservations, waitlist (PRD 05 §2) ───────────────────────
  'tables.list': op('tables', 'GET', TBL),
  'tables.create': op('tables', 'POST', TBL),
  'tables.edit': op('tables/:id', 'PATCH', TBL),
  'tables.remove': op('tables/:id', 'DELETE', TBL),
  'tables.status': op('tables/:id/status', 'PATCH', TBL),
  'tables.session.end': op('tables/:id/session/end', 'POST', TBL),
  'tables.maintenance': op('tables/:id/maintenance', 'POST', TBL),
  'tables.startOrder': op('orders', 'POST', TBL),
  'tables.pay': op('payments', 'POST'),
  'tables.transfer': op('orders/:orderId/transfer', 'POST', [
    'orders',
    'tables',
  ]),
  'tables.qr.view': op('qr/table/:tableId', 'GET', QRT),
  'tables.qr.manage': op('qr/table/:tableId', 'POST', QRT),
  'reservations.list': op('reservations', 'GET', RES),
  'reservations.create': op('reservations', 'POST', RES),
  'reservations.remove': op('reservations/:id', 'DELETE', RES),
  /** CX12: turn down a booking request (STAFF+; reject as spam is MANAGER+ in the service). */
  'reservations.reject': op('reservations/:id/reject', 'POST', RES),
  'waitlist.list': op('waitlist/active', 'GET', RES),
  'waitlist.create': op('waitlist', 'POST', RES),

  // ── Delivery (delivery-brief §2, CX6) ───────────────────────────────
  // Board, drivers, zones and bands read for STAFF+; writes (assign,
  // reassign, drivers, zones, bands) are MANAGER+; status moves and the
  // rider link are STAFF+. ACCOUNTANT has none of them (forbidden).
  'delivery.board': op('delivery/active', 'GET', DLV),
  'delivery.assign': op('delivery/assign', 'POST', DLV),
  'delivery.reassign': op('delivery/:id/reassign', 'POST', DLV),
  'delivery.status': op('delivery/:id/status', 'PATCH', DLV),
  'delivery.riderLink': op('delivery/:id/rider-link', 'POST', DLV),
  'delivery.drivers.list': op('delivery/drivers', 'GET', DLV),
  'delivery.drivers.create': op('delivery/drivers', 'POST', DLV),
  'delivery.drivers.edit': op('delivery/drivers/:id', 'PATCH', DLV),
  'delivery.zones.list': op('delivery/zones', 'GET', DLV),
  'delivery.zones.create': op('delivery/zones', 'POST', DLV),
  'delivery.zones.edit': op('delivery/zones/:id', 'PATCH', DLV),
  'delivery.bands.list': op('delivery/bands', 'GET', DLV),
  'delivery.bands.save': op('delivery/bands', 'PUT', DLV),

  // ── Guest calls from the table QR ────────────────────────────────────
  'serviceCalls.read': gate('service-requests', 'GET', QR),
  'serviceCalls.acknowledge': op(
    'service-requests/:requestId/acknowledge',
    'POST',
    QR,
  ),
  'serviceCalls.spam': op('service-requests/:requestId/spam', 'POST', QR),
  'serviceCalls.mute': op('tables/:tableId/calls/mute', 'POST', QR),

  // ── Finance (finance-brief §3) ───────────────────────────────────────
  'payments.summary': op('payments/summary'),
  'payments.list': op('payments'),
  'payments.export': op('payments/export'),
  'payments.refund': op('payments/:paymentId/refund', 'POST'),
  // OFF-06 (offline-write-brief §8.2): Payments › UPI to verify.
  'payments.upiVerify': op('payments/upi-to-verify'),
  'payments.upiVerify.decide': op('payments/upi-to-verify/:paymentId/confirm', 'POST'),
  'payments.upiVerify.dispute': op('payments/upi-to-verify/:paymentId/dispute', 'POST'),
  'drawer.current': op('cash-drawer/current'),
  // CQ-3: the till's "Drawer not open" banner (open/required, no figures).
  'drawer.status': op('cash-drawer/status'),
  'drawer.open': op('cash-drawer/open', 'POST'),
  'drawer.close': op('cash-drawer/close', 'POST'),
  'drawer.history': op('cash-drawer/history'),
  'expenses.list': op('expenses'),
  'expenses.summary': op('expenses/summary'),
  'expenses.create': op('expenses', 'POST'),
  'expenses.edit': op('expenses/:id', 'PATCH'),
  'expenses.approve': op('expenses/:id/approve', 'POST'),
  'expenses.pending': op('expenses/pending'),
  'expenses.markPaid': op('expenses/:id/mark-paid', 'POST'),
  'expenses.remove': op('expenses/:id', 'DELETE'),
  'expenses.stopRepeat': op('expenses/:id/recurring', 'PATCH'),
  'expenses.categories.create': op('expenses/categories', 'POST'),
  'expenses.categories.remove': op('expenses/categories/:id', 'DELETE'),
  'expenses.export': op('expenses/export'),
  'gst.summary': gate('tax/gst-summary'),
  'gst.export': gate('tax/export'),
  // RX-26: GSTR-1 per GSTIN (never feature- or plan-gated).
  'gst.gstr1': gate('tax/gstr1'),
  // RX-27: GSTR-3B + ITC register per GSTIN (never feature- or plan-gated).
  'gst.gstr3b': gate('tax/gstr3b'),
  // RX-50: GSTR-2B import + ITC reconciliation (never feature- or plan-gated).
  'gst.gstr2b': gate('tax/gstr2b'),
  'gst.gstr2b.import': gate('tax/gstr2b/import', 'POST'),
  'gst.settings': op('tax/settings', 'PUT'),
  /** RX-24: e-invoice by manual bulk upload (Finance › GST › E-invoice). */
  'gst.einvoice.read': op('tax/einvoice/bulk/documents', 'GET', ['einvoice']),
  'gst.einvoice.export': op('tax/einvoice/bulk/export', 'POST', ['einvoice']),
  'gst.einvoice.import': op('tax/einvoice/bulk/import', 'POST', ['einvoice']),
  'gst.einvoice.cancel': op(
    'tax/einvoice/documents/:documentId/cancel',
    'POST',
    ['einvoice'],
  ),
  /** RX-25: e-way bill by manual bulk upload (Finance › GST › E-way bill). */
  'gst.ewayBill.read': op('tax/eway-bill/bulk/documents', 'GET', ['einvoice']),
  'gst.ewayBill.export': op('tax/eway-bill/bulk/export', 'POST', ['einvoice']),
  'gst.ewayBill.import': op('tax/eway-bill/bulk/import', 'POST', ['einvoice']),
  'gst.ewayBill.transport': op(
    'tax/eway-bill/documents/:sourceKind/:sourceId/transport',
    'PUT',
    ['einvoice'],
  ),
  'gst.ewayBill.cancel': op(
    'tax/eway-bill/documents/:documentId/cancel',
    'POST',
    ['einvoice'],
  ),
  /**
   * RX-30: Finance › Books (`accounting-ledgers`, Pro): read (MANAGER+,
   * ACCOUNTANT), CSV exports (same roles, audited), the period lock (owners
   * and the accountant set it; readers see it and its history).
   */
  'books.read': explain(op('ledger/overview')),
  'books.export': op('ledger/day-book/export'),
  'books.periodLock.history': op('ledger/period-lock/history'),
  'books.periodLock.set': op('ledger/period-lock', 'PUT'),
  // RX-45: balance sheet, opening balances, month close.
  'books.balanceSheet': op('ledger/balance-sheet'),
  'books.opening.read': op('ledger/opening'),
  'books.opening.save': op('ledger/opening', 'PUT'),
  'books.opening.post': op('ledger/opening/post', 'POST'),
  'books.close.read': op('ledger/period-close'),
  'books.close.set': op('ledger/period-close', 'POST'),
  'books.close.reopen': op('ledger/period-close/reopen', 'POST'),
  // RX-32: Books › Export to Tally (history read; generating is a write).
  'books.tally.history': op('ledger/tally/exports'),
  'books.tally.export': op('ledger/tally/exports', 'POST'),
  /**
   * RX-31: receivables on account (MANAGER+ and ACCOUNTANT read and record
   * receipts, QA-F3; credit terms MANAGER+). STAFF never (money).
   */
  'receivables.read': op('receivables'),
  'receivables.statement': op('receivables/customers/:customerId/statement'),
  'receivables.credit.set': op('receivables/customers/:customerId/credit', 'PATCH'),
  'receivables.receipts.create': op('receivables/receipts', 'POST'),
  // RX-31b: Finance › Receivables › Receipts; void one entered by mistake (MANAGER+).
  'receivables.receipts.list': op('receivables/receipts'),
  'receivables.receipts.void': op('receivables/receipts/:receiptId/void', 'POST'),
  // RX-69: dues reminders (send and preview: bookkeeping roles; the schedule: MANAGER+).
  'receivables.reminders.send': op('receivables/reminders', 'POST'),
  'receivables.reminders.log': op('receivables/customers/:customerId/reminders'),
  'receivables.reminders.settings': op('receivables/reminders/settings'),
  'receivables.reminders.schedule': op('receivables/reminders/settings', 'PUT'),
  /**
   * RX-48: gift vouchers and store credit (lists, statements, liability:
   * MANAGER+ and ACCOUNTANT; void and replace MANAGER+). STAFF never see totals.
   */
  'storedValue.read': op('stored-value/summary'),
  'storedValue.statement': op('stored-value/wallets/:customerId/statement'),
  'storedValue.vouchers.void': op('stored-value/vouchers/:voucherId/void', 'POST'),
  'storedValue.vouchers.replace': op('stored-value/vouchers/:voucherId/replace', 'POST'),
  /**
   * RX-49: alteration tickets (the board, a ticket's moves, collection and
   * cancelling; STAFF too: they take garments in and hand them back).
   * `alterations.create` is the till's / order detail's "Add alteration".
   */
  'alterations.read': op('alterations', 'GET', ALT),
  'alterations.create': op('alterations', 'POST', ALT),
  'alterations.update': op('alterations/:ticketId', 'PATCH', ALT),
  'alterations.move': op('alterations/:ticketId/move', 'POST', ALT),
  'alterations.collect': op('alterations/:ticketId/collect', 'POST', ALT),
  'alterations.cancel': op('alterations/:ticketId/cancel', 'POST', ALT),
  'exports.accounting': op('accounting/exports'),
  'exports.generate': op('accounting/export', 'POST'),
  'exports.expenses': gate('expenses/export', 'GET', ['expenses']),

  // ── Menu (PRD 08 §2) ─────────────────────────────────────────────────
  'catalog.items.list': op('menu/items', 'GET', MENU),
  'catalog.items.create': op('menu/items', 'POST', MENU),
  'catalog.availability': op(
    'menu/items/:itemId/toggle-availability',
    'POST',
    MENU,
  ),
  'catalog.availability.bulk': op('menu/items/bulk-availability', 'POST', MENU),
  'catalog.price.bulk': op('menu/items/bulk-price', 'PATCH', MENU),
  'catalog.categories.create': op('menu/categories', 'POST', MENU),
  'catalog.categories.reorder': op('menu/categories/reorder', 'POST', MENU),
  'catalog.modifiers.list': op('menu/modifier-groups', 'GET', MENU),
  'catalog.modifiers.create': op('menu/modifier-groups', 'POST', MENU),
  'catalog.posLayout': op('menu/pos-layout', 'GET', MENU),
  'catalog.posLayout.edit': op('menu/pos-layout', 'PUT', MENU),
  'catalog.stations': gate('kitchen-stations', 'GET', KDS),
  'catalog.stations.route': op(
    'kitchen-stations/routes/:categoryId',
    'PUT',
    KDS,
  ),

  // ── Inventory (inventory-brief §3) ───────────────────────────────────
  'inventory.list': explain(op('inventory')),
  'inventory.create': op('inventory', 'POST'),
  'inventory.archive': op('inventory/:id', 'DELETE'),
  'inventory.move': op('inventory/:id/movements', 'POST'),
  // Pricing v4: logging waste and the recipe "used in" list are full
  // inventory (Growth); simple stock adds, removes and adjusts.
  'inventory.waste': op('inventory/:id/movements', 'POST', ['inventory']),
  'inventory.usedIn': op('inventory/:id/used-in'),
  /**
   * RX-70: estimates / quotations (Orders › Estimates). Reading, the editor's
   * pricing and moving one on: the counter roles (STAFF only their own, and
   * creating only when Settings › Estimates allows it, checked by the
   * service); converting, deleting and the settings: MANAGER+.
   */
  'estimates.read': op('estimates', 'GET', EST),
  'estimates.create': op('estimates', 'POST', EST),
  'estimates.update': op('estimates/:estimateId', 'PATCH', EST),
  'estimates.status': op('estimates/:estimateId/status', 'POST', EST),
  'estimates.share': op('estimates/:estimateId/share', 'POST', EST),
  'estimates.pdf': op('estimates/:estimateId/pdf', 'GET', EST),
  'estimates.convert': op('estimates/:estimateId/convert', 'POST', EST),
  'estimates.delete': op('estimates/:estimateId', 'DELETE', EST),
  'estimates.settings': op('estimates/settings', 'PUT', EST),
  'inventory.export': op('inventory/export'),
  'inventory.settings.edit': op('inventory/settings', 'PUT'),
  'inventory.recipes.edit': op('menu/items/:itemId/recipe', 'PUT'),
  'inventory.counts.list': op('inventory/counts'),
  'inventory.counts.start': op('inventory/counts', 'POST'),
  'inventory.counts.enter': op('inventory/counts/:countId/lines', 'PATCH'),
  'inventory.counts.post': op('inventory/counts/:countId/post', 'POST'),
  'inventory.variance': op('inventory/variance'),
  'inventory.wastage': op('inventory/wastage'),
  'inventory.purchaseOrders.list': op('purchase-orders'),
  'inventory.purchaseOrders.create': op('purchase-orders', 'POST'),
  'inventory.purchaseOrders.receive': op('purchase-orders/:id/receive', 'POST'),
  /** RX-03: approve or reject a PO waiting for approval (owners). */
  'inventory.purchaseOrders.approve': op('purchase-orders/:id/approve', 'PATCH'),
  /** RX-03: the PO PDF (cost roles) and emailing it to the supplier (MGR+). */
  'inventory.purchaseOrders.pdf': op('purchase-orders/:id/pdf'),
  'inventory.purchaseOrders.email': op('purchase-orders/:id/email', 'POST'),
  /**
   * RX-04: goods receipts (gated on `purchasing`, which `inventory` covers):
   * the list (every member), a direct receipt without a PO (MGR+), the scan
   * lookup (MGR+ and STAFF, who receive POs).
   */
  'inventory.goodsReceipts.list': op('goods-receipts'),
  'inventory.goodsReceipts.create': op('goods-receipts', 'POST'),
  'inventory.goodsReceipts.lookup': op('goods-receipts/lookup'),
  /**
   * RX-10: stock transfers (`stock-transfers`, GROWTH since pricing v4). The list and
   * detail (MGR+ and ACCOUNTANT), create / approve / dispatch / receive
   * (MGR+; the API also checks the side), and "Other branches" quantities
   * (MGR+, ACCOUNTANT and STAFF).
   */
  'inventory.transfers.list': explain(op('inventory/transfers')),
  'inventory.transfers.create': op('inventory/transfers', 'POST'),
  'inventory.transfers.receive': op('inventory/transfers/:id/receive', 'POST'),
  'inventory.transfers.challan': op('inventory/transfers/:id/challan.pdf'),
  // RX-11: the tax invoice / credit note PDFs, and the source issuing the credit note.
  'inventory.transfers.invoice': op('inventory/transfers/:id/invoice.pdf'),
  'inventory.transfers.creditNote': op('inventory/transfers/:id/credit-note', 'POST'),
  'inventory.transfers.elsewhere': op('inventory/transfers/stock-elsewhere'),
  /**
   * RX-05: purchase bills (gated on `purchasing`): list/read (cost roles),
   * enter and cancel (MGR+), release a held bill (owners), the purchase
   * register CSV (MGR+ and ACCOUNTANT).
   */
  'inventory.purchaseBills.list': op('purchase-bills'),
  'inventory.purchaseBills.create': op('purchase-bills', 'POST'),
  'inventory.purchaseBills.release': op('purchase-bills/:id/release', 'POST'),
  'inventory.purchaseBills.register': op('purchase-bills/register'),
  /**
   * RX-06: purchase returns / debit notes (gated on `purchasing`): list/read
   * and the PDF (cost roles), enter (MGR+).
   */
  'inventory.purchaseReturns.list': op('purchase-returns'),
  'inventory.purchaseReturns.create': op('purchase-returns', 'POST'),
  /**
   * RX-07: vendor payments and payables (gated on `purchasing`): payables,
   * statements and payments (cost roles), record a payment or apply an
   * advance (MGR+).
   */
  'inventory.payables.list': op('payables'),
  'inventory.vendorPayments.list': op('vendor-payments'),
  'inventory.vendorPayments.create': op('vendor-payments', 'POST'),
  /**
   * RX-47: replenishment (`inventory-automation`, PRO). Suggestions and
   * rules (MGR+), saving rules, and confirming suggestions into drafts
   * (transfer requests + draft POs; warehouse sources also need
   * `stock-transfers`, checked by the API).
   */
  'inventory.replenishment': explain(op('replenishment/suggestions')),
  'inventory.replenishment.rules': op('replenishment/rules', 'PUT'),
  'inventory.replenishment.draft': op('replenishment/drafts', 'POST'),
  'inventory.suppliers.list': op('suppliers'),
  'inventory.suppliers.create': op('suppliers', 'POST'),
  'inventory.suppliers.export': op('suppliers/export'),
  'inventory.suppliers.bank': op('suppliers/:id/bank'),
  'inventory.prep.list': op('inventory/prep/items'),
  'inventory.prep.produce': op('inventory/:id/produce', 'POST'),
  'inventory.prep.recipe': op('inventory/:id/recipe', 'PUT'),

  // ── Customers, loyalty, coupons, campaigns (customers-brief §3) ──────
  'customers.list': op('customers'),
  'customers.stats': op('customers/stats'),
  /** Lifetime value and top spenders: exactly the roles the API sends money to. */
  'customers.money': op('customers/insights'),
  'customers.create': op('customers', 'POST'),
  'customers.edit': op('customers/:customerId', 'PATCH'),
  'customers.remove': op('customers/:customerId', 'DELETE'),
  'customers.export': op('customers/export'),
  'customers.merge': op('customers/merge', 'POST'),
  'customers.erase': op('customers/:customerId/erase', 'POST'),
  'customers.dataExport': op('customers/:customerId/data-export'),
  'customers.consents.record': op('customers/:customerId/consents', 'POST'),
  'customers.duplicates': op('customers/duplicates'),
  'loyalty.customer.read': op('loyalty/customers/:customerId'),
  'loyalty.customer.adjust': op('loyalty/customers/:customerId/adjust', 'POST'),
  'loyalty.referrals.create': op('loyalty/referrals', 'POST'),
  'loyalty.overview': explain(op('loyalty/overview')),
  'loyalty.leaderboard': op('loyalty/leaderboard'),
  'loyalty.tiers': explain(op('loyalty/tiers')),
  'loyalty.tiers.edit': op('loyalty/tiers', 'PUT'),
  'loyalty.promotions': explain(op('loyalty/promotions')),
  'loyalty.promotions.create': op('loyalty/promotions', 'POST'),
  'loyalty.settings': op('loyalty/settings'),
  'coupons.list': op('coupons'),
  'coupons.create': op('coupons', 'POST'),
  'coupons.edit': op('coupons/:id', 'PATCH'),
  'coupons.archive': op('coupons/:id/archive', 'POST'),
  'coupons.remove': op('coupons/:id', 'DELETE'),
  'coupons.customers': op('customers/:customerId'),
  'coupons.orders': op('orders/:orderId'),
  'campaigns.list': explain(op('campaigns')),
  'campaigns.create': op('campaigns', 'POST'),
  'campaigns.send': op('campaigns/:id/send', 'POST'),
  'campaigns.segments': op('customers/segments'),
  'campaigns.segments.create': op('customers/segments', 'POST'),
  'campaigns.settings': op('campaigns/settings'),
  'campaigns.settings.edit': op('campaigns/settings', 'PUT'),

  // ── Assistant (PRD 15 AI-FR-01) ──────────────────────────────────────
  'assistant.status': gate('agent/status'),

  // ── Settings (PRD 16 §2) ─────────────────────────────────────────────
  /** Business settings: read and write are the same PATCH (owners, managers). */
  'settings.general': op('settings', 'PATCH'),
  'settings.credentials.read': op('payment-credentials'),
  'settings.credentials.write': op('payment-credentials/:provider', 'PUT'),
  'settings.credentials.verify': op(
    'payment-credentials/:provider/verify',
    'POST',
  ),
  'settings.credentials.delete': op('payment-credentials/:provider', 'DELETE'),
  'settings.readiness': op('payment-credentials/readiness'),
  'settings.payments.read': op('qr/settings'),
  'settings.payments.write': op('qr/settings', 'PUT'),
  'settings.tax.read': op('tax/settings'),
  'settings.tax.write': op('tax/settings', 'PUT'),
  'settings.onlineOrdering.read': op('online-ordering/settings'),
  'settings.onlineOrdering.write': op('online-ordering/settings', 'PUT'),
  // Settings › Online store › Delivery (CX6): the same route, with `delivery` on.
  'settings.delivery.read': op('online-ordering/settings', 'GET', DLV),
  'settings.delivery.write': op('online-ordering/settings', 'PUT', DLV),
  // Settings › Online bookings (CX12): owners and managers, `reservations` on.
  'settings.onlineBooking.read': op('online-booking/settings', 'GET', ['reservations']),
  'settings.onlineBooking.write': op('online-booking/settings', 'PUT', ['reservations']),
  // Settings › Guest pages (GC1): owners and managers (STOREFRONT_EDITOR_ROLES).
  'settings.storefront.read': op('storefront/settings'),
  'settings.storefront.write': op('storefront/settings', 'PUT'),
  'settings.kitchen.read': op('kitchen-stations'),
  'settings.kitchen.write': op('kitchen-stations', 'POST'),
  'settings.loyalty.read': op('loyalty/settings'),
  'settings.loyalty.write': op('loyalty/settings', 'PUT'),
  // RX-21: Settings › Promotions (managers up read; owners and managers write).
  'settings.promotions.read': op('promotions'),
  'settings.promotions.write': op('promotions', 'POST'),
  /** MANAGER+: the read route admits every member, so the write route is the gate. */
  'settings.inventory': op('inventory/settings', 'PUT'),
  'settings.onlineApps': op('settings/aggregators', 'PUT'),
  // The owner's daily summary (restroiq-gaps-brief §1.8): MANAGER+ only.
  'settings.notifications.read': op('notifications/daily-summary'),
  'settings.notifications.write': op('notifications/daily-summary', 'PUT'),
  /** TAURI-03: paired app installs, MANAGER+. */
  'settings.devices.read': op('devices'),
  'settings.devices.write': op('devices/pair', 'POST'),
  /** OFF-02b/c: selling offline on shared devices. MANAGER+ read, owners write. */
  'settings.offline.read': op('offline/settings'),
  'settings.offline.write': op('offline/settings', 'PUT'),
  'settings.features.read': op('features'),
  'settings.features.write': op('features/enable', 'POST'),
  'settings.apiKeys.read': op('api-keys'),
  'settings.apiKeys.write': op('api-keys', 'POST'),
  'settings.assistantUsage': op('agent/usage'),
  /** Guests' privacy requests (compliance PR-4): owners and managers answer them. */
  'settings.privacyRequests.read': op('privacy-requests'),
  'settings.privacyRequests.write': op('privacy-requests/:id', 'PATCH'),
  /** RX-16: spreadsheet import (owners and managers; each kind checks its feature). */
  'settings.import': op('imports/dry-run', 'POST'),
  /**
   * RX-35: the outlet's brand membership. Managers up read it; the leave
   * route admits owner-level roles and the API then requires the business's
   * own owner, so `write` is "may try" (the page also reads `isOwner`).
   */
  'settings.brand.read': op('brand'),
  'settings.brand.write': op('brand/leave', 'POST'),
  'settings.billing.read': op('billing/subscription'),
  'settings.billing.write': op('billing/checkout', 'POST'),
  'settings.billing.invoices': op('billing/invoices'),
  'settings.billing.details': op('billing/billing-details', 'PUT'),
  'settings.qrOrdering.read': op('ordering/settings', 'GET', QR),
  'settings.qrOrdering.write': op('ordering/settings', 'PUT', QR),
  'settings.identity': {
    route: businessRootRoute('PATCH'),
    features: [],
    write: true,
  },
  'settings.logo': op('logo', 'PATCH'),
  'settings.typeChange': op('features/preview-type-change', 'POST'),

  // ── Team, rota, clock (PRD 11 §2) ────────────────────────────────────
  'team.list': op('team', 'GET', TEAM),
  'team.edit': op('team/:id', 'PATCH', TEAM),
  'team.stats': op('team/stats', 'GET', TEAM),
  'team.export': op('team/export', 'GET', TEAM),
  'team.invite': op('team/invite', 'POST', TEAM),
  'team.invitations': op('team/invitations', 'GET', TEAM),
  'team.permissions': op('team/permissions', 'GET', TEAM),
  'team.role': op('team/:id/role', 'PATCH', TEAM),
  'team.suspend': op('team/:id/suspend', 'POST', TEAM),
  'team.remove': op('team/:id', 'DELETE', TEAM),
  'team.leave': op('team/me/leave', 'POST', TEAM),
  'team.pin.set': op('manager-pin', 'PUT', TEAM),
  'team.pin.status': op('manager-pin/status', 'GET', TEAM),
  'team.pin.reset': op('manager-pin/:memberId', 'DELETE', TEAM),
  'team.shifts.active': op('team/shifts/active', 'GET', TEAM),
  'team.shifts.history': op('team/shifts/history', 'GET', TEAM),
  'team.shifts.correct': op('team/shifts/:shiftId', 'PATCH', TEAM),
  'team.clock.in': op('team/shifts/clock-in', 'POST', TEAM),
  'team.clock.mine': op('team/shifts/mine', 'GET', TEAM),
  'schedule.rota': op('schedule/roster', 'GET', TEAM),
  'schedule.shifts.create': op('schedule/shifts', 'POST', TEAM),
  'schedule.templates': op('schedule/templates', 'GET', TEAM),
  'schedule.templates.create': op('schedule/templates', 'POST', TEAM),
  'schedule.leave': op('schedule/leave-requests', 'GET', TEAM),
  'schedule.leave.create': op('schedule/leave-requests', 'POST', TEAM),
  'schedule.leave.decide': op(
    'schedule/leave-requests/:id/approve',
    'PATCH',
    TEAM,
  ),

  // ── Home (analytics-brief §6.1) ──────────────────────────────────────
  /** `analytics/overview`: STAFF never request it (ANL-FR-38). */
  'home.money': gate('analytics/overview'),
  // Owner home (NAT-08): today's money (owners and managers only), the
  // remote approvals inbox and the caller's own alerts.
  'owner.today': gate('owner-home/today'),
  'owner.approvals': gate('manager-approvals/pending'),
  'owner.approvals.decide': gate('manager-approvals/:requestId/approve', 'POST'),
  'owner.alerts': gate('push/alerts'),
  /**
   * The home "Continue setup" card (VE-17, CQ-13): owner roles only. Setup
   * is the owner's job (features, plan, launch), so it gates on the same
   * owner-level route as turning a feature on; a manager reads the business
   * as it is, not the owner's unfinished checklist.
   */
  'home.setup': gate('features/enable', 'POST'),
  'home.newOrder': gate('orders', 'POST', POS),
  'home.assistant': gate('agent/sessions', 'GET', ['ai-assistant']),
  'home.orders': gate('orders'),
  'home.kitchen': gate('orders/active', 'GET', KDS),
  'home.tables': gate('tables', 'GET', TBL),
  'home.drawer': gate('cash-drawer/current'),
  'home.openDrawer': gate('cash-drawer/open', 'POST'),
  'home.approvals': gate('expenses/pending', 'GET', ['expenses']),
  'home.inventory': gate('inventory', 'GET', ['inventory']),
  // QA-F3 DSH-6: the "Stock requests" line links to the transfers list.
  'home.transfers': gate('inventory/transfers', 'GET', ['stock-transfers']),
  'home.reservations': gate('reservations', 'GET', ['reservations']),
  'home.team': gate('team', 'GET', TEAM),
  'home.qr': gate('tables', 'GET', QR),
  'home.menu': gate('menu/items', 'POST'),

  // ── Analytics, reports, builder (analytics-brief §6.2–6.4) ───────────
  'analytics.sales': gate('analytics/sales'),
  'analytics.trend': gate('analytics/trend'),
  'analytics.breakdown': gate('analytics/breakdown'),
  'analytics.heatmap': gate('analytics/heatmap'),
  'analytics.orders': gate('orders', 'GET', ORD),
  'analytics.payments': gate('payments/summary'),
  'analytics.expenses': gate('expenses/summary', 'GET', ['expenses']),
  'analytics.variance': gate('inventory/variance', 'GET', ['inventory']),
  'analytics.wastage': gate('inventory/wastage', 'GET', ['inventory']),
  'analytics.team': gate('team', 'GET', TEAM),
  'analytics.report': gate('analytics/report'),
  'analytics.report.export': gate('analytics/report/export'),
  // CQ-21: the day close (Z report), MANAGER and above only.
  'analytics.dayclose': gate('analytics/day-close'),
  // RX-33: salesperson sales + commission and sales by variant (payroll roles).
  'analytics.salespeople': gate('analytics/salespeople'),
  // RX-46: Reports › Retail (MANAGER+ and ACCOUNTANT, full analytics).
  'analytics.retail': gate('analytics/retail/valuation'),
  'analytics.query': gate('analytics/reports/query', 'POST'),
  'analytics.query.export': gate('analytics/reports/query/export', 'POST'),
  'analytics.saved': gate('analytics/reports/saved'),
  'analytics.saved.create': gate('analytics/reports/saved', 'POST'),
  'analytics.saved.remove': gate('analytics/reports/saved/:reportId', 'DELETE'),
  'analytics.categories': gate('menu/categories'),
  'analytics.quick.sales': gate('orders/export'),
  'analytics.quick.inventory': gate('inventory/export', 'GET', ['inventory']),
  'analytics.quick.team': gate('team/export', 'GET', TEAM),
  'analytics.quick.customers': gate('customers/export', 'GET', ['customers']),
} as const satisfies Record<string, UiCapabilityDefinition>;

export type AreaCapabilityId = keyof typeof UI_CAPABILITIES;

/** Every UI capability id: the area ids plus one `nav.<item>` per nav entry. */
export type UiCapabilityId = AreaCapabilityId | `nav.${string}`;

/** The full map, nav included, in a stable order. */
export function uiCapabilityDefinitions(): ReadonlyArray<
  readonly [UiCapabilityId, UiCapabilityDefinition]
> {
  return [
    ...NAV_ITEMS.map(
      (item) => [navCapabilityId(item), navRequirement(item)] as const,
    ),
    ...(Object.entries(UI_CAPABILITIES) as [
      AreaCapabilityId,
      UiCapabilityDefinition,
    ][]),
  ];
}

/** Options the evaluation needs beyond the capability context. */
export interface UiCapabilityOptions {
  /** The business's resolved tier, for `explainPlan` ids. */
  readonly tier: string;
  /** The business's live feature grants (pricing v3 §2.2). */
  readonly grants?: readonly string[];
}

/**
 * Why a page is closed, with the plan named when that is the real reason:
 * `can()` reports a switched-off feature as `feature_disabled` before it
 * looks at the plan, so a Free business would be told to "turn it on" when
 * its plan can't (the toggle would only 403 PLAN_FEATURE_REQUIRED). A Free
 * pick (coupons, reservations, expenses) is grantable on Free, so it stays
 * "turned off".
 */
export function planAwareResult(
  tier: string,
  result: CapabilityResult,
  grants?: readonly string[],
  businessType?: string | null,
): CapabilityResult {
  if (
    !result.allowed &&
    result.reason === 'feature_disabled' &&
    result.feature &&
    !featureGrantedFor(tier, result.feature, {
      enabledFeatures: [result.feature],
      grants,
      businessType,
    })
  ) {
    return { allowed: false, reason: 'plan', feature: result.feature };
  }
  return result;
}

/**
 * Evaluate every UI capability for one caller in one business. `allowed`
 * lists ids only; `denied` keeps the reason for every denial except a plain
 * role refusal (the UI hides those, and a client reads "not allowed, not in
 * denied" as `role`).
 */
export function evaluateUiCapabilities(
  ctx: CapabilityContext,
  options: UiCapabilityOptions,
): UiCapabilityEvaluation {
  const allowed: UiCapabilityId[] = [];
  const denied: UiCapabilityDenials = {};
  for (const [id, def] of uiCapabilityDefinitions()) {
    const raw = can(ctx, def);
    const result = def.explainPlan
      ? planAwareResult(options.tier, raw, options.grants, ctx.businessType)
      : raw;
    if (result.allowed) allowed.push(id);
    else if (result.reason !== 'role') denied[id] = result.reason;
  }
  return { allowed, denied };
}
