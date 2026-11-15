<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import Badge from '../badge/Badge.svelte';
  import Tooltip from '../tooltip/Tooltip.svelte';
  import { cn } from '../utils';
  import { cellMoneyText, countText, toNumber } from './format';

  /**
   * One table cell's content (archetypes.md §4): one value and at
   * most one muted sub-line. Two lines, never three. Numbers are tabular and
   * right-aligned (`numeric`); a zero on a row that has other figures is
   * drawn quiet (`quiet`), so the eye lands on what is there.
   *
   * `exact` is the full figure when `value` is compact ("₹18.4L"): a
   * tooltip and the accessible text.
   *
   * Figures from the server: `amount` + `currency` (whole units, never
   * compact: tables compare digit by digit) or `count`. Both are numeric
   * and right-aligned, and a zero is drawn as a quiet "—" (read as "none")
   * unless `showZero` is set.
   */
  interface Props {
    value?: string | null;
    /** A money figure (decimal string); needs `currency`. */
    amount?: number | string | null;
    /** ISO currency of `amount` (the outlet's own). */
    currency?: string;
    /** A count ("38"); `unit` is appended ("38 pcs"). */
    count?: number | string | null;
    unit?: string;
    /** Draw a zero figure as "0" instead of a quiet "—". */
    showZero?: boolean;
    sub?: string | null;
    exact?: string | null;
    numeric?: boolean;
    quiet?: boolean;
    tone?: 'default' | 'warning' | 'destructive' | 'success';
    /** An exception next to the value ("Hidden from the POS"); never on every row. */
    tag?: string | null;
    /** Bold the value (the row's name). */
    strong?: boolean;
    /**
     * Let a long text value wrap instead of widening its column: for a name
     * column in a narrow sheet, where nowrap pushed the figures off a phone
     * (CQ-19 VE-20). Figures never wrap.
     */
    wrap?: boolean;
    /** Replaces `value` (a link, an icon + text). */
    children?: Snippet;
    class?: string;
  }

  let {
    value: valueProp = null,
    amount,
    currency,
    count,
    unit,
    showZero = false,
    sub = null,
    exact = null,
    numeric: numericProp = false,
    quiet: quietProp = false,
    tone = 'default',
    strong = false,
    wrap = false,
    tag = null,
    children,
    class: className,
  }: Props = $props();

  const figure = $derived(amount !== undefined || count !== undefined);
  const raw = $derived(amount !== undefined ? amount : count);
  const zero = $derived(figure && toNumber(raw) === 0 && !showZero);
  const value = $derived.by(() => {
    if (amount !== undefined)
      return currency ? (cellMoneyText(amount, currency)?.short ?? null) : null;
    if (count !== undefined) {
      const n = toNumber(count);
      return n === null ? null : unit ? `${countText(n)} ${unit}` : countText(n);
    }
    return valueProp;
  });
  const numeric = $derived(numericProp || figure);
  const quiet = $derived(quietProp || zero);
  const valueClass = $derived(
    cn(
      'block text-sm leading-5',
      wrap && !numeric ? 'text-pretty' : 'whitespace-nowrap',
      numeric && 'tabular-nums',
      strong ? 'font-medium' : numeric ? 'font-medium' : 'font-normal',
      quiet ? 'text-muted-foreground' : 'text-foreground',
      !quiet && tone === 'warning' && 'text-warning-ink',
      !quiet && tone === 'destructive' && 'text-destructive',
      !quiet && tone === 'success' && 'text-success',
    ),
  );
</script>

<div class={cn('flex min-w-0 flex-col gap-0.5', numeric && 'items-end text-right', className)}>
  {#if children}
    <span class={valueClass}>{@render children()}</span>
  {:else if zero || (figure && value === null)}
    <span class={valueClass}
      ><span aria-hidden="true">—</span><span class="sr-only">{m.ui_cell_none()}</span></span
    >
  {:else if exact && exact !== value}
    <Tooltip content={exact}>
      {#snippet trigger(props)}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <span {...props} tabindex="0" class={cn(valueClass, 'w-fit cursor-default rounded-sm')}
          ><span aria-hidden="true">{value}</span><span class="sr-only">{exact}</span></span
        >
      {/snippet}
    </Tooltip>
  {:else if tag}
    <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <span class={valueClass}>{value ?? '—'}</span>
      <Badge tone="neutral" class="h-5 px-2">{tag}</Badge>
    </span>
  {:else}
    <span class={valueClass}>{value ?? '—'}</span>
  {/if}
  {#if sub}
    <span
      class={cn(
        'block text-xs leading-4 text-muted-foreground tabular-nums',
        numeric ? 'whitespace-nowrap' : 'text-pretty',
      )}>{sub}</span
    >
  {/if}
</div>
