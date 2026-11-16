import { ApiError, toPresentedError } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { PLANS_HREF } from './page';

export { hqAccessLabel, hqAccessOptions } from '$lib/settings/brand/labels';

/** How an outlet is linked, as HQ says it (the outlet side words it as "yours"). */
export function relationLabel(r: string | null | undefined): string {
  return r === 'franchisee' ? m.hq_relation_franchisee() : m.hq_relation_company();
}

/**
 * RX-42 Brand HQ admin screens (franchise-plan §5): labels and the one rule
 * for HQ write failures. An HQ change needs an outlet whose plan includes
 * Brand HQ (RX-36): the API refuses with 403 `FEATURE_NOT_IN_PLAN`, which a
 * page shows as `PageEmpty kind="locked"` (`hqLocked`) and a dialog as an
 * info `Alert`, never as an error.
 */

export interface HqWriteFailure {
  /** The RX-36 gate: no outlet of the brand is on Enterprise. */
  readonly plan: boolean;
  readonly message: string;
}

export function hqWriteFailure(e: unknown): HqWriteFailure {
  const plan = e instanceof ApiError && e.status === 403 && e.code === 'FEATURE_NOT_IN_PLAN';
  return { plan, message: plan ? m.hq_plan_notice_body() : toPresentedError(e).message };
}

/**
 * UI-4a: the words of the locked state (`PageEmpty kind="locked"`), for a
 * write the plan refused (`write`) or a brand HQ can only read (`readonly`:
 * no outlet's plan includes it). Owners get the way to the plans; members
 * are told who can fix it.
 */
export function hqLocked(
  owner: boolean,
  reason: 'write' | 'readonly',
): { title: string; description: string; action: { label: string; href: string } | null } {
  return {
    title: reason === 'write' ? m.hq_plan_notice_title() : m.hq_readonly_title(),
    description:
      reason === 'write'
        ? m.hq_plan_notice_body()
        : owner
          ? m.hq_readonly_owner()
          : m.hq_readonly_member(),
    action: owner ? { label: m.hq_coverage_see_plans(), href: PLANS_HREF } : null,
  };
}

export function inviteStatusLabel(status: string): string {
  switch (status) {
    case 'pending':
      return m.hq_invite_status_pending();
    case 'accepted':
      return m.hq_invite_status_accepted();
    case 'revoked':
      return m.hq_invite_status_revoked();
    default:
      return m.hq_invite_status_expired();
  }
}

/**
 * One sentence per HQ change (`franchise_audit_logs.action`). Unknown actions
 * fall back to a neutral line: the allowlist is on the server, this only
 * words what it lets through.
 */
export function activityLabel(action: string, kind?: string, status?: string): string {
  switch (action) {
    case 'franchise.created':
      return m.hq_act_created();
    case 'franchise.updated':
      return m.hq_act_updated();
    case 'franchise.status_changed':
      return m.hq_act_status_changed();
    case 'franchise.completed':
      return m.hq_act_completed();
    case 'franchise.deleted':
      return m.hq_act_deleted();
    case 'franchise.outlet_added':
    case 'franchise.outlet_created':
    case 'franchise.outlet_linked':
      return m.hq_act_outlet_added();
    case 'franchise.outlet_joined':
      return m.hq_act_outlet_joined();
    case 'franchise.outlet_removed':
    case 'franchise.outlet_unlinked':
      return m.hq_act_outlet_removed();
    case 'franchise.outlet_left':
      return m.hq_act_outlet_left();
    case 'franchise.outlet_hq_access_changed':
    case 'franchise.hq_access_changed':
      return m.hq_act_hq_access();
    case 'franchise.outlet_history_changed':
    case 'franchise.history_changed':
      return m.hq_act_history();
    case 'franchise.outlet_transfer_started':
    case 'franchise.outlet_transfer_cancelled':
    case 'franchise.outlet_transferred':
      return m.hq_act_outlet_transfer();
    case 'franchise.member_added':
      return m.hq_act_member_added();
    case 'franchise.member_updated':
      return m.hq_act_member_updated();
    case 'franchise.member_removed':
      return m.hq_act_member_removed();
    case 'franchise.member_scope_changed':
      return m.hq_act_member_scope();
    case 'franchise.invite_created':
      return kind === 'outlet'
        ? m.hq_act_join_code_created()
        : kind === 'member'
          ? m.hq_act_invite_created()
          : m.hq_act_outlet_transfer();
    case 'franchise.invite_revoked':
      return kind === 'outlet'
        ? m.hq_act_join_code_revoked()
        : kind === 'member'
          ? m.hq_act_invite_revoked()
          : m.hq_act_outlet_transfer();
    case 'franchise.brand_linked':
      return m.hq_act_brand_linked();
    case 'franchise.brand_published':
      // One outlet per row since QA HQ-4 (its name is the row's detail).
      if (status === 'skipped') return m.hq_act_brand_publish_skipped();
      return status === 'published' ? m.hq_act_brand_published_one() : m.hq_act_brand_published();
    // RX-51: the brand supplier master.
    case 'franchise.supplier_created':
      return m.hq_act_supplier_created();
    case 'franchise.supplier_updated':
      return m.hq_act_supplier_updated();
    case 'franchise.supplier_linked':
      return m.hq_act_supplier_linked();
    case 'franchise.supplier_unlinked':
      return m.hq_act_supplier_unlinked();
    case 'franchise.supplier_bank_viewed':
      return m.hq_act_supplier_bank_viewed();
    case 'franchise.supplier_deleted':
      return m.hq_act_supplier_deleted();
    default:
      return action.startsWith('franchise.brand_') ? m.hq_act_brand_catalog() : m.hq_act_other();
  }
}
