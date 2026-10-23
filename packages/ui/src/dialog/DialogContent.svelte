<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import { Dialog as DialogPrimitive } from 'bits-ui';
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';
  import { dialogSurface } from './surface';
  import { acquireLayer, releaseLayer } from '../overlay-layer';

  type Props = Omit<DialogPrimitive.ContentProps, 'child'> & {
    /** Label for the close button; set `showClose={false}` to hide it. */
    closeLabel?: string;
    showClose?: boolean;
    children?: Snippet;
  };

  let {
    ref = $bindable(null),
    class: className,
    closeLabel,
    showClose = true,
    style,
    children,
    ...rest
  }: Props = $props();

  /*
   * Swipe down on the grab handle to dismiss (drawer mode only; the handle
   * is hidden on desktop). A swipe is another way out, like Escape or an
   * outside tap, so it only closes a dialog that both of those may close:
   * a dialog set to ignore them (AutoPay while Checkout is open, 2FA while
   * locked) follows the finger with resistance and springs back. Closing
   * goes through Bits UI's own Escape path, so `onEscapeKeydown` handlers
   * and `onOpenChange` guards still decide.
   */
  const dismissible = $derived(
    (rest.interactOutsideBehavior ?? 'close') === 'close' &&
      (rest.escapeKeydownBehavior ?? 'close') === 'close',
  );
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

  let drag = $state<{ id: number; startY: number } | null>(null);
  let offset = $state(0);

  /**
   * A caller that cancels outside taps (`onInteractOutside` → preventDefault)
   * keeps swipes out too. The probe is an undispatched event (no target), so
   * such handlers should stay side-effect free, as `RevealKeyDialog`'s is.
   */
  function outsideBlocked(): boolean {
    if (!rest.onInteractOutside) return false;
    const probe = (
      typeof PointerEvent === 'function'
        ? new PointerEvent('pointerdown', { cancelable: true })
        : new Event('pointerdown', { cancelable: true })
    ) as PointerEvent;
    rest.onInteractOutside(probe);
    return probe.defaultPrevented;
  }

  function onHandleDown(event: PointerEvent) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    drag = { id: event.pointerId, startY: event.clientY };
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }
  function onHandleMove(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.id) return;
    const dy = Math.max(0, event.clientY - drag.startY);
    offset = dismissible ? dy : Math.min(24, Math.sqrt(dy) * 2);
  }
  function onHandleEnd(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.id) return;
    const travelled = offset;
    drag = null;
    offset = 0;
    const threshold = Math.min(120, (ref?.offsetHeight ?? 480) * 0.25);
    if (dismissible && event.type === 'pointerup' && travelled > threshold && !outsideBlocked()) {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    }
  }

  // While a finger drags the handle, the surface follows it.
  const dragStyle = $derived(
    [
      layerStyle ?? '',
      typeof style === 'string' ? style : '',
      offset > 0 ? `translate: 0 ${offset}px` : '',
    ]
      .filter(Boolean)
      .join('; ') || undefined,
  );
</script>

<DialogPrimitive.Portal>
  <DialogPrimitive.Overlay
    class="fixed inset-0 z-50 bg-scrim data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in"
    style={layerStyle}
  />
  <DialogPrimitive.Content
    bind:ref
    data-slot="dialog-content"
    class={cn(
      dialogSurface,
      'max-w-lg',
      !drag && 'transition-[translate] duration-200 ease-out motion-reduce:transition-none',
      className as string,
    )}
    style={dragStyle}
    {...rest}
  >
    <div
      aria-hidden="true"
      data-drawer-handle
      class="absolute inset-x-0 top-0 z-10 hidden h-6 cursor-grab touch-none justify-center pt-2 active:cursor-grabbing drawer:flex"
      onpointerdown={onHandleDown}
      onpointermove={onHandleMove}
      onpointerup={onHandleEnd}
      onpointercancel={onHandleEnd}
    >
      <span class="h-1 w-10 rounded-full bg-muted-foreground/40"></span>
    </div>
    {@render children?.()}
    {#if showClose}
      <DialogPrimitive.Close
        class="absolute top-2 right-2 z-20 inline-flex size-11 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Icon name="close" class="size-5" />
        <span class="sr-only">{closeLabel ?? m.common_close()}</span>
      </DialogPrimitive.Close>
    {/if}
  </DialogPrimitive.Content>
</DialogPrimitive.Portal>
