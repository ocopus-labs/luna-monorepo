<script lang="ts">
  import { Button, Dialog, IconButton, Spinner } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import {
    CROP_MAX_ZOOM,
    cropRect,
    cropToWebp,
    drawCrop,
    initialView,
    panned,
    readUpright,
    zoomed,
    type CropView,
  } from './photo-crop';

  /**
   * Take photo: square the picture before it is uploaded. Drag (or the
   * arrow keys) to move it, the zoom buttons to frame the product. The
   * picture never leaves the device until "Use photo".
   */
  interface Props {
    /** The picture just taken or picked; null = closed. */
    file: File | null;
    onCropped: (photo: Blob) => void;
    onCancel: () => void;
  }
  let { file, onCropped, onCancel }: Props = $props();

  const VIEWPORT = 320;
  let canvas = $state<HTMLCanvasElement | null>(null);
  let bitmap = $state<ImageBitmap | null>(null);
  let view = $state<CropView>({ cx: 0, cy: 0, zoom: 1 });
  let failed = $state(false);
  let busy = $state(false);
  let drag: { x: number; y: number; id: number } | null = null;

  $effect(() => {
    const f = file;
    bitmap = null;
    failed = false;
    if (!f) return;
    let stale = false;
    let read: ImageBitmap | null = null;
    readUpright(f)
      .then((b) => {
        read = b;
        if (stale) return b.close();
        bitmap = b;
        view = initialView(b);
      })
      .catch(() => {
        if (!stale) failed = true;
      });
    return () => {
      stale = true;
      read?.close();
    };
  });

  $effect(() => {
    const ctx = canvas?.getContext('2d');
    if (!ctx || !bitmap || !canvas) return;
    const edge = canvas.width;
    ctx.clearRect(0, 0, edge, edge);
    drawCrop(ctx, bitmap, cropRect(bitmap, view), edge);
  });

  function move(dx: number, dy: number) {
    if (bitmap) view = panned(bitmap, view, { dx, dy }, VIEWPORT);
  }
  function zoom(direction: 1 | -1) {
    if (bitmap) view = zoomed(bitmap, view, direction);
  }

  function keydown(event: KeyboardEvent) {
    const step = 24;
    const keys: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    const d = keys[event.key];
    if (d) {
      event.preventDefault();
      move(d[0], d[1]);
    } else if (event.key === '+' || event.key === '=') zoom(1);
    else if (event.key === '-') zoom(-1);
  }

  async function use() {
    if (!bitmap) return;
    busy = true;
    try {
      onCropped(await cropToWebp(bitmap, view));
    } catch {
      failed = true;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root
  open={!!file}
  onOpenChange={(o) => {
    if (!o) onCancel();
  }}
>
  <Dialog.Content class="max-w-md" data-photo-crop>
    <Dialog.Header>
      <Dialog.Title>{m.catalog_photo_crop_title()}</Dialog.Title>
      <Dialog.Description>{m.catalog_photo_crop_body()}</Dialog.Description>
    </Dialog.Header>
    <div class="flex flex-col items-center gap-3">
      <!-- A pan surface (ARIA application: it takes the arrow keys itself); zoom has its own buttons. -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="relative aspect-square w-full max-w-80 cursor-grab touch-none overflow-hidden rounded-xl bg-muted focus-visible:outline-2 focus-visible:outline-ring active:cursor-grabbing"
        data-private
        role="application"
        tabindex="0"
        aria-label={m.catalog_photo_crop_area()}
        onkeydown={keydown}
        onpointerdown={(e) => {
          drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onpointermove={(e) => {
          if (!drag || drag.id !== e.pointerId) return;
          const scale = VIEWPORT / e.currentTarget.clientWidth;
          move((e.clientX - drag.x) * scale, (e.clientY - drag.y) * scale);
          drag = { ...drag, x: e.clientX, y: e.clientY };
        }}
        onpointerup={() => (drag = null)}
        onpointercancel={() => (drag = null)}
      >
        <canvas
          bind:this={canvas}
          width={VIEWPORT * 2}
          height={VIEWPORT * 2}
          class="pointer-events-none size-full"
          aria-hidden="true"
        ></canvas>
        {#if !bitmap && !failed}
          <span class="absolute inset-0 flex items-center justify-center">
            <Spinner class="size-6" label={m.catalog_photo_crop_loading()} />
          </span>
        {/if}
      </div>
      <div class="flex items-center gap-2">
        <IconButton
          icon="minus"
          variant="outline"
          label={m.catalog_photo_zoom_out()}
          disabled={!bitmap || view.zoom <= 1}
          onclick={() => zoom(-1)}
        />
        <IconButton
          icon="plus"
          variant="outline"
          label={m.catalog_photo_zoom_in()}
          disabled={!bitmap || view.zoom >= CROP_MAX_ZOOM}
          onclick={() => zoom(1)}
        />
      </div>
      {#if failed}
        <p class="text-sm text-destructive" role="alert">{m.catalog_photo_crop_failed()}</p>
      {/if}
    </div>
    <Dialog.Footer>
      <Button variant="outline" onclick={onCancel}>{m.common_cancel()}</Button>
      <Button loading={busy} disabled={!bitmap} onclick={() => void use()} data-photo-use
        >{m.catalog_photo_use()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
