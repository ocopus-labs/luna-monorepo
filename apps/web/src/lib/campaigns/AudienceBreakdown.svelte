<script lang="ts">
  import { formatCount, type CampaignAudience } from '@ocopus/client-core';
  import { Skeleton } from '@ocopus/ui';
  import { BarList, type BarListItem } from '@ocopus/ui/charts';
  import { m } from '@ocopus/i18n/messages';
  import { exclusionRows } from './format';

  /**
   * Who gets it and who doesn't, and why (customers-brief §1.1 point 6, §5.7
   * step 1): the server's "will receive" figure, then each exclusion reason
   * as a bar list (D18; no pies). Every number is the server's.
   */
  interface Props {
    audience: CampaignAudience | null;
    loading?: boolean;
    frequency: { count: number; days: number } | null;
    /** "Members" for a gym; "customers" by default. */
    noun?: string;
  }
  let { audience, loading = false, frequency, noun: nounProp }: Props = $props();
  const noun = $derived(nounProp ?? m.campaigns_noun_customers());

  const excluded = $derived(audience ? audience.total - audience.willReceive : 0);
  const items = $derived<BarListItem[]>(
    audience
      ? exclusionRows(audience.excluded, frequency)
          .filter((r) => r.value > 0)
          .map((r) => ({
            id: r.id,
            label: r.label,
            value: r.value,
            display: formatCount(r.value),
            tone: 'muted' as const,
          }))
      : [],
  );
</script>

<div class="flex flex-col gap-5" aria-live="polite">
  <div class="flex flex-col gap-1">
    <span class="text-[0.8125rem] text-muted-foreground">{m.campaigns_will_receive()}</span>
    {#if loading || !audience}
      <Skeleton class="h-10 w-28" />
      <Skeleton class="h-4 w-56" />
    {:else}
      <span
        class="text-[2.5rem] leading-none font-semibold tracking-[-0.03em] text-foreground tabular-nums"
        data-testid="will-receive">{formatCount(audience.willReceive)}</span
      >
      <span class="text-sm text-muted-foreground tabular-nums">
        {excluded > 0
          ? m.campaigns_audience_of_excluded({
              total: formatCount(audience.total),
              noun,
              excluded: formatCount(excluded),
            })
          : m.campaigns_audience_of({ total: formatCount(audience.total), noun })}
      </span>
    {/if}
  </div>
  {#if audience && items.length > 0}
    <div class="flex flex-col gap-2">
      <h3 class="text-sm font-medium text-foreground">{m.campaigns_not_sent_to()}</h3>
      <BarList label={m.campaigns_excluded_label()} {items} total={audience.total} />
    </div>
  {/if}
</div>
