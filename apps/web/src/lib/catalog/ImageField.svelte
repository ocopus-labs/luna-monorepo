<script lang="ts">
  import {
    PROFILE_IMAGE_MAX_BYTES,
    PROFILE_IMAGE_TYPES,
    compressToWebp,
    toPresentedError,
    uploadCatalogImage,
  } from '@ocopus/client-core';
  import { Button, FileButton, Icon, Spinner } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * An item photo (CAT-FR-12/13): picked, re-encoded in the browser as a WebP
   * whose long edge is at most 1600 px, refused if it is still over 5 MB,
   * then uploaded (`POST /uploads/images`, purpose `catalog`). The item keeps
   * only the returned URL; Remove sets it to `null`.
   */
  interface Props {
    value: string | null;
    name: string;
    disabled?: boolean;
    /** Reports an upload in progress, so the form can hold Save. */
    onBusy?: (busy: boolean) => void;
  }

  let { value = $bindable(), name, disabled = false, onBusy }: Props = $props();
  let busy = $state(false);
  let error = $state<string | null>(null);
  const hintId = $props.id();

  async function pick(files: File[]) {
    const file = files[0];
    if (!file) return;
    error = null;
    if (!(PROFILE_IMAGE_TYPES as readonly string[]).includes(file.type)) {
      error = 'Choose a JPEG, PNG or WebP image.';
      return;
    }
    busy = true;
    onBusy?.(true);
    try {
      const webp = await compressToWebp(file);
      if (webp.size > PROFILE_IMAGE_MAX_BYTES) {
        error = 'Image must be under 5 MB.';
        return;
      }
      value = await uploadCatalogImage(browserStaffClient(), webp);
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
      <Spinner label="Uploading photo" />
    {:else if value}
      <img src={value} alt="Photo of {name || 'this item'}" class="size-full object-cover" />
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
          {value ? 'Replace photo' : 'Upload photo'}
        </FileButton>
        {#if value}
          <Button variant="ghost" size="sm" disabled={busy} onclick={() => (value = null)}
            >Remove</Button
          >
        {/if}
      </div>
    {/if}
    <p id={hintId} class="text-sm text-muted-foreground">
      JPEG, PNG or WebP. We resize it to 1600 px before it uploads.
    </p>
    {#if error}<p class="text-sm text-destructive" role="alert">{error}</p>{/if}
  </div>
</div>
