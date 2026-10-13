<script lang="ts">
  import { Progress as ProgressPrimitive } from 'bits-ui';
  import { cn } from '../utils';

  /**
   * A determinate progress bar (PRD 00 §13.1 Progress/Meter), e.g. "3 of 6
   * steps done". `label` is the accessible name; `valueText` is what a
   * screen reader hears instead of a bare percentage.
   */
  interface Props {
    value: number;
    max?: number;
    label: string;
    valueText?: string;
    tone?: 'primary' | 'success' | 'warning' | 'destructive';
    /** Draw the remaining part hatched (pending work, refs R12/R16). */
    hatched?: boolean;
    /** On a filled accent panel: light fill on a translucent track. */
    inverse?: boolean;
    class?: string;
  }

  let {
    value,
    max = 100,
    label,
    valueText,
    tone = 'primary',
    hatched = false,
    inverse = false,
    class: className,
  }: Props = $props();
  const pct = $derived(max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0);
</script>

<ProgressPrimitive.Root
  {value}
  {max}
  aria-label={label}
  aria-valuetext={valueText}
  class={cn(
    'relative h-1.5 w-full overflow-hidden rounded-full',
    inverse
      ? 'bg-accent-panel-foreground/15 text-accent-panel-foreground/45'
      : 'bg-muted text-foreground/20',
    hatched && 'h-2 hatch',
    className,
  )}
>
  <div
    class={cn(
      'h-full rounded-full transition-[width] duration-300 ease-out',
      inverse
        ? 'bg-accent-panel-foreground'
        : tone === 'success'
          ? 'bg-success'
          : tone === 'warning'
            ? 'bg-warning'
            : tone === 'destructive'
              ? 'bg-destructive'
              : 'bg-primary-ink',
    )}
    style="width: {pct}%"
  ></div>
</ProgressPrimitive.Root>
