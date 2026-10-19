import {
  TRIAL_INELIGIBLE_COPY,
  billingStatusView,
  type AccountBillingRow,
  type AccountTrial,
  type BillingTone,
} from '@ocopus/client-core';
import type { IconName } from '@ocopus/ui';
import { billingDate, paise, typeIcon } from './copy';
import { m } from '@ocopus/i18n/messages';

/**
 * pa21 rows as plain values, so every state is unit-tested: the status pill,
 * what the next date means, the monthly price ("Free" at 0) and a scheduled
 * plan change. Money stays per row; nothing here adds rows up.
 */
export interface AccountRowView {
  readonly icon: IconName;
  readonly status: { readonly label: string; readonly tone: BillingTone };
  readonly next: { readonly label: string; readonly date: string } | null;
  readonly price: string;
  readonly pending: string | null;
}

export function accountRowView(row: AccountBillingRow, now: Date = new Date()): AccountRowView {
  const status = billingStatusView(row, now);
  let next: AccountRowView['next'] = null;
  if (row.entitled === 'trial' && row.trialEndsAt) {
    next = { label: m.billing_row_trial_ends(), date: billingDate(row.trialEndsAt) };
  } else if (row.entitled === 'comp' && row.compUntil) {
    next = { label: m.billing_row_free_until(), date: billingDate(row.compUntil) };
  } else if (row.status === 'past_due' && row.pastDueEndsAt) {
    next = { label: m.billing_row_access_until(), date: billingDate(row.pastDueEndsAt) };
  } else if (row.currentPeriodEnd && row.entitled === 'paid') {
    next = {
      label:
        row.cancelAtPeriodEnd || row.status === 'canceled'
          ? m.billing_row_ends()
          : m.billing_row_renews(),
      date: billingDate(row.currentPeriodEnd),
    };
  }
  return {
    icon: typeIcon(row.type),
    status,
    next,
    price: row.monthlyPaise > 0 ? paise(row.monthlyPaise, row.currency) : m.billing_price_free(),
    pending:
      row.pendingPlan && (row.pendingPlanEffectiveAt ?? row.currentPeriodEnd)
        ? m.billing_changes_to_on({
            plan: row.pendingPlan.displayName,
            date: billingDate((row.pendingPlanEffectiveAt ?? row.currentPeriodEnd) as string),
          })
        : null,
  };
}

/**
 * The trial line above the rows: "used on Bandra, ended 3 Oct 2026", "on
 * Bandra, ends …", or "available: your next business starts with 14 days of
 * Pro". Null when there is nothing true to say.
 */
export function trialLine(trial: AccountTrial): { text: string; available: boolean } | null {
  if (trial.used && trial.businessName && trial.endsAt) {
    return {
      text: trial.ended
        ? m.billing_trial_used_ended({
            business: trial.businessName,
            date: billingDate(trial.endsAt),
          })
        : m.billing_trial_on_ends({
            business: trial.businessName,
            date: billingDate(trial.endsAt),
          }),
      available: false,
    };
  }
  if (trial.used) return { text: m.billing_trial_already_used(), available: false };
  if (trial.available) {
    return {
      text: m.billing_trial_available({ days: trial.trialDays, plan: trial.trialPlanName ?? '' }),
      available: true,
    };
  }
  if (trial.reason) {
    return {
      text: m.billing_trial_not_available({ reason: TRIAL_INELIGIBLE_COPY[trial.reason] }),
      available: false,
    };
  }
  return null;
}
