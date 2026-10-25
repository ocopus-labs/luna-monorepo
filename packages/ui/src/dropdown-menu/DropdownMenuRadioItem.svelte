<script lang="ts">
  import { DropdownMenu as MenuPrimitive } from 'bits-ui';
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * One choice of a single-select menu (inside `DropdownMenu.RadioGroup`):
   * `role="menuitemradio"` with `aria-checked`, a check on the chosen one.
   */
  type Props = Omit<MenuPrimitive.RadioItemProps, 'child' | 'children'> & {
    children?: Snippet;
  };

  let { ref = $bindable(null), class: className, children: label, ...rest }: Props = $props();
</script>

<MenuPrimitive.RadioItem
  bind:ref
  class={cn(
    'relative flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-3 text-sm outline-none select-none',
    'data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-muted',
    className as string,
  )}
  {...rest}
>
  {#snippet children({ checked })}
    <span class="flex size-4 items-center justify-center" aria-hidden="true">
      {#if checked}<Icon name="check" size={16} />{/if}
    </span>
    {@render label?.()}
  {/snippet}
</MenuPrimitive.RadioItem>
