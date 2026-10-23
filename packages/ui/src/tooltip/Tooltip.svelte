<script lang="ts">
  import { Tooltip as TooltipPrimitive } from 'bits-ui';
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  /**
   * A hover/focus hint. Tooltips only repeat information: never put the only
   * label of a control in a tooltip (IconButton always has `aria-label`).
   *
   *   <Tooltip content="Notifications">
   *     {#snippet trigger(props)}<IconButton {...props} label="Notifications" icon={Bell} />{/snippet}
   *   </Tooltip>
   */
  interface Props {
    content: string;
    side?: 'top' | 'right' | 'bottom' | 'left';
    delayDuration?: number;
    class?: string;
    trigger: Snippet<[Record<string, unknown>]>;
  }

  let { content, side = 'top', delayDuration = 300, class: className, trigger }: Props = $props();
</script>

<TooltipPrimitive.Provider {delayDuration}>
  <TooltipPrimitive.Root>
    <TooltipPrimitive.Trigger>
      {#snippet child({ props })}
        {@render trigger(props)}
      {/snippet}
    </TooltipPrimitive.Trigger>
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        {side}
        sideOffset={6}
        class={cn(
          'z-[1000] max-w-64 rounded-md bg-foreground px-2.5 py-1.5 text-xs text-background shadow-md',
          'data-[state=closed]:animate-fade-out data-[state=delayed-open]:animate-fade-in',
          className,
        )}
      >
        {content}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  </TooltipPrimitive.Root>
</TooltipPrimitive.Provider>
