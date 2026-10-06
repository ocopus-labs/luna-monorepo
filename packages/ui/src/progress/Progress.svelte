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
    tone?: 'primary' | 'success';
    class?: string;
  }

  let { value, max = 100, label, valueText, tone = 'primary', class: className }: Props = $props();
  const pct = $derived(max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0);
</script>

<ProgressPrimitive.Root
  {value}
  {max}
  aria-label={label}
  aria-valuetext={valueText}
  class={cn('relative h-1.5 w-full overflow-hidden rounded-full bg-muted', className)}
>
  <div
    class={cn(
      'h-full rounded-full transition-[width] duration-300 ease-out',
      tone === 'success' ? 'bg-success' : 'bg-primary',
    )}
    style="width: {pct}%"
  ></div>
</ProgressPrimitive.Root>
