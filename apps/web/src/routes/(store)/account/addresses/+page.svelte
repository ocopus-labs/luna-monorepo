<script lang="ts">
  import { onMount } from 'svelte';
  import {
    Alert,
    Button,
    Checkbox,
    ConfirmDialog,
    Field,
    Icon,
    SegmentedControl,
    Sheet,
    Skeleton,
  } from '@ocopus/ui';
  import {
    ApiError,
    addressText,
    createAddress,
    deleteAddress,
    fetchAddresses,
    setDefaultAddress,
    toPresentedError,
    updateAddress,
    type CustomerAddress,
  } from '@ocopus/client-core';
  import { indianAddressSchema } from '@ocopus/validation';
  import { m } from '@ocopus/i18n/messages';
  import { StaticMap, type GeocodedAddress } from '@ocopus/ui/maps';
  import { publicEnv } from '$lib/env';
  import { INDIA } from '$lib/delivery/leaflet';
  import { mapboxSetup } from '$lib/maps/provider';
  import AddressFields, { type AddressDraft } from '$lib/store/AddressFields.svelte';
  import type { GuestPinMove } from '$lib/store/GuestAddressMap.svelte';
  import { prefillGuestAddress, type GuestAutoFill } from '$lib/store/guest-address';
  import { guestFieldError } from '$lib/store/field-error';
  import { storeClient } from '$lib/store/customer.svelte';

  /**
   * The address book (CX3, plan §4.8): addresses kept with their map pin,
   * labelled Home / Work / Other, one default. Add and edit in one sheet:
   * the pin first (drag the map or "Use my location"), then the lines the
   * rider reads. Used at checkout by every Luna business.
   *
   * MAP-4: the pin is the same `GuestAddressMap` as the delivery sheet
   * (Mapbox `PinPicker` + optional search, or the Leaflet fallback), and
   * the address near the pin fills the lines the guest hasn't typed. With
   * Mapbox a saved address shows a small static map of its pin (lazy, one
   * Static Images request; the address is its alt text, never sent).
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  const mapbox = mapboxSetup();
  const c = storeClient();

  type Load = { state: 'loading' } | { state: 'ready'; value: CustomerAddress[] } | { state: 'error' };
  let addresses = $state<Load>({ state: 'loading' });
  let note = $state<string | null>(null);

  async function load() {
    addresses = { state: 'loading' };
    try {
      addresses = { state: 'ready', value: await fetchAddresses(c) };
    } catch {
      addresses = { state: 'error' };
    }
  }
  onMount(() => void load());

  // ── Labels ──
  type LabelId = 'home' | 'work' | 'other';
  const LABELS: { value: LabelId; label: () => string; icon: 'home' | 'store' | 'map-point' }[] = [
    { value: 'home', label: m.store_acct_label_home, icon: 'home' },
    { value: 'work', label: m.store_acct_label_work, icon: 'store' },
    { value: 'other', label: m.store_acct_label_other, icon: 'map-point' },
  ];
  const labelOf = (raw: string | null): LabelId | null => {
    const v = raw?.trim().toLowerCase();
    return v === 'home' || v === 'work' || v === 'other' ? v : null;
  };
  /** The label to show: ours in the guest's language, anything else as it was saved. */
  function labelText(raw: string | null): string {
    const id = labelOf(raw);
    return id ? LABELS.find((l) => l.value === id)!.label() : raw?.trim() || m.store_acct_label_address();
  }
  const iconOf = (raw: string | null) => LABELS.find((l) => l.value === labelOf(raw))?.icon ?? 'map-point';

  // ── Editor ──
  const EMPTY: AddressDraft = { line1: '', line2: '', landmark: '', city: '', state: '', pincode: '', pin: null };
  let editorOpen = $state(false);
  let editing = $state<CustomerAddress | null>(null);
  let draft = $state<AddressDraft>({ ...EMPTY });
  let label = $state<LabelId>('home');
  let makeDefault = $state(false);
  let errors = $state<Record<string, string>>({});
  let saving = $state(false);
  let saveError = $state<string | null>(null);
  /** Where the editor's map opens: the address's pin, else near the default address, else all of India. */
  let center = $state<{ lat: number; lng: number }>(INDIA);
  let wideZoom = $state(4);

  function defaultPin(): { lat: number; lng: number } | null {
    if (addresses.state !== 'ready') return null;
    const a = addresses.value.find((x) => x.isDefault && x.lat !== null) ?? addresses.value.find((x) => x.lat !== null);
    return a && a.lat !== null && a.lng !== null ? { lat: a.lat, lng: a.lng } : null;
  }
  let auto: GuestAutoFill = {};

  function moved({ at }: GuestPinMove) {
    draft = { ...draft, pin: at };
  }

  function addressed(address: GeocodedAddress, mode: 'replace' | 'refresh' | 'fill-empty') {
    const r = prefillGuestAddress(draft, address, auto, mode);
    auto = r.auto;
    if (r.changed) draft = r.draft;
  }

  function openNew() {
    editing = null;
    draft = { ...EMPTY };
    label = 'home';
    makeDefault = addresses.state === 'ready' && addresses.value.length === 0;
    errors = {};
    const near = defaultPin();
    center = near ?? INDIA;
    wideZoom = near ? 13 : 4;
    auto = {};
    editorOpen = true;
  }

  function openEdit(a: CustomerAddress) {
    editing = a;
    draft = {
      line1: a.line1,
      line2: a.line2 ?? '',
      landmark: a.landmark ?? '',
      city: a.city,
      state: a.state ?? '',
      pincode: a.pincode,
      pin: a.lat !== null && a.lng !== null ? { lat: a.lat, lng: a.lng } : null,
    };
    label = labelOf(a.label) ?? 'other';
    makeDefault = a.isDefault;
    errors = {};
    center = draft.pin ?? INDIA;
    auto = {};
    editorOpen = true;
  }

  async function save() {
    const parsed = indianAddressSchema.safeParse(draft);
    const next: Record<string, string> = {};
    if (!parsed.success) for (const i of parsed.error.issues) next[String(i.path[0])] ??= guestFieldError(i.message);
    if (!draft.pin) next.pin = m.store_checkout_drop_pin();
    errors = next;
    saveError = null;
    if (Object.keys(next).length) return;
    saving = true;
    const body = {
      label,
      line1: draft.line1,
      line2: draft.line2,
      landmark: draft.landmark,
      city: draft.city,
      state: draft.state,
      pincode: draft.pincode,
      lat: draft.pin!.lat,
      lng: draft.pin!.lng,
      ...(makeDefault && { isDefault: true }),
    };
    try {
      if (editing) await updateAddress(c, editing.id, body);
      else await createAddress(c, { ...body, line2: body.line2 || undefined, landmark: body.landmark || undefined });
      editorOpen = false;
      await load();
    } catch (err) {
      saveError = err instanceof ApiError ? toPresentedError(err).message : m.store_account_save_failed();
    } finally {
      saving = false;
    }
  }

  async function makeItDefault(a: CustomerAddress) {
    note = null;
    try {
      await setDefaultAddress(c, a.id);
      await load();
    } catch {
      note = m.store_account_action_failed();
    }
  }

  let removing = $state<CustomerAddress | null>(null);
  async function remove() {
    const a = removing;
    removing = null;
    if (!a) return;
    try {
      await deleteAddress(c, a.id);
      await load();
    } catch {
      note = m.store_account_action_failed();
    }
  }
</script>

<svelte:head><title>{m.store_acct_title({ section: m.store_account_addresses(), name: appName })}</title></svelte:head>

<div class="flex flex-wrap items-center justify-between gap-4">
  <h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">
    {m.store_account_addresses()}
  </h1>
  <Button class="h-11 gap-1.5 rounded-full px-5" onclick={openNew}>
    <Icon name="plus" size={20} />
    {m.store_acct_add_address()}
  </Button>
</div>
<p class="mt-2 text-[0.9375rem] leading-6 text-muted-foreground">{m.store_acct_addresses_intro()}</p>

{#if note}<Alert tone="destructive" role="alert" class="mt-4">{note}</Alert>{/if}

<div class="mt-6">
  {#if addresses.state === 'loading'}
    <ul class="divide-y divide-border" aria-hidden="true">
      {#each [0, 1] as i (i)}
        <li class="flex gap-4 py-4"><Skeleton class="size-6 rounded-md" /><div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-64" /></div></li>
      {/each}
    </ul>
  {:else if addresses.state === 'error'}
    <div class="flex items-center justify-between gap-3 border-t border-border py-4 text-sm">
      <p class="text-muted-foreground">{m.store_account_failed()}</p>
      <Button variant="outline" size="sm" onclick={load}>{m.common_retry()}</Button>
    </div>
  {:else if addresses.value.length === 0}
    <div class="border-t border-border py-6">
      <p class="text-[0.9375rem]">{m.store_account_no_addresses()}</p>
    </div>
  {:else}
    <ul class="divide-y divide-border border-t border-border" data-testid="address-list">
      {#each addresses.value as a (a.id)}
        <li class="flex items-start gap-4 py-4">
          {#if mapbox && a.lat !== null && a.lng !== null}
            <StaticMap
              token={mapbox.token}
              center={{ lat: a.lat, lng: a.lng }}
              zoom={16}
              address={addressText(a)}
              class="size-24 shrink-0 overflow-hidden rounded-xl border border-border"
            />
          {:else}
            <Icon name={iconOf(a.label)} size={24} class="mt-0.5 shrink-0 text-muted-foreground" />
          {/if}
          <div class="min-w-0 flex-1">
            <p class="flex flex-wrap items-center gap-x-2 font-medium">
              {labelText(a.label)}
              {#if a.isDefault}<span class="text-sm font-normal text-muted-foreground">· {m.store_account_default()}</span>{/if}
            </p>
            <p class="mt-0.5 text-[0.9375rem] leading-6 text-muted-foreground">{addressText(a)}</p>
            {#if a.lat === null}
              <p class="mt-1 text-sm text-warning-soft-foreground">{m.store_checkout_add_pin_here()}</p>
            {/if}
            <div class="mt-2 -ml-3 flex flex-wrap gap-1">
              <Button variant="ghost" size="sm" onclick={() => openEdit(a)} aria-label={m.store_acct_edit_address({ label: labelText(a.label) })}>
                {m.common_edit()}
              </Button>
              {#if !a.isDefault}
                <Button variant="ghost" size="sm" onclick={() => makeItDefault(a)}>{m.store_account_make_default()}</Button>
              {/if}
              <Button variant="destructive-ghost" size="sm" onclick={() => (removing = a)} aria-label={m.store_acct_delete_address_named({ label: labelText(a.label) })}>
                {m.common_delete()}
              </Button>
            </div>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<Sheet.Root bind:open={editorOpen}>
  <Sheet.Content
    side="bottom"
    class="flex max-h-[94dvh] flex-col rounded-t-[1.75rem] p-0 md:inset-x-auto md:left-1/2 md:w-[min(36rem,calc(100%-3rem))] md:-translate-x-1/2"
  >
    <Sheet.Header class="px-5 pt-6 text-left">
      <Sheet.Title class="text-xl font-semibold">
        {editing ? m.store_acct_edit_address_title() : m.store_account_new_address()}
      </Sheet.Title>
      <Sheet.Description>{m.store_account_new_address_body()}</Sheet.Description>
    </Sheet.Header>
    <div class="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
      {#if editorOpen}
        <div class="flex flex-col gap-5">
          <div class="flex flex-col gap-2">
            <p id="addr-label" class="text-sm font-medium">{m.store_acct_label_title()}</p>
            <SegmentedControl
              value={label}
              options={LABELS.map((l) => ({ value: l.value, label: l.label(), icon: l.icon }))}
              onValueChange={(v) => (label = v as LabelId)}
              aria-labelledby="addr-label"
              block
              size="touch"
            />
          </div>
          <div class="flex flex-col gap-2">
            {#await import('$lib/store/GuestAddressMap.svelte')}
              <Skeleton class="h-64 rounded-2xl" />
            {:then { default: GuestAddressMap }}
              <GuestAddressMap
                {center}
                precise={!!draft.pin}
                onMove={moved}
                onAddress={addressed}
                {wideZoom}
                class="h-64 overflow-hidden rounded-2xl"
              />
            {/await}
            {#if errors.pin}<p class="text-sm text-destructive" role="alert">{errors.pin}</p>{/if}
          </div>
          <AddressFields bind:value={draft} {errors} />
          <Field.Root orientation="horizontal">
            <Checkbox bind:checked={makeDefault} disabled={editing?.isDefault} />
            <Field.Label class="font-normal">{m.store_acct_use_as_default()}</Field.Label>
          </Field.Root>
          <p class="text-sm leading-6 text-muted-foreground">{m.store_acct_address_privacy()}</p>
        </div>
      {/if}
    </div>
    <div class="border-t border-border px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {#if saveError}<Alert tone="destructive" role="alert" class="mb-3">{saveError}</Alert>{/if}
      <Button size="touch" class="h-14 w-full rounded-full" onclick={save} disabled={saving}>
        {saving ? m.common_saving() : m.store_account_save_address()}
      </Button>
    </div>
  </Sheet.Content>
</Sheet.Root>

<ConfirmDialog
  open={removing !== null}
  title={m.store_account_delete_address()}
  confirmLabel={m.common_delete()}
  cancelLabel={m.store_account_keep_it()}
  tone="destructive"
  onConfirm={remove}
  onCancel={() => (removing = null)}
/>
