<script lang="ts">
  import { Dialog as DialogPrimitive } from 'bits-ui';
  import X from '@lucide/svelte/icons/x';
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  type Props = Omit<DialogPrimitive.ContentProps, 'child'> & {
    /** Label for the close button; set `showClose={false}` to hide it. */
    closeLabel?: string;
    showClose?: boolean;
    children?: Snippet;
  };

  let {
    ref = $bindable(null),
    class: className,
    closeLabel = 'Close',
    showClose = true,
    children,
    ...rest
  }: Props = $props();
</script>

<DialogPrimitive.Portal>
  <DialogPrimitive.Overlay
    class="fixed inset-0 z-50 bg-foreground/40 data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in"
  />
  <DialogPrimitive.Content
    bind:ref
    class={cn(
      'fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg',
      '-translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-xl border bg-popover p-6',
      'text-popover-foreground shadow-lg data-[state=open]:animate-dialog-in',
      className as string,
    )}
    {...rest}
  >
    {@render children?.()}
    {#if showClose}
      <DialogPrimitive.Close
        class="absolute top-2 right-2 inline-flex size-11 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <X class="size-5" aria-hidden="true" />
        <span class="sr-only">{closeLabel}</span>
      </DialogPrimitive.Close>
    {/if}
  </DialogPrimitive.Content>
</DialogPrimitive.Portal>
