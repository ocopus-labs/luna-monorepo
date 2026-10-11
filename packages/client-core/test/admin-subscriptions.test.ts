import { describe, expect, it } from 'vitest';
import {
  adminRenewal,
  adminStatusView,
  adminSubscriptionParams,
  sourceLabel,
  type AdminSubscriptionRow,
} from '../src/admin/subscriptions';

const NOW = new Date('2026-10-20T10:00:00Z');
const row = (over: Partial<AdminSubscriptionRow> = {}) =>
  ({
    status: 'active',
    source: 'dodo',
    cancelAtPeriodEnd: false,
    currentPeriodEnd: '2026-11-12T00:00:00Z',
    trialEnd: null,
    compUntil: null,
    ...over,
  }) as AdminSubscriptionRow;

describe('admin subscriptions (pa06)', () => {
  it('sends only the filters that are set, trimmed', () => {
    expect(adminSubscriptionParams({ page: 0, status: '' as never, search: '  ' })).toEqual({
      page: 1,
      limit: 25,
    });
    expect(
      adminSubscriptionParams({
        page: 3,
        status: 'past_due',
        planId: 'p1',
        source: 'dodo',
        search: ' asha ',
      }),
    ).toEqual({
      page: 3,
      limit: 25,
      status: 'past_due',
      planId: 'p1',
      source: 'dodo',
      search: 'asha',
    });
  });

  it.each([
    [row(), 'Active', 'success'],
    [row({ source: 'free', currentPeriodEnd: null }), 'Free', 'neutral'],
    [row({ status: 'past_due' }), 'Payment failed', 'destructive'],
    [row({ status: 'on_hold' }), 'On hold', 'destructive'],
    [
      row({ status: 'trialing', source: 'trial', trialEnd: '2026-10-29T10:00:00Z' }),
      'Trial · 9 days left',
      'info',
    ],
    [row({ source: 'comp', compUntil: '2026-11-23T00:00:00Z' }), 'Comp until 23 Nov 2026', 'info'],
    [row({ cancelAtPeriodEnd: true }), 'Cancels 12 Nov 2026', 'warning'],
    [row({ status: 'canceled' }), 'Canceled', 'neutral'],
  ])('%#: status pill %s', (r, label, tone) => {
    expect(adminStatusView(r, NOW)).toEqual({ label, tone });
  });

  it('says what the next date means', () => {
    expect(adminRenewal(row())).toEqual({ label: 'Renews', at: '2026-11-12T00:00:00Z' });
    expect(adminRenewal(row({ cancelAtPeriodEnd: true }))?.label).toBe('Ends');
    expect(adminRenewal(row({ source: 'admin', compUntil: '2026-11-23T00:00:00Z' }))?.label).toBe(
      'Comp ends',
    );
    expect(adminRenewal(row({ source: 'free', currentPeriodEnd: null }))).toBeNull();
    expect(sourceLabel('comp')).toBe('Migration');
    expect(sourceLabel('some_new')).toBe('some new');
  });
});
