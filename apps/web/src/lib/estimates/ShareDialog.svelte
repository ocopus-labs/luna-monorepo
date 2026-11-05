<script lang="ts">
  import type { EstimateShare } from '@ocopus/client-core';
  import { Button, CopyButton, Dialog, Field, Icon, Input } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * RX-70: the estimate's public link once made: copy it, send it on
   * WhatsApp (the customer picks the chat: we never put their number in the
   * link), or the device's share sheet. The link works until 30 days after
   * the validity date; sharing again replaces it.
   */
  interface Props {
    open: boolean;
    share: EstimateShare | null;
  }
  let { open = $bindable(false), share }: Props = $props();
  const whatsapp = $derived(share ? `https://wa.me/?text=${encodeURIComponent(share.text)}` : '');
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  async function nativeShare() {
    if (!share) return;
    try {
      await navigator.share({ text: share.text, url: share.url });
    } catch {
      /* dismissed */
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg" data-estimate-share>
    <Dialog.Header>
      <Dialog.Title>{m.orders_est_share_title()}</Dialog.Title>
      <Dialog.Description>{m.orders_est_share_desc()}</Dialog.Description>
    </Dialog.Header>
    {#if share}
      <div class="flex flex-col gap-4">
        <Field.Root>
          <Field.Label>{m.orders_est_share_link()}</Field.Label>
          <div class="flex gap-2">
            <Input value={share.url} readonly class="flex-1" data-share-url />
            <CopyButton value={share.url} label={m.orders_est_share_copy()} />
          </div>
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.orders_est_share_message()}</Field.Label>
          <p class="rounded-md bg-muted p-3 text-sm text-foreground" data-share-text>
            {share.text}
          </p>
        </Field.Root>
      </div>
    {/if}
    <Dialog.Footer>
      {#if canNativeShare}
        <Button variant="outline" onclick={nativeShare}
          ><Icon name="share" size={16} />{m.orders_est_share_more()}</Button
        >
      {/if}
      <Button href={whatsapp} target="_blank" rel="noopener" data-share-whatsapp>
        <Icon name="share" size={16} />{m.orders_est_share_whatsapp()}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
