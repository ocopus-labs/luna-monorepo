<script lang="ts">
  import { onMount } from 'svelte';
  import { SegmentedControl, Skeleton, cn } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import {
    PREVIEW_MESSAGE,
    PREVIEW_READY,
    type PreviewPayload,
    type PreviewView,
  } from './preview-protocol';

  /**
   * The live preview of Settings › Guest pages (GC3, plan §7.2): the guest
   * menu rendered by the real guest components in a same-origin frame at a
   * phone (390 px) or desktop (1280 px) width, scaled down to fit. It
   * re-renders on every draft change, saves nothing, and can be scrolled but
   * not used. Online/Table, Phone/Desktop and Light/Dark are the preview's
   * own view choices (`bind:`), shared by the side column and the drawer.
   */
  type Device = 'phone' | 'desktop';

  interface Props {
    /** The frame page (`…/settings/guest-pages/preview`). */
    src: string;
    /** The draft as the frame should render it, for the current view choices. */
    payload: (surface: PreviewView, dark: boolean) => PreviewPayload;
    /** Online / Table menu, or the business home (CX2). */
    surface: PreviewView;
    device: Device;
    dark: boolean;
    /** The owner forced a mode: the light/dark choice is shown, not offered. */
    forcedMode: 'light' | 'dark' | null;
    /** Fill the parent's height (the drawer) instead of a fixed phone height. */
    fill?: boolean;
    /** Offer the QR table menu (restaurants only, UI-4f); else no "Table" choice. */
    tables?: boolean;
    class?: string;
  }

  let {
    src,
    payload,
    surface = $bindable(),
    device = $bindable(),
    dark = $bindable(),
    forcedMode,
    fill = false,
    tables = true,
    class: className,
  }: Props = $props();

  const VIEWPORT: Record<Device, { w: number; h: number }> = {
    phone: { w: 390, h: 780 },
    desktop: { w: 1280, h: 800 },
  };

  let frame = $state<HTMLIFrameElement | null>(null);
  let box = $state<HTMLDivElement | null>(null);
  let ready = $state(false);
  let rendered = $state(false);
  let width = $state(0);
  let height = $state(0);

  /**
   * The frame's own viewport and its scale. In the drawer (`fill`) a phone
   * is shown at full size when it fits and grows taller to use the height,
   * and the desktop frame fills the space at the width's scale.
   */
  const frameView = $derived.by(() => {
    const base = VIEWPORT[device];
    if (!width) return { w: base.w, h: base.h, scale: 0 };
    if (!fill || !height) return { w: base.w, h: base.h, scale: Math.min(1, width / base.w) };
    if (device === 'phone') {
      const scale = Math.min(1, width / base.w, height / base.h);
      return { w: base.w, h: Math.max(base.h, Math.floor(height / scale)), scale };
    }
    const scale = Math.min(1, width / base.w);
    return { w: base.w, h: Math.max(480, Math.floor(height / scale)), scale };
  });
  const vp = $derived({ w: frameView.w, h: frameView.h });
  const scale = $derived(frameView.scale);
  const effectiveDark = $derived(forcedMode ? forcedMode === 'dark' : dark);

  onMount(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== location.origin || !frame || event.source !== frame.contentWindow)
        return;
      if ((event.data as { type?: unknown })?.type === PREVIEW_READY) ready = true;
    };
    window.addEventListener('message', onMessage);
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      width = entry.contentRect.width;
      height = entry.contentRect.height;
    });
    if (box) observer.observe(box);
    return () => {
      window.removeEventListener('message', onMessage);
      observer.disconnect();
    };
  });

  // Every draft change, view choice or (re)load of the frame sends the slice.
  $effect(() => {
    const next = $state.snapshot(payload(surface, effectiveDark));
    if (!ready || !frame?.contentWindow) return;
    frame.contentWindow.postMessage({ type: PREVIEW_MESSAGE, payload: next }, location.origin);
    rendered = true;
  });

  const surfaceOptions = $derived([
    { value: 'online', label: m.settings_guest_preview_online() },
    ...(tables ? [{ value: 'table', label: m.settings_guest_preview_table() }] : []),
    { value: 'home', label: m.settings_guest_preview_home() },
  ]);
  // Without a table menu, a "table" view left over falls back to the online menu.
  $effect(() => {
    if (!tables && surface === 'table') surface = 'online';
  });
  const deviceOptions = $derived([
    { value: 'phone', label: m.settings_guest_preview_phone(), icon: 'device-phone' as const },
    {
      value: 'desktop',
      label: m.settings_guest_preview_desktop(),
      icon: 'device-desktop' as const,
    },
  ]);
  const modeOptions = $derived([
    {
      value: 'light',
      label: m.settings_guest_preview_light(),
      icon: 'light' as const,
      disabled: !!forcedMode,
    },
    {
      value: 'dark',
      label: m.settings_guest_preview_dark(),
      icon: 'theme' as const,
      disabled: !!forcedMode,
    },
  ]);
</script>

<div
  class={cn('flex min-h-0 flex-col gap-3', fill && 'flex-1', className)}
  data-testid="guest-preview"
>
  <div class={cn('flex flex-wrap items-center gap-2', !fill && 'justify-between')}>
    <SegmentedControl
      bind:value={() => surface, (v) => (surface = v as PreviewView)}
      options={surfaceOptions}
      aria-label={m.settings_guest_preview_surface()}
      block={!fill}
      class={fill ? '' : 'w-full'}
    />
    <SegmentedControl
      bind:value={() => device, (v) => (device = v as Device)}
      options={deviceOptions}
      labelClass="sr-only"
      aria-label={m.settings_guest_preview_device()}
    />
    <SegmentedControl
      bind:value={() => (effectiveDark ? 'dark' : 'light'), (v) => (dark = v === 'dark')}
      options={modeOptions}
      labelClass="sr-only"
      aria-label={m.settings_guest_preview_mode()}
    />
  </div>

  <div bind:this={box} class={cn('relative min-w-0', fill ? 'min-h-0 flex-1' : '')}>
    <div
      class="relative mx-auto overflow-hidden border bg-background shadow-sm {device === 'phone'
        ? 'rounded-[1.75rem]'
        : 'rounded-xl'}"
      style:width="{Math.round(vp.w * scale)}px"
      style:height="{Math.round(vp.h * scale)}px"
    >
      <iframe
        bind:this={frame}
        {src}
        title={m.settings_guest_preview_frame()}
        tabindex="-1"
        class="absolute top-0 left-0 origin-top-left border-0"
        style:width="{vp.w}px"
        style:height="{vp.h}px"
        style:transform="scale({scale})"
      ></iframe>
      {#if !rendered}
        <div class="absolute inset-0 flex flex-col gap-3 bg-background p-4" aria-hidden="true">
          <Skeleton class="h-28 w-full rounded-2xl" />
          <Skeleton class="h-10 w-full rounded-lg" />
          <Skeleton class="h-6 w-2/3" />
          <Skeleton class="h-20 w-full rounded-2xl" />
        </div>
      {/if}
    </div>
  </div>

  <p class="text-xs leading-5 text-muted-foreground">
    {forcedMode
      ? forcedMode === 'dark'
        ? m.settings_guest_preview_note_forced_dark()
        : m.settings_guest_preview_note_forced_light()
      : m.settings_guest_preview_note()}
  </p>
</div>
