import type { HqOutletLink, HqTransferState } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { tenantBase } from '$lib/tenant/paths';

/**
 * RX-43 HQ oversight words and links. The server decides every figure and
 * who may open an outlet's own screens (`link`, null without manager or
 * accountant access there); this only renders them.
 */

const STATE: Record<HqTransferState, () => string> = {
  open: m.hq_tr_state_open,
  requested: m.hq_tr_state_requested,
  in_transit: m.hq_tr_state_in_transit,
  received: m.hq_tr_state_received,
  discrepancy: m.hq_tr_state_discrepancy,
};

export function transferStateLabel(s: HqTransferState): string {
  return STATE[s]();
}

const STATUS: Record<string, () => string> = {
  requested: m.hq_tr_status_requested,
  approved: m.hq_tr_status_approved,
  in_transit: m.hq_tr_status_in_transit,
  partially_received: m.hq_tr_status_partially_received,
  received: m.hq_tr_status_received,
};

export function transferStatusLabel(s: string): string {
  return STATUS[s]?.() ?? s;
}

const AGE: Record<string, () => string> = {
  d0_2: m.hq_tr_age_d0_2,
  d3_7: m.hq_tr_age_d3_7,
  d8_14: m.hq_tr_age_d8_14,
  d15_plus: m.hq_tr_age_d15_plus,
};

export function transitAgeLabel(b: string): string {
  return AGE[b]?.() ?? b;
}

/** An outlet screen under its tenant path, or null when the caller can't open it. */
export function outletHref(link: HqOutletLink | null | undefined, path: string): string | null {
  return link ? `${tenantBase(link.type, link.slug)}${path}` : null;
}
