<script lang="ts">
  import { goto } from '$app/navigation';
  import { Button, Icon, SegmentedControl, Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { storePath } from '$lib/guest-host';
  import StoreHeader from '$lib/store/StoreHeader.svelte';
  import LiveOrderPill from '$lib/store/LiveOrderPill.svelte';
  import AccountOrdersList from '$lib/store/account/AccountOrdersList.svelte';
  import AccountProfile from '$lib/store/account/AccountProfile.svelte';
  import { ACCOUNT_SECTIONS } from '$lib/store/account/nav';
  import { businessPaths, guestBusiness } from '$lib/store/business.svelte';
  import { customer, signOutCustomer } from '$lib/store/customer.svelte';

  /**
   * `/<slug>/account` (CX3, plan §4.2): the one Luna account, seen from this
   * business. Its header, your orders here first (or from everywhere), and
   * the rest of the account (addresses, points, notifications, privacy) one
   * tap away at `/account`. Works whether or not the business takes orders
   * online. Signed out: what the account is for, and sign-in in place.
   */
  const business = guestBusiness();
  const home = $derived(business.home);
  const paths = $derived(businessPaths(business.slug));

  let tab = $state<'here' | 'all'>('here');

  async function signOut() {
    await signOutCustomer();
    await goto(paths.landing);
  }
</script>

<svelte:head>
  <title>{m.store_account_title({ name: home.business.name })}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<div class="min-h-dvh bg-background">
  <StoreHeader
    name={home.business.name}
    logo={home.business.logo}
    back={{ href: paths.landing, label: m.store_back_to({ name: home.business.name }) }}
    subtitle={m.store_account_subtitle()}
  />

  <main class="mx-auto flex w-full max-w-[44rem] flex-col px-5 pt-6 pb-28">
    {#if !customer.resolved}
      <div class="flex flex-col gap-5" aria-busy="true">
        <div class="flex items-center gap-4">
          <Skeleton class="size-12 rounded-full" />
          <div class="flex flex-1 flex-col gap-2"><Skeleton class="h-5 w-40" /><Skeleton class="h-4 w-56" /></div>
        </div>
        <div class="mt-3 flex items-center justify-between"><Skeleton class="h-6 w-28" /><Skeleton class="h-11 w-48 rounded-xl" /></div>
        <ul class="divide-y divide-border" aria-hidden="true">
          {#each [0, 1, 2] as i (i)}
            <li class="flex items-center gap-4 py-3.5">
              <div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-44" /><Skeleton class="h-3.5 w-32" /></div>
              <Skeleton class="h-4 w-16" />
            </li>
          {/each}
        </ul>
      </div>
    {:else if !customer.user}
      <section aria-labelledby="scoped-signed-out" class="py-2">
        <h2 id="scoped-signed-out" class="text-lg font-semibold">{m.store_acct_scoped_signed_out_title()}</h2>
        <p class="mt-1 text-[0.9375rem] leading-6 text-muted-foreground">
          {m.store_acct_scoped_signed_out_body({ name: home.business.name })}
        </p>
        <Button size="lg" class="mt-5 rounded-full" onclick={() => (customer.signInOpen = true)}>
          {m.store_account_sign_in()}
        </Button>
      </section>
    {:else}
      <AccountProfile compact />

      <section class="mt-8" aria-labelledby="scoped-orders">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 id="scoped-orders" class="text-lg font-semibold">{m.store_account_orders()}</h2>
          <SegmentedControl
            value={tab}
            size="touch"
            options={[
              { value: 'here', label: m.store_account_this_restaurant() },
              { value: 'all', label: m.common_all() },
            ]}
            onValueChange={(v) => (tab = v as 'here' | 'all')}
          />
        </div>
        <div class="mt-3">
          <AccountOrdersList
            business={tab === 'here' ? business.slug : null}
            showBusiness={tab === 'all'}
            empty={{
              text: m.store_account_no_orders(),
              action: home.ordering.enabled ? { label: m.store_home_order(), href: paths.order } : { label: m.store_home_menu(), href: paths.menu },
            }}
          />
        </div>
      </section>

      <section class="mt-10" aria-labelledby="scoped-more">
        <h2 id="scoped-more" class="text-lg font-semibold">{m.store_acct_more_title()}</h2>
        <ul class="mt-2 divide-y divide-border border-t border-border">
          {#each ACCOUNT_SECTIONS.filter((s) => s.id !== 'orders' && s.id !== 'profile') as s (s.id)}
            <li>
              <a
                href={storePath(s.path)}
                class="-mx-2 flex min-h-16 items-center gap-4 rounded-2xl px-2 py-3 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Icon name={s.icon} size={24} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1">
                  <span class="block font-medium">{s.label()}</span>
                  <span class="block truncate text-sm text-muted-foreground">{s.hint()}</span>
                </span>
                <Icon name="chevron-right" size={20} class="shrink-0 text-muted-foreground" />
              </a>
            </li>
          {/each}
        </ul>
      </section>

      <Button variant="outline" size="lg" class="mt-8 self-start rounded-full" onclick={signOut}>
        <Icon name="logout" size={20} />
        {m.store_account_sign_out()}
      </Button>
    {/if}
  </main>

  <LiveOrderPill floating />
</div>
