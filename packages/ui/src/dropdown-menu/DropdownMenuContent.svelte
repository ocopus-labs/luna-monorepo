<script lang="ts">
  import { DropdownMenu as MenuPrimitive } from 'bits-ui';
  import { cn } from '../utils';

  let {
    ref = $bindable(null),
    sideOffset = 6,
    class: className,
    ...rest
  }: Omit<MenuPrimitive.ContentProps, 'child'> = $props();
</script>

<MenuPrimitive.Portal>
  <MenuPrimitive.Content
    bind:ref
    {sideOffset}
    class={cn(
      'z-[1000] max-h-(--bits-dropdown-menu-content-available-height) min-w-48 overflow-y-auto',
      'rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg outline-none',
      'data-[state=open]:animate-fade-in',
      className as string,
    )}
    {...rest}
  />
</MenuPrimitive.Portal>
