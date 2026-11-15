import type { ImportIssue } from '@ocopus/client-core';
import type { ImportEntity, ImportRowAction, Vertical } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { noun } from '@ocopus/i18n/nouns';

/**
 * RX-16: the words of the import wizard. The API sends codes (a row's
 * problem, a field key) and never a cell's value; the screen words them in
 * the person's language here.
 */

const KIND_DESCRIPTION: Record<ImportEntity, () => string> = {
  items: m.import_kind_items_desc,
  stock: m.import_kind_stock_desc,
  suppliers: m.import_kind_suppliers_desc,
  customers: m.import_kind_customers_desc,
};

export function kindLabel(entity: ImportEntity, vertical: Vertical): string {
  if (entity === 'items') return noun('catalogItems', vertical);
  if (entity === 'stock') return m.import_kind_stock();
  return entity === 'suppliers' ? m.import_kind_suppliers() : m.import_kind_customers();
}

export function kindDescription(entity: ImportEntity): string {
  return KIND_DESCRIPTION[entity]();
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

/** What each row problem says; `f` is the field's own name. */
type IssueWords = (f: string, issue: ImportIssue) => string;

const ISSUE_TEXT: Record<string, IssueWords> = {
  required: (field) => m.import_issue_required({ field }),
  number_invalid: (field) => m.import_issue_number_invalid({ field }),
  number_too_large: (field, i) =>
    m.import_issue_number_too_large({
      field,
      max: Number(param(i, 'max')).toLocaleString('en-IN'),
    }),
  percent_invalid: (field) => m.import_issue_percent_invalid({ field }),
  integer_invalid: (field) => m.import_issue_integer_invalid({ field }),
  date_invalid: (field) => m.import_issue_date_invalid({ field }),
  scientific_code: (field) => m.import_issue_scientific_code({ field }),
  too_long: (field, i) => m.import_issue_too_long({ field, max: param(i, 'max') }),
  negative: (field) => m.import_issue_negative({ field }),
  barcode_check_digit: () => m.import_issue_barcode_check_digit(),
  price_above_mrp: () => m.import_issue_price_above_mrp(),
  duplicate_in_file: (field, i) =>
    m.import_issue_duplicate_in_file({ field, line: param(i, 'line') }),
  axis_missing: (field) => m.import_issue_axis_missing({ field: field.toLowerCase() }),
  axis_mismatch: () => m.import_issue_axis_mismatch(),
  variant_limit: (_, i) => m.import_issue_variant_limit({ max: param(i, 'max') }),
  code_taken: (field, i) =>
    m.import_issue_code_taken({ field, product: param(i, 'product') }),
  codes_split: () => m.import_issue_codes_split(),
  combo_item: () => m.import_issue_combo_item(),
  brand_item: () => m.import_issue_brand_item(),
  outlet_item: (_, i) =>
    m.import_issue_outlet_item({ product: param(i, 'product'), outlet: param(i, 'outlet') }),
  phone_invalid: () => m.import_issue_phone_invalid(),
  email_invalid: () => m.import_issue_email_invalid(),
  gstin_invalid: () => m.import_issue_gstin_invalid(),
  pincode_invalid: () => m.import_issue_pincode_invalid(),
  stock_item_missing: (field) => m.import_issue_stock_item_missing({ field }),
  stock_item_unusable: () => m.import_issue_stock_item_unusable(),
  opening_exists: () => m.import_issue_opening_exists(),
  other_outlet: (_, i) => m.import_issue_other_outlet({ outlet: param(i, 'outlet') }),
  qty_not_positive: () => m.import_issue_qty_not_positive(),
  cost_missing: () => m.import_issue_cost_missing(),
  value_mismatch: () => m.import_issue_value_mismatch(),
  balance_side: () => m.import_issue_balance_side(),
  opening_locked: () => m.import_issue_opening_locked(),
  opening_posted: () => m.import_issue_opening_posted(),
  opening_too_many: () => m.import_issue_opening_too_many(),
  books_off: () => m.import_issue_books_off(),
  name_taken: () => m.import_issue_name_taken(),
  code_conflict: () => m.import_issue_code_conflict(),
  brand_managed: () => m.import_issue_brand_managed(),
  invalid: (field) => m.import_issue_invalid({ field }),
  write_failed: () => m.import_issue_write_failed(),
  image_url_invalid: (_, i) => m.import_issue_image_url_invalid({ count: param(i, 'count') }),
  image_url_too_many: (_, i) => m.import_issue_image_url_too_many({ max: param(i, 'max') }),
};

/** One problem of a row, in words (with the field's own name). */
export function issueText(entity: ImportEntity, issue: ImportIssue): string {
  const field = issue.field ? fieldLabel(entity, issue.field) : '';
  const words = ISSUE_TEXT[issue.code];
  return words ? words(field, issue) : m.import_issue_unknown();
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
