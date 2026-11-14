import type { PaymentsReadinessView } from '@ocopus/client-core';
import type { OnlinePaymentMethod, PaymentTender } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/**
 * Words for the money settings (Tax, Payment methods, Online store, Payment
 * gateways), as message functions called at render time so they follow the
 * UI language. The domain/client-core English tables stay as they are for
 * everything else.
 */

const REGIME_NAMES: Readonly<Record<string, () => string>> = {
  gst_india: m.settings_tax_regime_gst_india,
  vat_eu: m.settings_tax_regime_vat_eu,
  vat_uk: m.settings_tax_regime_vat_uk,
  sales_tax_us: m.settings_tax_regime_sales_tax_us,
};

/** A tax regime id → its name; an unknown id shows as it is. */
export function regimeName(regime: string): string {
  return REGIME_NAMES[regime]?.() ?? regime;
}

const TENDER_LABELS: Readonly<Record<PaymentTender, () => string>> = {
  cash: m.pos_tender_cash,
  card: m.pos_tender_card,
  upi: m.pos_tender_upi,
  digital: m.pos_tender_wallet,
};

/** A POS tender → its name ("Cash", "Other digital"). */
export function tenderLabel(tender: PaymentTender): string {
  return TENDER_LABELS[tender]();
}

const ONLINE_METHOD_LABELS: Readonly<Record<OnlinePaymentMethod, () => string>> = {
  cash: m.settings_online_method_cash,
  upi: m.settings_online_method_upi,
  online: m.settings_online_method_online,
  card: m.settings_online_method_card,
};

/** An online-store payment method → its name ("Cash on pickup"). */
export function onlineMethodLabel(method: OnlinePaymentMethod): string {
  return ONLINE_METHOD_LABELS[method]();
}

/** The payments readiness status as a sentence (client-core `readinessSentence`, translated). */
export function readinessText(status: PaymentsReadinessView['status']): string {
  switch (status) {
    case 'ready':
      return m.settings_pay_ready_ready();
    case 'webhook_secret_missing':
      return m.settings_pay_gw_issue_webhook_missing();
    case 'secret_missing':
      return m.settings_pay_gw_issue_secret_missing();
    case 'disabled':
      return m.settings_pay_ready_disabled();
    case 'test_mode':
      return m.settings_pay_ready_test_mode();
    default:
      return m.settings_pay_ready_none();
  }
}

const GATEWAY_ISSUES: Readonly<Record<string, () => string>> = {
  disabled: m.settings_pay_gw_issue_disabled,
  secret_missing: m.settings_pay_gw_issue_secret_missing,
  webhook_secret_missing: m.settings_pay_gw_issue_webhook_missing,
  test_mode: m.settings_pay_gw_issue_test_mode,
  not_verified: m.settings_pay_gw_issue_not_verified,
};

/** One gateway readiness issue as a phrase; an unknown code shows as it is. */
export function gatewayIssueText(issue: string): string {
  return GATEWAY_ISSUES[issue]?.() ?? issue;
}
