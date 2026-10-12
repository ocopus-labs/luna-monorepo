<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import { whatsappSegments } from './present';

  /**
   * The WhatsApp summary as it lands on a phone (§1.8 preview): the message
   * in a chat bubble on a plain screen, the footer line, the time it arrives
   * and the "Open dashboard" button under it. Deliberately unbranded (no
   * WhatsApp colours or marks): it shows the words, not the app.
   */
  interface Props {
    /** The server's rendered text (body, blank line, footer). */
    text: string;
    button: string;
    /** `9:00 am`. */
    time: string;
    sender: string;
  }

  let { text, button, time, sender }: Props = $props();

  const parts = $derived.by(() => {
    const footerAt = text.lastIndexOf('\n\n');
    return footerAt > 0
      ? { body: text.slice(0, footerAt), footer: text.slice(footerAt + 2) }
      : { body: text, footer: '' };
  });
  const lines = $derived(parts.body.split('\n'));
</script>

<div class="rounded-2xl bg-muted px-3 py-4 sm:px-5" data-message-preview>
  <p class="mb-3 text-center text-xs text-muted-foreground">{sender}</p>
  <div
    class="mr-auto w-full max-w-[23rem] overflow-hidden rounded-2xl rounded-tl-md border bg-card text-card-foreground shadow-xs"
  >
    <div class="px-3.5 pt-3 pb-2 text-sm leading-6">
      {#each lines as line, i (i)}
        {#if line === ''}
          <div class="h-3" aria-hidden="true"></div>
        {:else}
          <p class="wrap-break-word">
            {#each whatsappSegments(line) as seg, j (j)}
              {#if seg.bold}<strong class="font-semibold">{seg.text}</strong>{:else}{seg.text}{/if}
            {/each}
          </p>
        {/if}
      {/each}
      {#if parts.footer}
        <p class="mt-2 text-xs text-muted-foreground">{parts.footer}</p>
      {/if}
      <p class="mt-1 text-right text-[11px] text-muted-foreground tabular-nums">{time}</p>
    </div>
    <div
      class="flex items-center justify-center gap-1.5 border-t px-3 py-2.5 text-sm font-medium text-primary"
    >
      <Icon name="arrow-up-right" size={16} />
      <span>{button}</span>
    </div>
  </div>
</div>
