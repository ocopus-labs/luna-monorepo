<script lang="ts">
  import { page } from '$app/state';
  import { hostConfig } from '$lib/host-config';
  import { guestLink, resolveHost } from '$lib/hosts';

  /**
   * A business page's `<head>` (CX2, consumer-pages-plan v2 §5.1): title,
   * description, the canonical guest link, share tags (WhatsApp, Facebook,
   * X) and, on the home, the business as schema.org data. Only the public
   * pages (`/<slug>`, its menu and dishes) are indexable, and only on the
   * guest host: the same page on the app host or a single origin points at
   * its guest link and stays out of search. The owner's text only ever goes
   * into attribute values or the JSON block (escaped below).
   */
  interface Props {
    title: string;
    /** The share card's title (the business name on its own pages), else `title`. */
    shareTitle?: string;
    description: string;
    /** The route path this page is canonically at (`/order-online/<slug>/menu`). */
    canonical: string;
    /** May search engines list it (on the guest host)? */
    indexable?: boolean;
    image?: string | null;
    /** The image is a 1200×630 share crop. */
    largeImage?: boolean;
    /** schema.org JSON-LD (never a rating). */
    jsonLd?: Record<string, unknown> | null;
  }

  let {
    title,
    shareTitle,
    description,
    canonical,
    indexable = false,
    image = null,
    largeImage = false,
    jsonLd = null,
  }: Props = $props();

  const href = $derived(guestLink(canonical, hostConfig(), page.url.origin));
  const onGuest = $derived(resolveHost(page.url, hostConfig()).kind === 'guest');
  const robots = $derived(indexable && onGuest ? 'index, follow, max-image-preview:large' : 'noindex');
  // Split so the component's own parser never sees a script tag here.
  const LD_OPEN = '<' + 'script type="application/ld+json">';
  const LD_CLOSE = '</' + 'script>';
  // Every "<" in the JSON is escaped, so nothing in it can end the block.
  const ld = $derived(
    jsonLd ? `${LD_OPEN}${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}${LD_CLOSE}` : '',
  );
</script>

<svelte:head>
  <title>{title}</title>
  <meta name="description" content={description} />
  <meta name="robots" content={robots} />
  <link rel="canonical" href={href} />
  <meta property="og:type" content="website" />
  <meta property="og:title" content={shareTitle ?? title} />
  <meta property="og:description" content={description} />
  <meta property="og:url" content={href} />
  {#if image}
    <meta property="og:image" content={image} />
    {#if largeImage}
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
    {/if}
  {/if}
  <meta name="twitter:card" content={image && largeImage ? 'summary_large_image' : 'summary'} />
  {#if ld}
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- JSON we built, every "<" escaped -->
    {@html ld}
  {/if}
</svelte:head>
