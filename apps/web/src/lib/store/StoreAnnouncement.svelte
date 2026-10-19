<script lang="ts">
  import { Icon, IconButton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { StorefrontTextTranslations } from '@ocopus/domain/browser';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { announcementCookieName, announcementDismissed, ownerText } from './announcement';

  /**
   * The owner's one announcement ("Live music Fri 8 pm"; plan §4.12, §7.1):
   * plain text on the `muted` surface with an info mark, an optional
   * "Details" link and a dismiss button. Dismissing remembers the text's id
   * in a cookie the server reads, so a dismissed strip is never rendered,
   * not even for a moment, on the next visit. Static content, so a labelled
   * region rather than a live region.
   */
  interface Props {
    announcement: {
      id: string;
      text: string;
      link: string | null;
      /** The owner's text in Hindi / Marathi (i18n PR 4). */
      translations?: StorefrontTextTranslations;
    } | null;
    slug: string;
    /** The id this device dismissed (the server read its cookie). */
    dismissed: string | null;
  }

  let { announcement, slug, dismissed }: Props = $props();

  let closed = $state<string | null>(null);
  const shown = $derived(
    announcement &&
      !announcementDismissed(announcement, dismissed ?? undefined) &&
      announcement.id !== closed
      ? announcement
      : null,
  );

  function dismiss() {
    if (!shown) return;
    const secure = location.protocol === 'https:' ? '; secure' : '';
    document.cookie = `${announcementCookieName(slug)}=${encodeURIComponent(shown.id)}; path=/; max-age=31536000; samesite=lax${secure}`;
    closed = shown.id;
  }
</script>

{#if shown}
  <section
    aria-label={m.store_announce_label()}
    class="mb-6 flex items-start gap-3 rounded-2xl bg-muted py-1.5 pr-1.5 pl-4 text-[0.9375rem]"
  >
    <Icon name="info" class="mt-2.5 text-muted-foreground" />
    <p class="min-w-0 flex-1 py-2 leading-6 text-pretty">
      {ownerText(shown.text, shown.translations, i18n.locale)}
      {#if shown.link}
        <a
          href={shown.link}
          target="_blank"
          rel="noopener noreferrer nofollow ugc"
          class="ml-1 font-medium whitespace-nowrap text-primary underline-offset-4 hover:underline"
          >{m.store_announce_details()}<span class="sr-only"> {m.store_link_new_tab()}</span></a
        >
      {/if}
    </p>
    <IconButton
      label={m.store_announce_dismiss()}
      icon="close"
      class="shrink-0 rounded-xl text-muted-foreground hover:bg-background/60 hover:text-foreground"
      onclick={dismiss}
    />
  </section>
{/if}
