<script lang="ts">
  import type { Snippet } from 'svelte';
  import Badge from '../badge/Badge.svelte';
  import Tooltip from '../tooltip/Tooltip.svelte';
  import { cn } from '../utils';

  /**
   * One table cell's content (UI-1 draft, archetypes.md §4): one value and at
   * most one muted sub-line. Two lines, never three. Numbers are tabular and
   * right-aligned (`numeric`); a zero on a row that has other figures is
   * drawn quiet (`quiet`), so the eye lands on what is there.
   *
   * `exact` is the full figure when `value` is compact ("₹18.4L"): a
   * tooltip and the accessible text.
   */
  interface Props {
    value?: string | null;
    sub?: string | null;
    exact?: string | null;
    numeric?: boolean;
    quiet?: boolean;
    tone?: 'default' | 'warning' | 'destructive' | 'success';
    /** An exception next to the value ("Hidden from the POS"); never on every row. */
    tag?: string | null;
    /** Bold the value (the row's name). */
    strong?: boolean;
    /** Replaces `value` (a link, an icon + text). */
    children?: Snippet;
    class?: string;
  }

  let {
    value = null,
    sub = null,
    exact = null,
    numeric = false,
    quiet = false,
    tone = 'default',
    strong = false,
    tag = null,
    children,
    class: className,
  }: Props = $props();

  const valueClass = $derived(
    cn(
      'block text-sm leading-5 whitespace-nowrap',
      numeric && 'tabular-nums',
      strong ? 'font-medium' : numeric ? 'font-medium' : 'font-normal',
      quiet ? 'text-muted-foreground' : 'text-foreground',
      !quiet && tone === 'warning' && 'text-warning-soft-foreground',
      !quiet && tone === 'destructive' && 'text-destructive',
      !quiet && tone === 'success' && 'text-success',
    ),
  );
</script>

<div class={cn('flex min-w-0 flex-col gap-0.5', numeric && 'items-end text-right', className)}>
  {#if children}
    <span class={valueClass}>{@render children()}</span>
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
