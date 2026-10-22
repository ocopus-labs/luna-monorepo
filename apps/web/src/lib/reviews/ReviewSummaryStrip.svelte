<script lang="ts">
  import type { ReviewSummary } from '@ocopus/client-core';
  import { Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The summary strip over the staff Reviews page (plan §7.2): average,
   * last 30 days, public share, replied, dishes liked and delivery thumbs.
   * Plain figures between hairlines, no boxes. Delivery is shown as counts
   * only: never a score per rider.
   */
  interface Props {
    summary: ReviewSummary | undefined;
    loading: boolean;
    /** Delivery ratings only matter to a business that delivers (or has some). */
    showDelivery?: boolean;
  }

  let { summary, loading, showDelivery = true }: Props = $props();

  const avg = (n: number | null | undefined) => (n == null ? null : n.toFixed(1));

  const stats = $derived.by(() => {
    if (!summary) return [];
    const v = summary.visits;
    const out: { id: string; label: string; value: string; hint: string | null }[] = [
      {
        id: 'average',
        label: m.reviews_stat_average(),
        value: avg(v.average) ?? m.reviews_stat_none(),
        hint: v.count > 0 ? m.reviews_stat_average_hint({ count: v.count }) : null,
      },
      {
        id: 'last30',
        label: m.reviews_stat_last30(),
        value: String(v.last30Count),
        hint: v.last30Average != null ? m.reviews_stat_last30_hint({ average: avg(v.last30Average)! }) : null,
      },
      {
        id: 'public',
        label: m.reviews_stat_public(),
        value: String(v.publicCount),
        hint: m.reviews_stat_public_hint({ count: v.privateCount }),
      },
      {
        id: 'replied',
        label: m.reviews_stat_replied(),
        value: String(v.repliedCount),
        hint: m.reviews_stat_replied_hint({ count: v.count }),
      },
      {
        id: 'dishes',
        label: m.reviews_stat_dishes(),
        value:
          summary.dishes.likedPercent != null
            ? m.reviews_percent({ n: summary.dishes.likedPercent })
            : m.reviews_stat_none(),
        hint: summary.dishes.count > 0 ? m.reviews_stat_dishes_hint({ count: summary.dishes.count }) : null,
      },
    ];
    if (showDelivery || summary.delivery.count > 0) {
      out.push({
        id: 'delivery',
        label: m.reviews_stat_delivery(),
        value:
          summary.delivery.count > 0
            ? m.reviews_stat_delivery_value({ up: summary.delivery.up, down: summary.delivery.down })
            : m.reviews_stat_none(),
        hint: summary.delivery.count > 0 ? m.reviews_stat_delivery_hint({ count: summary.delivery.count }) : null,
      });
    }
    return out;
  });
</script>

<section aria-label={m.reviews_summary_label()} data-testid="reviews-summary">
  {#if loading && !summary}
    <div class="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 lg:flex lg:gap-0 lg:divide-x" aria-busy="true">
      {#each Array.from({ length: showDelivery ? 6 : 5 }, (_, i) => i) as i (i)}
        <div class="flex flex-col gap-1.5 lg:flex-1 lg:px-6 lg:first:pl-0">
          <Skeleton class="h-4 w-20" /><Skeleton class="h-7 w-16" /><Skeleton class="h-4 w-24" />
        </div>
      {/each}
    </div>
  {:else if summary}
    <dl class="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 lg:flex lg:gap-0 lg:divide-x">
      {#each stats as s (s.id)}
        <div class="flex min-w-0 flex-col gap-0.5 lg:flex-1 lg:px-6 lg:first:pl-0" data-stat={s.id}>
          <dt class="text-[0.8125rem] leading-[1.125rem] text-muted-foreground">{s.label}</dt>
          <dd class="flex min-w-0 flex-col">
            <span class="text-xl leading-7 font-semibold tracking-tight text-foreground tabular-nums">{s.value}</span>
            {#if s.hint}<span class="text-[0.8125rem] text-muted-foreground tabular-nums">{s.hint}</span>{/if}
          </dd>
        </div>
      {/each}
    </dl>
  {/if}
</section>
