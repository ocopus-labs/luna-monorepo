<script lang="ts">
  import { DropdownMenu as MenuPrimitive } from 'bits-ui';
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /** A menu item that toggles (e.g. a column's visibility); `role="menuitemcheckbox"`. */
  type Props = Omit<MenuPrimitive.CheckboxItemProps, 'child' | 'children'> & {
    children?: Snippet;
  };

  let {
    ref = $bindable(null),
    checked = $bindable(false),
    class: className,
    children: label,
    ...rest
  }: Props = $props();
</script>

<MenuPrimitive.CheckboxItem
  bind:ref
  bind:checked
  class={cn(
    'relative flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-3 text-sm outline-none select-none',
    'data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-muted',
    className as string,
  )}
  {...rest}
>
  {#snippet children({ checked: on })}
    <span class="flex size-4 items-center justify-center" aria-hidden="true">
      {#if on}<Icon name="check" size={16} />{/if}
    </span>
    {@render label?.()}
  {/snippet}
</MenuPrimitive.CheckboxItem>
