<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { Field, Select } from '@ocopus/ui';
  import { fetchCustomerPlaces, type CustomerPlace } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import AccountOrdersList from '$lib/store/account/AccountOrdersList.svelte';
  import { storeClient } from '$lib/store/customer.svelte';

  /**
   * Your orders from every Luna business (CX3, plan §4.15), the live ones on
   * top; the business filter lives in the URL (`?business=<slug>`) so a
   * filtered list can be shared with yourself or reloaded.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  let places = $state<CustomerPlace[]>([]);
  let placesFailed = $state(false);

  onMount(() => {
    fetchCustomerPlaces(storeClient())
      .then((p) => (places = p))
      .catch(() => (placesFailed = true));
  });

  const business = $derived(page.url.searchParams.get('business') || null);
  const options = $derived([
    { value: '', label: m.store_acct_all_places() },
    ...places.map((p) => ({ value: p.slug, label: p.name })),
    // A filter from a link to a place the list hasn't loaded (yet).
    ...(business && !places.some((p) => p.slug === business) ? [{ value: business, label: business }] : []),
  ]);

  function choose(slug: string) {
    const url = new URL(page.url);
    if (slug) url.searchParams.set('business', slug);
    else url.searchParams.delete('business');
    void goto(`${url.pathname}${url.search}`, { replaceState: true, keepFocus: true, noScroll: true });
  }
</script>

<svelte:head><title>{m.store_acct_title({ section: m.store_account_orders(), name: appName })}</title></svelte:head>

<div class="flex flex-wrap items-end justify-between gap-4">
  <h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">
    {m.store_account_orders()}
  </h1>
  {#if places.length > 1 || business || placesFailed}
    <Field.Root class="w-full sm:w-64">
      <Field.Label class="sr-only">{m.store_acct_filter_place()}</Field.Label>
      <Select value={business ?? ''} {options} onValueChange={choose} />
    </Field.Root>
  {/if}
</div>

<div class="mt-6">
  <AccountOrdersList
    {business}
    showBusiness={!business}
    groupLevel={2}
    empty={{ text: m.store_acct_orders_empty(), action: { label: m.store_acct_find_place(), href: storePath('/hub') } }}
  />
</div>
