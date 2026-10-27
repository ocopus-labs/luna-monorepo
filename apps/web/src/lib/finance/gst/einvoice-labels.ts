import { m } from '@ocopus/i18n/messages';
import type { BadgeTone } from '@ocopus/ui';

/** RX-24: what each e-invoice status and problem reads as on the screen. */

export function einvoiceStatusLabel(status: string): string {
  switch (status) {
    case 'pending':
      return m.finance_einvoice_status_pending();
    case 'exported':
      return m.finance_einvoice_status_exported();
    case 'generated':
    case 'registered':
      return m.finance_einvoice_status_generated();
    case 'failed':
      return m.finance_einvoice_status_failed();
    case 'cancel_requested':
      return m.finance_einvoice_status_cancel_requested();
    case 'cancelled':
      return m.finance_einvoice_status_cancelled();
    default:
      return status;
  }
}

export function einvoiceStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'generated':
    case 'registered':
      return 'success';
    case 'failed':
      return 'destructive';
    case 'exported':
    case 'cancel_requested':
      return 'warning';
    default:
      return 'neutral';
  }
}

export function einvoiceProblemLabel(problem: string): string {
  switch (problem) {
    case 'seller_address':
      return m.finance_einvoice_problem_seller_address();
    case 'seller_pin':
      return m.finance_einvoice_problem_seller_pin();
    case 'seller_state':
      return m.finance_einvoice_problem_seller_state();
    case 'buyer_name':
      return m.finance_einvoice_problem_buyer_name();
    case 'buyer_address':
      return m.finance_einvoice_problem_buyer_address();
    case 'buyer_pin':
      return m.finance_einvoice_problem_buyer_pin();
    case 'doc_number_format':
      return m.finance_einvoice_problem_doc_number();
    case 'hsn_missing':
      return m.finance_einvoice_problem_hsn();
    case 'no_lines':
      return m.finance_einvoice_problem_no_lines();
    case 'totals_mismatch':
      return m.finance_einvoice_problem_totals();
    case 'credit_note_lines':
      return m.finance_einvoice_problem_credit_note();
    default:
      return problem;
  }
}

export function einvoiceImportErrorLabel(error: string | null): string {
  switch (error) {
    case 'not_found':
      return m.finance_einvoice_import_not_found();
    case 'gstin_mismatch':
      return m.finance_einvoice_import_gstin_mismatch();
    case 'irn_invalid':
      return m.finance_einvoice_import_irn_invalid();
    case 'irn_conflict':
      return m.finance_einvoice_import_irn_conflict();
    case 'ambiguous':
      return m.finance_einvoice_import_ambiguous();
    case 'missing_fields':
      return m.finance_einvoice_import_missing();
    case 'value_mismatch':
      return m.finance_einvoice_import_value_mismatch();
    case 'qr_mismatch':
      return m.finance_einvoice_import_qr_mismatch();
    case 'cancel_not_requested':
      return m.finance_gst_import_cancel_not_requested();
    default:
      return error ?? '';
  }
}
