<script lang="ts">
  import { DropdownMenu as MenuPrimitive } from 'bits-ui';
  import { cn } from '../utils';

  let { class: className, ...rest }: Omit<MenuPrimitive.GroupHeadingProps, 'child'> = $props();
</script>

<MenuPrimitive.GroupHeading
  class={cn('px-3 py-2 text-xs font-medium text-muted-foreground', className as string)}
  {...rest}
/>
