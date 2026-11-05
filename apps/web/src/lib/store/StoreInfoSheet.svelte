<script lang="ts">
  import { dateLocale } from '@ocopus/i18n';
  import { ownerText } from './announcement';
  import { formatPhone, type GuestDayHours, type PublicStorefront } from '@ocopus/client-core';
  import { Button, Icon, Sheet, cn } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { onMount } from 'svelte';
  import StoreLocationMap from './StoreLocationMap.svelte';
  import { directionsHref, mapsAppFor, opensInNewTab, type MapsApp } from './directions';
  import StoreSocialLinks from './StoreSocialLinks.svelte';
  import BrandOutlets from './BrandOutlets.svelte';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { EXTERNAL_REL } from './social';

  /**
   * "About" for a guest page (plan §7.1): the owner's about text, opening
   * hours with today marked, the address with a map and directions, the
   * business's own contact, extra links and social marks; only what the
   * owner chose to show. Loaded on first open (its own chunk), and the map
   * (Leaflet) only once this mounts, so neither costs the menu's first load.
   */
  interface Props {
    open: boolean;
    name: string;
    storefront: PublicStorefront;
    hours: readonly GuestDayHours[] | null;
    timeZone: string;
    /** MAP-4: list the brand's other outlets (this business is one of them). */
    brandSlug?: string | null;
    /** The guest's delivery spot, to put the nearest outlet first. */
    from?: { lat: number; lng: number } | null;
  }

  let { open = $bindable(), name, storefront, hours, timeZone, brandSlug = null, from = null }: Props = $props();

  const contact = $derived(storefront.contact);
  const shownHours = $derived(storefront.showHours ? hours : null);

  const today = $derived.by(() => {
    try {
      return new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone }).format(new Date());
    } catch {
      return new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(new Date());
    }
  });

  // Day names and times in the guest's language ("Monday 11 am", "सोमवार 11 am").
  // Local day names, Western digits (`dateLocale`: never Devanagari digits).
  const tag = $derived(dateLocale(i18n.locale));
  const dayFormat = $derived(new Intl.DateTimeFormat(tag, { weekday: 'long', timeZone: 'UTC' }));
  const timeFormat = $derived(
    new Intl.DateTimeFormat(tag, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }),
  );
  const minuteFormat = $derived(new Intl.DateTimeFormat(tag, { hour: 'numeric', timeZone: 'UTC' }));
  const DAY_INDEX = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  /** 2024-01-01 was a Monday. */
  const dayName = (day: string) =>
    dayFormat.format(new Date(Date.UTC(2024, 0, 1 + DAY_INDEX.indexOf(day))));

  /** "11:00" → "11 am", "13:30" → "1:30 pm" (in the guest's language). */
  function clock(t: string): string {
    const [h = 0, min = 0] = t.split(':').map(Number);
    const at = new Date(Date.UTC(2024, 0, 1, h, min));
    return (min ? timeFormat : minuteFormat)
      .format(at)
      .replace(/\s?([AaPp])\.?\s?[Mm]\.?$/, (_, x) => ` ${x.toLowerCase()}m`);
  }

  // MAP-3: the device's own maps app (Apple Maps, `geo:` on Android, else
  // Google Maps), picked after hydration so the server render matches.
  let mapsApp = $state<MapsApp>('google');
  onMount(() => (mapsApp = mapsAppFor(navigator.userAgent)));
  const directions = $derived(
    directionsHref(mapsApp, {
      point: contact.map ?? null,
      name,
      address: contact.address ?? null,
    }),
  );

  const telHref = (phone: string) => `tel:${phone.replace(/[^+\d]/g, '')}`;
  const host = (url: string) => {
    try {
      return new URL(url).host.replace(/^www\./, '');
    } catch {
      return url;
    }
  };
  const linkIcon = { menu: 'menu', booking: 'date', other: 'link' } as const;
  // Open at the top: focus the sheet's body, not its first link (Directions),
  // which would scroll the about text and hours out of view.
  let body = $state<HTMLDivElement | null>(null);
  function focusBody(e: Event) {
    e.preventDefault();
    body?.focus({ preventScroll: true });
  }
  const row =
    'flex min-h-12 items-center gap-3 py-2 text-[0.9375rem] text-foreground underline-offset-4 hover:underline';
</script>

<Sheet.Root bind:open>
  <Sheet.Content
    onOpenAutoFocus={focusBody}
    side="bottom"
    class="flex max-h-[92dvh] flex-col p-0 md:inset-x-auto md:left-1/2 md:w-[min(36rem,calc(100%-3rem))] md:-translate-x-1/2 md:rounded-t-[1.75rem]"
  >
    <div class="mx-auto mt-2 h-1.5 w-10 rounded-full bg-border" aria-hidden="true"></div>
    <Sheet.Header class="px-5 pt-3">
      <Sheet.Title class="font-heading text-xl font-semibold">{name}</Sheet.Title>
      <Sheet.Description class="sr-only">{m.store_about_open({ name })}</Sheet.Description>
    </Sheet.Header>
    <div
      bind:this={body}
      tabindex="-1"
      class="min-h-0 flex-1 divide-y divide-border overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] outline-none"
    >
      {#if storefront.about}
        <section aria-labelledby="info-about" class="py-5">
          <h3 id="info-about" class="sr-only">{m.store_info_about()}</h3>
          <p class="text-[0.9375rem] leading-6 text-pretty whitespace-pre-line text-foreground">
            {ownerText(storefront.about, storefront.aboutTranslations, i18n.locale)}
          </p>
        </section>
      {/if}

      {#if shownHours}
        <section aria-labelledby="info-hours" class="py-5">
          <h3 id="info-hours" class="text-sm font-semibold text-foreground">
            {m.store_info_hours()}
          </h3>
          <dl class="mt-2 text-[0.9375rem]">
            {#each shownHours as d (d.day)}
              <div
                class={cn(
                  'flex justify-between gap-4 py-1.5',
                  d.day === today ? 'font-semibold text-foreground' : 'text-muted-foreground',
                )}
              >
                <dt>
                  {dayName(d.day)}{#if d.day === today}<span class="sr-only"
                      >, {m.store_info_today()}</span
                    >{/if}
                </dt>
                <dd class="tabular-nums">
                  {d.open && d.close
                    ? `${clock(d.open)} – ${clock(d.close)}`
                    : m.store_info_closed()}
                </dd>
              </div>
            {/each}
          </dl>
        </section>
      {/if}

      {#if contact.address || contact.map}
        <section aria-labelledby="info-address" class="py-5">
          <h3 id="info-address" class="text-sm font-semibold text-foreground">
            {m.store_info_address()}
          </h3>
          {#if contact.address}
            <p class="mt-2 text-[0.9375rem] leading-6 text-pretty text-foreground">
              {contact.address}
            </p>
          {/if}
          {#if contact.map}
            <StoreLocationMap
              point={contact.map}
              {name}
              address={contact.address ?? null}
              class="mt-3 h-44"
            />
          {/if}
          {#if directions}
            <Button
              href={directions}
              target={opensInNewTab(directions) ? '_blank' : undefined}
              rel={opensInNewTab(directions) ? EXTERNAL_REL : undefined}
              variant="outline"
              class="mt-3 rounded-full"
            >
              <Icon name="map-point" />
              {m.store_info_directions()}
              {#if opensInNewTab(directions)}<span class="sr-only">{m.store_link_new_tab()}</span
                >{/if}
            </Button>
          {/if}
        </section>
      {/if}

      {#if brandSlug}
        <div class="py-5"><BrandOutlets slug={brandSlug} {from} level={3} /></div>
      {/if}

      {#if contact.phone || contact.email || contact.website}
        <section aria-labelledby="info-contact" class="py-4">
          <h3 id="info-contact" class="pt-1 text-sm font-semibold text-foreground">
            {m.store_info_contact()}
          </h3>
          <ul class="mt-1">
            {#if contact.phone}
              <li>
                <a class={row} href={telHref(contact.phone)}>
                  <Icon name="phone" class="text-muted-foreground" />
                  <span class="tabular-nums">{formatPhone(contact.phone)}</span>
                </a>
              </li>
            {/if}
            {#if contact.email}
              <li>
                <a class={row} href={`mailto:${contact.email}`}>
                  <Icon name="mail" class="text-muted-foreground" />
                  <span class="min-w-0 truncate">{contact.email}</span>
                </a>
              </li>
            {/if}
            {#if contact.website}
              <li>
                <a class={row} href={contact.website} target="_blank" rel={EXTERNAL_REL}>
                  <Icon name="link" class="text-muted-foreground" />
                  <span class="min-w-0 truncate">{host(contact.website)}</span>
                  <span class="sr-only">{m.store_link_new_tab()}</span>
                </a>
              </li>
            {/if}
          </ul>
        </section>
      {/if}

      {#if storefront.links.length > 0}
        <section aria-labelledby="info-links" class="py-4">
          <h3 id="info-links" class="pt-1 text-sm font-semibold text-foreground">
            {m.store_info_links({ name })}
          </h3>
          <ul class="mt-1">
            {#each storefront.links as l (l.url)}
              <li>
                <a class={row} href={l.url} target="_blank" rel={EXTERNAL_REL}>
                  <Icon name={linkIcon[l.kind]} class="text-muted-foreground" />
                  <span class="min-w-0 flex-1 truncate font-medium">{l.label}</span>
                  <span class="truncate text-sm text-muted-foreground">{host(l.url)}</span>
                  <Icon name="arrow-up-right" size={16} class="text-muted-foreground" />
                  <span class="sr-only">{m.store_link_new_tab()}</span>
                </a>
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      {#if storefront.social.length > 0}
        <section class="py-4">
          <StoreSocialLinks links={storefront.social} label={m.store_social_title({ name })} />
        </section>
      {/if}
    </div>
  </Sheet.Content>
</Sheet.Root>
