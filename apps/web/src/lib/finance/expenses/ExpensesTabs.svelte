<script lang="ts">
  import { expenseKeys, fetchPendingExpenses, type PolicyClient } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { PageTabs } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { ExpensesAccess, FinancePage } from '../access';

  /**
   * The expenses route tabs (UI-4c; tabs only, the page renders its own
   * `PageHeader`): Day · Month · Range for roles that read totals ·
   * Approvals with the server's count (MANAGER+). One tab is no tabs.
   */
  interface Props {
    page: FinancePage;
    access: ExpensesAccess;
    client: PolicyClient;
    current: 'day' | 'month' | 'range' | 'approvals';
  }
  let { page: p, access, client, current }: Props = $props();

  const pendingCount = createQuery(() => ({
    queryKey: expenseKeys.pending(p.businessId, 0),
    queryFn: () => fetchPendingExpenses(client, p.businessId, 0, 50),
    enabled: !!access.read && !!access.queue,
  }));
  const base = $derived(`${p.tenant}/expenses`);
  const tabs = $derived([
    { href: base, label: m.finance_tab_day(), current: current === 'day' },
    ...(access.summary
      ? [
          { href: `${base}/month`, label: m.finance_tab_month(), current: current === 'month' },
          { href: `${base}/range`, label: m.finance_tab_range(), current: current === 'range' },
        ]
      : []),
    ...(access.queue
      ? [
          {
            href: `${base}/approvals`,
            label: m.finance_tab_approvals(),
            count: pendingCount.data?.total || null,
            attention: (pendingCount.data?.total ?? 0) > 0,
            current: current === 'approvals',
          },
        ]
      : []),
  ]);
</script>

{#if tabs.length > 1}<PageTabs label={m.finance_expense_views()} {tabs} />{/if}
