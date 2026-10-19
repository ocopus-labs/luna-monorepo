<script lang="ts" module>
  export interface Figure {
    id: string;
    label: string;
    /** Preformatted ("₹48,250.00", "132"); `null` = its own load failed → "—". */
    value: string | null;
    /** One muted line under the value ("awaiting confirmation", "+₹2,000 vs 2 Oct"). */
    hint?: string | null;
    /** Pending data: a hatched marker before the label (R16), the word stays in `hint`. */
    pending?: boolean;
    /** Colour the value with a status token; the meaning must also be in words. */
    tone?: 'default' | 'success' | 'warning' | 'destructive' | 'muted';
    /** Hover/focus explanation of how the figure is made. */
    title?: string;
    /** A server delta under the value, in words (analytics an09). */
    delta?: {
      direction: 'up' | 'down' | 'flat' | 'new';
      amount: string;
      tone?: 'success' | 'destructive' | 'muted';
      /** What it is compared with, for screen readers ("vs previous 30 days"). */
      context?: string | null;
    } | null;
    /** A drill-in that carries the range ("View details"). */
    link?: { href: string; label: string } | null;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import DeltaText from '../charts/DeltaText.svelte';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import { cn } from '../utils';

  /**
   * The finance figure strip (finance-brief §1.1, §4): one figure that
   * matters at 40 px tabular, then up to four secondary figures divided by
   * hairlines. No boxes. Each figure is preformatted by the caller from a
   * server aggregate; while loading every value is a skeleton of its size,
   * and a failed load shows "—" with Retry, never a zero.
   */
  interface Props {
    /** Accessible name of the group ("Payments, Today, 8 Oct"). */
    label: string;
    lead: Figure;
    figures?: readonly Figure[];
    /** Muted line after the lead label: the period, "as of 14:05". */
    caption?: string | null;
    loading?: boolean;
    onRetry?: (() => void) | null;
    /** Under the lead value: a `DeltaText` (analytics-brief §5.2). */
    delta?: Snippet;
    /** Beside the lead value: one `Sparkline` per strip, never per figure. */
    spark?: Snippet;
    class?: string;
  }

  let {
    label,
    lead,
    figures = [],
    caption = null,
    loading = false,
    onRetry = null,
    delta,
    spark,
    class: className,
  }: Props = $props();

  const toneClass = (tone: Figure['tone']) =>
    tone === 'success'
      ? 'text-success'
      : tone === 'warning'
        ? 'text-warning-soft-foreground'
        : tone === 'destructive'
          ? 'text-destructive'
          : tone === 'muted'
            ? 'text-muted-foreground'
            : 'text-foreground';
</script>

<section aria-label={label} class={cn('flex flex-col gap-5', className)} data-figure-strip>
  <div class="flex min-w-0 flex-col gap-1">
    <p
      class="flex flex-wrap items-baseline gap-x-2 text-[0.8125rem] leading-5 text-muted-foreground"
    >
      <span class="font-medium text-foreground/80" title={lead.title}>{lead.label}</span>
      {#if caption}<span>{caption}</span>{/if}
    </p>
    {#if loading}
      <Skeleton class="h-11 w-56" />
      <Skeleton class="h-4 w-40" />
    {:else}
      <div class="flex flex-wrap items-end gap-x-5 gap-y-2">
        <p
          class={cn(
            'text-[2.5rem] leading-[2.75rem] font-semibold tracking-[-0.035em] tabular-nums',
            toneClass(lead.tone),
          )}
        >
          {#if lead.value === null}
            <span aria-label={m.ui_figure_failed()}>—</span>
          {:else}
            {lead.value}
          {/if}
        </p>
        {#if spark && lead.value !== null}{@render spark()}{/if}
      </div>
      {#if delta && lead.value !== null}{@render delta()}{/if}
      {#if lead.value === null && onRetry}
        <Button variant="link" class="self-start px-0" onclick={onRetry}
          >{m.ui_figure_failed_retry()}</Button
        >
      {:else if lead.hint}
        <p class="text-[0.8125rem] leading-5 text-muted-foreground">{lead.hint}</p>
      {/if}
    {/if}
  </div>

  {#if figures.length > 0}
    <dl
      class="grid grid-cols-2 gap-x-6 gap-y-4 border-t pt-4 md:auto-cols-fr md:grid-flow-col md:grid-cols-none md:gap-0"
    >
      {#each figures as f (f.id)}
        <div
          class="flex min-w-0 flex-col gap-0.5 md:border-l md:px-6 md:first:border-l-0 md:first:pl-0"
        >
          <dt
            class="flex items-center gap-1.5 truncate text-[0.8125rem] leading-5 text-muted-foreground"
            title={f.title}
          >
            {#if f.pending}
              <span
                class="inline-block size-2.5 shrink-0 rounded-[3px] hatch text-warning"
                aria-hidden="true"
              ></span>
            {/if}
            {f.label}
          </dt>
          <dd class="flex min-w-0 flex-col">
            {#if loading}
              <Skeleton class="my-0.5 h-6 w-24" />
              <Skeleton class="mt-1 h-3.5 w-20" />
            {:else}
              <span
                class={cn(
                  'truncate text-[1.25rem] leading-7 font-semibold tracking-tight tabular-nums',
                  toneClass(f.tone),
                )}
              >
                {f.value ?? '—'}
              </span>
              {#if f.hint}<span class="truncate text-xs leading-4 text-muted-foreground"
                  >{f.hint}</span
                >{/if}
              {#if f.delta && f.value !== null}
                <DeltaText
                  direction={f.delta.direction}
                  amount={f.delta.amount}
                  tone={f.delta.tone ?? 'muted'}
                  class="text-xs"
                />
                {#if f.delta.context}<span class="sr-only">{f.delta.context}</span>{/if}
              {/if}
              {#if f.link && f.value !== null}
                <a
                  href={f.link.href}
                  class="relative mt-0.5 self-start text-xs font-medium text-primary underline-offset-4 outline-none after:absolute after:-inset-x-1 after:-inset-y-3.5 after:content-[''] hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >{f.link.label}<span class="sr-only">: {f.label}</span></a
                >
              {/if}
            {/if}
          </dd>
        </div>
      {/each}
    </dl>
  {/if}
</section>
