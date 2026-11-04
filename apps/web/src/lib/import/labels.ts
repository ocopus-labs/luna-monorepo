import type { ImportIssue } from '@ocopus/client-core';
import type { ImportEntity, ImportRowAction, Vertical } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { noun } from '@ocopus/i18n/nouns';

/**
 * RX-16: the words of the import wizard. The API sends codes (a row's
 * problem, a field key) and never a cell's value; the screen words them in
 * the person's language here.
 */

export function kindLabel(entity: ImportEntity, vertical: Vertical): string {
  switch (entity) {
    case 'items':
      return noun('catalogItems', vertical);
    case 'stock':
      return m.import_kind_stock();
    case 'suppliers':
      return m.import_kind_suppliers();
    case 'customers':
      return m.import_kind_customers();
  }
}

export function kindDescription(entity: ImportEntity): string {
  switch (entity) {
    case 'items':
      return m.import_kind_items_desc();
    case 'stock':
      return m.import_kind_stock_desc();
    case 'suppliers':
      return m.import_kind_suppliers_desc();
    case 'customers':
      return m.import_kind_customers_desc();
  }
}

const FIELD_LABELS: Record<string, () => string> = {
  styleCode: m.import_field_style_code,
  name: m.import_field_name,
  category: m.import_field_category,
  size: m.import_field_size,
  colour: m.import_field_colour,
  sku: m.import_field_sku,
  barcode: m.import_field_barcode,
  price: m.import_field_price,
  mrp: m.import_field_mrp,
  hsn: m.import_field_hsn,
  gstRate: m.import_field_gst_rate,
  description: m.import_field_description,
  quantity: m.import_field_quantity,
  unitCost: m.import_field_unit_cost,
  value: m.import_field_value,
  outlet: m.import_field_outlet,
  code: m.import_field_code,
  contactPerson: m.import_field_contact_person,
  phone: m.import_field_phone,
  email: m.import_field_email,
  gstin: m.import_field_gstin,
  address: m.import_field_address,
  city: m.import_field_city,
  pincode: m.import_field_pincode,
  creditDays: m.import_field_credit_days,
  imageUrl: m.import_field_image_url,
  balanceSide: m.import_field_balance_side,
};

export function fieldLabel(entity: ImportEntity, key: string): string {
  if (key === 'openingBalance') {
    return entity === 'suppliers'
      ? m.import_field_opening_balance_supplier()
      : m.import_field_opening_balance_customer();
  }
  return FIELD_LABELS[key]?.() ?? key;
}

export function resultLabel(action: ImportRowAction): string {
  switch (action) {
    case 'create':
      return m.import_result_create();
    case 'update':
      return m.import_result_update();
    case 'skip':
      return m.import_result_skip();
    case 'error':
      return m.import_result_error();
  }
}

const param = (issue: ImportIssue, key: string) => String(issue.params?.[key] ?? '');

/** One problem of a row, in words (with the field's own name). */
export function issueText(entity: ImportEntity, issue: ImportIssue): string {
  const field = issue.field ? fieldLabel(entity, issue.field) : '';
  switch (issue.code) {
    case 'required':
      return m.import_issue_required({ field });
    case 'number_invalid':
      return m.import_issue_number_invalid({ field });
    case 'number_too_large':
      return m.import_issue_number_too_large({
        field,
        max: Number(param(issue, 'max')).toLocaleString('en-IN'),
      });
    case 'percent_invalid':
      return m.import_issue_percent_invalid({ field });
    case 'integer_invalid':
      return m.import_issue_integer_invalid({ field });
    case 'date_invalid':
      return m.import_issue_date_invalid({ field });
    case 'scientific_code':
      return m.import_issue_scientific_code({ field });
    case 'too_long':
      return m.import_issue_too_long({ field, max: param(issue, 'max') });
    case 'negative':
      return m.import_issue_negative({ field });
    case 'barcode_check_digit':
      return m.import_issue_barcode_check_digit();
    case 'price_above_mrp':
      return m.import_issue_price_above_mrp();
    case 'duplicate_in_file':
      return m.import_issue_duplicate_in_file({ field, line: param(issue, 'line') });
    case 'axis_missing':
      return m.import_issue_axis_missing({ field: field.toLowerCase() });
    case 'axis_mismatch':
      return m.import_issue_axis_mismatch();
    case 'variant_limit':
      return m.import_issue_variant_limit({ max: param(issue, 'max') });
    case 'code_taken':
      return m.import_issue_code_taken({ field, product: param(issue, 'product') });
    case 'codes_split':
      return m.import_issue_codes_split();
    case 'combo_item':
      return m.import_issue_combo_item();
    case 'brand_item':
      return m.import_issue_brand_item();
    case 'phone_invalid':
      return m.import_issue_phone_invalid();
    case 'email_invalid':
      return m.import_issue_email_invalid();
    case 'gstin_invalid':
      return m.import_issue_gstin_invalid();
    case 'pincode_invalid':
      return m.import_issue_pincode_invalid();
    case 'stock_item_missing':
      return m.import_issue_stock_item_missing({ field });
    case 'stock_item_unusable':
      return m.import_issue_stock_item_unusable();
    case 'opening_exists':
      return m.import_issue_opening_exists();
    case 'other_outlet':
      return m.import_issue_other_outlet({ outlet: param(issue, 'outlet') });
    case 'qty_not_positive':
      return m.import_issue_qty_not_positive();
    case 'cost_missing':
      return m.import_issue_cost_missing();
    case 'value_mismatch':
      return m.import_issue_value_mismatch();
    case 'balance_side':
      return m.import_issue_balance_side();
    case 'opening_locked':
      return m.import_issue_opening_locked();
    case 'opening_posted':
      return m.import_issue_opening_posted();
    case 'opening_too_many':
      return m.import_issue_opening_too_many();
    case 'books_off':
      return m.import_issue_books_off();
    case 'name_taken':
      return m.import_issue_name_taken();
    case 'code_conflict':
      return m.import_issue_code_conflict();
    case 'brand_managed':
      return m.import_issue_brand_managed();
    case 'invalid':
      return m.import_issue_invalid({ field });
    case 'write_failed':
      return m.import_issue_write_failed();
    case 'image_url_invalid':
      return m.import_issue_image_url_invalid({ count: param(issue, 'count') });
    case 'image_url_too_many':
      return m.import_issue_image_url_too_many({ max: param(issue, 'max') });
    default:
      return m.import_issue_unknown();
  }
}

/** What a row does or did, in one line (its warnings after). */
export function rowDetails(
  entity: ImportEntity,
  row: {
    issues: readonly ImportIssue[];
    changes?: readonly string[] | null;
    warnings?: readonly ImportIssue[] | null;
  },
): string {
  const parts: string[] = [];
  if (row.issues.length) parts.push(...row.issues.map((i) => issueText(entity, i)));
  else if (row.changes?.length) {
    parts.push(
      m.import_changes({
        fields: row.changes.map((c) => fieldLabel(entity, c).toLowerCase()).join(', '),
      }),
    );
  }
  parts.push(...(row.warnings ?? []).map((w) => issueText(entity, w)));
  return parts.join(' ');
}

const IMAGE_ERRORS: Record<string, () => string> = {
  url_invalid: m.import_image_error_url_invalid,
  blocked_address: m.import_image_error_blocked_address,
  dns_failed: m.import_image_error_dns_failed,
  too_many_redirects: m.import_image_error_too_many_redirects,
  timeout: m.import_image_error_timeout,
  http_error: m.import_image_error_http_error,
  too_large: m.import_image_error_too_large,
  wrong_type: m.import_image_error_wrong_type,
  network: m.import_image_error_network,
  item_gone: m.import_image_error_item_gone,
  upload_failed: m.import_image_error_upload_failed,
};

/** Why a photo couldn't be fetched, in words. */
export function imageErrorText(code: string): string {
  return (IMAGE_ERRORS[code] ?? m.import_image_error_network)();
}
