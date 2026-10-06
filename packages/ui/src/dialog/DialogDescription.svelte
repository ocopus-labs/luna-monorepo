<script lang="ts">
  import { Dialog as DialogPrimitive } from 'bits-ui';
  import { cn } from '../utils';

  let { class: className, ...rest }: Omit<DialogPrimitive.DescriptionProps, 'child'> = $props();
</script>

<DialogPrimitive.Description
  class={cn('text-sm text-muted-foreground', className as string)}
  {...rest}
/>
