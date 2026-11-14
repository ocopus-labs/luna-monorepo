import { ApiError } from '@ocopus/contract';
import { isErrorCode, type ErrorCode } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { getLocale } from '@ocopus/i18n/runtime';
import { codeMessage } from './code-messages';

/**
 * Per-code error handling (PRD 00 §7, i18n-plan §3.4). The words, first
 * match wins:
 * 1. a registered handler's own copy (`message`, a message function);
 * 2. outside English (or when the server sent no text): the code's
 *    `err_<code>` sentence, naming things from `details` when the server put
 *    them there (`code-messages.ts`);
 * 3. the server `message` for any 4xx: English, and the only text in English,
 *    so English screens read exactly as the server words them;
 * 4. a status sentence: network, timeout, 5xx, and a code this client has no
 *    words for outside English (never a raw code).
 */

export type ErrorKind =
  | 'business-suspended'
  | 'business-deleted'
  | 'no-access'
  | 'franchise-inactive'
  | 'forbidden'
  | 'feature-disabled'
  | 'plan-required'
  | 'grace-readonly'
  | 'rate-limited'
  | 'inline'
  | 'payment-blocked'
  | 'pending'
  | 'session-expired'
  | 'not-found'
  | 'conflict'
  | 'validation'
  | 'server'
  | 'network';

export interface ErrorHandler {
  readonly kind: ErrorKind;
  /**
   * Copy that replaces the server message (a message function, read when the
   * error is presented, so it is in the UI language); omit for the server
   * message in English and the code's `err_` sentence otherwise. A plain
   * string is shown as is in every language.
   */
  readonly message?: string | (() => string);
}

/** §7.2. Codes owned by area PRDs (assistant, customer auth) are merged in by callers. */
export const ERROR_HANDLERS = {
  BUSINESS_SUSPENDED: { kind: 'business-suspended' },
  BUSINESS_DELETED: { kind: 'business-deleted' },
  BUSINESS_NOT_FOUND: { kind: 'no-access' },
  TEAM_SELF_EDIT: { kind: 'inline', message: m.err_team_self_edit },
  TEAM_TARGET_SENIOR: {
    kind: 'inline',
    message: m.err_team_target_senior,
  },
  TEAM_OWNER_REQUIRED: { kind: 'inline', message: m.err_team_owner_required },
  TEAM_ROLE_ESCALATION: { kind: 'inline' },
  TEAM_PERMISSION_ESCALATION: { kind: 'inline' },
  TEAM_FRANCHISE_OUTRANKS: {
    kind: 'inline',
    message: m.err_team_franchise_outranks,
  },
  LAST_OWNER: { kind: 'inline', message: m.err_last_owner },
  // Team (PRD 11, team-brief §5, §6). Shown where the action was taken.
  TEAM_OWNER_FIXED: {
    kind: 'inline',
    message: m.err_team_owner_fixed,
  },
  TEAM_NO_MEMBERSHIP: { kind: 'inline' },
  TEAM_ALREADY_MEMBER: { kind: 'inline', message: m.err_team_already_member },
  TEAM_INVITATION_EXISTS: {
    kind: 'inline',
    message: m.err_team_invitation_exists,
  },
  PLAN_LIMIT_REACHED: { kind: 'plan-required' },
  INVITATION_NOT_FOUND: { kind: 'not-found' },
  INVITATION_EXPIRED: { kind: 'inline' },
  INVITATION_CANCELLED: { kind: 'inline' },
  INVITATION_ACCEPTED: { kind: 'conflict' },
  INVITATION_NOT_PENDING: { kind: 'conflict' },
  INVITATION_EMAIL_MISMATCH: { kind: 'inline' },
  INVITATION_EMAIL_UNVERIFIED: { kind: 'inline' },
  SHIFT_ALREADY_OPEN: { kind: 'conflict', message: m.err_shift_already_open },
  NO_OPEN_SHIFT: { kind: 'conflict', message: m.err_no_open_shift },
  CLOCK_SELF_CORRECTION: { kind: 'inline' },
  CLOCK_CORRECTION_INVALID: { kind: 'validation' },
  CLOCK_SHIFT_OPEN: { kind: 'inline' },
  MANAGER_PIN_WEAK: { kind: 'validation', message: m.err_manager_pin_weak },
  // Rota and leave (phase C).
  SHIFT_MEMBER_INVALID: { kind: 'inline' },
  SHIFT_CONFLICT: { kind: 'conflict' },
  SHIFT_ZERO_LENGTH: { kind: 'validation', message: m.err_shift_zero_length },
  SHIFT_BREAK_TOO_LONG: { kind: 'validation' },
  SHIFT_NOT_EDITABLE: { kind: 'conflict' },
  LEAVE_NOT_PENDING: { kind: 'conflict' },
  LEAVE_SELF_APPROVAL: { kind: 'inline', message: m.err_leave_self_approval },
  LAST_FRANCHISE_OWNER: { kind: 'inline', message: m.err_last_franchise_owner },
  FOUNDING_OWNER_REQUIRED: { kind: 'inline', message: m.err_founding_owner_required },
  FOUNDING_OWNER_PROTECTED: {
    kind: 'inline',
    message: m.err_founding_owner_protected,
  },
  FRANCHISE_INACTIVE: { kind: 'franchise-inactive' },
  FEATURE_UNAVAILABLE: { kind: 'conflict', message: m.err_feature_unavailable },
  // API keys (BE-KEY-03/14). Shown in the create dialog where it happened.
  API_KEY_LIMIT_REACHED: { kind: 'inline' },
  API_KEY_SCOPE_NOT_GRANTABLE: { kind: 'inline' },
  API_KEY_EXPIRY_INVALID: { kind: 'validation' },
  API_KEY_NOT_FOUND: { kind: 'not-found' },
  PLAN_FEATURE_REQUIRED: { kind: 'plan-required' },
  // A feature that is on but this business's plan doesn't grant (D7).
  FEATURE_NOT_IN_PLAN: { kind: 'plan-required' },
  // Per-business billing (platform-admin brief §12.1).
  ENDPOINT_RETIRED: { kind: 'not-found' },
  BILLING_PROVIDER_ERROR: {
    kind: 'server',
    message: m.err_billing_provider_error,
  },
  PAYMENT_PAST_DUE: { kind: 'payment-blocked' },
  CHECKOUT_IN_PROGRESS: { kind: 'pending' },
  ALREADY_SUBSCRIBED: { kind: 'conflict' },
  NOT_BILLING_PAYER: { kind: 'forbidden' },
  // Inventory (inventory-brief §7). Shown where the action was taken; the
  // server message names the item, unit or reason.
  ITEM_OUT_OF_STOCK: { kind: 'conflict' },
  UNIT_INCOMPATIBLE: { kind: 'validation' },
  UNIT_FAMILY_LOCKED: { kind: 'inline' },
  RECIPE_INGREDIENT_INVALID: { kind: 'validation' },
  RECIPE_OPTION_INVALID: { kind: 'validation' },
  INVENTORY_ITEM_INVALID: { kind: 'validation' },
  STOCK_ACTION_NOT_ALLOWED: { kind: 'inline' },
  REASON_REQUIRED: { kind: 'validation' },
  STOCK_WOULD_GO_NEGATIVE: { kind: 'inline' },
  STOCK_UNTRACKED: { kind: 'inline' },
  RECEIVE_DUPLICATE_LINE: { kind: 'validation' },
  PO_STATUS_CHANGED: { kind: 'conflict' },
  // Purchasing (inventory-brief §5.7): the server message names the line.
  SUPPLIER_NAME_TAKEN: { kind: 'conflict' },
  SUPPLIER_HAS_PURCHASE_ORDERS: { kind: 'conflict' },
  SUPPLIER_INVALID: { kind: 'validation' },
  PO_SUPPLIER_REQUIRED: { kind: 'validation' },
  PO_DATES_INVALID: { kind: 'validation' },
  PO_NOT_RECEIVABLE: { kind: 'conflict' },
  PO_CATALOG_ITEM_INVALID: { kind: 'validation' },
  PO_VARIANT_NO_STOCK_LINK: { kind: 'validation' },
  PO_TAX_INVALID: { kind: 'validation' },
  PO_NOT_SHAREABLE: { kind: 'conflict' },
  PO_EMAIL_REQUIRED: { kind: 'validation' },
  PO_EMAIL_FAILED: { kind: 'conflict' },
  GRN_COST_ABOVE_PO: { kind: 'validation' },
  GRN_OVERRIDE_NOTE_REQUIRED: { kind: 'validation' },
  GRN_LANDED_NO_LINES: { kind: 'validation' },
  GRN_CODE_NOT_FOUND: { kind: 'validation' },
  GRN_LINE_INVALID: { kind: 'validation' },
  GRN_INVOICE_INVALID: { kind: 'validation' },
  GRN_APPROVAL_REQUIRED: { kind: 'validation' },
  PURCHASE_BILL_NOT_FOUND: { kind: 'not-found' },
  PURCHASE_BILL_DUPLICATE_INVOICE: { kind: 'conflict' },
  PURCHASE_BILL_LINE_INVALID: { kind: 'validation' },
  PURCHASE_BILL_INVOICE_INVALID: { kind: 'validation' },
  PURCHASE_BILL_ITC_REASON_REQUIRED: { kind: 'validation' },
  PURCHASE_BILL_NOT_HELD: { kind: 'conflict' },
  PURCHASE_BILL_RELEASE_NOTE_REQUIRED: { kind: 'validation' },
  PURCHASE_BILL_RANGE_INVALID: { kind: 'validation' },
  PURCHASE_RETURN_NOT_FOUND: { kind: 'not-found' },
  PURCHASE_RETURN_BILL_INVALID: { kind: 'validation' },
  PURCHASE_RETURN_LINE_INVALID: { kind: 'validation' },
  PURCHASE_RETURN_QTY_EXCEEDED: { kind: 'validation' },
  PURCHASE_RETURN_REASON_REQUIRED: { kind: 'validation' },
  VENDOR_PAYMENT_NOT_FOUND: { kind: 'not-found' },
  VENDOR_PAYMENT_INVALID: { kind: 'validation' },
  VENDOR_PAYMENT_ALLOCATION_INVALID: { kind: 'validation' },
  VENDOR_PAYMENT_OVER_ALLOCATED: { kind: 'validation' },
  VENDOR_PAYMENT_DRAWER_CLOSED: { kind: 'conflict' },
  VENDOR_PAYMENT_ALREADY_VOIDED: { kind: 'conflict' },
  VENDOR_PAYMENT_VOID_REASON_REQUIRED: { kind: 'validation' },
  VENDOR_PAYMENT_VOID_DRAWER_CLOSED: { kind: 'conflict' },
  PAYABLE_OPENING_LOCKED: { kind: 'conflict' },
  PAYABLE_RANGE_INVALID: { kind: 'validation' },
  RECEIVE_LINE_CLOSED: { kind: 'conflict' },
  RECEIVE_LINE_INVALID: { kind: 'validation' },
  RECEIVE_OVER_TOLERANCE: { kind: 'validation' },
  RECEIVE_REASON_REQUIRED: { kind: 'validation' },
  FEATURE_DISABLED: { kind: 'feature-disabled' },
  FEATURE_GRACE_READONLY: { kind: 'grace-readonly' },
  RATE_LIMITED: { kind: 'rate-limited' },
  // Account area (PRD 01 §5.6, BE-12/BE-CAT-02). The deletion block renders
  // its own list from `details`; the server message is the fallback.
  ACCOUNT_OWNS_BUSINESSES: { kind: 'conflict' },
  IMAGE_TOO_LARGE: { kind: 'validation', message: m.err_image_too_large },
  IMAGE_TYPE_NOT_ALLOWED: { kind: 'validation', message: m.err_image_type_not_allowed },
  IMAGE_REQUIRED: { kind: 'validation', message: m.err_image_required },
  OTP_RATE_LIMITED: { kind: 'rate-limited' },
  PAID_ORDER_EDIT_REQUIRES_MANAGER: {
    kind: 'inline',
    message: m.err_paid_order_edit_requires_manager,
  },
  DISCOUNT_REQUIRES_MANAGER: { kind: 'inline', message: m.err_discount_requires_manager },
  ORDER_HAS_PAYMENTS: {
    kind: 'inline',
    message: m.err_order_has_payments,
  },
  REFUND_REQUIRED: { kind: 'inline', message: m.err_refund_required },
  REFUND_IN_PROGRESS: { kind: 'pending', message: m.err_refund_in_progress },
  // Finance phase A (finance-brief §5.6). Shown where the action was taken.
  DRAWER_ALREADY_OPEN: { kind: 'conflict', message: m.err_drawer_already_open },
  DRAWER_NOT_OPEN: { kind: 'conflict', message: m.err_drawer_not_open },
  // QA P0-3: the till offers Open the drawer (and late cash to a manager).
  CASH_DRAWER_CLOSED: { kind: 'conflict', message: m.err_cash_drawer_closed },
  LATE_CASH_REQUIRES_MANAGER: { kind: 'forbidden', message: m.err_late_cash_requires_manager },
  // QA P2-7: someone else's drawer.
  DRAWER_CLOSE_NOT_OPENER: { kind: 'forbidden', message: m.err_drawer_close_not_opener },
  // QA P2-13: the refund dialog asks for the reason.
  REFUND_CASH_REASON_REQUIRED: { kind: 'inline', message: m.err_refund_cash_reason_required },
  DRAWER_COUNT_MISMATCH: { kind: 'inline' },
  DRAWER_NOTE_REQUIRED: {
    kind: 'inline',
    message: m.err_drawer_note_required,
  },
  FINANCE_RANGE_INVALID: { kind: 'inline' },
  EXPORT_TOO_LARGE: { kind: 'inline' },
  TAX_NOT_ENABLED: { kind: 'inline', message: m.err_tax_not_enabled },
  GST_NOT_ENABLED: { kind: 'inline', message: m.err_gst_not_enabled },
  EINVOICE_IRN_INVALID: { kind: 'inline', message: m.err_einvoice_irn_invalid },
  EINVOICE_NOT_B2B_INVOICE: { kind: 'conflict', message: m.err_einvoice_not_b2b_invoice },
  EINVOICE_NO_GSTIN: { kind: 'conflict', message: m.err_einvoice_no_gstin },
  GSTR1_NO_GSTIN: { kind: 'conflict', message: m.err_gstr1_no_gstin },
  GSTR1_PERIOD_INVALID: { kind: 'inline', message: m.err_gstr1_period_invalid },
  GSTR_2B_IMPORT_UNREADABLE: { kind: 'inline', message: m.err_gstr_2b_import_unreadable },
  GSTR_2B_IMPORT_TOO_LARGE: { kind: 'inline', message: m.err_gstr_2b_import_too_large },
  GSTR_2B_GSTIN_MISMATCH: { kind: 'conflict', message: m.err_gstr_2b_gstin_mismatch },
  GSTR_2B_PERIOD_MISMATCH: { kind: 'conflict', message: m.err_gstr_2b_period_mismatch },
  LEDGER_RANGE_INVALID: { kind: 'inline', message: m.err_ledger_range_invalid },
  LEDGER_ACCOUNT_NOT_FOUND: { kind: 'not-found', message: m.err_ledger_account_not_found },
  PERIOD_LOCK_INVALID: { kind: 'inline', message: m.err_period_lock_invalid },
  LEDGER_POSTING_FAILED: { kind: 'conflict', message: m.err_ledger_posting_failed },
  LEDGER_POSTING_PENDING: { kind: 'conflict', message: m.err_ledger_posting_pending },
  // RX-45: balance sheet, opening balances, period close.
  PERIOD_CLOSED: { kind: 'conflict', message: m.err_period_closed },
  PERIOD_REOPEN_REQUIRED: { kind: 'conflict', message: m.err_period_reopen_required },
  PERIOD_CLOSE_INVALID: { kind: 'inline', message: m.err_period_close_invalid },
  PERIOD_CLOSE_BLOCKED: { kind: 'conflict', message: m.err_period_close_blocked },
  PERIOD_REOPEN_INVALID: { kind: 'inline', message: m.err_period_reopen_invalid },
  LEDGER_OPENING_INVALID: { kind: 'validation', message: m.err_ledger_opening_invalid },
  LEDGER_OPENING_STOCK_MISMATCH: { kind: 'conflict', message: m.err_ledger_opening_stock_mismatch },
  LEDGER_OPENING_BELOW_PAID: { kind: 'conflict', message: m.err_ledger_opening_below_paid },
  TALLY_CURRENCY_UNSUPPORTED: { kind: 'inline', message: m.err_tally_currency_unsupported },
  // RX-31: receivables on account.
  ON_ACCOUNT_CUSTOMER_REQUIRED: { kind: 'inline', message: m.err_on_account_customer_required },
  ON_ACCOUNT_NOT_ENABLED: { kind: 'inline', message: m.err_on_account_not_enabled },
  ON_ACCOUNT_LIMIT_EXCEEDED: { kind: 'conflict', message: m.err_on_account_limit_exceeded },
  ON_ACCOUNT_OFFLINE_NOT_ALLOWED: { kind: 'inline', message: m.err_on_account_offline_not_allowed },
  ON_ACCOUNT_TENDER_INVALID: { kind: 'inline', message: m.err_on_account_tender_invalid },
  ON_ACCOUNT_REFUND_TO_ACCOUNT: { kind: 'inline', message: m.err_on_account_refund_to_account },
  ON_ACCOUNT_CUSTOMER_LOCKED: { kind: 'conflict', message: m.err_on_account_customer_locked },
  CUSTOMER_RECEIPT_INVALID: { kind: 'validation' },
  CUSTOMER_RECEIPT_NOT_FOUND: { kind: 'not-found', message: m.err_customer_receipt_not_found },
  CUSTOMER_RECEIPT_DRAWER_CLOSED: {
    kind: 'conflict',
    message: m.err_customer_receipt_drawer_closed,
  },
  CUSTOMER_RECEIPT_ALREADY_VOIDED: { kind: 'conflict' },
  CUSTOMER_RECEIPT_VOID_REASON_REQUIRED: { kind: 'validation' },
  CUSTOMER_RECEIPT_VOID_DRAWER_CLOSED: { kind: 'conflict' },
  RECEIVABLE_ALLOCATION_INVALID: { kind: 'validation' },
  RECEIVABLE_OVER_ALLOCATED: { kind: 'validation' },
  RECEIVABLE_RANGE_INVALID: { kind: 'inline', message: m.err_receivable_range_invalid },
  RECEIVABLE_STATEMENT_EMAIL_REQUIRED: { kind: 'validation' },
  DUES_REMINDER_SELECTION_INVALID: {
    kind: 'inline',
    message: m.err_dues_reminder_selection_invalid,
  },
  STATEMENT_LINK_NOT_FOUND: { kind: 'not-found', message: m.err_statement_link_not_found },
  // RX-48: store credit wallets and gift vouchers.
  WALLET_CUSTOMER_REQUIRED: { kind: 'inline', message: m.err_wallet_customer_required },
  WALLET_NOT_FOUND: { kind: 'not-found', message: m.err_wallet_not_found },
  WALLET_INSUFFICIENT: { kind: 'conflict', message: m.err_wallet_insufficient },
  WALLET_TENDER_INVALID: { kind: 'inline', message: m.err_wallet_tender_invalid },
  WALLET_OFFLINE_NOT_ALLOWED: { kind: 'inline', message: m.err_wallet_offline_not_allowed },
  WALLET_TOP_UP_INVALID: { kind: 'validation' },
  WALLET_DRAWER_CLOSED: { kind: 'conflict', message: m.err_wallet_drawer_closed },
  WALLET_CURRENCY_MISMATCH: { kind: 'inline', message: m.err_wallet_currency_mismatch },
  WALLET_REFUND_TO_WALLET: { kind: 'inline', message: m.err_wallet_refund_to_wallet },
  VOUCHER_CODE_INVALID: { kind: 'inline', message: m.err_voucher_code_invalid },
  VOUCHER_NOT_FOUND: { kind: 'not-found', message: m.err_voucher_not_found },
  VOUCHER_EXPIRED: { kind: 'conflict', message: m.err_voucher_expired },
  VOUCHER_NOT_ACTIVE: { kind: 'conflict', message: m.err_voucher_not_active },
  VOUCHER_INSUFFICIENT: { kind: 'conflict', message: m.err_voucher_insufficient },
  VOUCHER_TENDER_INVALID: { kind: 'inline', message: m.err_voucher_tender_invalid },
  VOUCHER_OFFLINE_NOT_ALLOWED: { kind: 'inline', message: m.err_voucher_offline_not_allowed },
  VOUCHER_ISSUE_INVALID: { kind: 'validation' },
  VOUCHER_CURRENCY_MISMATCH: { kind: 'inline', message: m.err_voucher_currency_mismatch },
  VOUCHER_REFUND_TO_VOUCHER: { kind: 'inline', message: m.err_voucher_refund_to_voucher },
  VOUCHER_VOID_INVALID: { kind: 'validation' },
  // RX-49: alteration tickets.
  ALTERATION_NOT_FOUND: { kind: 'not-found', message: m.err_alteration_not_found },
  ALTERATION_INVALID: { kind: 'validation' },
  ALTERATION_LINE_INVALID: { kind: 'inline', message: m.err_alteration_line_invalid },
  ALTERATION_CHARGE_INVALID: { kind: 'inline', message: m.err_alteration_charge_invalid },
  ALTERATION_STATUS_INVALID: { kind: 'conflict', message: m.err_alteration_status_invalid },
  ALTERATION_BALANCE_DUE: { kind: 'conflict', message: m.err_alteration_balance_due },
  ALTERATION_CHARGE_VOID: { kind: 'conflict', message: m.err_alteration_charge_void },
  ALTERATION_OFFLINE_NOT_ALLOWED: {
    kind: 'inline',
    message: m.err_alteration_offline_not_allowed,
  },
  // CQ-26: a customer on an existing bill.
  ORDER_CUSTOMER_OFFLINE_NOT_ALLOWED: {
    kind: 'inline',
    message: m.err_order_customer_offline_not_allowed,
  },
  ORDER_CUSTOMER_LOCKED: { kind: 'conflict', message: m.err_order_customer_locked },
  ORDER_CUSTOMER_ALREADY_SET: { kind: 'conflict', message: m.err_order_customer_already_set },
  // RX-70: estimates / quotations.
  ESTIMATE_NOT_FOUND: { kind: 'not-found', message: m.err_estimate_not_found },
  ESTIMATE_INVALID: { kind: 'inline', message: m.err_estimate_invalid },
  ESTIMATE_LINE_INVALID: { kind: 'inline', message: m.err_estimate_line_invalid },
  ESTIMATE_STATUS_INVALID: { kind: 'conflict', message: m.err_estimate_status_invalid },
  ESTIMATE_STAFF_DISABLED: { kind: 'forbidden', message: m.err_estimate_staff_disabled },
  ESTIMATE_PREFIX_INVALID: { kind: 'inline', message: m.err_estimate_prefix_invalid },
  ESTIMATE_MANUAL_LINES: { kind: 'conflict', message: m.err_estimate_manual_lines },
  ESTIMATE_REPRICED: { kind: 'conflict', message: m.err_estimate_repriced },
  ESTIMATE_ALREADY_CONVERTED: { kind: 'conflict', message: m.err_estimate_already_converted },
  ESTIMATE_NOTHING_TO_CONVERT: { kind: 'conflict', message: m.err_estimate_nothing_to_convert },
  ESTIMATE_LINK_NOT_FOUND: { kind: 'not-found', message: m.err_estimate_link_not_found },
  EINVOICE_RANGE_INVALID: { kind: 'inline', message: m.err_einvoice_range_invalid },
  EINVOICE_NOTHING_TO_EXPORT: { kind: 'conflict', message: m.err_einvoice_nothing_to_export },
  EINVOICE_IMPORT_UNREADABLE: { kind: 'inline', message: m.err_einvoice_import_unreadable },
  EINVOICE_IMPORT_TOO_LARGE: { kind: 'inline', message: m.err_einvoice_import_too_large },
  EINVOICE_DOCUMENT_NOT_FOUND: { kind: 'conflict', message: m.err_einvoice_document_not_found },
  EINVOICE_NOT_CANCELLABLE: { kind: 'conflict', message: m.err_einvoice_not_cancellable },
  EINVOICE_CANCEL_WINDOW_CLOSED: { kind: 'conflict', message: m.err_einvoice_cancel_window_closed },
  EINVOICE_QR_MISMATCH: { kind: 'inline', message: m.err_einvoice_qr_mismatch },
  EWAY_BILL_NO_GSTIN: { kind: 'conflict', message: m.err_eway_bill_no_gstin },
  EWAY_BILL_RANGE_INVALID: { kind: 'inline', message: m.err_eway_bill_range_invalid },
  EWAY_BILL_NOTHING_TO_EXPORT: { kind: 'conflict', message: m.err_eway_bill_nothing_to_export },
  EWAY_BILL_IMPORT_UNREADABLE: { kind: 'inline', message: m.err_eway_bill_import_unreadable },
  EWAY_BILL_IMPORT_TOO_LARGE: { kind: 'inline', message: m.err_eway_bill_import_too_large },
  EWAY_BILL_DOCUMENT_NOT_FOUND: { kind: 'conflict', message: m.err_eway_bill_document_not_found },
  EWAY_BILL_TRANSPORT_INVALID: { kind: 'inline', message: m.err_eway_bill_transport_invalid },
  EWAY_BILL_LOCKED: { kind: 'conflict', message: m.err_eway_bill_locked },
  EWAY_BILL_NUMBER_INVALID: { kind: 'inline', message: m.err_eway_bill_number_invalid },
  EWAY_BILL_NUMBER_TAKEN: { kind: 'conflict', message: m.err_eway_bill_number_taken },
  EWAY_BILL_NOT_CANCELLABLE: { kind: 'conflict', message: m.err_eway_bill_not_cancellable },
  EWAY_BILL_CANCEL_WINDOW_CLOSED: {
    kind: 'conflict',
    message: m.err_eway_bill_cancel_window_closed,
  },
  ACCOUNTING_PROVIDER_UNSUPPORTED: { kind: 'inline' },
  ACCOUNTING_EXPORT_NOT_READY: {
    kind: 'conflict',
    message: m.err_accounting_export_not_ready,
  },
  ACCOUNTING_EXPORT_FAILED: { kind: 'server' },
  PDF_RENDER_FAILED: { kind: 'server' },
  EXPENSE_SELF_APPROVAL: {
    kind: 'inline',
    message: m.err_expense_self_approval,
  },
  EXPENSE_STATUS_CHANGED: {
    kind: 'conflict',
    message: m.err_expense_status_changed,
  },
  EXPENSE_NOT_DELETABLE: {
    kind: 'inline',
    message: m.err_expense_not_deletable,
  },
  EXPENSE_RECURRING_INVALID: { kind: 'inline' },
  EXPENSE_PAID_NOT_ALLOWED: { kind: 'inline', message: m.err_expense_paid_not_allowed },
  EXPENSE_PAYMENT_METHOD_REQUIRED: {
    kind: 'inline',
    message: m.err_expense_payment_method_required,
  },
  EXPENSE_CATEGORY_INACTIVE: {
    kind: 'inline',
    message: m.err_expense_category_inactive,
  },
  GATEWAY_REFUND_PENDING: { kind: 'pending', message: m.err_gateway_refund_pending },
  GATEWAY_REFUND_FAILED: { kind: 'inline' },
  PAYMENT_NOT_APPLIED: { kind: 'payment-blocked' },
  PAYMENTS_UNAVAILABLE: { kind: 'payment-blocked' },
  GATEWAY_METHOD_NOT_MANUAL: {
    kind: 'inline',
    message: m.err_gateway_method_not_manual,
  },
  // No platform fallback (BE-RZP-20): the business hasn't connected its own
  // gateway. Plain words for staff; owner surfaces add the Settings link.
  GATEWAY_NOT_CONFIGURED: {
    kind: 'payment-blocked',
    message: m.err_gateway_not_configured,
  },
  PHONE_VERIFICATION_REQUIRED: { kind: 'inline' },
  AGE_CONFIRMATION_REQUIRED: {
    kind: 'inline',
    message: m.err_age_confirmation_required,
  },
  UNDER_MINIMUM_AGE: {
    kind: 'inline',
    message: m.err_under_minimum_age,
  },
  NOTICE_VERSION_STALE: {
    kind: 'inline',
    message: m.err_notice_version_stale,
  },
  INVALID_ORIGIN: { kind: 'inline', message: m.err_invalid_origin },
  UNAUTHENTICATED: { kind: 'session-expired' },
  FORBIDDEN: { kind: 'forbidden' },
  NOT_FOUND: { kind: 'not-found' },
} as const satisfies Partial<Record<ErrorCode, ErrorHandler>>;

export type HandledErrorCode = keyof typeof ERROR_HANDLERS;

export interface PresentedError {
  readonly kind: ErrorKind;
  readonly message: string;
  readonly status: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;
  readonly details?: unknown;
}

/** Default wait when a 429 carries no `Retry-After` (§7.2). */
export const DEFAULT_RETRY_AFTER_SECONDS = 30;

/** The status sentences, in the UI language (read each time). */
export const STATUS_SENTENCES = {
  get network(): string {
    return m.err_status_network();
  },
  get timeout(): string {
    return m.err_status_timeout();
  },
  get server(): string {
    return m.err_status_server();
  },
  /** A 4xx whose code this client has no words for, outside English. */
  get failed(): string {
    return m.err_status_failed();
  },
};

function kindForStatus(status: number): ErrorKind {
  if (status === 401) return 'session-expired';
  if (status === 403) return 'forbidden'; // a codeless 403 is reason `role` (GAPS-20)
  if (status === 404) return 'not-found';
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate-limited';
  return 'validation';
}

function isTimeout(err: ApiError): boolean {
  const cause = (err as { cause?: unknown }).cause;
  return (
    !!cause && typeof cause === 'object' && (cause as { name?: string }).name === 'TimeoutError'
  );
}

/**
 * The words for a 4xx with no handler copy: in English the server's own text
 * (it names the item, unit or table); otherwise the code's sentence, then the
 * server's English when the code has none, else the status sentence.
 */
function serverWords(error: ApiError): string {
  const english = getLocale() === 'en';
  if (english && error.message) return error.message;
  const coded = error.code ? codeMessage(error.code, error.details) : null;
  if (coded) return coded;
  if (error.code && !english) return STATUS_SENTENCES.failed;
  return error.message || STATUS_SENTENCES.failed;
}

/**
 * A check the screen made before sending anything ("Give a reason."): its
 * message is already the sentence to show, in the UI language. Throw this,
 * not a plain `Error`, from an action that a dialog runs: any other non-API
 * error is presented as a network failure.
 */
export class UserInputError extends Error {
  override readonly name = 'UserInputError';
}

export function toPresentedError(
  error: unknown,
  handlers: Readonly<Partial<Record<string, ErrorHandler>>> = ERROR_HANDLERS,
): PresentedError {
  if (error instanceof UserInputError) {
    return { kind: 'validation', status: 0, message: error.message };
  }
  if (!(error instanceof ApiError)) {
    return { kind: 'network', status: 0, message: STATUS_SENTENCES.network };
  }
  const handler = error.code ? handlers[error.code] : undefined;
  const rateLimited = error.status === 429 || handler?.kind === 'rate-limited';
  const retryAfterSeconds = rateLimited
    ? (error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS)
    : error.retryAfterSeconds;
  const base = {
    status: error.status,
    ...(error.code ? { code: error.code } : {}),
    ...(error.details !== undefined ? { details: error.details } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };

  if (handler) {
    const own = typeof handler.message === 'function' ? handler.message() : handler.message;
    return { ...base, kind: handler.kind, message: own ?? serverWords(error) };
  }
  if (error.status === 0) {
    return {
      ...base,
      kind: 'network',
      message: isTimeout(error) ? STATUS_SENTENCES.timeout : STATUS_SENTENCES.network,
    };
  }
  if (error.status >= 500) return { ...base, kind: 'server', message: STATUS_SENTENCES.server };
  return { ...base, kind: kindForStatus(error.status), message: serverWords(error) };
}

/** Every code with a registered handler; asserted against the registry in tests. */
export const HANDLED_ERROR_CODES: readonly ErrorCode[] =
  Object.keys(ERROR_HANDLERS).filter(isErrorCode);
