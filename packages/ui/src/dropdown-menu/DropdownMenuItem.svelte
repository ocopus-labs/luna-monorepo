<script lang="ts">
  import { DropdownMenu as MenuPrimitive } from 'bits-ui';
  import { cn } from '../utils';

  type Props = Omit<MenuPrimitive.ItemProps, 'child'> & { variant?: 'default' | 'destructive' };

  let { ref = $bindable(null), variant = 'default', class: className, ...rest }: Props = $props();
</script>

<MenuPrimitive.Item
  bind:ref
  class={cn(
    'relative flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-3 text-sm outline-none select-none',
    'data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-muted',
    '[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
    variant === 'destructive' && 'text-destructive data-highlighted:bg-destructive-soft',
    className as string,
  )}
  {...rest}
/>
