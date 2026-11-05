<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import { INDIAN_STATES } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import Input from '../input/Input.svelte';
  import Select from '../select/Select.svelte';
  import { Field } from '../field';
  import PlaceSearch from './PlaceSearch.svelte';
  import PinPicker, { type PinAddress, type PinSettle } from './PinPicker.svelte';
  import StaticMap from './StaticMap.svelte';
  import { publicToken, type LatLng } from './config';
  import type { Place, PlaceClient, ReverseGeocoder, SearchBias } from './geocode';
  import type { LocateResult } from './locate';
  import type { RecentStore } from './recent';
  import {
    ADDRESS_PARTS,
    addressLine,
    prefill,
    shapeAddress,
    type AddressFields,
    type AddressPart,
    type FillMode,
    type LocationValue,
  } from './location';

  /**
   * The one location form control (MAP-2): search → confirm the spot on a
   * `PinPicker` → the address parts, prefilled from the geocode and all
   * editable. Typed changes are never overwritten by a later pin move.
   *
   * Output (`onChange`): the address, `at`, `placeId`, `source`
   * (`search|gps|pin|typed`) and `accuracyM`. Storing the last three is
   * MAP-3's migration; callers keep what their API takes today.
   *
   * Cost: the live map loads only while the spot is being set ("Use my
   * location", "Set it on the map", a search pick, "Move the pin"); a
   * confirmed spot is a static preview. Without a token: no search and no
   * map, only the fields (and the caller's `fallbackMap`).
   */
  interface Props {
    value: LocationValue;
    onChange: (next: LocationValue) => void;
    /** Public `pk.` token; empty = typed address only. */
    token?: string;
    style?: string | null;
    /** Search near the business; `country: 'IN'` keeps results in India. */
    bias?: SearchBias;
    /** The map's name ("Outlet location"). */
    label?: string;
    /** Which address parts the form shows (others merge into line 1 or drop). */
    fields?: readonly AddressPart[];
    /** ISO alpha-2; India picks the state from our list. */
    country?: string;
    errors?: Partial<Record<AddressPart, string>>;
    /** Shown instead of the map when there is no token (e.g. the Leaflet picker). */
    fallbackMap?: Snippet;
    disabled?: boolean;
    /** Recent picks (the app's per-user store); never for a guest's or customer's address. */
    recent?: RecentStore | null;
    client?: PlaceClient;
    geocoder?: ReverseGeocoder;
    locate?: () => Promise<LocateResult>;
  }

  let {
    value,
    onChange,
    token = '',
    style = null,
    bias = {},
    label,
    fields = ADDRESS_PARTS,
    country = 'IN',
    errors = {},
    fallbackMap,
    disabled = false,
    recent = null,
    client,
    geocoder,
    locate,
  }: Props = $props();

  const INDIA: LatLng = { lat: 22.5, lng: 79 };
  const pk = $derived(publicToken(token));
  const mapLabel = $derived(label ?? m.ui_location_map_label());
  const stateOptions = INDIAN_STATES.map((s) => ({ value: s.name, label: s.name }));

  type Mode = 'none' | 'editing' | 'confirmed';
  let mode = $state<Mode>(untrack(() => (value.at ? 'confirmed' : 'none')));
  let locateOnStart = $state(false);
  /** Where the picker opens; moves when a search is picked. */
  let pickerCenter = $state<LatLng>(untrack(() => value.at ?? bias.proximity ?? INDIA));
  let pickerZoom = $state(untrack(() => (value.at ? 17 : bias.proximity ? 13 : 4)));
  /** The spot under the pin right now (set once the picker settles). */
  let here: LatLng | null = null;
  /** What the last prefill wrote, part by part: equal = not edited since. */
  let auto: Partial<AddressFields> = {};
  let filledNote = $state(false);
  /** The search pick's line, for the picker until the pin moves. */
  let pickedLabel = $state<string | null>(null);

  const show = (part: AddressPart) => fields.includes(part);

  function emit(patch: Partial<LocationValue>) {
    onChange({ ...value, ...patch, address: { ...value.address, ...(patch.address ?? {}) } });
  }

  function fill(incoming: AddressFields, how: FillMode, base: LocationValue = value) {
    const r = prefill(base.address, incoming, auto, how);
    auto = r.auto;
    if (r.changed.length) filledNote = true;
    return r.fields;
  }

  function picked(place: Place) {
    pickerCenter = place.at;
    pickerZoom = 17;
    pickedLabel = place.label;
    locateOnStart = false;
    mode = 'editing';
    here = place.at;
    const next: LocationValue = {
      ...value,
      at: place.at,
      placeId: place.placeId,
      source: 'search',
      accuracyM: null,
    };
    onChange({
      ...next,
      address: fill(shapeAddress({ ...place.address }, fields), 'replace', next),
    });
  }

  function openPicker(withLocation: boolean) {
    pickedLabel = null;
    locateOnStart = withLocation;
    pickerCenter = value.at ?? bias.proximity ?? INDIA;
    pickerZoom = value.at ? 17 : bias.proximity ? 13 : 4;
    mode = 'editing';
  }

  function settle(s: PinSettle) {
    here = s.at;
    if (s.source === 'initial') return;
    emit({ at: s.at, source: s.source, accuracyM: s.accuracyM, placeId: null });
  }

  function addressed({ place, moved }: PinAddress) {
    if (!place) return;
    emit({ address: fill(shapeAddress(place.address, fields), moved ? 'refresh' : 'fill-empty') });
  }

  function confirm() {
    if (!value.at && here) emit({ at: here, source: 'pin', placeId: null, accuracyM: null });
    mode = 'confirmed';
    locateOnStart = false;
  }

  function setPart(part: AddressPart, v: string) {
    emit({
      address: { [part]: v } as Partial<AddressFields> as AddressFields,
      ...(value.at ? {} : { source: 'typed' }),
    });
  }

  const line = $derived(addressLine(value.address));
</script>

<div class="@container flex flex-col gap-4">
  {#if pk || client}
    <Field.Root>
      <Field.Label>{m.ui_location_search_label()}</Field.Label>
      <PlaceSearch {token} {client} {bias} {recent} onPick={picked} {disabled} />
    </Field.Root>
  {/if}

  {#if !pk}
    {@render fallbackMap?.()}
  {:else if mode === 'editing'}
    <PinPicker
      {token}
      {style}
      center={pickerCenter}
      zoom={pickerZoom}
      label={mapLabel}
      {geocoder}
      {locate}
      {locateOnStart}
      placeLabel={pickedLabel}
      onSettle={settle}
      onAddress={addressed}
      class="h-64 @[40rem]:h-80"
    >
      {#snippet actions()}
        <Button class="gap-2 rounded-full" onclick={confirm} {disabled}>
          <Icon name="check" size={20} />
          {m.ui_location_confirm()}
        </Button>
      {/snippet}
    </PinPicker>
  {:else if mode === 'confirmed' && value.at}
    <div class="flex flex-col gap-3">
      <StaticMap
        {token}
        center={value.at}
        zoom={16}
        address={line}
        class="h-44 rounded-2xl border border-border"
      />
      <div class="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          class="gap-2 rounded-full"
          onclick={() => openPicker(false)}
          {disabled}
        >
          <Icon name="map" size={20} />
          {m.ui_location_adjust()}
        </Button>
        <p class="text-sm text-success" role="status">{m.ui_location_confirmed()}</p>
      </div>
    </div>
  {:else}
    <div class="flex flex-col gap-3 rounded-2xl border border-dashed border-border px-4 py-5">
      <p class="text-sm text-muted-foreground">{m.ui_location_no_pin()}</p>
      <div class="flex flex-wrap gap-3">
        <Button
          variant="outline"
          class="gap-2 rounded-full"
          onclick={() => openPicker(true)}
          {disabled}
        >
          <Icon name="locate" size={20} />
          {m.store_location_use_mine()}
        </Button>
        <Button
          variant="ghost"
          class="gap-2 rounded-full"
          onclick={() => openPicker(false)}
          {disabled}
        >
          <Icon name="map" size={20} />
          {m.store_location_set_on_map()}
        </Button>
      </div>
    </div>
  {/if}

  {#if filledNote}
    <p class="text-[0.8125rem] leading-5 text-muted-foreground" role="status">
      {m.ui_location_prefilled()}
    </p>
  {/if}

  <div class="flex flex-col gap-4">
    {#if show('line1')}
      <Field.Root invalid={!!errors.line1}>
        <Field.Label>{m.ui_location_line1()}</Field.Label>
        <Input
          value={value.address.line1}
          oninput={(e) => setPart('line1', e.currentTarget.value)}
          autocomplete="address-line1"
          maxlength={200}
          {disabled}
        />
        <Field.Error message={errors.line1} />
      </Field.Root>
    {/if}
    {#if show('landmark') || show('area')}
      <div class="grid gap-4 @[30rem]:grid-cols-2">
        {#if show('landmark')}
          <Field.Root invalid={!!errors.landmark}>
            <Field.Label>{m.ui_location_landmark()}</Field.Label>
            <Input
              value={value.address.landmark}
              oninput={(e) => setPart('landmark', e.currentTarget.value)}
              maxlength={120}
              {disabled}
            />
            <Field.Error message={errors.landmark} />
          </Field.Root>
        {/if}
        {#if show('area')}
          <Field.Root invalid={!!errors.area}>
            <Field.Label>{m.ui_location_area()}</Field.Label>
            <Input
              value={value.address.area}
              oninput={(e) => setPart('area', e.currentTarget.value)}
              autocomplete="address-line2"
              maxlength={120}
              {disabled}
            />
            <Field.Error message={errors.area} />
          </Field.Root>
        {/if}
      </div>
    {/if}
    <div class="grid gap-4 @[30rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_7rem]">
      {#if show('city')}
        <Field.Root invalid={!!errors.city}>
          <Field.Label>{m.ui_location_city()}</Field.Label>
          <Input
            value={value.address.city}
            oninput={(e) => setPart('city', e.currentTarget.value)}
            autocomplete="address-level2"
            maxlength={100}
            {disabled}
          />
          <Field.Error message={errors.city} />
        </Field.Root>
      {/if}
      {#if show('state')}
        <Field.Root invalid={!!errors.state}>
          <Field.Label>{m.ui_location_state()}</Field.Label>
          {#if country === 'IN'}
            <Select
              options={stateOptions}
              placeholder={m.ui_location_state_placeholder()}
              value={value.address.state}
              onValueChange={(v) => setPart('state', v)}
              {disabled}
            />
          {:else}
            <Input
              value={value.address.state}
              oninput={(e) => setPart('state', e.currentTarget.value)}
              autocomplete="address-level1"
              maxlength={100}
              {disabled}
            />
          {/if}
          <Field.Error message={errors.state} />
        </Field.Root>
      {/if}
      {#if show('pincode')}
        <Field.Root invalid={!!errors.pincode}>
          <Field.Label>{m.ui_location_pincode()}</Field.Label>
          <Input
            value={value.address.pincode}
            oninput={(e) => setPart('pincode', e.currentTarget.value)}
            inputmode="numeric"
            maxlength={6}
            autocomplete="postal-code"
            {disabled}
          />
          <Field.Error message={errors.pincode} />
        </Field.Root>
      {/if}
    </div>
  </div>
</div>
