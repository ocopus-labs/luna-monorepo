<script lang="ts">
  import { Icon, cn } from '@ocopus/ui';

  /**
   * The small marker on a line that skips the kitchen (bottled water, a cola):
   * it is handed over as sold, so it never shows on a kitchen ticket or screen
   * and only the waiter moves it (Mark served). Words and a glyph, never
   * colour alone.
   */
  interface Props {
    /** `compact` drops the words to a tooltip-free label for tight rows. */
    compact?: boolean;
    class?: string;
  }
  let { compact = false, class: className }: Props = $props();
</script>

<span
  class={cn(
    'inline-flex items-center gap-1 text-[0.8125rem] leading-5 text-muted-foreground',
    className,
  )}
  title={compact ? 'Ready to serve: skips the kitchen' : undefined}
>
  <Icon name="bottle" size={16} />
  {#if compact}<span class="sr-only">Ready to serve</span>{:else}Ready to serve{/if}
</span>
