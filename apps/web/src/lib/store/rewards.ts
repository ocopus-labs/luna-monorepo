import { formatPoints, type GuestLoyaltyKind, type LoyaltyBalance } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { menuMoney } from './customer.svelte';

/**
 * Words for the guest's rewards (CX13): the account list and detail and the
 * points line on a business's pages. Every figure is the server's
 * (`LoyaltyBalance`); this file only puts it into words.
 */

/** A ledger move in words (never a colour or a sign alone). */
export function rewardKindLabel(kind: GuestLoyaltyKind, business: string): string {
  switch (kind) {
    case 'earned':
      return m.store_rewards_kind_earned();
    case 'bonus':
      return m.store_rewards_kind_bonus();
    case 'used':
      return m.store_rewards_kind_used();
    case 'returned':
      return m.store_rewards_kind_returned();
    case 'reversed':
      return m.store_rewards_kind_reversed();
    case 'expired':
      return m.store_rewards_kind_expired();
    case 'moved':
      return m.store_rewards_kind_moved();
    default:
      return m.store_rewards_kind_adjusted({ name: business });
  }
}

/** The balance's value in the business currency (whole rupees when exact). */
export function rewardValue(p: LoyaltyBalance): string {
  return menuMoney(p.pointsValue, p.currency);
}

/**
 * The line under a business's name ("You have 120 pts · worth ₹12"), or
 * null when there is nothing worth saying (no points, the owner hid it, the
 * programme is paused). Below the minimum it says how many more; with paying
 * by points off, the balance alone (no money it can't buy).
 */
export function pointsLine(p: LoyaltyBalance | null | undefined): string | null {
  if (!p || !p.showOnGuestPages || p.points <= 0) return null;
  const points = formatPoints(p.points);
  if (!p.redeem.enabled) return m.store_rewards_line_points({ points });
  if (!p.redeem.canRedeemNow && p.redeem.pointsToMinimum > 0)
    return m.store_rewards_line_need({ points, more: formatPoints(p.redeem.pointsToMinimum) });
  return m.store_rewards_line({ points, amount: rewardValue(p) });
}

/** The account row's second line: tier and value, or why it can't be used. */
export function rewardRowDetail(p: LoyaltyBalance): string {
  if (!p.active) return m.store_rewards_paused({ name: p.name });
  const worth = m.store_rewards_worth({ amount: rewardValue(p) });
  return p.tier ? `${m.store_acct_rewards_tier({ tier: p.tier.name })} · ${worth}` : worth;
}
