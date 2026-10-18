<script lang="ts">
  import { Icon, cn } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The small marker on a line that skips the kitchen (bottled water, a cola):
   * it is handed over as sold, so it never shows on a kitchen ticket or screen
   * and only the waiter moves it (Mark served). Words and a glyph, never
   * colour alone.
   */
  let { class: className }: { class?: string } = $props();
</script>

<span
  class={cn(
    'inline-flex items-center gap-1 text-[0.8125rem] leading-5 text-muted-foreground',
    className,
  )}
>
  <Icon name="bottle" size={16} />{m.orders_ready_to_serve()}
</span>
