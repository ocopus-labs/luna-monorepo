<script lang="ts">
  import type { ExpenseSummary } from '@ocopus/client-core';
  import { Section, cellMoneyText, moneyText } from '@ocopus/ui';
  import { DonutChart } from '@ocopus/ui/charts';
  import { categoryTone } from './format';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Spend by category (finance-brief §5.3, D13; UI-4c): the server's
   * category totals as a donut with the period's spend in the centre, the
   * six biggest named and the rest in "Other" (each still in the chart's
   * table), rejected spend excluded (BE-FIN-08). A category keeps its own
   * colour. Its loading and error are the `Section`'s.
   */
  interface Props {
    label: string;
    summary: ExpenseSummary | undefined;
    pending: boolean;
    error: Error | null;
    onRetry: () => void;
  }
  let { label, summary, pending, error, onRetry }: Props = $props();
  const cur = $derived(summary?.currency ?? 'INR');
  const data = $derived(
    (summary?.categories ?? []).map((c) => ({
      id: c.categoryId,
      label: c.name,
      value: c.amount,
      display: cellMoneyText(c.amount, cur)?.short ?? '',
      tone: categoryTone(c.color, c.categoryId),
    })),
  );
</script>

<Section
  title={m.finance_by_category()}
  description={m.finance_ui_exp_by_category_lead()}
  loading={pending}
  error={error && !summary ? { message: m.finance_by_category_error(), onRetry } : null}
>
  {#if summary && summary.categories.length === 0}
    <p class="text-sm text-muted-foreground">{m.finance_by_category_empty()}</p>
  {:else}
    <DonutChart
      {label}
      {data}
      loading={pending}
      scale={{ kind: 'money', currency: cur }}
      centerLabel={m.finance_fig_spent()}
      centerValue={summary ? (moneyText(summary.totalAmount, cur)?.short ?? '') : ''}
      itemLabel={m.finance_col_category()}
      valueLabel={m.finance_col_amount()}
      class="max-w-3xl"
    />
  {/if}
</Section>
