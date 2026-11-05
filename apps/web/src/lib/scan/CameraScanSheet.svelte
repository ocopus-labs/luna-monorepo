<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Alert, Button, Dialog, Field, Input, Spinner } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import {
    cameraProblemOf,
    createCodeReader,
    openCamera,
    type CameraProblem,
    type CodeReader,
  } from './camera-scan';
  import {
    inAndroidApp,
    nativeHaptic,
    nativePermission,
  } from '$lib/native/permission-prompt.svelte';

  /**
   * RX-19: scan with the device camera (a tablet or phone till with no USB
   * scanner). The back camera fills the sheet; the first code read closes it
   * and goes to `onCode`, exactly as a wedge scan would. Frames are decoded
   * on the device and never stored or sent. The camera is released whenever
   * the sheet closes.
   */
  interface Props {
    open: boolean;
    title?: string;
    /** What the cashier is scanning (default: an item for the cart). */
    description?: string;
    onCode: (code: string) => void;
    onOpenChange: (open: boolean) => void;
    /**
     * A typed field under the camera: a USB or Bluetooth scanner (a keyboard
     * wedge) types the code and its Enter into it, or a person types it.
     */
    manualEntry?: boolean;
    /** More choices under the camera (e.g. "Keep scanning"). */
    extra?: Snippet;
  }
  let {
    open,
    title,
    description,
    onCode,
    onOpenChange,
    manualEntry = false,
    extra,
  }: Props = $props();

  let typed = $state('');
  $effect(() => {
    if (open) typed = '';
  });

  function submitTyped(event: SubmitEvent) {
    event.preventDefault();
    const code = typed.trim();
    if (!code) return;
    onCode(code);
    onOpenChange(false);
  }

  let video = $state<HTMLVideoElement | null>(null);
  let problem = $state<CameraProblem | null>(null);
  let starting = $state(false);
  let attempt = $state(0);

  /** Between frames: a reading every ~120 ms keeps a low-end tablet cool. */
  const FRAME_MS = 120;

  $effect(() => {
    if (!open || !video) return;
    void attempt;
    const el = video;
    let stream: MediaStream | null = null;
    let reader: CodeReader | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    problem = null;
    starting = true;

    const tick = async () => {
      if (stopped || !reader) return;
      try {
        const code = el.readyState >= 2 ? await reader.read(el) : null;
        if (code && !stopped) {
          stopped = true;
          nativeHaptic('success');
          onCode(code.trim());
          onOpenChange(false);
          return;
        }
      } catch {
        // One bad frame: try the next.
      }
      if (!stopped) timer = setTimeout(() => void tick(), FRAME_MS);
    };

    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia)
          throw Object.assign(new Error(), { name: 'NotFoundError' });
        // The Android app says why first, then asks Android (never at app start).
        const allowed = await nativePermission('camera');
        if (allowed !== 'granted')
          throw Object.assign(new Error(), {
            name: allowed === 'unavailable' ? 'NotFoundError' : 'NotAllowedError',
          });
        const [s, r] = await Promise.all([openCamera(navigator.mediaDevices), createCodeReader()]);
        if (stopped) {
          for (const t of s.getTracks()) t.stop();
          return;
        }
        stream = s;
        reader = r;
        el.srcObject = s;
        await el.play().catch(() => {});
        starting = false;
        void tick();
      } catch (e) {
        if (!stopped) {
          starting = false;
          problem = cameraProblemOf(e);
        }
      }
    })();

    return () => {
      stopped = true;
      clearTimeout(timer);
      for (const t of stream?.getTracks() ?? []) t.stop();
      el.srcObject = null;
    };
  });

  /** Camera refused for good in the Android app: Android settings is the only way back. */
  function openSettings() {
    void import('$lib/native/luna-shell').then((s) => s.openAppSettings()).catch(() => undefined);
  }

  const problemText = $derived(
    problem === 'denied'
      ? m.pos_scan_camera_denied()
      : problem === 'none'
        ? m.pos_scan_camera_none()
        : m.pos_scan_camera_unavailable(),
  );
</script>

<Dialog.Root {open} {onOpenChange}>
  <Dialog.Content class="max-w-lg" data-camera-scan>
    <Dialog.Header>
      <Dialog.Title>{title ?? m.pos_scan_camera_title()}</Dialog.Title>
      <Dialog.Description>{description ?? m.pos_scan_camera_body()}</Dialog.Description>
    </Dialog.Header>
    <div class="relative aspect-[4/3] w-full overflow-hidden rounded-xl bg-muted" data-private>
      <!-- The camera preview: decorative, the result is announced by the till. -->
      <video
        bind:this={video}
        class="size-full object-cover"
        muted
        playsinline
        autoplay
        aria-hidden="true"
      ></video>
      {#if !problem}
        <span
          class="pointer-events-none absolute inset-x-8 top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-primary/80"
          aria-hidden="true"
        ></span>
      {/if}
      {#if starting && !problem}
        <span class="absolute inset-0 flex items-center justify-center">
          <Spinner class="size-6" label={m.pos_scan_camera_starting()} />
        </span>
      {/if}
    </div>
    {#if problem}
      <Alert tone="warning" role="alert" title={problemText} />
    {/if}
    {#if manualEntry}
      <form onsubmit={submitTyped} data-scan-typed>
        <Field.Root>
          <Field.Label>{m.pos_scan_typed_label()}</Field.Label>
          <!-- svelte-ignore a11y_autofocus -->
          <Input
            bind:value={typed}
            autocomplete="off"
            autocapitalize="off"
            spellcheck={false}
            enterkeyhint="go"
            maxlength={100}
            class="font-mono tabular-nums"
            autofocus
          />
          <Field.Description>{m.pos_scan_typed_hint()}</Field.Description>
        </Field.Root>
      </form>
    {/if}
    {@render extra?.()}
    <Dialog.Footer>
      {#if problem === 'denied' && inAndroidApp()}
        <Button variant="outline" size="touch" onclick={openSettings}
          >{m.device_perm_open_settings()}</Button
        >
      {/if}
      {#if problem && problem !== 'none'}
        <Button variant="outline" size="touch" onclick={() => attempt++}>{m.common_retry()}</Button>
      {/if}
      <Button variant="outline" size="touch" onclick={() => onOpenChange(false)}
        >{m.common_cancel()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
