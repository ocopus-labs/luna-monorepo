<script lang="ts">
  import { Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';

  /**
   * The email exactly as the server renders it, footer included (§5.7 step
   * 2): a sandboxed frame (no scripts, no same-origin) around the server's
   * HTML, under a mail-client style header. Staff can't remove the footer;
   * the preview shows it so they know it's there.
   */
  interface Props {
    html: string | null;
    subject: string;
    fromName: string;
    loading?: boolean;
  }
  let { html, subject, fromName, loading = false }: Props = $props();
</script>

<figure
  class="flex flex-col overflow-hidden rounded-xl border bg-card"
  aria-label={m.campaigns_preview_label()}
>
  <figcaption class="flex flex-col gap-0.5 border-b px-4 py-3">
    <span class="text-xs text-muted-foreground"
      ><RichText text={m.campaigns_preview_from({ name: slot('name') })}
        >{#snippet part()}<span class="text-foreground">{fromName}</span>{/snippet}</RichText
      ></span
    >
    <span class="truncate text-sm font-medium text-foreground"
      >{subject || m.campaigns_preview_no_subject()}</span
    >
  </figcaption>
  {#if html}
    <iframe
      title={m.campaigns_preview_label()}
      sandbox=""
      srcdoc={html}
      class="h-[30rem] w-full bg-muted"
      class:opacity-60={loading}
    ></iframe>
  {:else}
    <div class="flex flex-col gap-3 p-5" aria-busy="true">
      <Skeleton class="h-4 w-1/3" /><Skeleton class="h-4 w-full" /><Skeleton
        class="h-4 w-5/6"
      /><Skeleton class="mt-6 h-3 w-2/3" />
    </div>
  {/if}
</figure>
