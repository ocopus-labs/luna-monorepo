<script lang="ts">
  import {
    customerKeys,
    fetchCustomerActivity,
    formatCount,
    type CustomerStats,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Section, Skeleton } from '@ocopus/ui';
  import { BarChart, MatrixHeatmap } from '@ocopus/ui/charts';
  import { m } from '@ocopus/i18n/messages';
  import { hasMonthVisits, monthBars, onceRecently, recencyMatrix, slipping } from './activity';

  /**
   * "Who comes back" on the customers page (UI-4e): customers by month, new
   * and returning, and how long since each customer's last visit × how many
   * visits they've had. Counts only (the server's), so every role that sees
   * the figure strip sees this, STAFF included: no name, contact or money.
   * Left out until some customer has a completed order.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    /** The figure strip, for the returning share in the footnote. */
    stats: CustomerStats | null;
    /** "customers" in the vertical's words. */
    nounLow: string;
  }
  let { client, businessId, stats, nounLow }: Props = $props();

  const q = createQuery(() => ({
    queryKey: customerKeys.activity(businessId),
    queryFn: () => fetchCustomerActivity(client, businessId),
    staleTime: 5 * 60_000,
  }));
  const a = $derived(q.data ?? null);
  const matrix = $derived(a ? recencyMatrix(a) : null);
  const bars = $derived(a && hasMonthVisits(a) ? monthBars(a) : null);
  const once = $derived(a ? onceRecently(a) : 0);
  const gone = $derived(a ? slipping(a) : 0);
  const note = $derived(
    a
      ? [
          stats && stats.returning90dPct > 0
            ? m.cust_u4_returning_note({ pct: String(stats.returning90dPct) })
            : null,
          once > 0 ? m.cust_u4_once_note({ count: once, shown: formatCount(once) }) : null,
          gone > 0 ? m.cust_u4_gone_note({ count: gone, shown: formatCount(gone) }) : null,
          a.neverVisited > 0
            ? m.cust_u4_never_note({ count: a.neverVisited, shown: formatCount(a.neverVisited) })
            : null,
        ]
          .filter(Boolean)
          .join(' ')
      : '',
  );
</script>

{#if q.isPending}
  <Section title={m.cust_u4_activity_title()} loading>
    <div class="@container/act grid gap-8" aria-hidden="true">
      <div class="grid gap-8 @[52rem]/act:grid-cols-2">
        <Skeleton class="h-64 w-full rounded-xl" />
        <Skeleton class="h-64 w-full rounded-xl" />
      </div>
    </div>
  </Section>
{:else if q.isError && !a}
  <Section
    title={m.cust_u4_activity_title()}
    error={{
      message: m.cust_u4_activity_failed(),
      onRetry: () => void q.refetch(),
      retrying: q.isFetching,
    }}
  >
    <span></span>
  </Section>
{:else if a && matrix && a.withVisits > 0}
  <Section
    title={m.cust_u4_activity_title()}
    description={m.cust_u4_activity_lead({ noun: nounLow })}
    id="customer-activity"
  >
    <div class="@container/act">
      <div class="grid gap-x-10 gap-y-8 @[52rem]/act:grid-cols-2">
        {#if bars}
          <BarChart
            label={m.cust_u4_months_title()}
            description={m.cust_u4_months_lead()}
            data={bars}
            series={[
              { key: 'returning', label: m.cust_u4_series_returning(), tone: 1 },
              { key: 'fresh', label: m.cust_u4_series_new(), tone: 3 },
            ]}
            stacked
            categories="ordered"
            categoryLabel={m.cust_u4_month()}
            scale={{ kind: 'count' }}
            formatTick={(n) => formatCount(n)}
          />
        {/if}
        <MatrixHeatmap
          label={m.cust_u4_matrix_title()}
          description={m.cust_u4_matrix_lead()}
          rows={matrix.rows}
          columns={matrix.columns}
          cells={matrix.cells}
          valueLabel={m.cust_u4_matrix_value()}
          scale={{ kind: 'count' }}
          rowLabel={m.cust_u4_last_visit()}
        />
      </div>
    </div>
    {#snippet footnote()}{note}{/snippet}
  </Section>
{/if}
