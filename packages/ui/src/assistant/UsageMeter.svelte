<script module lang="ts">
  /** Bar tone from the share used (brief §7.4): primary, warning from 80 %, destructive at 100 %. */
  export function usageTone(percent: number | null): 'primary' | 'warning' | 'destructive' {
    if (percent === null) return 'primary';
    if (percent >= 100) return 'destructive';
    if (percent >= 80) return 'warning';
    return 'primary';
  }

  const fmt = (n: number) => n.toLocaleString('en-IN');

  /** "412 of 1,000 messages" (counts), "41% used" (percent), or "Unlimited on this plan". */
  export function usageHeadline(
    input:
      | { mode: 'count'; used: number; limit: number }
      | { mode: 'percent'; percent: number }
      | { mode: 'unlimited'; used?: number },
  ): string {
    if (input.mode === 'count') return `${fmt(input.used)} of ${fmt(input.limit)} messages`;
    if (input.mode === 'percent') return `${input.percent}% used`;
    return input.used === undefined
      ? 'Unlimited on this plan'
      : `${fmt(input.used)} messages · unlimited on this plan`;
  }
</script>

<script lang="ts">
  import Progress from '../progress/Progress.svelte';
  import { cn } from '../utils';

  /**
   * The assistant allowance (assistant brief §5.0, §7.4): numbers first, then
   * a thin bar. Messages only, never money (D12). Plain data in: the app
   * decides what the caller may see (owners counts, managers a percentage).
   */
  interface Props {
    /** `count` (owners), `percent` (managers), `unlimited`. */
    mode: 'count' | 'percent' | 'unlimited';
    used?: number;
    /** Plan allowance plus any added messages. */
    limit?: number;
    /** Whole percent, for `percent` mode. */
    percent?: number;
    /** "1 Oct – 31 Oct". */
    periodLabel?: string;
    /** "1 Nov". */
    resetsLabel?: string;
    /** Pack or comp messages included in `limit`. */
    bonus?: number;
    class?: string;
  }

  let {
    mode,
    used,
    limit = 0,
    percent = 0,
    periodLabel,
    resetsLabel,
    bonus = 0,
    class: className,
  }: Props = $props();

  const share = $derived(
    mode === 'count'
      ? limit > 0
        ? Math.min(100, Math.floor(((used ?? 0) / limit) * 100))
        : 100
      : mode === 'percent'
        ? Math.min(100, percent)
        : null,
  );
  const tone = $derived(usageTone(share));
  const headline = $derived(
    mode === 'count'
      ? usageHeadline({ mode, used: used ?? 0, limit })
      : mode === 'percent'
        ? usageHeadline({ mode, percent })
        : usageHeadline({ mode, used }),
  );
  const meta = $derived(
    [periodLabel, resetsLabel ? `resets ${resetsLabel}` : null].filter(Boolean).join(' · '),
  );
  const stateWord = $derived(
    share === null ? null : share >= 100 ? 'Used up' : share >= 80 ? 'Running low' : null,
  );
</script>

<div class={cn('flex flex-col gap-2.5', className)} data-testid="usage-meter" data-tone={tone}>
  <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
    <p class="text-base font-semibold text-foreground tabular-nums">{headline}</p>
    {#if stateWord}
      <span
        class={cn(
          'text-sm font-medium',
          tone === 'destructive' ? 'text-destructive' : 'text-warning-soft-foreground',
        )}>{stateWord}</span
      >
    {/if}
  </div>
  {#if share !== null}
    <Progress
      value={share}
      max={100}
      {tone}
      label="Assistant allowance used"
      valueText={mode === 'count' ? `${headline}, ${share}%` : headline}
    />
  {/if}
  {#if meta}
    <p class="text-sm text-muted-foreground tabular-nums">{meta}</p>
  {/if}
  {#if mode === 'count' && bonus > 0}
    <p class="text-sm text-muted-foreground tabular-nums">Includes {fmt(bonus)} added messages</p>
  {/if}
</div>
