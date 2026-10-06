import type { UsageMetric } from '@ocopus/client-core';

/** How each metered limit is named on the billing screens (PRD 18 BIL-FR-13/17). */
export const METRIC_COPY: Readonly<
  Record<UsageMetric, { label: string; hint: string; unit: (n: number) => string }>
> = {
  locations: {
    label: 'Outlets',
    hint: 'Businesses you own',
    unit: (n) => (n === 1 ? 'outlet' : 'outlets'),
  },
  teamMembers: {
    label: 'Team members',
    hint: 'People across all your businesses',
    unit: (n) => (n === 1 ? 'team member' : 'team members'),
  },
  ordersThisMonth: {
    label: 'Orders this month',
    hint: 'Across all your businesses',
    unit: (n) => (n === 1 ? 'order a month' : 'orders a month'),
  },
};
