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
    toPresentedError,
    trackerPath,
    uiDateLocale,
    type AccountOrder,
    type CustomerAddress,
    type CustomerProfile,
    type CustomerSession,
    type LoyaltyBalance,
  } from '@ocopus/client-core';
  import { indianAddressSchema } from '@ocopus/validation';
  import { m } from '@ocopus/i18n/messages';
  import { guestFieldError } from '$lib/store/field-error';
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
      ? new Date(Date.parse(profile.value.deletionRequestedAt) + 30 * 86_400_000).toLocaleDateString(
          uiDateLocale(),
          { dateStyle: 'long' },
        )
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
    if (!parsed.success) for (const i of parsed.error.issues) next[String(i.path[0])] ??= guestFieldError(i.message);
    if (!draft.pin) next.pin = m.store_checkout_drop_pin();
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
      draftErrors = { line1: err instanceof ApiError ? toPresentedError(err).message : m.store_account_save_failed() };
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
      note = err instanceof ApiError ? toPresentedError(err).message : m.store_account_reorder_failed();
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
          ? m.store_account_export_wait({ minutes: Math.ceil((err.retryAfterSeconds ?? 3600) / 60) })
          : m.store_account_export_failed();
    }
  }

  let deleteOpen = $state(false);
  async function deleteAccount() {
    await requestCustomerDeletion(c).catch(() => (note = m.store_account_action_failed()));
    deleteOpen = false;
    await loadProfile();
  }
  async function cancelDeletion() {
    await cancelCustomerDeletion(c).catch(() => (note = m.store_account_action_failed()));
    await loadProfile();
  }

  async function revoke(s: CustomerSession) {
    if (s.current) {
      await signOutCustomer();
      await goto(storeHref);
      return;
    }
    await revokeCustomerSession(c, s.id).catch(() => (note = m.store_account_action_failed()));
    await loadSessions();
  }

  async function signOut() {
    await signOutCustomer();
    await goto(storeHref);
  }

  // Message functions, called at render so a language switch re-words them.
  const statusText: Record<string, () => string> = {
    pending_approval: m.store_account_status_pending,
    active: m.store_account_status_active,
    preparing: m.store_account_status_preparing,
    ready: m.store_account_status_ready,
    serving: m.store_account_status_serving,
    completed: m.store_account_status_completed,
    cancelled: m.store_account_status_cancelled,
    refunded: m.store_account_status_refunded,
  };
  const payText: Record<string, () => string> = {
    paid: m.store_account_pay_paid,
    pending: m.store_account_pay_pending,
    partial: m.store_account_pay_partial,
    partially_refunded: m.store_account_pay_partly_refunded,
    refunded: m.store_account_pay_refunded,
  };
  const device = (ua: string | null) => {
    if (!ua) return m.store_account_unknown_device();
    const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : m.store_account_device_generic();
    const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : m.store_account_browser_generic();
    return m.store_account_browser_on({ browser: br, os });
  };
</script>

<svelte:head><title>{m.store_account_title({ name: config.business.name })}</title></svelte:head>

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
    <p class="text-muted-foreground">{m.store_account_failed()}</p>
    <Button variant="outline" size="sm" onclick={retry}>{m.common_retry()}</Button>
  </div>
{/snippet}

<div class="min-h-dvh bg-background">
  <StoreHeader
    name={config.business.name}
    logo={config.business.logo}
    back={{ href: storeHref, label: m.store_back_to_the_menu() }}
    subtitle={m.store_account_subtitle()}
  />

  <main class="mx-auto flex w-full max-w-[44rem] flex-col divide-y divide-border px-5 pt-4 pb-20">
    {#if deletionDate}
      <div class="py-5">
        <Alert tone="warning" title={m.store_account_deletion_on({ date: deletionDate })}>
          {m.store_account_deletion_body()}
          {#snippet actions()}<Button size="sm" onclick={cancelDeletion}
              >{m.store_account_cancel_deletion()}</Button
            >{/snippet}
        </Alert>
      </div>
    {/if}
    {#if note}<div class="py-5"><Alert tone="info" role="status">{note}</Alert></div>{/if}

    <section class="py-6" aria-labelledby="profile-title">
      <h2 id="profile-title" class="text-lg font-semibold">{m.store_account_profile()}</h2>
      {#if profile.state === 'loading'}{@render rows(1)}
      {:else if profile.state === 'error'}{@render failed(loadProfile)}
      {:else}
        <dl class="mt-3 grid grid-cols-[7rem_1fr] gap-y-2 text-[0.9375rem]">
          <dt class="text-muted-foreground">{m.store_checkout_name()}</dt><dd>{profile.value.name || '—'}</dd>
          <dt class="text-muted-foreground">{m.store_account_email()}</dt><dd class="break-all">{profile.value.email ?? '—'}</dd>
          {#if profile.value.phoneLast4}
            <dt class="text-muted-foreground">{m.common_phone()}</dt><dd class="tabular-nums">•••••• {profile.value.phoneLast4}</dd>
          {/if}
        </dl>
      {/if}
    </section>

    <section class="py-6" aria-labelledby="orders-title">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 id="orders-title" class="text-lg font-semibold">{m.store_account_orders()}</h2>
        <SegmentedControl
          value={tab}
          options={[
            { value: 'here', label: m.store_account_this_restaurant() },
            { value: 'all', label: m.common_all() },
          ]}
          onValueChange={(v) => (tab = v as 'here' | 'all')}
        />
      </div>
      {#if orders.state === 'loading'}{@render rows(3)}
      {:else if orders.state === 'error'}{@render failed(loadOrders)}
      {:else if orders.value.length === 0}
        <p class="mt-3 text-sm text-muted-foreground">{m.store_account_no_orders()}</p>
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
                    {tab === 'all' && o.restaurant
                      ? m.store_account_order_at({
                          restaurant: o.restaurant.name,
                          number: o.dailyNumber ?? o.orderNumber,
                        })
                      : m.store_track_order_number({ number: o.dailyNumber ?? o.orderNumber })}
                  </span>
                  <span class="block text-sm font-normal text-muted-foreground">
                    {new Date(o.createdAt).toLocaleDateString(uiDateLocale(), { dateStyle: 'medium' })} ·
                    {statusText[o.status]?.() ?? o.status} · {payText[o.paymentStatus]?.() ?? o.paymentStatus}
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
                      <Button size="sm" href={storePath(trackerPath(o.trackingToken))}>{m.store_account_track()}</Button>
                    {/if}
                    <Button size="sm" variant="outline" onclick={() => doReorder(o)}>{m.store_account_order_again()}</Button>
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
        <h2 id="addr-title" class="text-lg font-semibold">{m.store_account_addresses()}</h2>
        <Button variant="outline" size="sm" class="gap-1.5 rounded-full" onclick={() => (addOpen = true)}>
          <Icon name="plus" size={16} /> {m.common_add()}
        </Button>
      </div>
      {#if addresses.state === 'loading'}{@render rows(2)}
      {:else if addresses.state === 'error'}{@render failed(loadAddresses)}
      {:else if addresses.value.length === 0}
        <p class="mt-3 text-sm text-muted-foreground">{m.store_account_no_addresses()}</p>
      {:else}
        <ul class="mt-2 divide-y divide-border">
          {#each addresses.value as a (a.id)}
            <li class="flex items-start gap-3 py-3">
              <Icon name="home" size={20} class="mt-0.5 text-muted-foreground" />
              <div class="min-w-0 flex-1 text-[0.9375rem]">
                <p>{addressText(a)}</p>
                <p class="text-sm text-muted-foreground">
                  {a.isDefault ? m.store_account_default() : ''}{a.lat === null
                    ? `${a.isDefault ? ' · ' : ''}${m.store_checkout_add_pin_here()}`
                    : ''}
                </p>
              </div>
              <div class="flex shrink-0 gap-1">
                {#if !a.isDefault}
                  <Button variant="ghost" size="sm" onclick={async () => { await setDefaultAddress(c, a.id).catch(() => (note = m.store_account_action_failed())); await loadAddresses(); }}>{m.store_account_make_default()}</Button>
                {/if}
                <Button variant="ghost" size="sm" class="text-destructive" onclick={() => (removeId = a.id)}>{m.common_delete()}</Button>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="py-6" aria-labelledby="points-title">
      <h2 id="points-title" class="text-lg font-semibold">{m.store_account_points()}</h2>
      {#if points.state === 'loading'}{@render rows(1)}
      {:else if points.state === 'error'}{@render failed(loadPoints)}
      {:else if points.value.length === 0}
        <p class="mt-3 text-sm text-muted-foreground">{m.store_account_points_empty()}</p>
      {:else}
        <ul class="mt-2 divide-y divide-border">
          {#each [...points.value].sort((x, y) => (x.restaurantSlug === slug ? -1 : y.restaurantSlug === slug ? 1 : 0)) as p (p.restaurantSlug)}
            <li class="flex items-center justify-between py-3">
              <a class="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline" href={storePath(`/order-online/${p.restaurantSlug}`)}>{p.restaurantName}</a>
              <span class="tabular-nums">{m.store_account_points_value({ points: p.points })}{p.tier ? ` · ${p.tier}` : ''}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="py-6" aria-labelledby="dev-title">
      <h2 id="dev-title" class="text-lg font-semibold">{m.store_account_devices()}</h2>
      {#if sessions.state === 'loading'}{@render rows(2)}
      {:else if sessions.state === 'error'}{@render failed(loadSessions)}
      {:else}
        <ul class="mt-2 divide-y divide-border">
          {#each sessions.value as s (s.id)}
            <li class="flex items-center justify-between gap-3 py-3 text-[0.9375rem]">
              <span>
                {device(s.userAgent)}{#if s.current}<span class="ml-2 text-sm text-success">{m.store_account_this_device()}</span>{/if}
                <span class="block text-sm text-muted-foreground">
                  {m.store_account_active_on({
                    date: new Date(s.updatedAt).toLocaleDateString(uiDateLocale(), { dateStyle: 'medium' }),
                  })}
                </span>
              </span>
              <Button variant="ghost" size="sm" onclick={() => revoke(s)}>{s.current ? m.store_account_sign_out() : m.common_remove()}</Button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="flex flex-col items-start gap-1 py-6" aria-labelledby="privacy-title">
      <h2 id="privacy-title" class="text-lg font-semibold">{m.store_account_privacy()}</h2>
      <Button variant="link" class="h-11 px-0" onclick={download}>{m.store_account_download()}</Button>
      {#if !deletionDate}
        <Button variant="link" class="h-11 px-0 text-destructive" onclick={() => (deleteOpen = true)}
          >{m.store_account_delete_mine()}</Button
        >
      {/if}
      <Button variant="outline" class="mt-4 rounded-full" onclick={signOut}>{m.store_account_sign_out()}</Button>
    </section>
  </main>
</div>

<Sheet.Root bind:open={addOpen}>
  <Sheet.Content side="bottom" class="flex max-h-[94dvh] flex-col rounded-t-[1.75rem] p-0 md:inset-x-auto md:left-1/2 md:w-[min(36rem,calc(100%-3rem))] md:-translate-x-1/2">
    <Sheet.Header class="px-5 pt-6 text-left">
      <Sheet.Title class="text-xl font-semibold">{m.store_account_new_address()}</Sheet.Title>
      <Sheet.Description>{m.store_account_new_address_body()}</Sheet.Description>
    </Sheet.Header>
    <div class="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
      {#if addOpen}<AddressFields bind:value={draft} errors={draftErrors} />{/if}
    </div>
    <div class="border-t border-border px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <Button size="touch" class="h-14 w-full rounded-full" onclick={saveAddress} disabled={saving}>
        {saving ? m.common_saving() : m.store_account_save_address()}
      </Button>
    </div>
  </Sheet.Content>
</Sheet.Root>

<ConfirmDialog
  open={removeId !== null}
  title={m.store_account_delete_address()}
  confirmLabel={m.common_delete()}
  cancelLabel={m.store_account_keep_it()}
  tone="destructive"
  onConfirm={async () => {
    if (removeId) await deleteAddress(c, removeId).catch(() => (note = m.store_account_action_failed()));
    removeId = null;
    await loadAddresses();
  }}
  onCancel={() => (removeId = null)}
/>

<ConfirmDialog
  bind:open={deleteOpen}
  title={m.store_account_delete_title()}
  description={m.store_account_delete_body()}
  confirmLabel={m.store_account_delete_mine()}
  cancelLabel={m.store_account_keep_account()}
  tone="destructive"
  onConfirm={deleteAccount}
/>
