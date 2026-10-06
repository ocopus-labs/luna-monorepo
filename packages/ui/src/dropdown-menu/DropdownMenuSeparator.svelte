<script lang="ts">
  import { DropdownMenu as MenuPrimitive } from 'bits-ui';
  import { cn } from '../utils';

  let { class: className, ...rest }: Omit<MenuPrimitive.SeparatorProps, 'child'> = $props();
</script>

<MenuPrimitive.Separator class={cn('-mx-1 my-1 h-px bg-border', className as string)} {...rest} />
