<script lang="ts">
  import { BRAND } from '@ocopus/brand';
  import { GUEST_NOTICE_VERSION } from '@ocopus/domain/browser';
  import { EmptyState, ErrorState } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import type { PageProps } from './$types';

  /**
   * The per-restaurant guest notice (compliance PR-5, DPDP s.5 / Rule 3).
   * The restaurant is the data fiduciary for its guests; we run the software
   * for it as its processor. Plain words, one page, nothing to click through.
   */
  let { data }: PageProps = $props();
  const product = publicEnv().PUBLIC_APP_NAME;
  const notice = $derived(data.notice);
  const name = $derived(notice?.business.name ?? 'This restaurant');
  const uses = $derived(new Set(notice?.uses ?? []));

  const collects = $derived(
    [
      'Your name and mobile number, when you order at a table, order online, join the waitlist or book a table.',
      uses.has('online') ? 'Your delivery address and email, when you order online.' : null,
      'What you ordered, what you paid and how, and any note you add.',
      uses.has('loyalty') ? 'Your points, if the restaurant runs a loyalty programme.' : null,
    ].filter((v): v is string => v !== null),
  );

  const link = 'font-medium text-foreground underline underline-offset-2 hover:text-primary';
  const telHref = (phone: string) => `tel:${phone.replace(/[^+\d]/g, '')}`;
</script>

<svelte:head>
  <title>Privacy · {name}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main class="mx-auto flex min-h-dvh w-full max-w-[40rem] flex-col px-5 py-10">
  {#if !notice && data.state === 'unreachable'}
    <ErrorState
      level={2}
      title="We couldn’t load this page"
      message="Check your connection and try again."
      onRetry={() => invalidateAll()}
    />
  {:else if !notice}
    <EmptyState
      title="We couldn’t find this restaurant"
      description="Check the link, or ask the staff for their privacy contact."
    />
  {:else}
    <header class="flex flex-col gap-2 border-b border-border pb-6">
      <p class="text-sm text-muted-foreground">Guest privacy notice</p>
      <h1 class="font-heading text-2xl font-semibold tracking-tight text-foreground">
        Privacy at {name}
      </h1>
      <p class="text-sm leading-6 text-pretty text-muted-foreground">
        {name}{notice.business.locality ? ` (${notice.business.locality})` : ''} uses {product} to take
        orders and bookings. {name} decides how your details are used and is responsible for them. {BRAND.company},
        which makes {product}, handles them only on {name}’s instructions.
      </p>
    </header>

    <div class="flex flex-col divide-y divide-border">
      <section class="flex flex-col gap-2 py-6" aria-labelledby="what">
        <h2 id="what" class="text-base font-semibold text-foreground">What {name} collects</h2>
        <ul class="flex list-disc flex-col gap-1.5 pl-5 text-sm leading-6 text-muted-foreground">
          {#each collects as item (item)}<li>{item}</li>{/each}
        </ul>
      </section>

      <section class="flex flex-col gap-2 py-6" aria-labelledby="why">
        <h2 id="why" class="text-base font-semibold text-foreground">Why</h2>
        <p class="text-sm leading-6 text-muted-foreground">
          To prepare and serve or deliver your order, reach you about it, keep your place or
          booking, send your bill, and keep the tax records the law requires.
          {#if uses.has('campaigns')}
            Offers by email go only to guests who agreed, and every one has an unsubscribe link.
          {/if}
        </p>
      </section>

      <section class="flex flex-col gap-2 py-6" aria-labelledby="how-long">
        <h2 id="how-long" class="text-base font-semibold text-foreground">How long</h2>
        <p class="text-sm leading-6 text-muted-foreground">
          Waitlist and booking contact details are kept for up to 180 days after your visit, and
          contact details on orders for up to 3 years; the invoice itself is kept for 8 years, as
          tax law requires. (Automatic removal on this schedule is being put in place.)
        </p>
      </section>

      <section class="flex flex-col gap-2 py-6" aria-labelledby="rights">
        <h2 id="rights" class="text-base font-semibold text-foreground">Your rights</h2>
        <p class="text-sm leading-6 text-muted-foreground">
          You can ask {name} to show you, correct or erase your details, to stop sending you offers, or
          to let someone you name act for you. If you are not satisfied with the answer, you can complain
          to the Data Protection Board of India.
        </p>
      </section>

      <section
        id="contact"
        class="flex scroll-mt-6 flex-col gap-2 py-6"
        aria-labelledby="contact-title"
      >
        <h2 id="contact-title" class="text-base font-semibold text-foreground">Contact {name}</h2>
        {#if notice.contact.email || notice.contact.phone}
          <ul class="flex flex-col gap-1 text-sm leading-6 text-muted-foreground">
            {#if notice.contact.email}
              <li>
                Email <a class={link} href={`mailto:${notice.contact.email}`}
                  >{notice.contact.email}</a
                >
              </li>
            {/if}
            {#if notice.contact.phone}
              <li>
                Phone <a class={link} href={telHref(notice.contact.phone)}>{notice.contact.phone}</a
                >
              </li>
            {/if}
          </ul>
        {:else}
          <p class="text-sm leading-6 text-muted-foreground">
            Ask the staff at {name}. They can export or erase your record on request.
          </p>
        {/if}
        <p class="text-sm leading-6 text-muted-foreground">
          Or send your request in writing with
          <a
            class={link}
            href={`/privacy/request?restaurant=${encodeURIComponent(page.params.slug ?? '')}`}
            >this form</a
          >: we check your email address, pass it to {name} and make sure it answers in time.
        </p>
        {#if notice.noticeUrl}
          <p class="text-sm leading-6 text-muted-foreground">
            {name} has its own privacy notice:
            <a class={link} href={notice.noticeUrl} rel="noopener noreferrer" target="_blank"
              >read it</a
            >.
          </p>
        {/if}
      </section>

      <section class="flex flex-col gap-2 py-6" aria-labelledby="software">
        <h2 id="software" class="text-base font-semibold text-foreground">About the software</h2>
        <p class="text-sm leading-6 text-muted-foreground">
          How {product} keeps your details safe, and the services it uses to run, are in the
          <a class={link} href="/privacy">{product} privacy notice</a>. This notice is available in
          Hindi on request: ask {name}, or ask us for any other language in the Eighth Schedule to
          the Constitution.
        </p>
      </section>
    </div>

    <p class="mt-auto pt-6 text-xs text-muted-foreground">
      Guest notice version {GUEST_NOTICE_VERSION}
    </p>
  {/if}
</main>
