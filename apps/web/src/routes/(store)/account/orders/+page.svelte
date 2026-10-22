<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { Field, SegmentedControl, Select } from '@ocopus/ui';
  import {
    accountOrderFilter,
    fetchCustomerPlaces,
    type AccountOrderFilter,
    type CustomerPlace,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import AccountOrdersList from '$lib/store/account/AccountOrdersList.svelte';
  import { storeClient } from '$lib/store/customer.svelte';

  /**
   * Your orders from every Luna business (CX3, plan §4.15), the live ones on
   * top. The filters live in the URL (`?business=<slug>&status=<state>`, CX4
   * added the state: active, completed, cancelled), so a filtered list
   * survives a reload or the back button.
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

  const status = $derived(accountOrderFilter(page.url.searchParams.get('status')));
  const statusOptions = $derived([
    { value: '', label: m.store_acct_orders_filter_all() },
    { value: 'active', label: m.store_acct_orders_filter_active() },
    { value: 'completed', label: m.store_acct_orders_filter_completed() },
    { value: 'cancelled', label: m.store_acct_orders_filter_cancelled() },
  ]);

  function setParam(key: 'business' | 'status', value: string) {
    const url = new URL(page.url);
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
    void goto(`${url.pathname}${url.search}`, { replaceState: true, keepFocus: true, noScroll: true });
  }
  const choose = (slug: string) => setParam('business', slug);
  const chooseStatus = (value: string) => setParam('status', (accountOrderFilter(value) ?? '') as AccountOrderFilter | '');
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

<!-- CX4: the order's state, one tap (a radio group underneath). -->
<div class="-mx-5 mt-5 overflow-x-auto px-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
  <SegmentedControl
    value={status ?? ''}
    options={statusOptions}
    onValueChange={chooseStatus}
    aria-label={m.store_acct_orders_filter_label()}
    class="min-w-max"
  />
</div>

<div class="mt-6">
  <AccountOrdersList
    {business}
    {status}
    onClearFilter={() => setParam('status', '')}
    showBusiness={!business}
    groupLevel={2}
    empty={{ text: m.store_acct_orders_empty(), action: { label: m.store_acct_find_place(), href: storePath('/hub') } }}
  />
</div>
