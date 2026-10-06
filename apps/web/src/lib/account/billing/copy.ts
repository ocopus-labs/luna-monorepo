import type { UsageMetric } from '@ocopus/client-core';

interface MetricCopy {
  readonly label: string;
  readonly hint: string;
  /** The limit on a plan card: "5 outlets", "Unlimited outlets". */
  readonly limit: (max: number | null) => string;
  /** Why a plan doesn't fit the user's usage (BIL-FR-17). */
  readonly exceeded: (used: number, max: number | null) => string;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** How each metered limit is named on the billing screens (PRD 18 BIL-FR-13/17). */
export const METRIC_COPY: Readonly<Record<UsageMetric, MetricCopy>> = {
  locations: {
    label: 'Outlets',
    hint: 'Businesses you own',
    limit: (max) =>
      max === null ? 'Unlimited outlets' : `${max} ${plural(max, 'outlet', 'outlets')}`,
    exceeded: (used, max) =>
      `You have ${used} ${plural(used, 'outlet', 'outlets')}; ${max ? `this plan allows ${max}` : 'this plan doesn’t include any'}.`,
  },
  teamMembers: {
    label: 'Team size',
    hint: 'Your largest team; the limit is per business',
    limit: (max) =>
      max === null
        ? 'Unlimited team members'
        : `${max} team ${plural(max, 'member', 'members')} per business`,
    exceeded: (used, max) =>
      `Your largest team has ${used} ${plural(used, 'person', 'people')}; ${max ? `this plan allows ${max} per business` : 'this plan doesn’t include a team'}.`,
  },
  ordersThisMonth: {
    label: 'Orders this month',
    hint: 'Across all your businesses',
    limit: (max) =>
      max === null ? 'Unlimited orders' : `${max} ${plural(max, 'order', 'orders')} a month`,
    exceeded: (used, max) =>
      `You have ${used} ${plural(used, 'order', 'orders')} this month; ${max ? `this plan allows ${max} a month` : 'this plan doesn’t include orders'}.`,
  },
};
