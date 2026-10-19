<script lang="ts">
  import type { ExpenseSummary } from '@ocopus/client-core';
  import { EmptyState, ErrorState, Skeleton } from '@ocopus/ui';
  import { BarList } from '@ocopus/ui/charts';
  import { money } from '../format';
  import { categoryTone } from './format';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Spend by category (finance-brief §5.3, D13): the server's category totals
   * as a bar list, largest first, rejected spend excluded (BE-FIN-08).
   */
  interface Props {
    label: string;
    summary: ExpenseSummary | undefined;
    pending: boolean;
    error: Error | null;
    onRetry: () => void;
  }
  let { label, summary, pending, error, onRetry }: Props = $props();
</script>

<section aria-labelledby="cat-h" class="flex flex-col gap-3">
  <h2 id="cat-h" class="text-[0.9375rem] font-semibold text-foreground">
    {m.finance_by_category()}
  </h2>
  {#if pending}
    <div class="divide-y border-y" aria-busy="true">
      {#each [0, 1, 2, 3] as i (i)}
        <div class="flex flex-col gap-2 py-3">
          <div class="flex justify-between">
            <Skeleton class="h-4 w-28" /><Skeleton class="h-4 w-24" />
          </div>
          <Skeleton class="h-1.5 w-full rounded-full" />
        </div>
      {/each}
    </div>
  {:else if error && !summary}
    <ErrorState
      title={m.finance_by_category_error()}
      message={error.message}
      {onRetry}
      class="items-start text-left"
    />
  {:else if summary && summary.categories.length === 0}
    <EmptyState
      icon="receipts"
      align="start"
      title={m.finance_by_category_empty()}
      description={m.finance_by_category_empty_desc()}
    />
  {:else if summary}
    <BarList
      {label}
      total={summary.totalAmount}
      items={summary.categories.map((c) => ({
        id: c.categoryId,
        label: c.name,
        value: c.amount,
        display: money(c.amount, summary.currency),
        tone: categoryTone(c.color, c.categoryId),
        hint: m.finance_expense_count({ count: c.count }),
      }))}
    />
  {/if}
</section>
