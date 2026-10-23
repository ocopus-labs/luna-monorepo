<script lang="ts">
  import { Popover as PopoverPrimitive } from 'bits-ui';
  import { cn } from '../utils';

  /**
   * Floating panel for small forms (filters, pickers). Focus moves in and
   * returns on close. It is a non-modal `dialog`; give it an `aria-label`.
   */
  let {
    ref = $bindable(null),
    sideOffset = 6,
    align = 'start',
    role = 'dialog',
    class: className,
    ...rest
  }: Omit<PopoverPrimitive.ContentProps, 'child'> = $props();
</script>

<PopoverPrimitive.Portal>
  <PopoverPrimitive.Content
    bind:ref
    {sideOffset}
    {align}
    {role}
    class={cn(
      'z-[1000] w-72 rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg outline-none',
      'data-[state=open]:animate-fade-in',
      className as string,
    )}
    {...rest}
  />
</PopoverPrimitive.Portal>
