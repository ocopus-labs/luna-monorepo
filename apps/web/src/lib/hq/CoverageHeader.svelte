<script lang="ts">
  import type { BrandCoverageSummary } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Icon } from '@ocopus/ui';

  /**
   * RX-36 coverage, as HQ sees it (franchise-plan §3.2, §5): how many of the
   * caller's outlets are on Enterprise, how many are in their read-only
   * grace and how many HQ leaves out ("Not on Enterprise", names only, on
   * each report). HQ changes need at least one covered outlet; owners get the
   * way to the plans when there is none.
   */
  interface Props {
    coverage: BrandCoverageSummary;
    owner: boolean;
  }

  let { coverage, owner }: Props = $props();
  const total = $derived(coverage.covered + coverage.grace + coverage.uncovered);
</script>

{#if total > 0}
  <div class="flex flex-col gap-3" data-testid="hq-coverage">
    <p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
      <span class="inline-flex items-center gap-1.5 text-foreground">
        <Icon name="check-circle" size={16} class="text-success" />
        {m.hq_coverage_covered({ count: String(coverage.covered) })}
      </span>
      {#if coverage.grace > 0}
        <span aria-hidden="true">·</span>
        <span class="text-warning-soft-foreground"
          >{m.hq_coverage_grace({ count: String(coverage.grace) })}</span
        >
      {/if}
      {#if coverage.uncovered > 0}
        <span aria-hidden="true">·</span>
        <span>{m.hq_coverage_uncovered({ count: String(coverage.uncovered) })}</span>
      {/if}
    </p>
    {#if !coverage.writable}
      <Alert tone="warning" role="none" title={m.hq_coverage_readonly_title()}>
        {owner ? m.hq_coverage_readonly_owner() : m.hq_coverage_readonly_member()}
        {#snippet actions()}
          {#if owner}
            <Button size="sm" variant="outline" href="/dashboard/billing"
              >{m.hq_coverage_see_plans()}</Button
            >
          {/if}
        {/snippet}
      </Alert>
    {/if}
  </div>
{/if}
