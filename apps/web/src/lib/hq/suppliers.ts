import type { BrandSupplierOutletResult } from '@ocopus/client-core';
import type { BrandSupplierSkipReason } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/** RX-51: why HQ left an outlet out of a brand supplier link or push. */
export function brandSupplierSkipLabel(reason: BrandSupplierSkipReason | string): string {
  switch (reason) {
    case 'not_covered':
      return m.hq_sup_skip_not_covered();
    case 'console_access':
      return m.hq_sup_skip_console();
    case 'inactive':
      return m.hq_sup_skip_inactive();
    case 'name_taken':
      return m.hq_sup_skip_name_taken();
    case 'code_taken':
      return m.hq_sup_skip_code_taken();
    case 'conflict':
      return m.hq_sup_skip_conflict();
    default:
      return m.hq_sup_not_linked();
  }
}

/** RX-51: what a link did at one outlet. */
export function brandSupplierResultLabel(r: BrandSupplierOutletResult): string {
  switch (r.status) {
    case 'created':
      return m.hq_sup_result_created();
    case 'adopted':
      return m.hq_sup_result_adopted();
    case 'synced':
    case 'unchanged':
      return m.hq_sup_in_sync();
    case 'unlinked':
      return m.hq_sup_not_linked();
    default:
      return r.reason ? brandSupplierSkipLabel(r.reason) : m.hq_sup_not_linked();
  }
}
