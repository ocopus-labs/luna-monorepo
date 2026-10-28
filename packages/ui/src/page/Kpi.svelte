<script lang="ts" module>
  import type { Delta } from './format';

  /** A comparison ("+41% vs last Wed"); build it with `deltaText`. No basis = no delta. */
  export type KpiDelta = Delta;

  export interface KpiAction {
    href: string;
    label: string;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import Tooltip from '../tooltip/Tooltip.svelte';
  import { cn } from '../utils';
  import { moneyText } from './format';

  /**
   * One figure in a `KpiGrid` (archetypes.md §3). Renders its own
   * `dl` (term + figure), so it is read as a pair anywhere.
   *
   * Top: the label (one line) and the figure, shown whole: no ellipsis.
   * Pass the compact form (`moneyText().short`, "₹18.4L") and the exact one
   * in `exact` (tooltip + what a screen reader hears). Under it one `sub`
   * line, coloured by `subTone` when it is the warning ("oldest 19 Sep").
   * Bottom (pushed down, so every tile in a row ends level): the context
   * visual (`children`: a `MiniBar`, a sparkline) and the `action` link
   * when there is something to do. The lead keeps its visual right under
   * its line instead: it is read with the figure.
   *
   * Every secondary figure carries context: a visual, a comparison
   * (`delta`) or a coloured status. A zero that needs no action is never
   * drawn big: pass `quietLine` ("Nothing to approve") and the tile becomes
   * one quiet line across the grid.
   *
   * Money: pass `amount` + `currency` (the outlet's own) and the tile shows
   * the compact form from one lakh with the exact amount on hover, focus and
   * for screen readers. Or pass a preformatted `value` (+ `exact`).
   *
   * States: `loading` (skeleton of the same shape), `value={null}` without
   * `amount` = this figure's own load failed ("—", Couldn't load, Retry),
   * `restricted` = this role doesn't see the figure (one quiet line naming
   * who does; counts-only roles), `quietLine` = a zero that needs nothing.
   */
  interface Props {
    label: string;
    /** Preformatted figure; `null` = its own load failed ("—" + Retry). */
    value?: string | null;
    exact?: string | null;
    /** A money figure from the server (decimal string): formatted here, compact from ₹1L. */
    amount?: number | string | null;
    /** ISO currency of `amount` (the outlet's `currency`); required with `amount`. */
    currency?: string;
    /** This role can't see the figure: one quiet line saying who can ("Shown to owners"). */
    restricted?: string | null;
    emphasis?: 'lead' | 'default';
    sub?: string | null;
    subTone?: 'default' | 'warning' | 'destructive';
    delta?: KpiDelta | null;
    /** An exception figure (overdue money, approvals waiting): coloured, with a marker. */
    tone?: 'default' | 'warning' | 'destructive';
    /** Replaces the figure with one quiet line ("Nothing to approve"). */
    quietLine?: string | null;
    action?: KpiAction | null;
    loading?: boolean;
    onRetry?: (() => void) | null;
    children?: Snippet;
    class?: string;
  }

  let {
    label,
    value: valueProp = null,
    exact: exactProp = null,
    amount,
    currency,
    restricted = null,
    emphasis = 'default',
    sub = null,
    subTone = 'default',
    delta = null,
    tone = 'default',
    quietLine = null,
    action = null,
    loading = false,
    onRetry = null,
    children,
    class: className,
  }: Props = $props();

  const money = $derived(amount !== undefined && currency ? moneyText(amount, currency) : null);
  const value = $derived(money ? money.short : valueProp);
  const exact = $derived(money ? money.exact : exactProp);
  const lead = $derived(emphasis === 'lead');
  const showExact = $derived(!!exact && exact !== value);
  const TONE_TEXT = {
    default: 'text-foreground',
    warning: 'text-warning-ink',
    destructive: 'text-destructive',
  } as const;
  const SUB_TEXT = {
    default: 'text-muted-foreground',
    warning: 'font-medium text-warning-ink',
    destructive: 'font-medium text-destructive',
  } as const;
  const DELTA_TEXT = {
    success: 'text-success',
    destructive: 'text-destructive',
    neutral: 'text-muted-foreground',
  } as const;
  const figureClass = $derived(
    cn(
      'font-semibold whitespace-nowrap tabular-nums',
      lead
        ? 'text-[2.75rem] leading-[3rem] tracking-[-0.035em]'
        : 'text-[1.625rem] leading-8 tracking-[-0.02em]',
      TONE_TEXT[tone],
    ),
  );
</script>

{#snippet figure()}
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
          )}><span aria-hidden="true">{value}</span><span class="sr-only">{exact}</span></span
        >
      {/snippet}
    </Tooltip>
  {:else}
    <span class={figureClass}>{value}</span>
  {/if}
{/snippet}

{#snippet failed()}
  <span class={figureClass}>—</span>
  <span class="flex items-center gap-2 text-[0.8125rem] leading-[1.125rem]">
    <span class="inline-flex items-center gap-1 text-warning-ink">
      <Icon name="warning" size={16} />{m.ui_stat_failed()}
    </span>
    {#if onRetry}
      <Button
        variant="link"
        size="sm"
        class="h-10 px-0 text-[0.8125rem]"
        aria-label={m.ui_kpi_retry({ label })}
        onclick={() => onRetry?.()}>{m.common_retry()}</Button
      >
    {/if}
  </span>
{/snippet}

{#if restricted && !loading}
  <dl
    data-slot="kpi"
    data-quiet=""
    data-restricted=""
    class={cn('flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1', className)}
  >
    <dt class="text-[0.8125rem] leading-5 whitespace-nowrap text-muted-foreground">{label}</dt>
    <dd class="flex items-center gap-1.5 text-[0.8125rem] leading-5 text-muted-foreground">
      <Icon name="eye-off" size={16} />{restricted}
    </dd>
  </dl>
{:else if quietLine && !loading}
  <dl
    data-slot="kpi"
    data-quiet=""
    class={cn('flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1', className)}
  >
    <dt class="text-[0.8125rem] leading-5 whitespace-nowrap text-muted-foreground">{label}</dt>
    <dd class="flex items-center gap-1.5 text-[0.8125rem] leading-5 text-muted-foreground">
      <Icon name="check" size={16} />{quietLine}
    </dd>
  </dl>
{:else}
  <dl
    data-slot="kpi"
    data-emphasis={emphasis}
    class={cn('flex h-full min-w-0 flex-col', lead ? 'gap-2' : 'gap-1.5', className)}
  >
    <dt
      class={cn(
        'flex items-center gap-1.5 text-[0.8125rem] leading-[1.125rem]',
        lead
          ? 'font-medium text-pretty text-foreground'
          : 'whitespace-nowrap text-muted-foreground',
      )}
    >
      {#if tone !== 'default'}
        <span
          aria-hidden="true"
          class={cn(
            'size-1.5 shrink-0 rounded-full',
            tone === 'warning' ? 'bg-warning' : 'bg-destructive',
          )}
        ></span>
      {/if}
      {label}
    </dt>
    <dd class="flex min-w-0 flex-1 flex-col gap-1.5">
      {#if loading}
        <Skeleton class={lead ? 'h-12 w-44' : 'h-8 w-24'} />
        <Skeleton class="h-4 w-28" />
      {:else if value === null}
        {@render failed()}
      {:else}
        {@render figure()}
        {#if sub || delta}
          <span
            class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] leading-[1.125rem]"
          >
            {#if delta}
              <span
                class={cn(
                  'inline-flex items-center gap-1 font-medium tabular-nums',
                  DELTA_TEXT[delta.tone],
                )}
              >
                {#if delta.direction !== 'flat'}
                  <Icon name={delta.direction === 'up' ? 'arrow-up' : 'arrow-down'} size={16} />
                {/if}
                {delta.text}
              </span>
            {/if}
            {#if sub}<span class={cn('tabular-nums', SUB_TEXT[subTone])}>{sub}</span>{/if}
          </span>
        {/if}
        {#if children || action}
          <div class={cn('flex flex-col gap-3', lead ? 'pt-3' : 'mt-auto pt-4')}>
            {#if children}{@render children()}{/if}
            {#if action}
              <a
                href={action.href}
                class="-my-2 inline-flex min-h-10 w-fit items-center gap-0.5 text-[0.8125rem] font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                >{action.label}<Icon name="chevron-right" size={16} /></a
              >
            {/if}
          </div>
        {/if}
      {/if}
    </dd>
  </dl>
{/if}
