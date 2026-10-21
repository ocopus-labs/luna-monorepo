<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { Button, ConfirmDialog, Field, Icon, IconButton, Input, Skeleton } from '@ocopus/ui';
  import {
    browserStorage,
    clearGuestHistory,
    fetchAccountOrders,
    fetchCustomerPlaces,
    forgetGuestPlace,
    formatDate,
    formatMoney,
    formatRelative,
    readGuestPlaces,
    trackerClock,
    trackerPath,
    type AccountOrder,
    type CustomerPlace,
    type GuestPlace,
  } from '@ocopus/client-core';
  import { BRAND } from '@ocopus/brand';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import GuestAppHeader from '$lib/store/GuestAppHeader.svelte';
  import GuestSession from '$lib/store/GuestSession.svelte';
  import PlaceTile from '$lib/store/PlaceTile.svelte';
  import { customer, storeClient } from '$lib/store/customer.svelte';
  import { placeRouteFor } from '$lib/store/find-place';
  import { liveOrders } from '$lib/store/live-orders.svelte';
  import { orderStatusText } from '$lib/store/order-words';

  /**
   * The customer hub, the guest host's `/` (CX3, consumer-pages-plan v2
   * §4.1). Not a marketplace: no search across businesses, no ranking. Signed
   * out it is built from this browser's history (the places it opened, the
   * orders it is following); signed in it adds the account's places and live
   * orders from every Luna business, and "Order again". Every section loads
   * on its own; the device's part never waits for the network.
   */
  type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error' };

  let mounted = $state(false);
  let devicePlaces = $state<GuestPlace[]>([]);
  let accountPlaces = $state<Load<CustomerPlace[]>>({ state: 'loading' });
  let recent = $state<Load<AccountOrder[]>>({ state: 'loading' });
  let editing = $state(false);

  const signedIn = $derived(!!customer.user);
  const firstName = $derived(
    customer.user ? (customer.user.name || '').trim().split(/\s+/)[0] || null : null,
  );

  onMount(() => {
    devicePlaces = readGuestPlaces(browserStorage());
    mounted = true;
    void liveOrders.refresh();
    const again = () => {
      if (!document.hidden) void liveOrders.refresh();
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  });

  async function loadAccount() {
    accountPlaces = { state: 'loading' };
    recent = { state: 'loading' };
    const c = storeClient();
    await Promise.all([
      fetchCustomerPlaces(c)
        .then((value) => (accountPlaces = { state: 'ready', value }))
        .catch(() => (accountPlaces = { state: 'error' })),
      fetchAccountOrders(c, { limit: 12 })
        .then((r) => (recent = { state: 'ready', value: r.orders }))
        .catch(() => (recent = { state: 'error' })),
    ]);
  }

  $effect(() => {
    if (!customer.resolved) return;
    void liveOrders.refresh(true);
    if (customer.user) void loadAccount();
    else {
      // Signed out in place (the 18+ refusal): nothing of the account stays on screen.
      accountPlaces = { state: 'ready', value: [] };
      recent = { state: 'ready', value: [] };
    }
  });

  let clearOpen = $state(false);
  function clearDevice() {
    clearOpen = false;
    clearGuestHistory(browserStorage());
    devicePlaces = [];
    editing = false;
    void liveOrders.refresh(true);
  }

  /** One row per business: the account's (with its last order) and this browser's visits. */
  interface PlaceRow {
    slug: string;
    name: string;
    logo: string | null;
    at: number;
    lastOrderAt: string | null;
    orderCount: number;
    visitedAt: number | null;
    /** Only on this browser: it can be removed here. */
    deviceOnly: boolean;
  }

  const places = $derived.by((): PlaceRow[] => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this derived, rebuilt each run
    const rows = new Map<string, PlaceRow>();
    const fromAccount = accountPlaces.state === 'ready' ? accountPlaces.value : [];
    for (const p of fromAccount) {
      rows.set(p.slug, {
        slug: p.slug,
        name: p.name,
        logo: p.logo,
        at: Date.parse(p.lastOrderAt) || 0,
        lastOrderAt: p.lastOrderAt,
        orderCount: p.orderCount,
        visitedAt: null,
        deviceOnly: false,
      });
    }
    for (const p of devicePlaces) {
      const seen = rows.get(p.slug);
      if (seen) {
        seen.visitedAt = p.visitedAt;
        seen.at = Math.max(seen.at, p.visitedAt);
        seen.logo ??= p.logo;
        continue;
      }
      rows.set(p.slug, {
        slug: p.slug,
        name: p.name,
        logo: p.logo,
        at: p.visitedAt,
        lastOrderAt: null,
        orderCount: 0,
        visitedAt: p.visitedAt,
        deviceOnly: true,
      });
    }
    return [...rows.values()].sort((a, b) => b.at - a.at);
  });

  // No "No places yet" flash while the session (and so the account's places) is still unknown.
  const placesLoading = $derived(
    !mounted ||
      (devicePlaces.length === 0 &&
        (!customer.resolved || (signedIn && accountPlaces.state === 'loading'))),
  );
  const canEdit = $derived(places.some((p) => p.deviceOnly));

  /** "Order again": the account's latest finished orders, one per business, five at most. */
  const again = $derived.by(() => {
    if (recent.state !== 'ready') return [];
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this derived, rebuilt each run
    const seen = new Set<string>();
    const out: AccountOrder[] = [];
    for (const o of recent.value) {
      if (!o.restaurant || o.status !== 'completed') continue;
      if (seen.has(o.restaurant.slug)) continue;
      seen.add(o.restaurant.slug);
      out.push(o);
      if (out.length === 5) break;
    }
    return out;
  });

  function remove(slug: string) {
    devicePlaces = forgetGuestPlace(browserStorage(), slug);
    if (!places.some((p) => p.deviceOnly)) editing = false;
  }

  const placeHref = (slug: string) => storePath(`/order-online/${slug}`);

  function placeLine(p: PlaceRow): string {
    if (p.lastOrderAt) {
      return m.store_hub_place_last_order({ date: formatDate(p.lastOrderAt), count: p.orderCount });
    }
    return p.visitedAt ? m.store_hub_place_visited({ when: formatRelative(p.visitedAt) }) : '';
  }

  function itemCount(o: AccountOrder): number {
    return o.lines.filter((l) => !l.cancelled).reduce((n, l) => n + l.quantity, 0);
  }

  // ── Find a place ──
  let find = $state('');
  let findError = $state<string | null>(null);
  async function openPlace(event: SubmitEvent) {
    event.preventDefault();
    const route = placeRouteFor(find);
    if (!route) {
      findError = m.store_hub_find_invalid();
      return;
    }
    findError = null;
    await goto(storePath(route));
  }

  const appName = publicEnv().PUBLIC_APP_NAME;
</script>

<svelte:head>
  <title>{m.store_hub_title({ name: appName })}</title>
  <meta name="robots" content="noindex" />
  <meta name="description" content={m.store_hub_intro()} />
</svelte:head>

{#snippet skeletonRows(count: number)}
  <ul class="divide-y divide-border" aria-hidden="true">
    {#each Array.from({ length: count }) as _, i (i)}
      <li class="flex items-center gap-4 py-3.5">
        <Skeleton class="size-12 rounded-2xl" />
        <div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-40" /><Skeleton class="h-3.5 w-28" /></div>
      </li>
    {/each}
  </ul>
{/snippet}

<div class="min-h-dvh bg-background text-foreground">
  <GuestAppHeader />

  <main class="mx-auto w-full max-w-6xl px-5 pt-8 pb-28 lg:pt-12">
    <div class="max-w-[40rem]">
      <h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em] sm:text-4xl">
        {#if firstName}{m.store_hub_greeting({ name: firstName })}{:else}{m.store_hub_heading()}{/if}
      </h1>
      <p class="mt-2 text-[0.9375rem] leading-6 text-muted-foreground">{m.store_hub_intro()}</p>
    </div>

    <div class="mt-8 grid gap-10 lg:mt-10 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-16">
      <div class="flex min-w-0 flex-col gap-10">
        {#if liveOrders.orders.length > 0}
          <section aria-labelledby="hub-live">
            <h2 id="hub-live" class="text-lg font-semibold">{m.store_hub_live()}</h2>
            <ul class="mt-2 divide-y divide-border" data-testid="hub-live">
              {#each liveOrders.orders as o (o.token)}
                <li>
                  <a
                    href={storePath(trackerPath(o.token))}
                    class="-mx-2 flex min-h-[4.5rem] items-center gap-4 rounded-2xl px-2 py-3 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <PlaceTile name={o.businessName} logo={o.businessLogo} />
                    <span class="min-w-0 flex-1">
                      <span class="block truncate font-medium">{o.businessName}</span>
                      <span class="block text-sm text-muted-foreground">
                        {m.store_track_order_number({ number: o.number })} ·
                        <span class="font-medium text-foreground">{orderStatusText(o.status)}</span>
                        {#if o.estimatedReadyAt}
                          · <span class="tabular-nums">{m.store_live_ready_by({ time: trackerClock(o.estimatedReadyAt) })}</span>
                        {/if}
                      </span>
                    </span>
                    <Icon name="chevron-right" size={20} class="shrink-0 text-muted-foreground" />
                  </a>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        <section aria-labelledby="hub-places" aria-busy={placesLoading}>
          <div class="flex min-h-11 items-center justify-between gap-3">
            <h2 id="hub-places" class="text-lg font-semibold">{m.store_hub_places()}</h2>
            {#if canEdit}
              <Button variant="ghost" size="sm" class="rounded-full" onclick={() => (editing = !editing)}>
                {editing ? m.common_done() : m.common_edit()}
              </Button>
            {/if}
          </div>
          {#if placesLoading}
            {@render skeletonRows(3)}
          {:else if places.length === 0}
            <div class="mt-2 border-t border-border py-6">
              <p class="font-medium">{m.store_hub_places_empty_title()}</p>
              <p class="mt-1 text-sm leading-6 text-muted-foreground">{m.store_hub_places_empty_body()}</p>
            </div>
          {:else}
            <ul class="mt-1 divide-y divide-border" data-testid="hub-places">
              {#each places as p (p.slug)}
                <li class="flex items-center gap-2">
                  <a
                    href={placeHref(p.slug)}
                    class="-mx-2 flex min-h-[4.5rem] min-w-0 flex-1 items-center gap-4 rounded-2xl px-2 py-3 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <PlaceTile name={p.name} logo={p.logo} />
                    <span class="min-w-0 flex-1">
                      <span class="block truncate font-medium">{p.name}</span>
                      <span class="block truncate text-sm text-muted-foreground">{placeLine(p)}</span>
                    </span>
                    {#if !editing}<Icon name="chevron-right" size={20} class="shrink-0 text-muted-foreground" />{/if}
                  </a>
                  {#if editing && p.deviceOnly}
                    <IconButton
                      icon="close"
                      variant="ghost"
                      label={m.store_hub_remove_place({ name: p.name })}
                      class="shrink-0 rounded-full"
                      onclick={() => remove(p.slug)}
                    />
                  {/if}
                </li>
              {/each}
            </ul>
            {#if devicePlaces.length > 0 || liveOrders.orders.length > 0}
              <Button
                variant="link"
                size="sm"
                class="mt-2 h-11 px-0 text-muted-foreground"
                onclick={() => (clearOpen = true)}
              >
                {m.store_hub_clear_device()}
              </Button>
            {/if}
            {#if accountPlaces.state === 'error'}
              <p class="mt-3 flex items-center justify-between gap-3 text-sm text-muted-foreground">
                {m.store_account_failed()}
                <Button variant="outline" size="sm" onclick={loadAccount}>{m.common_retry()}</Button>
              </p>
            {/if}
          {/if}
        </section>

        {#if signedIn}
          <section aria-labelledby="hub-again">
            <h2 id="hub-again" class="text-lg font-semibold">{m.store_hub_again()}</h2>
            {#if recent.state === 'loading'}
              {@render skeletonRows(2)}
            {:else if recent.state === 'error'}
              <p class="mt-3 flex items-center justify-between gap-3 text-sm text-muted-foreground">
                {m.store_account_failed()}
                <Button variant="outline" size="sm" onclick={loadAccount}>{m.common_retry()}</Button>
              </p>
            {:else if again.length === 0}
              <p class="mt-2 border-t border-border py-5 text-sm text-muted-foreground">{m.store_hub_again_empty()}</p>
            {:else}
              <ul class="mt-1 divide-y divide-border" data-testid="hub-again">
                {#each again as o (o.id)}
                  <li class="flex items-center gap-4 py-3">
                    <PlaceTile name={o.restaurant!.name} logo={o.restaurant!.logo} />
                    <span class="min-w-0 flex-1">
                      <span class="block truncate font-medium">{o.restaurant!.name}</span>
                      <span class="block truncate text-sm text-muted-foreground tabular-nums">
                        {m.store_hub_again_line({
                          count: itemCount(o),
                          total: formatMoney(o.total, o.currency),
                          date: formatDate(o.createdAt),
                        })}
                      </span>
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      class="shrink-0 rounded-full"
                      href={storePath(`/order-online/${o.restaurant!.slug}/order?reorder=${encodeURIComponent(o.id)}`)}
                      aria-label={m.store_hub_again_label({ name: o.restaurant!.name })}
                    >
                      {m.store_account_order_again()}
                    </Button>
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        {/if}
      </div>

      <aside class="flex flex-col gap-10 lg:pt-1">
        {#if customer.resolved && !signedIn}
          <section aria-labelledby="hub-signin" class="border-t border-border pt-6 lg:border-t-0 lg:pt-0">
            <h2 id="hub-signin" class="text-lg font-semibold">{m.store_hub_signin_title()}</h2>
            <p class="mt-1 text-sm leading-6 text-muted-foreground">{m.store_hub_signin_body()}</p>
            <Button size="lg" class="mt-4 rounded-full" onclick={() => (customer.signInOpen = true)}>
              {m.store_account_sign_in()}
            </Button>
          </section>
        {/if}

        <section aria-labelledby="hub-find" class="border-t border-border pt-6 lg:border-t-0 lg:pt-0">
          <h2 id="hub-find" class="text-lg font-semibold">{m.store_hub_find()}</h2>
          <form class="mt-3 flex flex-col gap-3" onsubmit={openPlace} novalidate>
            <Field.Root invalid={!!findError}>
              <Field.Label class="sr-only">{m.store_hub_find_label()}</Field.Label>
              <Input
                bind:value={find}
                placeholder={m.store_hub_find_placeholder()}
                autocomplete="off"
                autocapitalize="off"
                spellcheck={false}
                enterkeyhint="go"
                class="h-12 rounded-2xl text-base"
              />
              <Field.Description>{m.store_hub_find_hint()}</Field.Description>
              {#if findError}<Field.Error message={findError} />{/if}
            </Field.Root>
            <Button type="submit" variant="secondary" class="h-12 rounded-full">{m.store_hub_find_open()}</Button>
          </form>
        </section>

        {#if signedIn}
          <nav aria-label={m.store_account_open()} class="border-t border-border pt-6 lg:pt-0 lg:border-t-0">
            <Button variant="ghost" href={storePath('/account')} class="-mx-3 h-12 w-[calc(100%+1.5rem)] justify-between rounded-2xl px-3">
              <span class="flex items-center gap-3"><Icon name="profile" size={20} />{m.store_account_open()}</span>
              <Icon name="chevron-right" size={20} class="text-muted-foreground" />
            </Button>
            <Button variant="ghost" href={storePath('/account/orders')} class="-mx-3 h-12 w-[calc(100%+1.5rem)] justify-between rounded-2xl px-3">
              <span class="flex items-center gap-3"><Icon name="receipts" size={20} />{m.store_account_orders()}</span>
              <Icon name="chevron-right" size={20} class="text-muted-foreground" />
            </Button>
          </nav>
        {/if}
      </aside>
    </div>
  </main>

  <footer class="mx-auto w-full max-w-6xl border-t border-border px-5 pt-6 pb-[max(2rem,env(safe-area-inset-bottom))] text-sm text-muted-foreground">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <span>{BRAND.endorsed}</span>
      <a href="/privacy" class="inline-flex min-h-11 items-center underline-offset-4 hover:text-foreground hover:underline">
        {m.store_hub_privacy()}
      </a>
    </div>
  </footer>
</div>

<ConfirmDialog
  bind:open={clearOpen}
  title={m.store_acct_clear_title()}
  description={m.store_acct_clear_device_body()}
  confirmLabel={m.store_acct_clear_action()}
  cancelLabel={m.common_cancel()}
  onConfirm={clearDevice}
/>

<GuestSession />
