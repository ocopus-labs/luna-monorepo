<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { AlertDialog as AlertDialogPrimitive } from 'bits-ui';
  import type { Snippet } from 'svelte';
  import Button from '../button/Button.svelte';
  import { cn } from '../utils';
  import { dialogFooter, dialogSurface } from '../dialog/surface';
  import { acquireLayer, releaseLayer } from '../overlay-layer';

  /**
   * A confirmation that needs an answer (00 §13.1 AlertDialog): role
   * `alertdialog`, focus trapped and restored, Escape and Cancel close it,
   * an outside click does not. The confirm button names the outcome
   * ("Complete unpaid", "Refund ₹70.00"), never "OK". `busy` keeps it open
   * and both buttons locked while the request is in flight.
   */
  interface Props {
    open?: boolean;
    title: string;
    description?: string;
    confirmLabel: string;
    cancelLabel?: string;
    tone?: 'primary' | 'destructive';
    busy?: boolean;
    /** Disable confirm without closing (e.g. a required reason is empty). */
    confirmDisabled?: boolean;
    onConfirm: () => void;
    onCancel?: () => void;
    /** A second way out ("Take payment"): an outline button between Cancel and confirm. */
    secondaryLabel?: string;
    onSecondary?: () => void;
    /** Extra body (a reason field, the amount due). */
    children?: Snippet;
    class?: string;
  }

  let {
    open = $bindable(false),
    title,
    description,
    confirmLabel,
    cancelLabel,
    tone = 'primary',
    busy = false,
    confirmDisabled = false,
    onConfirm,
    onCancel,
    secondaryLabel,
    onSecondary,
    children,
    class: className,
  }: Props = $props();

  // The latest open surface paints on top (see overlay-layer.ts).
  let layer = $state<number | null>(null);
  $effect(() => {
    if (!open) return;
    layer = acquireLayer();
    return () => {
      releaseLayer();
      layer = null;
    };
  });
  const layerStyle = $derived(layer === null ? undefined : `z-index: ${layer}`);
</script>

<AlertDialogPrimitive.Root
  bind:open
  onOpenChange={(next) => {
    if (!next && busy) open = true;
    else if (!next) onCancel?.();
  }}
>
  <AlertDialogPrimitive.Portal>
    <AlertDialogPrimitive.Overlay
      class="fixed inset-0 z-50 bg-scrim data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in"
      style={layerStyle}
    />
    <!-- The same surface as Dialog: a bottom drawer on phones and tablets, centred on
         desktop. No grab handle: an alert dialog is answered, not swiped away. -->
    <AlertDialogPrimitive.Content
      data-slot="dialog-content"
      style={layerStyle}
      class={cn(dialogSurface, onSecondary && secondaryLabel ? 'max-w-xl' : 'max-w-md', className)}
    >
      <div class="flex flex-col gap-1.5">
        <AlertDialogPrimitive.Title class="text-lg leading-7 font-semibold text-foreground">
          {title}
        </AlertDialogPrimitive.Title>
        {#if description}
          <AlertDialogPrimitive.Description class="text-sm leading-6 text-muted-foreground">
            {description}
          </AlertDialogPrimitive.Description>
        {/if}
      </div>
      {@render children?.()}
      <div class={dialogFooter}>
        <AlertDialogPrimitive.Cancel disabled={busy}>
          {#snippet child({ props })}
            <Button
              {...props}
              variant={onSecondary ? 'ghost' : 'outline'}
              size="touch"
              disabled={busy}>{cancelLabel ?? m.common_cancel()}</Button
            >
          {/snippet}
        </AlertDialogPrimitive.Cancel>
        {#if onSecondary && secondaryLabel}
          <Button
            variant="outline"
            size="touch"
            disabled={busy}
            onclick={() => {
              open = false;
              onSecondary?.();
            }}>{secondaryLabel}</Button
          >
        {/if}
        <Button
          variant={tone === 'destructive' ? 'destructive' : 'primary'}
          size="touch"
          disabled={busy || confirmDisabled}
          aria-busy={busy}
          onclick={onConfirm}
        >
          {busy ? m.common_working() : confirmLabel}
        </Button>
      </div>
    </AlertDialogPrimitive.Content>
  </AlertDialogPrimitive.Portal>
</AlertDialogPrimitive.Root>
