<script lang="ts">
  import type { Snippet } from 'svelte';
  import { page } from '$app/state';
  import { Button, Icon, Skeleton, cn } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import GuestAppHeader from '$lib/store/GuestAppHeader.svelte';
  import GuestSession from '$lib/store/GuestSession.svelte';
  import LiveOrderPill from '$lib/store/LiveOrderPill.svelte';
  import { customer } from '$lib/store/customer.svelte';
  import { ACCOUNT_SECTIONS, sectionOf } from '$lib/store/account/nav';

  /**
   * One account for every Luna business (CX3, consumer-pages-plan v2 §4.2,
   * §5.2): Luna's own light header, a left rail of the sub-pages from 768 px
   * (rows on the overview on phones, with a way back on each sub-page), and
   * the sign-in gate in place: signed out, the page says what the account is
   * for and opens sign-in; it never bounces elsewhere.
   */
  let { children }: { children: Snippet } = $props();

  const current = $derived(sectionOf(page.url.pathname));
  const onOverview = $derived(current.id === 'profile');
  // A page below a section (`/account/rewards/<slug>`) has its own way back.
  const onSectionRoot = $derived(page.url.pathname.replace(/\/$/, '') === current.path);
  const appName = publicEnv().PUBLIC_APP_NAME;
</script>

<svelte:head>
  <meta name="robots" content="noindex" />
</svelte:head>

<div class="min-h-dvh bg-background text-foreground">
  <GuestAppHeader />

  <div class="mx-auto flex w-full max-w-6xl gap-12 px-5 pt-6 pb-28 md:pt-10">
    <nav aria-label={m.store_account_open()} class="hidden w-56 shrink-0 md:block">
      <ul class="sticky top-24 flex flex-col gap-1">
        {#each ACCOUNT_SECTIONS as s (s.id)}
          {@const active = s.id === current.id}
          <li>
            <a
              href={s.path}
              aria-current={active ? 'page' : undefined}
              class={cn(
                'flex min-h-11 items-center gap-3 rounded-xl px-3 text-[0.9375rem] font-medium focus-visible:outline-2 focus-visible:outline-ring',
                active ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <Icon name={s.icon} size={20} />
              {s.label()}
            </a>
          </li>
        {/each}
      </ul>
    </nav>

    <main class="min-w-0 flex-1 md:max-w-[44rem]">
      {#if !onOverview && onSectionRoot}
        <!-- Phones: back to the account's list of pages. -->
        <a
          href="/account"
          class="-ml-2 mb-2 inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-muted-foreground hover:text-foreground md:hidden"
        >
          <Icon name="arrow-left" size={20} />
          {m.store_account_open()}
        </a>
      {/if}

      {#if !customer.resolved}
        <div class="flex flex-col gap-4" aria-busy="true">
          <Skeleton class="h-9 w-56" />
          <Skeleton class="h-4 w-72" />
          <div class="mt-4 flex flex-col gap-3">
            {#each [0, 1, 2] as i (i)}<Skeleton class="h-14 w-full rounded-2xl" />{/each}
          </div>
        </div>
      {:else if !customer.user}
        <section class="max-w-[32rem]" aria-labelledby="acct-signed-out">
          <h1 id="acct-signed-out" class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">
            {current.id === 'profile' ? m.store_account_open() : current.label()}
          </h1>
          <p class="mt-2 text-[0.9375rem] leading-6 text-muted-foreground">
            {m.store_acct_signed_out_body({ name: appName })}
          </p>
          <Button size="lg" class="mt-6 rounded-full" onclick={() => (customer.signInOpen = true)}>
            {m.store_account_sign_in()}
          </Button>
        </section>
      {:else}
        {@render children()}
      {/if}
    </main>
  </div>

  <LiveOrderPill floating />
</div>

<GuestSession />
