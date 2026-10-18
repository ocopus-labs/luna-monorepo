<script lang="ts">
  import {
    PROFILE_IMAGE_MAX_BYTES,
    PROFILE_IMAGE_TYPES,
    STOREFRONT_COVER_MAX_EDGE,
    STOREFRONT_COVER_MIN_WIDTH,
    compressToWebp,
    toPresentedError,
    uploadStorefrontCover,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Alert, Button, FileButton, Icon, Spinner, cn } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import CoverCrop from './CoverCrop.svelte';

  /**
   * The guest page cover (GC3, plan §4.7, §7.2): one landscape photo,
   * re-encoded in the browser (long edge ≤ 2400 px, WebP), uploaded into this
   * business's own folder (`POST …/storefront/cover`), then shown in both
   * crops guests get so the owner can judge them. The URL is kept by Save
   * like every other field; Remove clears it. A photo narrower than 1200 px
   * gets a warning, never a block.
   */
  interface Props {
    url: string | null;
    client: PolicyClient;
    businessId: string;
    disabled?: boolean;
    /** The section's error for the cover (e.g. `STOREFRONT_IMAGE_NOT_OURS` from Save). */
    error?: string;
    onBusy?: (busy: boolean) => void;
    /** The id of the visible label naming the upload. */
    labelledby?: string;
  }

  let { url = $bindable(), client, businessId, disabled = false, error, onBusy, labelledby }: Props = $props();

  let busy = $state(false);
  let failure = $state<string | null>(null);
  let narrow = $state<{ url: string; width: number } | null>(null);
  let dragging = $state(false);
  const hintId = $props.id();

  async function pick(files: File[]) {
    const file = files[0];
    if (!file || disabled || busy) return;
    failure = null;
    if (!(PROFILE_IMAGE_TYPES as readonly string[]).includes(file.type)) {
      failure = m.settings_guest_cover_type();
      return;
    }
    if (file.size > PROFILE_IMAGE_MAX_BYTES * 4) {
      failure = m.settings_guest_cover_size();
      return;
    }
    busy = true;
    onBusy?.(true);
    try {
      const bitmap = await createImageBitmap(file);
      const width = bitmap.width;
      bitmap.close();
      const webp = await compressToWebp(file, STOREFRONT_COVER_MAX_EDGE);
      if (webp.size > PROFILE_IMAGE_MAX_BYTES) {
        failure = m.settings_guest_cover_size();
        return;
      }
      const uploaded = await uploadStorefrontCover(client, businessId, webp);
      url = uploaded;
      narrow = width < STOREFRONT_COVER_MIN_WIDTH ? { url: uploaded, width } : null;
    } catch (cause) {
      failure = toPresentedError(cause).message;
    } finally {
      busy = false;
      onBusy?.(false);
    }
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    dragging = false;
    if (disabled || busy) return;
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length) void pick(files);
  }
  function over(event: DragEvent) {
    // Always claim the drag: a refused drop must not open the photo in the tab.
    event.preventDefault();
    if (disabled || busy) {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
      return;
    }
    dragging = true;
  }
</script>

<div class="flex flex-col gap-3">
  {#if url}
    <div class="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:items-end">
      <figure class="flex flex-col gap-1.5">
        <CoverCrop {url} preset="cover" />
        <figcaption class="text-xs text-muted-foreground">{m.settings_guest_cover_phones()}</figcaption>
      </figure>
      <figure class="flex flex-col gap-1.5">
        <CoverCrop {url} preset="coverWide" />
        <figcaption class="text-xs text-muted-foreground">{m.settings_guest_cover_wide()}</figcaption>
      </figure>
    </div>
    {#if !disabled}
      <div class="flex flex-wrap items-center gap-2">
        <FileButton
          accept="image/jpeg,image/png,image/webp"
          size="sm"
          disabled={busy}
          onSelect={pick}
          aria-describedby={failure || error ? `${hintId} ${hintId}-error` : hintId}
        >
          {busy ? m.settings_guest_cover_uploading() : m.settings_guest_cover_replace()}
        </FileButton>
        <Button variant="ghost" size="sm" disabled={busy} onclick={() => ((url = null), (narrow = null))}>
          {m.settings_guest_cover_remove()}
        </Button>
        {#if busy}<Spinner label={m.settings_guest_cover_uploading()} />{/if}
      </div>
    {/if}
  {:else}
    <div
      role="group"
      aria-labelledby={labelledby}
      aria-label={labelledby ? undefined : m.settings_guest_cover_drop_label()}
      class={cn(
        'flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-8 text-center transition-colors',
        dragging ? 'border-primary-ink bg-accent' : 'bg-muted/40',
      )}
      ondragover={over}
      ondragleave={() => (dragging = false)}
      ondrop={drop}
    >
      {#if busy}
        <Spinner label={m.settings_guest_cover_uploading()} />
      {:else}
        <Icon name="image" variant="duotone" size={24} class="text-muted-foreground" />
      {/if}
      <p class="text-sm text-muted-foreground">{m.settings_guest_cover_drop()}</p>
      {#if !disabled}
        <FileButton
          accept="image/jpeg,image/png,image/webp"
          size="sm"
          disabled={busy}
          onSelect={pick}
          aria-describedby={failure || error ? `${hintId} ${hintId}-error` : hintId}
        >
          <Icon name="upload" size={16} />
          {busy ? m.settings_guest_cover_uploading() : m.settings_guest_cover_choose()}
        </FileButton>
      {/if}
    </div>
  {/if}
  <p id={hintId} class="text-sm text-muted-foreground">{m.settings_guest_cover_hint()}</p>
  {#if narrow && narrow.url === url}
    <div data-testid="cover-narrow">
      <Alert tone="warning" role="status">
        {m.settings_guest_cover_narrow({ width: String(narrow.width) })}
      </Alert>
    </div>
  {/if}
  {#if failure || error}
    <p id="{hintId}-error" class="text-sm font-medium text-destructive" role="alert">{failure ?? error}</p>
  {/if}
</div>
