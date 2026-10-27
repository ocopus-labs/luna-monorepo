import { m } from '@ocopus/i18n/messages';
import type { BadgeTone } from '@ocopus/ui';

/** RX-25: what each e-way bill status, problem and import error reads as. */

export function ewayStatusLabel(status: string): string {
  switch (status) {
    case 'pending':
      return m.finance_eway_status_pending();
    case 'draft':
      return m.finance_eway_status_draft();
    case 'exported':
      return m.finance_eway_status_exported();
    case 'generated':
      return m.finance_eway_status_generated();
    case 'failed':
      return m.finance_eway_status_failed();
    case 'cancel_requested':
      return m.finance_eway_status_cancel_requested();
    case 'cancelled':
      return m.finance_eway_status_cancelled();
    default:
      return status;
  }
}

export function ewayStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'generated':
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

export function ewayProblemLabel(problem: string): string {
  switch (problem) {
    case 'seller_pin':
      return m.finance_eway_problem_seller_pin();
    case 'buyer_pin':
      return m.finance_eway_problem_buyer_pin();
    case 'doc_number_format':
      return m.finance_eway_problem_doc_number();
    case 'hsn_missing':
      return m.finance_eway_problem_hsn();
    case 'no_goods':
      return m.finance_eway_problem_no_goods();
    case 'too_many_items':
      return m.finance_eway_problem_too_many_items();
    case 'totals_mismatch':
      return m.finance_eway_problem_totals();
    case 'distance_missing':
      return m.finance_eway_problem_distance();
    case 'distance_too_far':
      return m.finance_eway_problem_distance_far();
    case 'transport_missing':
      return m.finance_eway_problem_transport();
    case 'vehicle_invalid':
      return m.finance_eway_problem_vehicle();
    case 'transporter_invalid':
      return m.finance_eway_problem_transporter();
    case 'trans_doc_missing':
      return m.finance_eway_problem_trans_doc();
    case 'state_mismatch':
      return m.finance_eway_problem_state();
    default:
      return problem;
  }
}

export function ewayImportErrorLabel(error: string | null): string {
  switch (error) {
    case 'not_found':
      return m.finance_eway_import_error_not_found();
    case 'gstin_mismatch':
      return m.finance_eway_import_error_gstin();
    case 'ewb_invalid':
      return m.finance_eway_import_error_number();
    case 'ewb_conflict':
      return m.finance_eway_import_error_conflict();
    case 'ambiguous':
      return m.finance_eway_import_error_ambiguous();
    case 'missing_fields':
      return m.finance_eway_import_error_missing();
    case 'value_mismatch':
      return m.finance_eway_import_error_value();
    case 'cancel_not_requested':
      return m.finance_gst_import_cancel_not_requested();
    default:
      return error ?? '';
  }
}

export function ewayModeLabel(mode: string): string {
  switch (mode) {
    case '1':
      return m.finance_eway_mode_road();
    case '2':
      return m.finance_eway_mode_rail();
    case '3':
      return m.finance_eway_mode_air();
    case '4':
      return m.finance_eway_mode_ship();
    default:
      return mode;
  }
}
