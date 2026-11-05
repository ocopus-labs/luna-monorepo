<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import {
    fetchGuestOutlets,
    formatKm,
    rankOutlets,
    type GuestOutlets,
    type LatLngPoint,
  } from '@ocopus/client-core';
  import { Alert, Button, Icon, Skeleton } from '@ocopus/ui';
  import { MapMarker, MapView, type MapboxMap } from '@ocopus/ui/maps';
  import { m } from '@ocopus/i18n/messages';
  import { mapboxSetup } from '$lib/maps/provider';
  import { businessPaths } from './business.svelte';
  import { storeClient } from './customer.svelte';
  import { locateDevice, locateFailureMessage } from './locate-device';

  /**
   * "Outlets near you" for a brand (MAP-4, maps-plan §5): the brand's other
   * outlets as rows (name, city, straight-line distance) and, with Mapbox,
   * a map of them behind "Show map" (one map load, only on that tap).
   *
   * The distance is from a point the guest already gave, worked out on the
   * device: their delivery spot, or "Near me" (location asked only on that
   * tap, the fix never sent anywhere, and the map frames the outlets only,
   * never the guest's point). Each outlet carries only what its own
   * guest page shows (city with the address shown, pin with the map shown).
   */
  interface Props {
    slug: string;
    /** The guest's delivery spot on this business, if any. */
    from?: LatLngPoint | null;
    /** Heading level: 2 on the home, 3 in the info sheet. */
    level?: 2 | 3;
  }

  let { slug, from: spot = null, level = 2 }: Props = $props();

  const mapbox = mapboxSetup();
  const SHOWN = 5;

  type Load = { state: 'loading' } | { state: 'ready'; value: GuestOutlets } | { state: 'error' };
  let data = $state<Load>({ state: 'loading' });
  let near = $state<LatLngPoint | null>(null);
  let locating = $state(false);
  let locateError = $state<string | null>(null);
  let all = $state(false);

  async function load() {
    data = { state: 'loading' };
    try {
      data = { state: 'ready', value: await fetchGuestOutlets(storeClient(), slug) };
    } catch {
      data = { state: 'error' };
    }
  }
  onMount(() => void load());

  const from = $derived(near ?? spot);
  const brand = $derived(data.state === 'ready' ? data.value.brand : null);
  const ranked = $derived(data.state === 'ready' ? rankOutlets(data.value.outlets, from) : []);
  const shown = $derived(all ? ranked : ranked.slice(0, SHOWN));
  const pinned = $derived(data.state === 'ready' ? data.value.outlets.filter((o) => o.pin) : []);
  const here = $derived(data.state === 'ready' ? (data.value.outlets.find((o) => o.current)?.pin ?? null) : null);

  async function nearMe() {
    locating = true;
    locateError = null;
    const r = await locateDevice();
    locating = false;
    if (!r.ok) {
      locateError = locateFailureMessage(r.reason);
      return;
    }
    near = { lat: r.lat, lng: r.lng };
  }

  const hrefOf = (outletSlug: string) => businessPaths(outletSlug).landing;

  /**
   * Frame the outlets once the map is drawn. Never the guest's own point:
   * the tiles fetched for it would tell Mapbox roughly where they are.
   */
  function frame(map: MapboxMap) {
    const points = pinned.map((o) => o.pin!);
    if (points.length < 2) return;
    const lngs = points.map((p) => p.lng);
    const lats = points.map((p) => p.lat);
    map.fitBounds(
      [
        [Math.min(...lngs), Math.min(...lats)],
        [Math.max(...lngs), Math.max(...lats)],
      ],
      { padding: 48, maxZoom: 15, duration: 0 },
    );
  }

  const headingId = $derived(`brand-outlets-${slug}`);
  // The map opens at zoom 11 and then frames the outlets. Below zoom 12
  // `MapView` draws no Static Images preview (MAP-1's rule), so the closed
  // map costs nothing: only "Show map" makes one map load.
</script>

{#if data.state === 'loading'}
  <div class="flex flex-col gap-3" aria-hidden="true">
    <Skeleton class="h-6 w-48" />
    {#each [0, 1, 2] as i (i)}
      <div class="flex items-center gap-3 py-1"><Skeleton class="size-9 rounded-full" /><Skeleton class="h-4 w-56" /></div>
    {/each}
  </div>
{:else if data.state === 'error'}
  <div class="flex items-center justify-between gap-3 text-sm">
    <p class="text-muted-foreground">{m.store_outlets_failed()}</p>
    <Button variant="outline" size="sm" onclick={load}>{m.common_retry()}</Button>
  </div>
{:else if brand && ranked.length > 0}
  <section aria-labelledby={headingId} data-testid="brand-outlets">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <svelte:element
        this={level === 2 ? 'h2' : 'h3'}
        id={headingId}
        class={level === 2 ? 'font-heading text-lg font-semibold' : 'text-sm font-semibold text-foreground'}
      >
        {m.store_outlets_title({ brand: brand.name })}
      </svelte:element>
      <Button variant="outline" size="sm" class="gap-2 rounded-full" onclick={nearMe} disabled={locating}>
        <Icon name="locate" size={16} />
        {locating ? m.store_location_finding() : m.store_outlets_near_me()}
      </Button>
    </div>
    <p class="mt-1 text-sm text-muted-foreground" aria-live="polite">
      {from ? m.store_outlets_sorted_near() : m.store_outlets_count({ count: ranked.length })}
    </p>
    {#if locateError}
      <Alert tone="warning" class="mt-3" role="alert">{locateError}</Alert>
    {/if}

    {#if mapbox && pinned.length > 0}
      <MapView
        token={mapbox.token}
        style={mapbox.style || null}
        center={here ?? pinned[0]!.pin!}
        zoom={11}
        label={m.store_outlets_map({ brand: brand.name })}
        description={m.store_outlets_map_desc({ count: pinned.length })}
        start="interaction"
        activateLabel={m.store_outlets_show_map()}
        class="mt-3 h-56 rounded-2xl border border-border"
        onReady={frame}
      >
        {#each pinned as o (o.slug)}
          {#if o.current}
            <MapMarker at={o.pin!} tone="primary" shape="pin" label={m.store_outlets_this_one({ name: o.name })} />
          {:else}
            <MapMarker at={o.pin!} tone="foreground" label={o.name} onclick={() => goto(hrefOf(o.slug))} />
          {/if}
        {/each}
      </MapView>
    {/if}

    <ul class="mt-2 divide-y divide-border">
      {#each shown as o (o.slug)}
        <li>
          <a
            href={hrefOf(o.slug)}
            class="flex min-h-14 items-center gap-3 py-2 text-[0.9375rem] underline-offset-4 hover:underline"
          >
            <Icon name="store" size={20} class="shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-medium text-foreground">{o.name}</span>
              {#if o.city}<span class="block truncate text-sm text-muted-foreground">{o.city}</span>{/if}
            </span>
            {#if o.km !== null}
              <span class="shrink-0 text-sm text-muted-foreground tabular-nums">
                <span class="sr-only">{m.store_outlets_away_sr()}</span>{formatKm(o.km)}
              </span>
            {/if}
            <Icon name="chevron-right" size={16} class="shrink-0 text-muted-foreground" />
          </a>
        </li>
      {/each}
    </ul>
    {#if ranked.length > SHOWN}
      <Button variant="ghost" size="sm" class="mt-1 -ml-3" onclick={() => (all = !all)}>
        {all ? m.store_outlets_fewer() : m.store_outlets_all({ count: ranked.length })}
      </Button>
    {/if}
  </section>
{/if}
