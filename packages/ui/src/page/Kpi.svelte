<script lang="ts" module>
  export interface KpiDelta {
    /** Preformatted comparison ("+41 % vs last Wed"). Never "New": no basis = no delta. */
    text: string;
    /** Whether the change is good, bad or neither; never colour alone (an arrow too). */
    tone: 'success' | 'destructive' | 'neutral';
    direction: 'up' | 'down' | 'flat';
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import Tooltip from '../tooltip/Tooltip.svelte';
  import { cn } from '../utils';

  /**
   * One figure in a `KpiGrid` (UI-1 draft, archetypes.md §3). Renders a
   * `dt`/`dd` pair, so it lives inside the grid's `<dl>`.
   *
   * - `value` is preformatted and shown whole: no ellipsis, no truncation.
   *   Pass the compact form (`moneyText().short`, "₹18.4L") and the exact one
   *   in `exact`; the exact amount is the tooltip and what a screen reader
   *   hears.
   * - `emphasis="lead"`: the page's one hero figure (44 px). Everything else
   *   is `default` (26 px).
   * - `sub`: one muted line of context ("2 purchase orders"), not a second
   *   figure competing with the first.
   * - `quiet`: a zero or not-applicable figure on a page that has data,
   *   drawn muted so the eye skips it.
   * - `children`: a visual under the figure (sparkline, stacked bar). The
   *   number stays the meaning; the visual is decoration.
   */
  interface Props {
    label: string;
    /** Preformatted figure; `null` = its own load failed ("—" + Retry). */
    value: string | null;
    exact?: string | null;
    emphasis?: 'lead' | 'default';
    sub?: string | null;
    delta?: KpiDelta | null;
    /** Colour the figure for an exception (overdue money). */
    tone?: 'default' | 'warning' | 'destructive';
    quiet?: boolean;
    href?: string | null;
    hrefLabel?: string;
    loading?: boolean;
    onRetry?: (() => void) | null;
    children?: Snippet;
    class?: string;
  }

  let {
    label,
    value,
    exact = null,
    emphasis = 'default',
    sub = null,
    delta = null,
    tone = 'default',
    quiet = false,
    href = null,
    hrefLabel,
    loading = false,
    onRetry = null,
    children,
    class: className,
  }: Props = $props();

  const lead = $derived(emphasis === 'lead');
  const showExact = $derived(!!exact && exact !== value);
  const figureClass = $derived(
    cn(
      'font-semibold whitespace-nowrap tabular-nums',
      lead
        ? 'text-[2.75rem] leading-[3rem] tracking-[-0.035em]'
        : 'text-[1.625rem] leading-8 tracking-[-0.02em]',
      quiet ? 'text-muted-foreground' : 'text-foreground',
      tone === 'warning' && !quiet && 'text-warning-soft-foreground',
      tone === 'destructive' && !quiet && 'text-destructive',
    ),
  );
</script>

<div
  data-slot="kpi"
  data-emphasis={emphasis}
  class={cn('flex min-w-0 flex-col', lead ? 'gap-2' : 'gap-1.5', className)}
>
  <dt
    class={cn(
      'text-[0.8125rem] leading-[1.125rem] text-pretty',
      lead ? 'font-medium text-foreground' : 'text-muted-foreground',
    )}
  >
    {label}
  </dt>
  <dd class="flex min-w-0 flex-col gap-1.5">
    {#if loading}
      <Skeleton class={lead ? 'h-12 w-44' : 'h-8 w-24'} />
      <Skeleton class="h-4 w-28" />
    {:else if value === null}
      <span class={figureClass}>—</span>
      <span class="flex items-center gap-2 text-[0.8125rem] leading-[1.125rem]">
        <span class="inline-flex items-center gap-1 text-warning-soft-foreground">
          <Icon name="warning" size={16} />{m.ui_stat_failed()}
        </span>
        {#if onRetry}
          <button
            type="button"
            class="inline-flex h-10 cursor-pointer items-center font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            onclick={() => onRetry?.()}>{m.common_retry()}</button
          >
        {/if}
      </span>
    {:else}
      {#if showExact}
        <Tooltip content={exact ?? ''}>
          {#snippet trigger(props)}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
            <span
              {...props}
              tabindex="0"
              class={cn(
                figureClass,
                'w-fit cursor-default rounded-sm decoration-border decoration-dotted underline-offset-[6px] hover:underline focus-visible:outline-2 focus-visible:outline-ring',
              )}
              ><span aria-hidden="true">{value}</span><span class="sr-only">{exact}</span></span
            >
          {/snippet}
        </Tooltip>
      {:else}
        <span class={figureClass}>{value}</span>
      {/if}
      {#if sub || delta || href}
        <span
          class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] leading-[1.125rem] text-muted-foreground"
        >
          {#if delta}
            <span
              class={cn(
                'inline-flex items-center gap-1 font-medium tabular-nums',
                delta.tone === 'success' && 'text-success',
                delta.tone === 'destructive' && 'text-destructive',
              )}
            >
              {#if delta.direction !== 'flat'}
                <Icon name={delta.direction === 'up' ? 'arrow-up' : 'arrow-down'} size={16} />
              {/if}
              {delta.text}
            </span>
          {/if}
          {#if sub}<span class="tabular-nums">{sub}</span>{/if}
          {#if href}
            <a
              {href}
              class="inline-flex items-center gap-0.5 font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >{hrefLabel ?? m.ui_stat_view()}<Icon name="chevron-right" size={16} /></a
            >
          {/if}
        </span>
      {/if}
      {#if children}<div class={lead ? 'mt-3' : 'mt-1'}>{@render children()}</div>{/if}
    {/if}
  </dd>
</div>
