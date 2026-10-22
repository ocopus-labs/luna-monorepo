<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * A rating to read (reviews): five small stars, the first `rating` filled,
   * named as one image ("4 of 5 stars"). Whole stars only; an average is
   * written as a number beside it by the page.
   */
  interface Props {
    rating: number;
    size?: 16 | 20;
    label?: string;
    /** The number is written beside it: hide the stars from screen readers. */
    decorative?: boolean;
    class?: string;
  }
  let { rating, size = 16, label, decorative = false, class: className }: Props = $props();
  const whole = $derived(Math.max(0, Math.min(5, Math.round(rating))));
</script>

<span
  role={decorative ? undefined : 'img'}
  aria-hidden={decorative || undefined}
  aria-label={decorative ? undefined : (label ?? m.ui_star_rating_value({ n: whole }))}
  class={cn('inline-flex items-center gap-0.5', className)}>
  {#each [1, 2, 3, 4, 5] as n (n)}
    <Icon
      name="favourite"
      variant={n <= whole ? 'duotone' : 'linear'}
      {size}
      class={n <= whole ? 'text-warning-soft-foreground' : 'text-muted-foreground'}
    />
  {/each}
</span>
