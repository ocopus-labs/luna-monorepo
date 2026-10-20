<script lang="ts">
  import type { PublicStorefront } from '@ocopus/client-core';
  import { Button, Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { customer } from './customer.svelte';
  import { guestAnalytics } from './guest-analytics.svelte';
  import { EXTERNAL_REL } from './social';
  import StoreSocialLinks from './StoreSocialLinks.svelte';

  /**
   * The store footer: account entry, the owner's extra links, address and
   * social marks (once Guest pages is set up; plan §7.1), and our name once,
   * small (brief §3.4). With a `slug` (the guest pages, not the staff
   * preview), the usage statistics question while this device hasn't
   * answered it (PostHog plan PR 5), its code loaded only then.
   */
  interface Props {
    name: string;
    /** The business slug: the analytics question links to its notice. */
    slug?: string;
    accountHref?: string;
    signedIn?: boolean;
    storefront?: PublicStorefront;
    /** The links, address and social marks (off on the home, which shows them above). */
    details?: boolean;
  }

  let { name, slug, accountHref, signedIn = false, storefront, details = true }: Props = $props();

  // Latched after hydration (the choice is in localStorage, never on the
  // server), so the answer line stays where the question was.
  let ask = $state(false);
  $effect(() => {
    if (slug && guestAnalytics.asking) ask = true;
  });

  const sf = $derived(details && storefront?.configured ? storefront : null);
  const linkIcon = { menu: 'menu', booking: 'date', other: 'link' } as const;
</script>

<footer
  class="mt-10 flex flex-col items-start gap-3 border-t border-border pt-6 text-sm text-muted-foreground"
>
  {#if accountHref}
    {#if signedIn}
      <Button variant="link" class="h-11 px-0" href={accountHref}>
        {m.store_footer_account()}
      </Button>
    {:else}
      <Button variant="link" class="h-11 px-0" onclick={() => (customer.signInOpen = true)}>
        {m.store_footer_sign_in()}
      </Button>
    {/if}
  {/if}
  {#if sf && sf.links.length > 0}
    <ul class="flex flex-col">
      {#each sf.links as l (l.url)}
        <li>
          <a
            href={l.url}
            target="_blank"
            rel={EXTERNAL_REL}
            class="inline-flex min-h-11 items-center gap-2.5 font-medium text-foreground underline-offset-4 hover:underline"
          >
            <Icon name={linkIcon[l.kind]} class="text-muted-foreground" />
            {l.label}
            <Icon name="arrow-up-right" size={16} class="text-muted-foreground" />
            <span class="sr-only">{m.store_link_new_tab()}</span>
          </a>
        </li>
      {/each}
    </ul>
  {/if}
  {#if sf?.contact.address}
    <p class="leading-6 text-pretty">{sf.contact.address}</p>
  {/if}
  {#if sf && sf.social.length > 0}
    <StoreSocialLinks links={sf.social} label={m.store_social_title({ name })} />
  {/if}
  {#if ask && slug}
    {#await import('./GuestAnalyticsPrompt.svelte') then { default: GuestAnalyticsPrompt }}
      <GuestAnalyticsPrompt {slug} class="max-w-md" />
    {/await}
  {/if}
  <p>
    {name}{storefront?.poweredBy === false
      ? ''
      : ` · ${m.store_powered_by({ app: publicEnv().PUBLIC_APP_NAME })}`} ·
    <a class="underline-offset-4 hover:underline" href="/credits">{m.store_credits()}</a>
  </p>
</footer>
