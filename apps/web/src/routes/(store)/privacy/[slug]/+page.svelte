<script lang="ts">
  import { BRAND } from '@ocopus/brand';
  import { GUEST_NOTICE_VERSION, RETENTION } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import HubLink from '$lib/store/HubLink.svelte';
  import { EmptyState, ErrorState } from '@ocopus/ui';
  import { formatPhone } from '@ocopus/client-core';
  import { invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { guestAnalytics } from '$lib/store/guest-analytics.svelte';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import type { PageProps } from './$types';

  /**
   * The per-restaurant guest notice (compliance PR-5, DPDP s.5 / Rule 3).
   * The restaurant is the data fiduciary for its guests; we run the software
   * for it as its processor. Plain words, one page, nothing to click through.
   * Offered in English, Hindi and Marathi (DPDP ss.5(3), 6(3): English or an
   * Eighth Schedule language); hi/mr need a professional translator's review.
   * `#analytics` (notice 1.1) is ours, not the restaurant's: the usage
   * statistics the guest pages count, linked from the analytics prompt.
   * `#reviews` and `#delivery` (notice 1.2, CX8): what a review shares and
   * what a delivery shares with the rider.
   */
  let { data }: PageProps = $props();
  const product = publicEnv().PUBLIC_APP_NAME;
  // Only once the guest gate is configured (a key is set), after hydration.
  let analyticsOn = $state(false);
  $effect(() => {
    if (guestAnalytics.enabled) analyticsOn = true;
  });
  const notice = $derived(data.notice);
  const name = $derived(notice?.business.name ?? m.store_notice_this_restaurant());
  const uses = $derived(new Set(notice?.uses ?? []));

  const collects = $derived(
    [
      m.store_privacy_collect_contact(),
      uses.has('online') ? m.store_privacy_collect_online() : null,
      m.store_privacy_collect_order(),
      uses.has('loyalty') ? m.store_privacy_collect_loyalty() : null,
    ].filter((v) => v !== null),
  );

  const link = 'font-medium text-foreground underline underline-offset-2 hover:text-primary';
  const telHref = (phone: string) => `tel:${phone.replace(/[^+\d]/g, '')}`;
</script>

<svelte:head>
  <title>{m.store_privacy_title({ name })}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main class="mx-auto flex min-h-dvh w-full max-w-[40rem] flex-col px-5 py-10">
  {#if !notice && data.state === 'unreachable'}
    <ErrorState
      level={2}
      title={m.store_privacy_load_failed()}
      message={m.store_check_connection()}
      onRetry={() => invalidateAll()}
    />
  {:else if !notice}
    <EmptyState
      title={m.store_unavailable_not_found_title()}
      description={m.store_privacy_not_found_body()}
    >
      {#snippet actions()}<HubLink />{/snippet}
    </EmptyState>
  {:else}
    <header class="flex flex-col gap-2 border-b border-border pb-6">
      <p class="text-sm text-muted-foreground">{m.store_privacy_eyebrow()}</p>
      <h1 class="font-heading text-2xl font-semibold tracking-tight text-foreground">
        {m.store_privacy_heading({ name })}
      </h1>
      <p class="text-sm leading-6 text-pretty text-muted-foreground">
        {m.store_privacy_intro({
          name: notice.business.locality
            ? m.store_privacy_name_locality({ name, locality: notice.business.locality })
            : name,
          product,
          company: BRAND.company,
        })}
      </p>
    </header>

    <div class="flex flex-col divide-y divide-border">
      <section class="flex flex-col gap-2 py-6" aria-labelledby="what">
        <h2 id="what" class="text-base font-semibold text-foreground">
          {m.store_privacy_what({ name })}
        </h2>
        <ul class="flex list-disc flex-col gap-1.5 pl-5 text-sm leading-6 text-muted-foreground">
          {#each collects as item (item)}<li>{item}</li>{/each}
        </ul>
      </section>

      <section class="flex flex-col gap-2 py-6" aria-labelledby="why">
        <h2 id="why" class="text-base font-semibold text-foreground">{m.store_privacy_why()}</h2>
        <p class="text-sm leading-6 text-muted-foreground">
          {m.store_privacy_why_body()}
          {#if uses.has('campaigns')}
            {m.store_privacy_why_campaigns()}
          {/if}
        </p>
      </section>

      {#if uses.has('reviews')}
        <!-- Notice 1.2 (CX8): what is public and what stays with the restaurant. -->
        <section id="reviews" class="flex scroll-mt-6 flex-col gap-2 py-6" aria-labelledby="reviews-title">
          <h2 id="reviews-title" class="text-base font-semibold text-foreground">
            {m.store_privacy_reviews()}
          </h2>
          <p class="text-sm leading-6 text-muted-foreground">
            {m.store_privacy_reviews_body({ name, years: String(RETENTION.guestReviewYears) })}
          </p>
        </section>
      {/if}

      {#if uses.has('delivery')}
        <!-- Notice 1.2 (CX8): the rider gets the drop details; the guest sees the rider only roughly. -->
        <section id="delivery" class="flex scroll-mt-6 flex-col gap-2 py-6" aria-labelledby="delivery-title">
          <h2 id="delivery-title" class="text-base font-semibold text-foreground">
            {m.store_privacy_delivery()}
          </h2>
          <p class="text-sm leading-6 text-muted-foreground">
            {m.store_privacy_delivery_body()}
          </p>
        </section>
      {/if}

      {#if uses.has('notifications')}
        <!-- Notice 1.3 (CX10): order and booking updates; browser notifications only once turned on. -->
        <section id="notifications" class="flex scroll-mt-6 flex-col gap-2 py-6" aria-labelledby="notifications-title">
          <h2 id="notifications-title" class="text-base font-semibold text-foreground">
            {m.store_privacy_notifications()}
          </h2>
          <p class="text-sm leading-6 text-muted-foreground">
            {m.store_privacy_notifications_body({
              name,
              product,
              idle: String(RETENTION.guestPushIdleDays),
              ended: String(RETENTION.guestPushOrderEndDays),
            })}
          </p>
        </section>
      {/if}

      <section class="flex flex-col gap-2 py-6" aria-labelledby="how-long">
        <h2 id="how-long" class="text-base font-semibold text-foreground">
          {m.store_privacy_how_long()}
        </h2>
        <p class="text-sm leading-6 text-muted-foreground">
          {m.store_privacy_how_long_body()}
        </p>
      </section>

      <section class="flex flex-col gap-2 py-6" aria-labelledby="rights">
        <h2 id="rights" class="text-base font-semibold text-foreground">
          {m.store_privacy_rights()}
        </h2>
        <p class="text-sm leading-6 text-muted-foreground">
          {m.store_privacy_rights_body({ name })}
        </p>
      </section>

      <section
        id="contact"
        class="flex scroll-mt-6 flex-col gap-2 py-6"
        aria-labelledby="contact-title"
      >
        <h2 id="contact-title" class="text-base font-semibold text-foreground">
          {m.store_privacy_contact({ name })}
        </h2>
        {#if notice.contact.email || notice.contact.phone}
          <ul class="flex flex-col gap-1 text-sm leading-6 text-muted-foreground">
            {#if notice.contact.email}
              {@const email = notice.contact.email}
              <li>
                <RichText text={m.store_privacy_email({ email: slot('email') })}>
                  {#snippet part()}<a class={link} href={`mailto:${email}`}>{email}</a>{/snippet}
                </RichText>
              </li>
            {/if}
            {#if notice.contact.phone}
              {@const phone = notice.contact.phone}
              <li>
                <RichText text={m.store_privacy_phone({ phone: slot('phone') })}>
                  {#snippet part()}<a class={link} href={telHref(phone)}>{formatPhone(phone)}</a>{/snippet}
                </RichText>
              </li>
            {/if}
          </ul>
        {:else}
          <p class="text-sm leading-6 text-muted-foreground">
            {m.store_privacy_ask_staff({ name })}
          </p>
        {/if}
        <p class="text-sm leading-6 text-muted-foreground">
          <RichText text={m.store_privacy_form({ form: slot('form'), name })}>
            {#snippet part()}<a
                class={link}
                href={`/privacy/request?restaurant=${encodeURIComponent(page.params.slug ?? '')}`}
                >{m.store_privacy_form_link()}</a
              >{/snippet}
          </RichText>
        </p>
        {#if notice.noticeUrl}
          {@const own = notice.noticeUrl}
          <p class="text-sm leading-6 text-muted-foreground">
            <RichText text={m.store_privacy_own_notice({ name, link: slot('link') })}>
              {#snippet part()}<a class={link} href={own} rel="noopener noreferrer" target="_blank"
                  >{m.store_privacy_read_it()}</a
                >{/snippet}
            </RichText>
          </p>
        {/if}
      </section>

      <section
        id="analytics"
        class="flex scroll-mt-6 flex-col gap-2 py-6"
        aria-labelledby="analytics-title"
      >
        <h2 id="analytics-title" class="text-base font-semibold text-foreground">
          {m.store_privacy_analytics()}
        </h2>
        <p class="text-sm leading-6 text-muted-foreground">
          {m.store_privacy_analytics_body({ company: BRAND.company, name })}
        </p>
        <p class="text-sm leading-6 text-muted-foreground">
          {m.store_privacy_analytics_allowed({
            eventDays: String(RETENTION.productAnalyticsEventDays),
            recordingDays: String(RETENTION.sessionRecordingDays),
          })}
        </p>
        {#if analyticsOn && notice}
          <!-- Change the choice at any time (PostHog plan PR 5). -->
          {#await import('$lib/store/GuestAnalyticsPrompt.svelte') then { default: GuestAnalyticsPrompt }}
            <GuestAnalyticsPrompt slug={page.params.slug ?? ''} variant="settings" class="pt-2" />
          {/await}
        {/if}
      </section>

      <section class="flex flex-col gap-2 py-6" aria-labelledby="software">
        <h2 id="software" class="text-base font-semibold text-foreground">
          {m.store_privacy_software()}
        </h2>
        <p class="text-sm leading-6 text-muted-foreground">
          <RichText text={m.store_privacy_software_body({ product, name, link: slot('link') })}>
            {#snippet part()}<a class={link} href="/privacy"
                >{m.store_privacy_software_link({ product })}</a
              >{/snippet}
          </RichText>
        </p>
      </section>
    </div>

    <p class="mt-auto pt-6 text-xs text-muted-foreground">
      {m.store_privacy_version({ version: GUEST_NOTICE_VERSION })}
    </p>
  {/if}
</main>
