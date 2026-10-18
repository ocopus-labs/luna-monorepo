<script lang="ts">
  import { untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { storePath } from '$lib/guest-host';
  import {
    Alert,
    Button,
    ConfirmDialog,
    Icon,
    SegmentedControl,
    Sheet,
    Skeleton,
    cn,
  } from '@ocopus/ui';
  import {
    ApiError,
    addressText,
    cancelCustomerDeletion,
    createAddress,
    deleteAddress,
    exportCustomerData,
    fetchAccountOrders,
    fetchAddresses,
    fetchCustomerProfile,
    fetchCustomerSessions,
    fetchLoyalty,
    reorder,
    requestCustomerDeletion,
    revokeCustomerSession,
    setDefaultAddress,
    trackerPath,
    type AccountOrder,
    type CustomerAddress,
    type CustomerProfile,
    type CustomerSession,
    type LoyaltyBalance,
  } from '@ocopus/client-core';
  import { indianAddressSchema } from '@ocopus/validation';
  import AddressFields, { type AddressDraft } from '$lib/store/AddressFields.svelte';
  import StoreHeader from '$lib/store/StoreHeader.svelte';
  import { onlineStore } from '$lib/store/context.svelte';
  import { customer, money, signOutCustomer, storeClient } from '$lib/store/customer.svelte';
  import { applyReorder } from '$lib/store/reorder';

  /**
   * The customer account (PRD 06 §5.10): profile, addresses with a pin,
   * orders (this restaurant / all) that expand to their lines, points,
   * signed-in devices, data export and deletion. One page, sections divided
   * by hairlines; each section loads and fails on its own.
   */
  const store = onlineStore();
  const config = $derived(store.config);
  const { menu, cart, slug } = store;
  const storeHref = storePath(`/order-online/${slug}`);

  type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error' };
  let profile = $state<Load<CustomerProfile>>({ state: 'loading' });
  let addresses = $state<Load<CustomerAddress[]>>({ state: 'loading' });
  let orders = $state<Load<AccountOrder[]>>({ state: 'loading' });
  let points = $state<Load<LoyaltyBalance[]>>({ state: 'loading' });
  let sessions = $state<Load<CustomerSession[]>>({ state: 'loading' });
  let tab = $state<'here' | 'all'>('here');
  let expanded = $state<string | null>(null);
  let note = $state<string | null>(null);

  async function section<T>(set: (l: Load<T>) => void, load: () => Promise<T>) {
    set({ state: 'loading' });
    try {
      set({ state: 'ready', value: await load() });
    } catch {
      set({ state: 'error' });
    }
  }

  const c = storeClient();
  const loadProfile = () => section<CustomerProfile>((l) => (profile = l), () => fetchCustomerProfile(c));
  const loadAddresses = () => section<CustomerAddress[]>((l) => (addresses = l), () => fetchAddresses(c));
  const loadOrders = () =>
    section<AccountOrder[]>(
      (l) => (orders = l),
      async () => (await fetchAccountOrders(c, tab === 'here' ? { slug, limit: 20 } : { limit: 20 })).orders,
    );
  const loadPoints = () => section<LoyaltyBalance[]>((l) => (points = l), () => fetchLoyalty(c));
  const loadSessions = () => section<CustomerSession[]>((l) => (sessions = l), () => fetchCustomerSessions(c));

  // The account gate (ONL-FR-24): signed out → the storefront with sign-in open.
  $effect(() => {
    if (!customer.resolved) return;
    // Re-read once the notice + 18+ step is done: points need it (PR-5).
    void customer.noticeRequired;
    if (!customer.user) {
      customer.signInOpen = true;
      void goto(storeHref, { replaceState: true });
      return;
    }
    untrack(() => {
      void loadProfile();
      void loadAddresses();
      void loadPoints();
      void loadSessions();
    });
  });
  $effect(() => {
    void tab;
    if (customer.user) untrack(() => void loadOrders());
  });

  const deletionDate = $derived(
    profile.state === 'ready' && profile.value.deletionRequestedAt
      ? new Date(Date.parse(profile.value.deletionRequestedAt) + 30 * 86_400_000).toLocaleDateString('en-IN', {
          dateStyle: 'long',
        })
      : null,
  );

  // ── Address sheet ──
  let addOpen = $state(false);
  let draft = $state<AddressDraft>({ line1: '', line2: '', landmark: '', city: '', state: '', pincode: '', pin: null });
  let draftErrors = $state<Record<string, string>>({});
  let saving = $state(false);
  let removeId = $state<string | null>(null);

  async function saveAddress() {
    const parsed = indianAddressSchema.safeParse(draft);
    const next: Record<string, string> = {};
    if (!parsed.success) for (const i of parsed.error.issues) next[String(i.path[0])] ??= i.message;
    if (!draft.pin) next.pin = 'Drop a pin so we can check delivery.';
    draftErrors = next;
    if (Object.keys(next).length) return;
    saving = true;
    try {
      await createAddress(c, {
        line1: draft.line1,
        line2: draft.line2 || undefined,
        landmark: draft.landmark || undefined,
        city: draft.city,
        state: draft.state,
        pincode: draft.pincode,
        lat: draft.pin!.lat,
        lng: draft.pin!.lng,
      });
      addOpen = false;
      draft = { line1: '', line2: '', landmark: '', city: '', state: '', pincode: '', pin: null };
      await loadAddresses();
    } catch (err) {
      draftErrors = { line1: err instanceof ApiError ? err.message : 'That didn’t save. Try again.' };
    } finally {
      saving = false;
    }
  }

  async function doReorder(o: AccountOrder) {
    try {
      const r = await reorder(c, o.id);
      if (r.slug && r.slug !== slug) {
        await goto(storePath(`/order-online/${r.slug}`));
        return;
      }
      note = applyReorder(cart, menu, r);
      await goto(storeHref);
    } catch (err) {
      note = err instanceof ApiError ? err.message : 'We couldn’t load that order.';
    }
  }

  async function download() {
    try {
      const data = await exportCustomerData(c);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'my-data.json';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      note =
        err instanceof ApiError && err.status === 429
          ? `You can download your data again in ${Math.ceil((err.retryAfterSeconds ?? 3600) / 60)} minutes.`
          : 'The download didn’t work. Try again.';
    }
  }

  let deleteOpen = $state(false);
  async function deleteAccount() {
    await requestCustomerDeletion(c).catch(() => (note = 'That didn’t work. Try again.'));
    deleteOpen = false;
    await loadProfile();
  }
  async function cancelDeletion() {
    await cancelCustomerDeletion(c).catch(() => (note = 'That didn’t work. Try again.'));
    await loadProfile();
  }

  async function revoke(s: CustomerSession) {
    if (s.current) {
      await signOutCustomer();
      await goto(storeHref);
      return;
    }
    await revokeCustomerSession(c, s.id).catch(() => (note = 'That didn’t work. Try again.'));
    await loadSessions();
  }

  async function signOut() {
    await signOutCustomer();
    await goto(storeHref);
  }

  const statusText: Record<string, string> = {
    pending_approval: 'Waiting for the restaurant',
    active: 'Accepted',
    preparing: 'Preparing',
    ready: 'Ready',
    serving: 'On its way',
    completed: 'Completed',
    cancelled: 'Cancelled',
    refunded: 'Refunded',
  };
  const payText: Record<string, string> = {
    paid: 'Paid',
    pending: 'Not paid',
    partial: 'Part paid',
    partially_refunded: 'Partly refunded',
    refunded: 'Refunded',
  };
  const device = (ua: string | null) => {
    if (!ua) return 'Unknown device';
    const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Device';
    const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    return `${br} on ${os}`;
  };
</script>

<svelte:head><title>Your account · {config.business.name}</title></svelte:head>

{#snippet rows(count: number)}
  <ul class="mt-2 divide-y divide-border" aria-busy="true">
    {#each Array.from({ length: count }) as _, i (i)}
      <li class="flex items-center justify-between gap-3 py-3">
        <div class="flex flex-col gap-1.5"><Skeleton class="h-4 w-40" /><Skeleton class="h-3.5 w-28" /></div>
        <Skeleton class="h-4 w-16" />
      </li>
    {/each}
  </ul>
{/snippet}

{#snippet failed(retry: () => void)}
  <div class="flex items-center justify-between gap-3 py-3 text-sm">
    <p class="text-muted-foreground">This didn’t load.</p>
    <Button variant="outline" size="sm" onclick={retry}>Retry</Button>
  </div>
{/snippet}

<div class="min-h-dvh bg-background">
  <StoreHeader
    name={config.business.name}
    logo={config.business.logo}
    back={{ href: storeHref, label: 'Back to the menu' }}
    subtitle="Your account"
  />

  <main class="mx-auto flex w-full max-w-[44rem] flex-col divide-y divide-border px-5 pt-4 pb-20">
    {#if deletionDate}
      <div class="py-5">
        <Alert tone="warning" title={`Your account will be deleted on ${deletionDate}`}>
          You stay signed in until then. Changed your mind?
          {#snippet actions()}<Button size="sm" onclick={cancelDeletion}>Cancel deletion</Button>{/snippet}
        </Alert>
      </div>
    {/if}
    {#if note}<div class="py-5"><Alert tone="info" role="status">{note}</Alert></div>{/if}

    <section class="py-6" aria-labelledby="profile-title">
      <h2 id="profile-title" class="text-lg font-semibold">Profile</h2>
      {#if profile.state === 'loading'}{@render rows(1)}
      {:else if profile.state === 'error'}{@render failed(loadProfile)}
      {:else}
        <dl class="mt-3 grid grid-cols-[7rem_1fr] gap-y-2 text-[0.9375rem]">
          <dt class="text-muted-foreground">Name</dt><dd>{profile.value.name || '—'}</dd>
          <dt class="text-muted-foreground">Email</dt><dd class="break-all">{profile.value.email ?? '—'}</dd>
          {#if profile.value.phoneLast4}
            <dt class="text-muted-foreground">Phone</dt><dd class="tabular-nums">•••••• {profile.value.phoneLast4}</dd>
          {/if}
        </dl>
      {/if}
    </section>

    <section class="py-6" aria-labelledby="orders-title">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 id="orders-title" class="text-lg font-semibold">Orders</h2>
        <SegmentedControl
          value={tab}
          options={[
            { value: 'here', label: 'This restaurant' },
            { value: 'all', label: 'All' },
          ]}
          onValueChange={(v) => (tab = v as 'here' | 'all')}
        />
      </div>
      {#if orders.state === 'loading'}{@render rows(3)}
      {:else if orders.state === 'error'}{@render failed(loadOrders)}
      {:else if orders.value.length === 0}
        <p class="mt-3 text-sm text-muted-foreground">No orders yet.</p>
      {:else}
        <ul class="mt-2 divide-y divide-border">
          {#each orders.value as o (o.id)}
            {@const open = expanded === o.id}
            <li class="py-3">
              <Button
                variant="ghost"
                class="h-auto min-h-12 w-full justify-between gap-3 rounded-xl px-2 py-2 text-left"
                aria-expanded={open}
                onclick={() => (expanded = open ? null : o.id)}
              >
                <span class="min-w-0">
                  <span class="block font-medium">
                    {tab === 'all' && o.restaurant ? `${o.restaurant.name} · ` : ''}Order {o.dailyNumber ?? o.orderNumber}
                  </span>
                  <span class="block text-sm font-normal text-muted-foreground">
                    {new Date(o.createdAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })} ·
                    {statusText[o.status] ?? o.status} · {payText[o.paymentStatus] ?? o.paymentStatus}
                  </span>
                </span>
                <span class="flex items-center gap-2">
                  <span class="tabular-nums">{money(o.total, o.currency)}</span>
                  <Icon name="chevron-down" size={16} class={cn('transition-transform', open && 'rotate-180')} />
                </span>
              </Button>
              {#if open}
                <div class="px-2 pt-2 pb-1">
                  <ul class="flex flex-col gap-2 text-sm">
                    {#each o.lines as l, i (i)}
                      <li class="flex justify-between gap-3">
                        <span class="min-w-0">
                          {l.name}{#if l.options}<span class="block text-muted-foreground">{l.options}</span>{/if}
                        </span>
                        <span class="shrink-0 text-right tabular-nums">
                          {money(l.totalPrice / Math.max(1, l.quantity), o.currency)} × {l.quantity}
                          <span class="block font-medium">{money(l.totalPrice, o.currency)}</span>
                        </span>
                      </li>
                    {/each}
                  </ul>
                  <div class="mt-3 flex flex-wrap gap-2">
                    {#if o.trackingToken}
                      <Button size="sm" href={storePath(trackerPath(o.trackingToken))}>Track order</Button>
                    {/if}
                    <Button size="sm" variant="outline" onclick={() => doReorder(o)}>Order again</Button>
                  </div>
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="py-6" aria-labelledby="addr-title">
      <div class="flex items-center justify-between">
        <h2 id="addr-title" class="text-lg font-semibold">Addresses</h2>
        <Button variant="outline" size="sm" class="gap-1.5 rounded-full" onclick={() => (addOpen = true)}>
          <Icon name="plus" size={16} /> Add
        </Button>
      </div>
      {#if addresses.state === 'loading'}{@render rows(2)}
      {:else if addresses.state === 'error'}{@render failed(loadAddresses)}
      {:else if addresses.value.length === 0}
        <p class="mt-3 text-sm text-muted-foreground">No saved addresses.</p>
      {:else}
        <ul class="mt-2 divide-y divide-border">
          {#each addresses.value as a (a.id)}
            <li class="flex items-start gap-3 py-3">
              <Icon name="home" size={20} class="mt-0.5 text-muted-foreground" />
              <div class="min-w-0 flex-1 text-[0.9375rem]">
                <p>{addressText(a)}</p>
                <p class="text-sm text-muted-foreground">
                  {a.isDefault ? 'Default' : ''}{a.lat === null ? `${a.isDefault ? ' · ' : ''}Add a pin to deliver here` : ''}
                </p>
              </div>
              <div class="flex shrink-0 gap-1">
                {#if !a.isDefault}
                  <Button variant="ghost" size="sm" onclick={async () => { await setDefaultAddress(c, a.id).catch(() => (note = 'That didn’t work. Try again.')); await loadAddresses(); }}>Make default</Button>
                {/if}
                <Button variant="ghost" size="sm" class="text-destructive" onclick={() => (removeId = a.id)}>Delete</Button>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="py-6" aria-labelledby="points-title">
      <h2 id="points-title" class="text-lg font-semibold">Points</h2>
      {#if points.state === 'loading'}{@render rows(1)}
      {:else if points.state === 'error'}{@render failed(loadPoints)}
      {:else if points.value.length === 0}
        <p class="mt-3 text-sm text-muted-foreground">You’ll collect points with every order.</p>
      {:else}
        <ul class="mt-2 divide-y divide-border">
          {#each [...points.value].sort((x, y) => (x.restaurantSlug === slug ? -1 : y.restaurantSlug === slug ? 1 : 0)) as p (p.restaurantSlug)}
            <li class="flex items-center justify-between py-3">
              <a class="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline" href={storePath(`/order-online/${p.restaurantSlug}`)}>{p.restaurantName}</a>
              <span class="tabular-nums">{p.points} pts{p.tier ? ` · ${p.tier}` : ''}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="py-6" aria-labelledby="dev-title">
      <h2 id="dev-title" class="text-lg font-semibold">Signed-in devices</h2>
      {#if sessions.state === 'loading'}{@render rows(2)}
      {:else if sessions.state === 'error'}{@render failed(loadSessions)}
      {:else}
        <ul class="mt-2 divide-y divide-border">
          {#each sessions.value as s (s.id)}
            <li class="flex items-center justify-between gap-3 py-3 text-[0.9375rem]">
              <span>
                {device(s.userAgent)}{#if s.current}<span class="ml-2 text-sm text-success">This device</span>{/if}
                <span class="block text-sm text-muted-foreground">
                  Active {new Date(s.updatedAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}
                </span>
              </span>
              <Button variant="ghost" size="sm" onclick={() => revoke(s)}>{s.current ? 'Sign out' : 'Remove'}</Button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="flex flex-col items-start gap-1 py-6" aria-labelledby="privacy-title">
      <h2 id="privacy-title" class="text-lg font-semibold">Privacy</h2>
      <Button variant="link" class="h-11 px-0" onclick={download}>Download my data</Button>
      {#if !deletionDate}
        <Button variant="link" class="h-11 px-0 text-destructive" onclick={() => (deleteOpen = true)}>Delete my account</Button>
      {/if}
      <Button variant="outline" class="mt-4 rounded-full" onclick={signOut}>Sign out</Button>
    </section>
  </main>
</div>

<Sheet.Root bind:open={addOpen}>
  <Sheet.Content side="bottom" class="flex max-h-[94dvh] flex-col rounded-t-[1.75rem] p-0 md:inset-x-auto md:left-1/2 md:w-[min(36rem,calc(100%-3rem))] md:-translate-x-1/2">
    <Sheet.Header class="px-5 pt-6 text-left">
      <Sheet.Title class="text-xl font-semibold">New address</Sheet.Title>
      <Sheet.Description>Drop a pin so the rider finds you.</Sheet.Description>
    </Sheet.Header>
    <div class="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
      {#if addOpen}<AddressFields bind:value={draft} errors={draftErrors} />{/if}
    </div>
    <div class="border-t border-border px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <Button size="touch" class="h-14 w-full rounded-full" onclick={saveAddress} disabled={saving}>
        {saving ? 'Saving…' : 'Save address'}
      </Button>
    </div>
  </Sheet.Content>
</Sheet.Root>

<ConfirmDialog
  open={removeId !== null}
  title="Delete this address?"
  confirmLabel="Delete"
  cancelLabel="Keep it"
  tone="destructive"
  onConfirm={async () => {
    if (removeId) await deleteAddress(c, removeId).catch(() => (note = 'That didn’t work. Try again.'));
    removeId = null;
    await loadAddresses();
  }}
  onCancel={() => (removeId = null)}
/>

<ConfirmDialog
  bind:open={deleteOpen}
  title="Delete your account?"
  description="Your account, addresses and order history with your name are deleted after 30 days. You stay signed in until then, and you can cancel any time before (signing in again doesn’t cancel it)."
  confirmLabel="Delete my account"
  cancelLabel="Keep my account"
  tone="destructive"
  onConfirm={deleteAccount}
/>
