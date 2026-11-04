<script lang="ts">
  import {
    PROFILE_IMAGE_MAX_BYTES,
    PROFILE_IMAGE_TYPES,
    compressToWebp,
    toPresentedError,
    uploadCatalogImage,
  } from '@ocopus/client-core';
  import { Button, FileButton, Icon, Spinner } from '@ocopus/ui';
  import PhotoCropDialog from './PhotoCropDialog.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { m } from '@ocopus/i18n/messages';

  /**
   * An item photo (CAT-FR-12/13): picked, re-encoded in the browser as a WebP
   * whose long edge is at most 1600 px, refused if it is still over 5 MB,
   * then uploaded (`POST /uploads/images`, purpose `catalog`). The item keeps
   * only the returned URL; Remove sets it to `null`.
   *
   * Take photo: the back camera on a phone or tablet (the file picker on a
   * desktop), then a square crop on the device, then the same upload.
   */
  interface Props {
    value: string | null;
    /**
     * Who to credit for the photo (one from a public product database:
     * "Open Food Facts contributors, CC BY-SA"); a photo uploaded or taken
     * here, or Remove, clears it.
     */
    credit?: string | null;
    name: string;
    disabled?: boolean;
    /** Reports an upload in progress, so the form can hold Save. */
    onBusy?: (busy: boolean) => void;
  }

  let {
    value = $bindable(),
    credit = $bindable(null),
    name,
    disabled = false,
    onBusy,
  }: Props = $props();
  let busy = $state(false);
  let error = $state<string | null>(null);
  const hintId = $props.id();

  let taken = $state<File | null>(null);

  async function pick(files: File[]) {
    const file = files[0];
    if (!file) return;
    error = null;
    if (!(PROFILE_IMAGE_TYPES as readonly string[]).includes(file.type)) {
      error = m.catalog_image_type();
      return;
    }
    await upload(file);
  }

  /** A camera picture (HEIC included where the browser reads it) goes to the crop step. */
  function took(files: File[]) {
    const file = files[0];
    if (!file) return;
    error = null;
    if (!file.type.startsWith('image/')) {
      error = m.catalog_image_type();
      return;
    }
    taken = file;
  }

  async function upload(file: Blob) {
    busy = true;
    onBusy?.(true);
    try {
      const webp = await compressToWebp(file);
      if (webp.size > PROFILE_IMAGE_MAX_BYTES) {
        error = m.catalog_image_size();
        return;
      }
      value = await uploadCatalogImage(browserStaffClient(), webp);
      credit = null;
    } catch (failure) {
      error = toPresentedError(failure).message;
    } finally {
      busy = false;
      onBusy?.(false);
    }
  }
</script>

<div class="flex items-start gap-4">
  <div
    class="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted text-muted-foreground"
  >
    {#if busy}
      <Spinner label={m.catalog_uploading_photo_label()} />
    {:else if value}
      <img
        src={value}
        alt={name ? m.catalog_photo_of({ name }) : m.catalog_photo_of_this_item()}
        referrerpolicy="no-referrer"
        class="size-full object-cover"
      />
    {:else}
      <Icon name="image" variant="duotone" size={24} />
    {/if}
  </div>
  <div class="flex min-w-0 flex-col gap-2">
    {#if !disabled}
      <div class="flex flex-wrap gap-2">
        <FileButton
          accept="image/jpeg,image/png,image/webp"
          onSelect={pick}
          disabled={busy}
          size="sm"
          aria-describedby={hintId}
        >
          {value ? m.catalog_replace_photo() : m.catalog_upload_photo()}
        </FileButton>
        <FileButton
          accept="image/*"
          capture="environment"
          onSelect={took}
          disabled={busy}
          size="sm"
          aria-describedby={hintId}
        >
          <Icon name="camera" size={16} />
          {m.catalog_take_photo()}
        </FileButton>
        {#if value}
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onclick={() => ((value = null), (credit = null))}>{m.common_remove()}</Button
          >
        {/if}
      </div>
    {/if}
    {#if value && credit}
      <p class="text-xs text-muted-foreground" data-photo-credit>
        {m.catalog_photo_credit({ credit })}
      </p>
    {/if}
    <p id={hintId} class="text-sm text-muted-foreground">
      {m.catalog_photo_hint()}
    </p>
    {#if error}<p class="text-sm text-destructive" role="alert">{error}</p>{/if}
  </div>
</div>

<PhotoCropDialog
  file={taken}
  onCancel={() => (taken = null)}
  onCropped={(photo) => {
    taken = null;
    void upload(photo);
  }}
/>
