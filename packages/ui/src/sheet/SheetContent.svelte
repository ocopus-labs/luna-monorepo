<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import { Dialog as DialogPrimitive } from 'bits-ui';
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';
  import { acquireLayer, releaseLayer } from '../overlay-layer';

  type Side = 'left' | 'right' | 'bottom';
  type Props = Omit<DialogPrimitive.ContentProps, 'child'> & {
    side?: Side;
    closeLabel?: string;
    showClose?: boolean;
    children?: Snippet;
  };

  let {
    ref = $bindable(null),
    side = 'right',
    class: className,
    closeLabel,
    showClose = true,
    children,
    style,
    ...rest
  }: Props = $props();

  // The latest open surface paints on top (see overlay-layer.ts).
  let layer = $state<number | null>(null);
  $effect(() => {
    if (!ref) return;
    layer = acquireLayer();
    return () => {
      releaseLayer();
      layer = null;
    };
  });
  const layerStyle = $derived(layer === null ? undefined : `z-index: ${layer}`);
  const contentStyle = $derived(
    [layerStyle ?? '', typeof style === 'string' ? style : ''].filter(Boolean).join('; ') ||
      undefined,
  );

  const sideClass: Record<Side, string> = {
    left: 'inset-y-0 left-0 h-dvh w-[min(22rem,100%-3rem)] border-r data-[state=open]:animate-sheet-in-left',
    right:
      'inset-y-0 right-0 h-dvh w-[min(22rem,100%-3rem)] border-l data-[state=open]:animate-sheet-in-right',
    bottom:
      'inset-x-0 bottom-0 max-h-[calc(100dvh-1rem)] rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)] data-[state=open]:animate-sheet-in-bottom',
  };
</script>

<DialogPrimitive.Portal>
  <DialogPrimitive.Overlay
    class="fixed inset-0 z-50 bg-scrim data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in"
    style={layerStyle}
  />
  <DialogPrimitive.Content
    bind:ref
    class={cn(
      // Never sideways: long words wrap, overflow-x is only the last-resort guard.
      'fixed z-50 flex flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain bg-popover p-5 wrap-break-word text-popover-foreground shadow-xl',
      sideClass[side],
      className as string,
    )}
    style={contentStyle}
    {...rest}
  >
    {@render children?.()}
    {#if showClose}
      <DialogPrimitive.Close
        class="absolute top-2 right-2 inline-flex size-11 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Icon name="close" class="size-5" />
        <span class="sr-only">{closeLabel ?? m.common_close()}</span>
      </DialogPrimitive.Close>
    {/if}
  </DialogPrimitive.Content>
</DialogPrimitive.Portal>
