<script lang="ts">
  import { untrack } from 'svelte';
  import { Button, Icon, Sheet, cn } from '@ocopus/ui';
  import {
    ApiError,
    addressText,
    checkDelivery,
    createAddress,
    fetchAddresses,
    updateAddress,
    type CustomerAddress,
    type DeliveryCheck,
    type DeliverySpot,
  } from '@ocopus/client-core';
  import { indianAddressSchema } from '@ocopus/validation';
  import { m } from '@ocopus/i18n/messages';
  import { INDIA } from '$lib/delivery/leaflet';
  import AddressFields, { type AddressDraft } from './AddressFields.svelte';
  import CenterPinMap from './CenterPinMap.svelte';
  import DeliveryCheckLine from './DeliveryCheckLine.svelte';
  import { onlineStore } from './context.svelte';
  import { customer, storeClient } from './customer.svelte';
  import { guestFieldError } from './field-error';

  /**
   * "Deliver to" (plan §4.8, §6.1): pin first. The map opens on the saved
   * spot, the default saved address, or the outlet's area; the guest moves
   * the map under the fixed pin (or taps "Use my location", the only time
   * location is asked) and sees at once whether we deliver there, the fee
   * and the arrival window (one check, 400 ms after the map stops). Then the
   * flat / street, landmark and pincode, and "Deliver here". A signed-in
   * guest picks a saved address in one tap; a new one is saved to their
   * address book with its pin. Out of area: the way out is Pickup, and the
   * menu stays open behind.
   */
  interface Props {
    /** The outlet pin (the map's start and a store marker), when public. */
    outlet?: { lat: number; lng: number } | null;
  }

  let { outlet = null }: Props = $props();

  const store = onlineStore();
  const { delivery, cart, slug } = store;
  const config = $derived(store.config);
  const currency = $derived(config.business.currency);
  const zone = $derived(config.business.timezone);
  const takesPickup = $derived(config.orderTypes.includes('takeaway'));

  const EMPTY: AddressDraft = { line1: '', line2: '', landmark: '', city: '', state: '', pincode: '', pin: null };

  let draft = $state<AddressDraft>({ ...EMPTY });
  let label = $state<string | null>(null);
  let addressId = $state<string | null>(null);
  /** Where the map is (and jumps to when this changes). */
  let center = $state<{ lat: number; lng: number }>(INDIA);
  let precise = $state(false);
  let errors = $state<Record<string, string>>({});
  let saving = $state(false);
  let saveError = $state<string | null>(null);
  let locating = $state(false);
  let locateError = $state<string | null>(null);
  let saved = $state<CustomerAddress[] | null>(null);
  let check = $state<DeliveryCheck | null>(null);
  let checkStatus = $state<'idle' | 'loading' | 'ready' | 'error'>('idle');
  /** The map remounts per opening, so it starts where this opening starts. */
  let opening = $state(0);

  function fill(a: CustomerAddress) {
    addressId = a.id;
    label = a.label;
    draft = {
      line1: a.line1,
      line2: a.line2 ?? '',
      landmark: a.landmark ?? '',
      city: a.city,
      state: a.state ?? '',
      pincode: a.pincode,
      pin: a.lat !== null && a.lng !== null ? { lat: a.lat, lng: a.lng } : null,
    };
    if (draft.pin) {
      center = draft.pin;
      precise = true;
    }
    errors = {};
  }

  function fromSpot(s: DeliverySpot) {
    addressId = s.addressId;
    label = s.label;
    draft = { line1: s.line1, line2: s.line2, landmark: s.landmark, city: s.city, state: s.state, pincode: s.pincode, pin: s.pin };
    center = s.pin;
    precise = true;
  }

  // Each opening starts from the saved spot, else the default address, else the outlet.
  $effect(() => {
    if (!delivery.sheetOpen) return;
    untrack(() => {
      opening += 1;
      errors = {};
      saveError = null;
      locateError = null;
      check = null;
      checkStatus = 'idle';
      if (delivery.spot) fromSpot(delivery.spot);
      else {
        draft = { ...EMPTY };
        label = null;
        addressId = null;
        center = outlet ?? INDIA;
        precise = false;
      }
      if (draft.pin) runCheck(draft.pin, 0);
      if (customer.user) {
        saved = null;
        fetchAddresses(storeClient())
          .then((list) => {
            saved = list;
            const def = list.find((a) => a.isDefault) ?? list[0];
            if (!delivery.spot && def && !draft.pin) {
              fill(def);
              if (draft.pin) runCheck(draft.pin, 0);
            }
          })
          .catch(() => (saved = []));
      } else saved = [];
    });
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  function runCheck(at: { lat: number; lng: number }, delay = 400) {
    clearTimeout(timer);
    checkStatus = 'loading';
    timer = setTimeout(async () => {
      const mine = ++seq;
      try {
        const subtotal = cart.quote?.pricing.subtotal ?? cart.roughSubtotal;
        const next = await checkDelivery(storeClient(), slug, { lat: at.lat, lng: at.lng, ...(subtotal > 0 && { subtotal }) });
        if (mine !== seq) return;
        check = next;
        checkStatus = 'ready';
      } catch (err) {
        if (mine !== seq) return;
        if (err instanceof ApiError && err.status === 429) {
          runCheck(at, Math.max(1, err.retryAfterSeconds ?? 2) * 1000);
          return;
        }
        checkStatus = 'error';
      }
    }, delay);
  }

  function moved(at: { lat: number; lng: number }) {
    draft = { ...draft, pin: at };
    precise = true;
    runCheck(at);
  }

  function locate() {
    if (!('geolocation' in navigator)) {
      locateError = m.store_location_unsupported();
      return;
    }
    locating = true;
    locateError = null;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        locating = false;
        const at = {
          lat: Math.round(pos.coords.latitude * 1e6) / 1e6,
          lng: Math.round(pos.coords.longitude * 1e6) / 1e6,
        };
        center = at;
        moved(at);
      },
      () => {
        locating = false;
        locateError = m.store_location_failed();
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }

  function pickup() {
    cart.setOrderType('takeaway');
    delivery.sheetOpen = false;
  }

  const canSave = $derived(!!draft.pin && !saving && !(check && !check.serviceable));

  async function save() {
    saveError = null;
    const parsed = indianAddressSchema.safeParse({
      ...draft,
      line2: draft.line2 || undefined,
      landmark: draft.landmark || undefined,
    });
    const next: Record<string, string> = {};
    if (!parsed.success) {
      for (const issue of parsed.error.issues) next[String(issue.path[0])] ??= guestFieldError(issue.message);
    }
    if (!draft.pin) next.pin = m.store_checkout_drop_pin();
    errors = next;
    if (Object.keys(next).length > 0 || !draft.pin) {
      document.querySelector('[data-address-sheet] [aria-invalid="true"]')?.scrollIntoView({ block: 'center' });
      return;
    }
    const pin = draft.pin;
    saving = true;
    let id = addressId;
    try {
      if (customer.user) {
        const from = saved?.find((a) => a.id === addressId) ?? null;
        if (from) {
          // A saved address whose pin moved (or never had one, ONL-FR-66) keeps the new pin.
          if (from.lat !== pin.lat || from.lng !== pin.lng) {
            await updateAddress(storeClient(), from.id, { lat: pin.lat, lng: pin.lng }).catch(() => undefined);
          }
        } else {
          await createAddress(storeClient(), {
            line1: draft.line1.trim(),
            line2: draft.line2.trim() || undefined,
            landmark: draft.landmark.trim() || undefined,
            city: draft.city.trim(),
            state: draft.state.trim(),
            pincode: draft.pincode.trim(),
            lat: pin.lat,
            lng: pin.lng,
          })
            .then(() => fetchAddresses(storeClient()))
            .then((list) => {
              id =
                list.find((a) => a.line1 === draft.line1.trim() && a.pincode === draft.pincode.trim())?.id ?? null;
            })
            .catch(() => undefined);
        }
      }
      delivery.set({
        pin,
        line1: draft.line1.trim(),
        line2: draft.line2.trim(),
        landmark: draft.landmark.trim(),
        city: draft.city.trim(),
        state: draft.state.trim(),
        pincode: draft.pincode.trim(),
        label,
        addressId: id,
      });
      if (cart.cart.orderType !== 'delivery') cart.setOrderType('delivery');
      delivery.sheetOpen = false;
    } catch {
      saveError = m.store_dlv_save_failed();
    } finally {
      saving = false;
    }
  }

  const savedWithPin = $derived((saved ?? []).slice(0, 6));
</script>

<Sheet.Root bind:open={delivery.sheetOpen}>
  <Sheet.Content
    side="bottom"
    data-address-sheet
    class="flex h-[94dvh] max-h-[94dvh] flex-col gap-0 rounded-t-[1.75rem] p-0 md:inset-x-auto md:bottom-6 md:left-1/2 md:h-[min(52rem,calc(100dvh-3rem))] md:max-h-[calc(100dvh-3rem)] md:w-[min(40rem,calc(100%-3rem))] md:-translate-x-1/2 md:rounded-2xl md:border"
  >
    <div class="absolute inset-x-0 top-2 z-10 flex justify-center" aria-hidden="true">
      <span class="h-1.5 w-10 rounded-full bg-foreground/15"></span>
    </div>
    <div class="px-5 pt-7 pb-3">
      <Sheet.Title class="pr-10 font-heading text-[1.375rem] leading-7 font-semibold tracking-[-0.01em]">
        {m.store_dlv_sheet_title()}
      </Sheet.Title>
      <Sheet.Description class="mt-1 text-sm text-muted-foreground">{m.store_dlv_sheet_help()}</Sheet.Description>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {#if savedWithPin.length > 0}
        <div class="px-5 pb-4">
          <h3 class="sr-only">{m.store_dlv_saved_title()}</h3>
          <ul class="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1" role="radiogroup" aria-label={m.store_dlv_saved_title()}>
            {#each savedWithPin as a (a.id)}
              <li class="shrink-0" role="none">
                <Button
                  variant="outline"
                  class={cn(
                    'h-auto max-w-[15rem] flex-col items-start gap-0.5 rounded-2xl px-4 py-2.5 text-left',
                    addressId === a.id && 'border-primary bg-primary/5 ring-1 ring-primary',
                  )}
                  role="radio"
                  aria-checked={addressId === a.id}
                  onclick={() => {
                    fill(a);
                    if (draft.pin) runCheck(draft.pin, 0);
                    else check = null;
                  }}
                >
                  <span class="flex items-center gap-1.5 font-semibold">
                    <Icon name={a.label?.toLowerCase() === 'home' ? 'home' : 'map-point'} size={16} />
                    {a.label ?? a.line1}
                  </span>
                  <span class="w-full truncate text-xs font-normal text-muted-foreground">{addressText(a)}</span>
                </Button>
              </li>
            {/each}
          </ul>
        </div>
      {/if}

      <div class="relative">
        {#key opening}
          <CenterPinMap {center} {precise} {outlet} onMove={moved} class="h-[42dvh] min-h-64 md:h-80" />
        {/key}
        <Button
          variant="secondary"
          size="sm"
          class="absolute right-3 bottom-3 z-[600] gap-2 rounded-full shadow-md"
          onclick={locate}
          disabled={locating}
        >
          <Icon name="locate" size={16} />
          {locating ? m.store_location_finding() : m.store_location_use_mine()}
        </Button>
      </div>
      {#if locateError}<p class="px-5 pt-2 text-sm text-destructive" role="alert">{locateError}</p>{/if}

      <div class="border-b border-border px-5 py-4">
        <DeliveryCheckLine
          {check}
          quote={delivery.spot && draft.pin && delivery.spot.pin.lat === draft.pin.lat && delivery.spot.pin.lng === draft.pin.lng ? cart.quote : null}
          status={checkStatus}
          {currency}
          timeZone={zone}
          onPickup={takesPickup ? pickup : undefined}
          onRetry={() => draft.pin && runCheck(draft.pin, 0)}
          idleText={m.store_dlv_move_map()}
        />
        {#if errors.pin}<p class="mt-2 text-sm text-destructive" role="alert">{errors.pin}</p>{/if}
      </div>

      <div class="px-5 py-5">
        <AddressFields bind:value={draft} {errors} showPin={false} />
        <p class="mt-4 flex gap-2 text-xs text-muted-foreground">
          <Icon name="privacy" size={16} class="shrink-0" />
          {m.store_dlv_shared_with_rider()}
        </p>
      </div>
    </div>

    <div class="border-t border-border bg-background px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {#if saveError}<p class="mb-2 text-sm text-destructive" role="alert">{saveError}</p>{/if}
      <Button
        size="touch"
        class="h-14 w-full rounded-full bg-foreground text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
        disabled={!canSave}
        onclick={save}
        data-testid="deliver-here"
      >
        {saving ? m.store_dlv_saving() : m.store_dlv_deliver_here()}
      </Button>
    </div>
  </Sheet.Content>
</Sheet.Root>
