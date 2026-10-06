<script lang="ts">
  import { Dialog as DialogPrimitive } from 'bits-ui';
  import { cn } from '../utils';

  let { class: className, ...rest }: Omit<DialogPrimitive.TitleProps, 'child'> = $props();
</script>

<DialogPrimitive.Title
  class={cn('pr-10 text-lg leading-7 font-semibold', className as string)}
  {...rest}
/>
