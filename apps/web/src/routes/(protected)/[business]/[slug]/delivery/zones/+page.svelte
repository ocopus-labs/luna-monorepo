<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { SegmentedControl } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import BandsView from '$lib/delivery/BandsView.svelte';
  import ZonesView from '$lib/delivery/ZonesView.svelte';
  import { getDeliveryWorkspace } from '$lib/delivery/workspace';

  /**
   * Where we deliver (delivery-brief §5, plan §6.2): drawn zones, and the
   * Bands tab with distance rings from the outlet pin. A polygon match wins
   * over a band. The tab sits in the URL (`?view=bands`) so it survives a
   * reload and can be linked from Settings.
   */
  const w = getDeliveryWorkspace();
  const a = $derived(w.page.access);
  const view = $derived(page.url.searchParams.get('view') === 'bands' && a.bands.read ? 'bands' : 'zones');
  const options = $derived([
    { value: 'zones', label: m.dlv_zones_tab() },
    ...(a.bands.read ? [{ value: 'bands', label: m.dlv_bands_tab() }] : []),
  ]);
  function pick(v: string) {
    const url = new URL(page.url);
    if (v === 'bands') url.searchParams.set('view', 'bands');
    else url.searchParams.delete('view');
    void goto(url, { replaceState: true, noScroll: true, keepFocus: true });
  }
</script>

<div class="flex flex-col gap-4 pb-24 lg:pb-8">
  {#if options.length > 1}
    <SegmentedControl options={options} value={view} onValueChange={pick} aria-label={m.dlv_zones_views()} class="w-fit" />
  {/if}
  {#key view}
    {#if view === 'bands'}
      <BandsView {w} />
    {:else}
      <ZonesView {w} />
    {/if}
  {/key}
</div>
