<script lang="ts">
  import {
    compressToWebp,
    toPresentedError,
    uploadProfileImage,
    validateImageFile,
  } from '@ocopus/client-core';
  import { Avatar, Button, FileButton, Icon, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { cloudImage } from '$lib/media/image';
  import { invalidate } from '$app/navigation';
  import { browserStaffAuth, browserStaffClient } from '$lib/session/staff';

  /**
   * The profile photo control (AUTH-FR-23): checked before upload (type,
   * 5 MB), re-encoded as a ≤ 1600 px WebP in the browser, uploaded, then
   * saved with `update-user`; or removed. The avatar follows the session.
   */
  let { name, image }: { name: string; image: string | null } = $props();
  let busy = $state<'upload' | 'remove' | null>(null);
  let error = $state<string | null>(null);

  async function pick(files: File[]) {
    const file = files[0];
    if (!file) return;
    error = validateImageFile(file);
    if (error) return;
    busy = 'upload';
    try {
      const webp = await compressToWebp(file);
      const url = await uploadProfileImage(browserStaffClient(), webp);
      await browserStaffAuth().updateUser({ image: url });
      await invalidate('app:session');
      toast.success(m.account_photo_updated());
    } catch (failure) {
      error = toPresentedError(failure).message;
    } finally {
      busy = null;
    }
  }

  async function remove() {
    busy = 'remove';
    error = null;
    try {
      await browserStaffAuth().updateUser({ image: null });
      await invalidate('app:session');
      toast.success(m.account_photo_removed());
    } catch (failure) {
      error = toPresentedError(failure).message;
    } finally {
      busy = null;
    }
  }
</script>

<div class="flex items-center gap-4">
  <Avatar {name} src={cloudImage(image, 'avatar')} size="xl" />
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap gap-2">
      <FileButton
        accept="image/jpeg,image/png,image/webp"
        size="sm"
        disabled={busy !== null}
        aria-describedby="photo-hint"
        onSelect={pick}
      >
        <Icon name="upload" size={16} />
        {busy === 'upload'
          ? m.account_photo_uploading()
          : image
            ? m.account_photo_replace()
            : m.account_photo_upload()}
      </FileButton>
      {#if image}
        <Button variant="ghost" size="sm" loading={busy === 'remove'} onclick={remove}
          >{m.common_remove()}</Button
        >
      {/if}
    </div>
    {#if error}
      <p id="photo-hint" class="text-sm text-destructive" role="alert">{error}</p>
    {:else}
      <p id="photo-hint" class="text-sm text-muted-foreground">{m.account_photo_hint()}</p>
    {/if}
  </div>
</div>
