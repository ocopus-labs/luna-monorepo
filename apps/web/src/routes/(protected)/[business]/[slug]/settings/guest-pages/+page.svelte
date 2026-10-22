<script lang="ts">
  import LanguageName from '$lib/i18n/LanguageName.svelte';
  import { slot } from '$lib/i18n/rich';
  import '$lib/store/guest-fonts.css';
  import { onMount } from 'svelte';
  import {
    ApiError,
    CATALOG_API,
    catalogKeys,
    fetchCatalogItem,
    fetchCatalogCategories,
    fetchCatalogItems,
    fetchOnlineBookingSettings,
    fetchOnlineStore,
    fetchStorefrontSettings,
    onlineBookingKeys,
    parseGuestWeekHours,
    saveLogo,
    saveStorefrontSettings,
    settingsKeys,
    storefrontSettingsKeys,
    toPresentedError,
    uiDateLocale,
    type CatalogCategory,
    type CatalogItem,
    type StoreMenu,
    UserInputError,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    SOCIAL_PLATFORMS,
    STOREFRONT_FONTS,
    STOREFRONT_LINK_KINDS,
    GUEST_LANGUAGES,
    STOREFRONT_SURFACES,
    storefrontToday,
    resolveHomeActions,
    type GuestLanguage,
    type StorefrontHomeAction,
    type StorefrontHomeLanding,
    type SocialPlatform,
    type StorefrontSurface,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    BrandIcon,
    Button,
    Checkbox,
    Field,
    FileButton,
    Icon,
    IconButton,
    Img,
    Input,
    RadioGroup,
    SegmentedControl,
    Select,
    Sheet,
    Switch,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { LOCALE_NAMES } from '@ocopus/i18n';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import { absoluteGuestLink } from '$lib/guest-host';
  import { cloudImage } from '$lib/media/image';
  import { imageToDataUrl } from '$lib/onboarding/essentials';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm, type FieldErrors } from '$lib/settings/form.svelte';
  import PaletteSwatch from '$lib/settings/PaletteSwatch.svelte';
  import { PALETTE_OPTIONS } from '$lib/settings/palettes';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import CoverField from '$lib/settings/guest/CoverField.svelte';
  import FeaturedPicker from '$lib/settings/guest/FeaturedPicker.svelte';
  import GuestPreview from '$lib/settings/guest/GuestPreview.svelte';
  import {
    LIMITS,
    SUGGESTED_ACCENT,
    accentReadout,
    announcementWindow,
    externalPreview,
    guestBase,
    guestFieldOf,
    linkKey,
    parseGuestDraft,
    previewStorefront,
    socialPreview,
    staffHosts,
    toGuestDraft,
    type GuestDraft,
    type GuestFieldError,
    type LinkPreview,
  } from '$lib/settings/guest/draft';
  import type { PreviewPayload, PreviewView } from '$lib/settings/guest/preview-protocol';
  import { SOCIAL_ICON, socialName } from '$lib/store/social';

  /**
   * Settings › Guest pages (GC3, guest-customization-plan §7.2): how the QR
   * table menu and the online store look and read. The form on the left, a
   * live preview of the real guest components on the right (a drawer below
   * 1024 px). One section, one version: a stale save is 409
   * `SETTINGS_CONFLICT`. Links are cleaned up with the API's own rules as
   * they are typed, so an error here is the one the server would send.
   * Owners and managers edit (STOREFRONT_EDITOR_ROLES); the server enforces.
   */
  const ws = settingsWorkspace();
  const uid = $props.id();
  const env = publicEnv();
  const access = $derived(ws.access.sections['guest-pages']);
  const business = businessQuery(ws);
  const view = createQuery(() => ({
    queryKey: storefrontSettingsKeys.settings(ws.businessId),
    queryFn: () => fetchStorefrontSettings(ws.client, ws.businessId),
    staleTime: 0,
    enabled: access.read,
  }));
  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(ws.businessId),
    queryFn: () => fetchCatalogCategories(ws.client, ws.businessId),
    enabled: access.read,
  }));
  // The menu's first page (the API's maximum) for the preview and the picker;
  // a bigger menu is searched on the server as the owner types, and picks
  // outside the first page are fetched by id so they keep their names.
  const MENU_PAGE = { limit: 200, offset: 0 } as const;
  const items = createQuery(() => ({
    queryKey: catalogKeys.items(ws.businessId, MENU_PAGE),
    queryFn: () => fetchCatalogItems(ws.client, ws.businessId, MENU_PAGE),
    enabled: access.read,
  }));
  // Whether the business takes orders online: the home preview offers
  // "Order online" only then, as guests would see it (CX2).
  const onlineStoreQuery = createQuery(() => ({
    queryKey: settingsKeys.onlineStore(ws.businessId),
    queryFn: () => fetchOnlineStore(ws.client, ws.businessId),
    enabled: access.read,
  }));
  // CX12: "Book a table" on the home only while online bookings are on.
  const bookingQuery = createQuery(() => ({
    queryKey: onlineBookingKeys.settings(ws.businessId),
    queryFn: () => fetchOnlineBookingSettings(ws.client, ws.businessId),
    enabled: access.read && ws.access.sections['online-bookings'].read,
  }));
  const bookingsOn = $derived(
    ws.access.sections['online-bookings'].read && (bookingQuery.data?.settings.enabled ?? false),
  );
  let dishQuery = $state('');
  const searched = createQuery(() => ({
    queryKey: catalogKeys.items(ws.businessId, { limit: 50, offset: 0, q: dishQuery }),
    queryFn: () => fetchCatalogItems(ws.client, ws.businessId, { limit: 50, offset: 0, q: dishQuery }),
    enabled: access.read && CATALOG_API.search && !!dishQuery && (items.data?.total ?? 0) > MENU_PAGE.limit,
  }));

  let blockedHosts = $state<string[]>([]);
  onMount(() => (blockedHosts = staffHosts(location.hostname)));

  // ── The form ────────────────────────────────────────────────────────────
  function fieldMessage(field: string, e: GuestFieldError): string {
    if (e.kind === 'code' && e.code) return codeMessage(e.code);
    if (e.kind === 'label') return m.settings_guest_link_label_required();
    if (e.kind === 'dates') return m.settings_guest_announce_dates();
    if (field === 'accent') return m.err_storefront_accent_invalid();
    return m.settings_guest_too_long();
  }
  function codeMessage(code: string): string {
    switch (code) {
      case 'STOREFRONT_LINK_INVALID':
        return m.err_storefront_link_invalid();
      case 'STOREFRONT_LINK_HOST_NOT_ALLOWED':
        return m.err_storefront_link_host_not_allowed();
      case 'STOREFRONT_ACCENT_INVALID':
        return m.err_storefront_accent_invalid();
      case 'STOREFRONT_IMAGE_NOT_OURS':
        return m.err_storefront_image_not_ours();
      case 'STOREFRONT_FEATURED_UNKNOWN_ITEM':
        return m.err_storefront_featured_unknown_item();
      default:
        return m.settings_guest_too_long();
    }
  }
  function errorsOf(d: GuestDraft): FieldErrors {
    const out: FieldErrors = {};
    for (const [field, e] of Object.entries(parseGuestDraft(d, blockedHosts).errors)) {
      out[field] = fieldMessage(field, e);
    }
    return out;
  }

  let coverBusy = $state(false);
  const forms = new PageForms();
  const form = forms.add(
    new SectionForm<GuestDraft>({
      label: m.settings_guest_title(),
      seed: () => (view.data ? toGuestDraft(view.data) : null),
      editable: () => access.write,
      validate: errorsOf,
      save: async (d) => {
        const { body } = parseGuestDraft(d, blockedHosts);
        if (!body) throw new UserInputError(m.settings_guest_fix_errors());
        const saved = await saveStorefrontSettings(ws.client, ws.businessId, {
          ...body,
          // The version the edits started from: a newer copy is a 409, never overwritten.
          expectedVersion: d.version,
        });
        ws.queryClient.setQueryData(storefrontSettingsKeys.settings(ws.businessId), saved);
        touched = {};
        return toGuestDraft(saved);
      },
      refetch: () => view.refetch(),
      fieldFor: (error: ApiError) => {
        if (error.code === 'STOREFRONT_FEATURED_UNKNOWN_ITEM') return 'featured';
        if (error.code === 'STOREFRONT_IMAGE_NOT_OURS') return 'cover';
        const field = (error.details as { field?: unknown } | undefined)?.field;
        return typeof field === 'string' ? guestFieldOf(field) : null;
      },
    }),
  );

  /** Links and lengths are checked as they are typed; shown once a field is left (or after Save). */
  let touched = $state<Record<string, boolean>>({});
  const live = $derived(form.draft ? errorsOf(form.draft) : {});
  const fe = $derived(form.visibleErrors);
  const err = (key: string): string | undefined => fe[key] ?? (touched[key] ? live[key] : undefined);
  const leave = (key: string) => () => (touched = { ...touched, [key]: true });

  // i18n PR 4: owner text gets a field per offered language besides English.
  const translatedLangs = $derived(
    (form.draft?.languages.offered ?? []).filter((l): l is 'hi' | 'mr' => l !== 'en'),
  );
  function toggleLanguage(lang: GuestLanguage, on: boolean) {
    const d = form.draft;
    if (!d) return;
    const offered = GUEST_LANGUAGES.filter((l) => (l === lang ? on : d.languages.offered.includes(l)));
    if (offered.length === 0) return;
    d.languages = {
      offered,
      default: offered.includes(d.languages.default) ? d.languages.default : (offered[0] ?? 'en'),
    };
  }

  const sources = $derived(view.data?.sources ?? null);
  const base = $derived(form.draft ? guestBase(form.draft, business.data?.palette) : 'luna');
  const readout = $derived(
    form.draft?.customAccent ? accentReadout(form.draft.accent, base) : null,
  );
  const today = $derived(storefrontToday(new Date(), ws.timezone));
  const annWindow = $derived(form.draft ? announcementWindow(form.draft.announcement, today) : 'none');
  const dayLabel = (day: string) =>
    new Intl.DateTimeFormat(uiDateLocale(), { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
      new Date(`${day}T00:00:00Z`),
    );

  /** The identity data each "show" switch publishes, as guests would read it. */
  const contactRows = $derived<
    { key: keyof GuestDraft['contact']; label: string; value: string | null; hint: string | null }[]
  >([
    { key: 'phone', label: m.settings_guest_contact_phone(), value: sources?.contact.phone ?? null, hint: null },
    { key: 'email', label: m.settings_guest_contact_email(), value: sources?.contact.email ?? null, hint: null },
    { key: 'address', label: m.settings_guest_contact_address(), value: sources?.address ?? null, hint: null },
    {
      key: 'map',
      label: m.settings_guest_contact_map(),
      value: sources?.hasMapPin ? m.settings_guest_contact_map_set() : null,
      hint: m.settings_guest_contact_map_hint(),
    },
    {
      key: 'hours',
      label: m.settings_guest_contact_hours(),
      value: sources?.hoursConfigured ? m.settings_guest_contact_hours_set() : null,
      hint: null,
    },
  ]);

  // ── Social and extra links: cleaned on blur, the canonical URL shown ─────
  function socialView(p: SocialPlatform): LinkPreview {
    return form.draft ? socialPreview(p, form.draft.social[p]) : { state: 'empty' };
  }
  function tidySocial(p: SocialPlatform) {
    touched = { ...touched, [`social.${p}`]: true };
    const v = socialView(p);
    if (form.draft && v.state === 'ok') form.draft.social[p] = v.url;
  }
  function tidyUrl(get: () => string, set: (url: string) => void, key: string) {
    touched = { ...touched, [key]: true };
    const v = externalPreview(get(), blockedHosts);
    if (v.state === 'ok' && v.url !== get()) set(v.url);
  }
  const SOCIAL_HINT: Record<SocialPlatform, () => string> = {
    instagram: () => m.settings_guest_social_hint_instagram(),
    facebook: () => m.settings_guest_social_hint_facebook(),
    whatsapp: () => m.settings_guest_social_hint_whatsapp(),
    googleReviews: () => m.settings_guest_social_hint_google(),
    x: () => m.settings_guest_social_hint_x(),
    youtube: () => m.settings_guest_social_hint_youtube(),
  };

  function addLink() {
    if (!form.draft || form.draft.links.length >= LIMITS.links) return;
    form.draft.links.push({ key: linkKey(), label: '', url: '', kind: 'menu' });
  }
  function removeLink(key: string) {
    if (!form.draft) return;
    form.draft.links = form.draft.links.filter((l) => l.key !== key);
    touched = {};
  }
  const kindOptions = $derived(
    STOREFRONT_LINK_KINDS.map((k) => ({
      value: k,
      label:
        k === 'menu'
          ? m.settings_guest_link_kind_menu()
          : k === 'booking'
            ? m.settings_guest_link_kind_booking()
            : m.settings_guest_link_kind_other(),
    })),
  );

  // ── Home (CX2) ───────────────────────────────────────────────────────────
  const landingOptions = $derived(
    (['auto', 'home', 'order'] as const satisfies readonly StorefrontHomeLanding[]).map((v) => ({
      value: v,
      label:
        v === 'auto'
          ? m.settings_guest_home_landing_auto()
          : v === 'home'
            ? m.settings_guest_home_landing_home()
            : m.settings_guest_home_landing_order(),
      description:
        v === 'auto'
          ? m.settings_guest_home_landing_auto_hint()
          : v === 'home'
            ? m.settings_guest_home_landing_home_hint()
            : m.settings_guest_home_landing_order_hint(),
    })),
  );
  /** The home's actions, in page order (book: online table bookings, CX12). */
  const HOME_ACTION_ROWS: readonly StorefrontHomeAction[] = ['order', 'menu', 'book', 'reviews', 'call', 'directions'];
  const homeActionLabel = (a: StorefrontHomeAction) =>
    a === 'order'
      ? m.settings_guest_home_action_order()
      : a === 'menu'
        ? m.settings_guest_home_action_menu()
        : a === 'book'
          ? m.settings_guest_home_action_book()
          : a === 'reviews'
          ? m.settings_guest_home_action_reviews()
          : a === 'call'
            ? m.settings_guest_home_action_call()
            : m.settings_guest_home_action_directions();
  const homeActionHint = (a: StorefrontHomeAction): string | null => {
    if (a === 'order' && onlineStoreQuery.data && !onlineStoreQuery.data.enabled) return m.settings_guest_home_needs_ordering();
    if (a === 'book' && !bookingsOn) return m.settings_guest_home_needs_bookings();
    if (a === 'reviews' && !form.draft?.reviews.public) return m.settings_guest_home_needs_reviews();
    if (a === 'call' && !sources?.contact.phone) return m.settings_guest_home_needs_phone();
    if (a === 'directions' && !sources?.address && !sources?.hasMapPin) return m.settings_guest_home_needs_address();
    return null;
  };
  function toggleHomeAction(a: StorefrontHomeAction, shown: boolean) {
    const d = form.draft;
    if (!d) return;
    const hidden = new Set(d.home.hidden);
    if (shown) hidden.delete(a);
    else hidden.add(a);
    d.home = { ...d.home, hidden: [...hidden] };
  }
  const homeUrl = $derived(absoluteGuestLink(`/order-online/${ws.slug}/home`));
  const reviewsUrl = $derived(absoluteGuestLink(`/order-online/${ws.slug}/reviews`));
  /** Social links minus the Google reviews link, which lives in the Reviews block (CX9). */
  const SOCIAL_ROWS = SOCIAL_PLATFORMS.filter((p) => p !== 'googleReviews');
  const REVIEW_RULES = [
    () => m.settings_guest_reviews_rule_gating(),
    () => m.settings_guest_reviews_rule_rewards(),
    () => m.settings_guest_reviews_rule_hide(),
    () => m.settings_guest_reviews_rule_restore(),
  ];

  // ── Theme choices ────────────────────────────────────────────────────────
  const baseOptions = $derived([
    {
      value: 'app',
      label: m.settings_guest_base_app(),
      description: m.settings_guest_base_app_hint({
        palette: PALETTE_OPTIONS.find((o) => o.value === (business.data?.palette ?? 'luna'))?.label ?? '',
      }),
    },
    ...PALETTE_OPTIONS.map((o) => ({ value: o.value, label: o.label, description: o.description })),
  ]);
  const modeOptions = $derived([
    { value: 'auto', label: m.settings_guest_mode_auto() },
    { value: 'light', label: m.settings_guest_mode_light() },
    { value: 'dark', label: m.settings_guest_mode_dark() },
  ]);
  const fontOptions = $derived(
    STOREFRONT_FONTS.map((f) => ({
      value: f,
      label:
        f === 'default'
          ? m.settings_guest_font_default()
          : f === 'serif'
            ? m.settings_guest_font_serif()
            : f === 'rounded'
              ? m.settings_guest_font_rounded()
              : m.settings_guest_font_geometric(),
      description:
        f === 'default'
          ? m.settings_guest_font_default_hint()
          : f === 'serif'
            ? m.settings_guest_font_serif_hint()
            : f === 'rounded'
              ? m.settings_guest_font_rounded_hint()
              : m.settings_guest_font_geometric_hint(),
    })),
  );
  function setCustomAccent(on: boolean) {
    if (!form.draft) return;
    form.draft.customAccent = on;
    if (on && !form.draft.accent) form.draft.accent = SUGGESTED_ACCENT;
    // Off: back to the saved colour, so on → off leaves nothing to save.
    if (!on) form.draft.accent = form.baseline?.accent ?? '';
  }
  const pickerValue = $derived(
    form.draft && /^#[0-9a-f]{6}$/i.test(form.draft.accent.trim())
      ? form.draft.accent.trim().toLowerCase()
      : SUGGESTED_ACCENT,
  );

  function toggleSurface(list: StorefrontSurface[], s: StorefrontSurface, on: boolean): StorefrontSurface[] {
    return STOREFRONT_SURFACES.filter((x) => (x === s ? on : list.includes(x)));
  }
  const surfaceLabel = (s: StorefrontSurface) =>
    s === 'online' ? m.settings_guest_surface_online() : m.settings_guest_surface_table();

  // ── Logo (owners; saved at once through the existing logo route) ─────────
  let logoBusy = $state(false);
  let logoError = $state<string | null>(null);
  async function pickLogo(files: File[]) {
    logoError = null;
    logoBusy = true;
    try {
      const saved = await saveLogo(ws.client, ws.businessId, await imageToDataUrl(files[0]!));
      ws.queryClient.setQueryData(settingsKeys.business(ws.businessId), saved);
      await Promise.all([view.refetch(), ws.refreshContext()]);
      toast.success(m.settings_guest_logo_saved());
    } catch (error) {
      logoError = toPresentedError(error).message;
    } finally {
      logoBusy = false;
    }
  }

  // ── Preview ──────────────────────────────────────────────────────────────
  let surface = $state<PreviewView>('online');
  let device = $state<'phone' | 'desktop'>('phone');
  let dark = $state(false);
  let previewOpen = $state(false);
  // The preview sits beside the form once the content column can hold both
  // (a 30 rem form + the 19 rem preview); narrower, it opens in a drawer.
  const PREVIEW_BESIDE_MIN = 52 * 16;
  let pageWidth = $state(0);
  const wide = $derived(pageWidth >= PREVIEW_BESIDE_MIN);
  // Start the preview in the app's own light/dark.
  onMount(() => (dark = document.documentElement.classList.contains('dark')));

  const catalogItems = $derived<readonly CatalogItem[]>(items.data?.items ?? []);
  const missingPicks = $derived(
    (form.draft?.featuredIds ?? []).filter((id) => !catalogItems.some((i) => i.id === id)),
  );
  const picked = createQuery(() => ({
    queryKey: ['biz', ws.businessId, 'catalog', 'items-by-id', missingPicks] as const,
    queryFn: () =>
      Promise.all(
        missingPicks.map((id) => fetchCatalogItem(ws.client, ws.businessId, id).catch(() => null)),
      ).then((list) => list.filter((i): i is CatalogItem => !!i)),
    enabled: access.read && items.isSuccess && missingPicks.length > 0,
  }));
  /** Every dish the picker knows: the first page, search results and picks fetched by id. */
  const pickerItems = $derived.by((): readonly CatalogItem[] => {
    const all = [...catalogItems, ...(searched.data?.items ?? []), ...(picked.data ?? [])];
    return all.filter((i, at) => all.findIndex((x) => x.id === i.id) === at);
  });
  /**
   * The preview's menu: the first two categories with dishes, plus the
   * categories of the featured picks (so the featured row can show them),
   * a few dishes each. The guest page shows the whole menu; this is enough
   * to judge the look.
   */
  const previewMenu = $derived.by((): StoreMenu => {
    const cats = [...(categories.data ?? [])]
      .filter((c: CatalogCategory) => c.isActive)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const featured = new Set(form.draft?.featuredIds ?? []);
    const inCat = (id: string) => [...catalogItems, ...(picked.data ?? [])].filter((i) => i.categoryId === id);
    const withItems = cats.filter((c) => inCat(c.id).length > 0);
    const chosen = withItems.filter((c, idx) => idx < 2 || inCat(c.id).some((i) => featured.has(i.id)));
    return {
      categories: chosen.map((c) => {
        const all = inCat(c.id).sort((a, b) => a.sortOrder - b.sortOrder);
        const shown = all.filter((i, idx) => idx < 6 || featured.has(i.id));
        return {
          id: c.id,
          name: c.name,
          description: c.description ?? '',
          items: shown.map((i) => ({
            id: i.id,
            categoryId: i.categoryId,
            name: i.name,
            description: i.description ?? '',
            price: Number(i.price) || 0,
            image: i.image,
            veg: i.isVegetarian,
            tags: [],
            isAvailable: i.isAvailable,
            avgRating: null,
            reviewCount: 0,
            likedPercent: null,
            groups: [],
            removals: [],
          })),
        };
      }),
    };
  });
  const hours = $derived(parseGuestWeekHours(business.data?.businessHours ?? null));
  const forcedMode = $derived(
    form.draft && form.draft.mode !== 'auto' ? form.draft.mode : null,
  );
  /** The home's actions guests would get for this draft (CX2; reviews CX9; bookings CX12). */
  function homeActionsOf(d: GuestDraft): StorefrontHomeAction[] {
    return resolveHomeActions(
      { landing: d.home.landing, hidden: d.home.hidden },
      {
        ordering: onlineStoreQuery.data?.enabled ?? true,
        onlineBookings: bookingsOn,
        publicReviews: d.reviews.public,
        phone: d.contact.phone && !!sources?.contact.phone,
        location: (d.contact.address && !!sources?.address) || (d.contact.map && !!sources?.hasMapPin),
      },
    );
  }
  function payload(view: PreviewView, isDark: boolean): PreviewPayload {
    const d = form.draft!;
    const s: StorefrontSurface = view === 'table' ? 'table' : 'online';
    return {
      surface: s,
      page: view === 'home' ? 'home' : 'menu',
      homeActions: homeActionsOf(d),
      dark: isDark,
      palette: guestBase(d, business.data?.palette),
      storefront: previewStorefront(
        d,
        s,
        sources ?? { description: null, address: null, hasMapPin: false, contact: { phone: null, email: null, website: null } },
        business.data?.palette,
      ),
      name: ws.name,
      logo: sources?.logo ?? null,
      currency: ws.currency,
      timeZone: ws.timezone,
      hours,
      menu: previewMenu,
      status: s === 'online' ? m.settings_guest_preview_status_online() : m.settings_guest_preview_status_table(),
    };
  }
  const previewSrc = $derived(`${ws.base}/guest-pages/preview`);
  const onlineUrl = $derived(absoluteGuestLink(`/order-online/${ws.slug}`));
</script>

<svelte:head><title>{m.settings_guest_title()} · {m.settings_guest_settings()} · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader title={m.settings_guest_title()} lead={m.settings_guest_lead()}>
  {#snippet actions()}
    <Button variant="outline" size="sm" href={onlineUrl} target="_blank" rel="noopener">
      <Icon name="arrow-up-right" size={16} />
      {m.settings_guest_open_store()}
      <span class="sr-only">{m.store_link_new_tab()}</span>
    </Button>
    {#if form.draft && !wide}
      <Button size="sm" onclick={() => (previewOpen = true)} aria-haspopup="dialog" data-testid="open-preview">
        <Icon name="eye" size={16} />
        {m.settings_guest_preview_open()}
      </Button>
    {/if}
  {/snippet}
</PageHeader>

<div bind:clientWidth={pageWidth} class="min-w-0">
{#if view.isError}
  <SectionError
    what={m.settings_guest_what()}
    message={toPresentedError(view.error).message}
    onRetry={() => view.refetch()}
    retrying={view.isFetching}
  />
{:else if !form.loaded || !form.draft}
  <div class={['grid gap-10', wide && 'grid-cols-[minmax(0,1fr)_19rem] 2xl:grid-cols-[minmax(0,1fr)_22rem]']}>
    <FormSkeleton rows={6} />
    {#if wide}<FormSkeleton rows={2} />{/if}
  </div>
{:else}
  {@const d = form.draft}
  {@const ro = !form.editable}
  <div
    class={[
      'grid items-start gap-10',
      wide && 'grid-cols-[minmax(0,1fr)_19rem] 2xl:grid-cols-[minmax(0,1fr)_22rem] 2xl:gap-14',
    ]}
  >
    <div class="flex max-w-2xl min-w-0 flex-col">
      <ConflictAlert {form} />
      {#if ro}<div class="mb-6"><ReadOnlyNote text={MANAGERS_PLUS} /></div>{/if}

      <!-- Home (CX2): what the business link opens, and the home's actions -->
      <SettingsBlock id="home" title={m.settings_guest_home()} description={m.settings_guest_home_lead()} stacked>
        <Field.Root disabled={ro} data-testid="home-landing">
          <Field.Label>{m.settings_guest_home_landing()}</Field.Label>
          <RadioGroup
            variant="card"
            columns={1}
            class="max-w-xl"
            options={landingOptions}
            value={d.home.landing}
            onValueChange={(v) => (d.home = { ...d.home, landing: v as StorefrontHomeLanding })}
            disabled={ro}
          />
        </Field.Root>
        <fieldset class="flex flex-col gap-2" data-testid="home-actions">
          <legend class="mb-1 text-sm font-medium">{m.settings_guest_home_actions()}</legend>
          {#each HOME_ACTION_ROWS as a (a)}
            {@const hint = homeActionHint(a)}
            <Field.Root orientation="horizontal" disabled={ro} class="items-start gap-3">
              <Checkbox
                checked={!d.home.hidden.includes(a)}
                onCheckedChange={(v) => toggleHomeAction(a, v === true)}
                disabled={ro}
                data-testid="home-action-{a}"
              />
              <div class="flex flex-col gap-0.5">
                <Field.Label class="font-normal">{homeActionLabel(a)}</Field.Label>
                {#if hint}<Field.Description>{hint}</Field.Description>{/if}
              </div>
            </Field.Root>
          {/each}
        </fieldset>
        <Button variant="link" class="h-11 self-start px-0" href={homeUrl} target="_blank" rel="noopener">
          {m.settings_guest_home_open()}
          <Icon name="arrow-up-right" size={16} />
          <span class="sr-only">{m.store_link_new_tab()}</span>
        </Button>
      </SettingsBlock>

      <!-- Reviews (CX9): public reviews, dish ratings, the Google hand-off, the rules -->
      <SettingsBlock id="reviews" title={m.settings_guest_reviews()} description={m.settings_guest_reviews_lead()} stacked>
        {@const gv = socialView('googleReviews')}
        <div class="flex flex-col gap-4 border-y py-4">
          <Field.Root orientation="horizontal" disabled={ro} class="flex-nowrap items-start justify-between gap-6">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <Field.Label>{m.settings_guest_reviews_public()}</Field.Label>
              <Field.Description>{m.settings_guest_reviews_public_hint()}</Field.Description>
            </div>
            <Switch
              checked={d.reviews.public}
              onCheckedChange={(v) => (d.reviews = { ...d.reviews, public: v })}
              disabled={ro}
              class="mt-0.5"
              data-testid="reviews-public"
            />
          </Field.Root>
          <Field.Root
            orientation="horizontal"
            disabled={ro || !d.reviews.public}
            class="flex-nowrap items-start justify-between gap-6"
          >
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <Field.Label>{m.settings_guest_reviews_dish()}</Field.Label>
              <Field.Description>{m.settings_guest_reviews_dish_hint()}</Field.Description>
            </div>
            <Switch
              checked={d.reviews.public && d.reviews.dishReviews}
              onCheckedChange={(v) => (d.reviews = { ...d.reviews, dishReviews: v })}
              disabled={ro || !d.reviews.public}
              class="mt-0.5"
              data-testid="reviews-dish"
            />
          </Field.Root>
        </div>
        <Field.Root invalid={!!err('social.googleReviews')} disabled={ro} class="max-w-xl">
          <Field.Label class="flex items-center gap-2">
            <BrandIcon name={SOCIAL_ICON.googleReviews} size={16} />
            {m.settings_guest_reviews_google()}
          </Field.Label>
          <Input
            bind:value={d.social.googleReviews}
            placeholder={SOCIAL_HINT.googleReviews()}
            maxlength={LIMITS.url}
            autocomplete="off"
            spellcheck={false}
            onblur={() => tidySocial('googleReviews')}
            disabled={ro}
            data-testid="reviews-google"
          />
          {#if gv.state === 'ok' && !err('social.googleReviews')}
            <Field.Description class="break-all">{m.settings_guest_link_goes({ url: gv.url })}</Field.Description>
          {/if}
          <Field.Description>{m.settings_guest_reviews_google_hint()}</Field.Description>
          <Field.Error message={err('social.googleReviews')} />
        </Field.Root>
        <div class="flex flex-col gap-2" data-testid="reviews-rules">
          <h3 class="text-sm font-medium">{m.settings_guest_reviews_rules()}</h3>
          <ul class="flex list-disc flex-col gap-1.5 pl-5 text-sm leading-6 text-muted-foreground">
            {#each REVIEW_RULES as rule, i (i)}<li>{rule()}</li>{/each}
          </ul>
        </div>
        {#if d.reviews.public}
          <Button variant="link" class="h-11 self-start px-0" href={reviewsUrl} target="_blank" rel="noopener">
            {m.settings_guest_reviews_open()}
            <Icon name="arrow-up-right" size={16} />
            <span class="sr-only">{m.store_link_new_tab()}</span>
          </Button>
        {/if}
      </SettingsBlock>

      <!-- 1. Theme -->
      <SettingsBlock id="theme" title={m.settings_guest_theme()} description={m.settings_guest_theme_lead()} stacked>
        <Field.Root disabled={ro}>
          <Field.Label>{m.settings_guest_base()}</Field.Label>
          <RadioGroup
            variant="card"
            columns={1}
            class="max-w-xl"
            options={baseOptions}
            bind:value={() => d.base, (v) => (d.base = v as GuestDraft['base'])}
            disabled={ro}
          >
            {#snippet trailing(option)}
              <PaletteSwatch palette={option.value === 'app' ? (business.data?.palette ?? 'luna') : option.value} />
            {/snippet}
          </RadioGroup>
        </Field.Root>

        <div class="flex flex-col gap-4 border-y py-4">
          <Field.Root orientation="horizontal" disabled={ro} class="flex-nowrap items-start justify-between gap-6">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <Field.Label>{m.settings_guest_accent_own()}</Field.Label>
              <Field.Description>{m.settings_guest_accent_own_hint()}</Field.Description>
            </div>
            <Switch checked={d.customAccent} onCheckedChange={setCustomAccent} disabled={ro} class="mt-0.5" />
          </Field.Root>
          {#if d.customAccent}
            <Field.Root invalid={!!err('accent')} disabled={ro}>
              <Field.Label>{m.settings_guest_accent()}</Field.Label>
              <div class="flex items-center gap-2">
                <Input
                  type="color"
                  id="{uid}-accent-picker"
                  value={pickerValue}
                  oninput={(e) => (d.accent = (e.currentTarget as HTMLInputElement).value)}
                  aria-label={m.settings_guest_accent_picker()}
                  class="h-11 w-14 shrink-0 cursor-pointer p-1"
                  disabled={ro}
                />
                <Input
                  bind:value={d.accent}
                  maxlength={7}
                  spellcheck={false}
                  autocomplete="off"
                  class="w-32 font-mono uppercase"
                  onblur={leave('accent')}
                  disabled={ro}
                  data-testid="accent-hex"
                />
              </div>
              <Field.Error message={err('accent')} />
            </Field.Root>
            <div aria-live="polite">
            {#if readout && !readout.invalid}
              <ul class="flex flex-col gap-2 text-sm" data-testid="accent-readout">
                {#if readout.fallback}
                  <li class="flex items-start gap-2 text-warning-soft-foreground">
                    <Icon name="warning" size={16} class="mt-0.5 shrink-0" />
                    {m.settings_guest_accent_fallback()}
                  </li>
                {:else}
                  <li class="flex items-start gap-2 text-foreground">
                    <Icon name="check-circle" size={16} class="mt-0.5 shrink-0 text-success" />
                    {m.settings_guest_accent_aa()}
                  </li>
                  {#if readout.inkAdjusted}
                    <li class="flex items-start gap-2 text-muted-foreground">
                      <Icon name="info" size={16} class="mt-0.5 shrink-0" />
                      {m.settings_guest_accent_ink()}
                    </li>
                  {/if}
                {/if}
                {#if readout.warnings.includes('accent_near_status')}
                  <li class="flex items-start gap-2 text-warning-soft-foreground" data-testid="accent-near-status">
                    <Icon name="warning" size={16} class="mt-0.5 shrink-0" />
                    {m.settings_guest_accent_near_status()}
                  </li>
                {/if}
              </ul>
            {/if}
            </div>
          {/if}
        </div>

        <Field.Root disabled={ro}>
          <Field.Label>{m.settings_guest_mode()}</Field.Label>
          <SegmentedControl
            bind:value={() => d.mode, (v) => (d.mode = v as GuestDraft['mode'])}
            options={modeOptions}
            disabled={ro}
            class="self-start"
          />
          <Field.Description>
            {d.mode === 'auto'
              ? m.settings_guest_mode_auto_hint()
              : d.mode === 'light'
                ? m.settings_guest_mode_light_hint()
                : m.settings_guest_mode_dark_hint()}
          </Field.Description>
        </Field.Root>

        <Field.Root disabled={ro}>
          <Field.Label>{m.settings_guest_font()}</Field.Label>
          <RadioGroup
            variant="card"
            columns={1}
            class="max-w-xl"
            options={fontOptions}
            bind:value={() => d.font, (v) => (d.font = v as GuestDraft['font'])}
            disabled={ro}
          >
            {#snippet trailing(option)}
              <span
                data-guest-font={option.value === 'default' ? undefined : option.value}
                class="max-w-40 truncate font-heading text-lg leading-tight font-semibold text-foreground"
                aria-hidden="true">{ws.name}</span
              >
            {/snippet}
          </RadioGroup>
          <Field.Description>{m.settings_guest_font_hint()}</Field.Description>
        </Field.Root>
      </SettingsBlock>

      <!-- 2. Logo and cover -->
      <SettingsBlock id="images" title={m.settings_guest_images()} description={m.settings_guest_images_lead()} stacked>
        <div class="flex items-center gap-4">
          <div class="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-muted">
            {#if sources?.logo}
              <Img
                image={cloudImage(sources.logo, 'logo')}
                alt={m.settings_guest_logo_alt({ name: ws.name })}
                class="size-full object-contain"
              >
                {#snippet fallback()}<Icon name="image" size={20} class="text-muted-foreground" />{/snippet}
              </Img>
            {:else}
              <Icon name="image" size={20} class="text-muted-foreground" />
            {/if}
          </div>
          <div class="flex min-w-0 flex-col gap-1.5">
            <p class="text-sm font-medium">{m.settings_guest_logo()}</p>
            {#if ws.access.logoWrite}
              <div class="flex flex-wrap items-center gap-2">
                <FileButton accept="image/png,image/jpeg,image/webp" size="sm" disabled={logoBusy} onSelect={pickLogo}>
                  {logoBusy ? m.settings_guest_logo_saving() : sources?.logo ? m.settings_guest_logo_replace() : m.settings_guest_logo_upload()}
                </FileButton>
                <span class="text-xs text-muted-foreground">{m.settings_guest_logo_now()}</span>
              </div>
            {:else}
              <p class="text-sm text-muted-foreground">{m.settings_guest_logo_owner()}</p>
            {/if}
            {#if logoError}<p class="text-sm font-medium text-destructive" role="alert">{logoError}</p>{/if}
          </div>
        </div>

        <div class="flex flex-col gap-1.5">
          <p id="{uid}-cover-label" class="text-sm font-medium">{m.settings_guest_cover()}</p>
          <CoverField
            labelledby="{uid}-cover-label"
            bind:url={d.coverUrl}
            client={ws.client}
            businessId={ws.businessId}
            disabled={ro}
            error={fe.cover}
            onBusy={(b) => (coverBusy = b)}
          />
        </div>
        {#if d.coverUrl}
          <Field.Root invalid={!!err('coverAlt')} disabled={ro}>
            <Field.Label>{m.settings_guest_cover_alt()}</Field.Label>
            <Input bind:value={d.coverAlt} maxlength={LIMITS.coverAlt} onblur={leave('coverAlt')} disabled={ro} />
            <Field.Description>{m.settings_guest_cover_alt_hint()}</Field.Description>
            <Field.Error message={err('coverAlt')} />
          </Field.Root>
        {/if}
        <fieldset class="flex flex-col gap-2">
          <legend class="mb-1 text-sm font-medium">{m.settings_guest_cover_show()}</legend>
          {#each STOREFRONT_SURFACES as s (s)}
            <Field.Root orientation="horizontal" disabled={ro} class="items-center gap-3">
              <Checkbox bind:checked={d.surfaces[s].cover} disabled={ro} />
              <Field.Label class="font-normal">{surfaceLabel(s)}</Field.Label>
            </Field.Root>
          {/each}
          <p class="text-sm text-muted-foreground">{m.settings_guest_cover_show_hint()}</p>
        </fieldset>
      </SettingsBlock>

      <!-- Languages (i18n PR 4) -->
      <SettingsBlock
        id="languages"
        title={m.settings_guest_languages()}
        description={m.settings_guest_languages_lead()}
        stacked
      >
        <fieldset
          class="flex flex-col gap-2"
          data-testid="guest-languages"
          aria-describedby={err('languages') ? 'guest-languages-error' : undefined}
        >
          <legend class="mb-1 text-sm font-medium">{m.settings_guest_languages_offered()}</legend>
          {#each GUEST_LANGUAGES as lang (lang)}
            {@const on = d.languages.offered.includes(lang)}
            <Field.Root orientation="horizontal" disabled={ro || (on && d.languages.offered.length === 1)} class="items-center gap-3">
              <Checkbox
                checked={on}
                onCheckedChange={(v) => toggleLanguage(lang, v === true)}
                disabled={ro || (on && d.languages.offered.length === 1)}
                data-testid="guest-language-{lang}"
              />
              <Field.Label class="font-normal"><span lang={lang}>{LOCALE_NAMES[lang].native}</span></Field.Label>
            </Field.Root>
          {/each}
          {#if err('languages')}<p id="guest-languages-error" class="text-sm text-destructive" role="alert">{m.settings_guest_languages_min()}</p>{/if}
        </fieldset>
        {#if d.languages.offered.length > 1}
          <Field.Root disabled={ro}>
            <Field.Label>{m.settings_guest_languages_default()}</Field.Label>
            <RadioGroup
              options={d.languages.offered.map((l) => ({ value: l, label: LOCALE_NAMES[l].native, lang: l }))}
              value={d.languages.default}
              onValueChange={(v) => (d.languages = { ...d.languages, default: v as GuestLanguage })}
              disabled={ro}
            />
            <Field.Description>{m.settings_guest_languages_default_hint()}</Field.Description>
          </Field.Root>
        {/if}
        <p class="text-sm text-muted-foreground">{m.settings_guest_languages_names_hint()}</p>
      </SettingsBlock>

      <!-- 3. Announcement -->
      <SettingsBlock
        id="announcement"
        title={m.settings_guest_announce()}
        description={m.settings_guest_announce_lead()}
        stacked
      >
        <Field.Root invalid={!!err('announcement.text')} disabled={ro}>
          <Field.Label>{m.settings_guest_announce_text()}</Field.Label>
          <Textarea
            bind:value={d.announcement.text}
            maxlength={LIMITS.announcement}
            rows={2}
            placeholder={m.settings_guest_announce_placeholder()}
            disabled={ro}
          />
          <Field.Error message={err('announcement.text')} />
        </Field.Root>
        {#if d.announcement.text.trim()}
        {#each translatedLangs as locale (locale)}
          <Field.Root disabled={ro}>
            <Field.Label><LanguageName text={m.settings_guest_announce_in({ language: slot('language') })} {locale} /></Field.Label>
            <Textarea
              lang={locale}
              bind:value={d.announcement.translations[locale]}
              maxlength={LIMITS.announcement}
              rows={2}
              placeholder={d.announcement.text}
              disabled={ro}
            />
            <Field.Description>{m.settings_guest_translation_hint()}</Field.Description>
          </Field.Root>
        {/each}
          {@const annLink = externalPreview(d.announcement.link, blockedHosts)}
          <Field.Root invalid={!!err('announcement.link')} disabled={ro}>
            <Field.Label>{m.settings_guest_announce_link()}</Field.Label>
            <Input
              bind:value={d.announcement.link}
              inputmode="url"
              placeholder={m.settings_guest_link_url_placeholder()}
              maxlength={LIMITS.url}
              onblur={() =>
                tidyUrl(
                  () => d.announcement.link,
                  (u) => (d.announcement.link = u),
                  'announcement.link',
                )}
              disabled={ro}
            />
            {#if annLink.state === 'ok'}
              <Field.Description>{m.settings_guest_link_goes({ url: annLink.url })}</Field.Description>
            {:else if !err('announcement.link')}
              <Field.Description>{m.settings_guest_announce_link_hint()}</Field.Description>
            {/if}
            <Field.Error message={err('announcement.link')} />
          </Field.Root>
          <div class="grid gap-5 sm:grid-cols-2">
            <Field.Root disabled={ro}>
              <Field.Label>{m.settings_guest_announce_from()}</Field.Label>
              <Input type="date" bind:value={d.announcement.startsAt} disabled={ro} />
              <Field.Description>{m.settings_guest_announce_from_hint()}</Field.Description>
              <Field.Error message={err('announcement.startsAt')} />
            </Field.Root>
            <Field.Root invalid={!!err('announcement.endsAt')} disabled={ro}>
              <Field.Label>{m.settings_guest_announce_until()}</Field.Label>
              <Input
                type="date"
                bind:value={d.announcement.endsAt}
                min={d.announcement.startsAt || undefined}
                onblur={leave('announcement.endsAt')}
                disabled={ro}
              />
              <Field.Description>{m.settings_guest_announce_until_hint()}</Field.Description>
              <Field.Error message={err('announcement.endsAt')} />
            </Field.Root>
          </div>
          <p class="flex items-center gap-2 text-sm text-muted-foreground" data-testid="announce-window">
            <Icon name={annWindow === 'now' ? 'check-circle' : 'time'} size={16} class={annWindow === 'now' ? 'text-success' : ''} />
            {annWindow === 'now'
              ? m.settings_guest_announce_now()
              : annWindow === 'scheduled'
                ? m.settings_guest_announce_scheduled({ date: dayLabel(d.announcement.startsAt) })
                : m.settings_guest_announce_ended({ date: dayLabel(d.announcement.endsAt) })}
          </p>
          <fieldset class="flex flex-col gap-2">
            <legend class="mb-1 text-sm font-medium">{m.settings_guest_show_on()}</legend>
            {#each STOREFRONT_SURFACES as s (s)}
              <Field.Root orientation="horizontal" disabled={ro} class="items-center gap-3">
                <Checkbox
                  checked={d.announcement.surfaces.includes(s)}
                  onCheckedChange={(v) => (d.announcement.surfaces = toggleSurface(d.announcement.surfaces, s, v === true))}
                  disabled={ro}
                />
                <Field.Label class="font-normal">{surfaceLabel(s)}</Field.Label>
              </Field.Root>
            {/each}
          </fieldset>
          {#if !ro}
            <div>
              <Button
                variant="ghost"
                size="sm"
                onclick={() =>
                  (d.announcement = {
                    text: '',
                    link: '',
                    startsAt: '',
                    endsAt: '',
                    surfaces: [...STOREFRONT_SURFACES],
                    translations: { hi: '', mr: '' },
                  })}
              >
                {m.settings_guest_announce_clear()}
              </Button>
            </div>
          {/if}
        {/if}
      </SettingsBlock>

      <!-- 4. About and contact -->
      <SettingsBlock id="about" title={m.settings_guest_about()} description={m.settings_guest_about_lead()} stacked>
        <Field.Root invalid={!!err('about')} disabled={ro}>
          <Field.Label>{m.settings_guest_about_text()}</Field.Label>
          <Textarea
            bind:value={d.about}
            maxlength={LIMITS.about}
            rows={4}
            placeholder={sources?.description ?? ''}
            disabled={ro}
          />
          <Field.Description>{m.settings_guest_about_hint()}</Field.Description>
          <Field.Error message={err('about')} />
        </Field.Root>
        {#if d.about.trim()}
        {#each translatedLangs as locale (locale)}
          <Field.Root disabled={ro}>
            <Field.Label><LanguageName text={m.settings_guest_about_in({ language: slot('language') })} {locale} /></Field.Label>
            <Textarea
              lang={locale}
              bind:value={d.aboutTranslations[locale]}
              maxlength={LIMITS.about}
              rows={3}
              placeholder={d.about}
              disabled={ro}
            />
            <Field.Description>{m.settings_guest_translation_hint()}</Field.Description>
          </Field.Root>
        {/each}
        {/if}

        <fieldset>
          <legend class="mb-2 text-sm font-medium">{m.settings_guest_contact_show()}</legend>
          <ul class="flex flex-col divide-y border-y">
            {#each contactRows as row (row.key)}
              <li class="py-3">
                <Field.Root orientation="horizontal" disabled={ro} class="flex-nowrap items-start gap-3">
                  <Checkbox bind:checked={d.contact[row.key]} disabled={ro} class="mt-0.5" />
                  <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <Field.Label>{row.label}</Field.Label>
                    <Field.Description class="break-words">
                      {row.value ?? m.settings_guest_contact_not_set()}{#if row.hint}<br />{row.hint}{/if}
                    </Field.Description>
                  </div>
                </Field.Root>
              </li>
            {/each}
          </ul>
        </fieldset>
        <p class="text-sm text-muted-foreground">
          {sources?.contact.website
            ? m.settings_guest_contact_website({ url: sources.contact.website })
            : m.settings_guest_contact_website_none()}
        </p>
        <div class="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" href={ws.base}>{m.settings_guest_edit_details()}</Button>
          <Button variant="outline" size="sm" href="{ws.base}/hours">{m.settings_guest_edit_hours()}</Button>
        </div>
      </SettingsBlock>

      <!-- 5. Social links -->
      <SettingsBlock id="social" title={m.settings_guest_social()} description={m.settings_guest_social_lead()} stacked>
        <div class="grid gap-5 sm:grid-cols-2">
          {#each SOCIAL_ROWS as p (p)}
            {@const sv = socialView(p)}
            {@const key = `social.${p}`}
            <Field.Root invalid={!!err(key)} disabled={ro}>
              <Field.Label class="flex items-center gap-2">
                <BrandIcon name={SOCIAL_ICON[p]} size={16} />
                {socialName(p)}
              </Field.Label>
              <Input
                bind:value={d.social[p]}
                placeholder={SOCIAL_HINT[p]()}
                maxlength={LIMITS.url}
                autocomplete="off"
                spellcheck={false}
                onblur={() => tidySocial(p)}
                disabled={ro}
                data-testid="social-{p}"
              />
              {#if sv.state === 'ok' && !err(key)}
                <Field.Description class="break-all">{m.settings_guest_link_goes({ url: sv.url })}</Field.Description>
              {/if}
              <Field.Error message={err(key)} />
            </Field.Root>
          {/each}
        </div>
      </SettingsBlock>

      <!-- 6. Extra links -->
      <SettingsBlock id="links" title={m.settings_guest_links()} description={m.settings_guest_links_lead()} stacked>
        {#if d.links.length > 0}
          <ul class="flex flex-col divide-y border-y">
            {#each d.links as link, i (link.key)}
              {@const lv = externalPreview(link.url, blockedHosts)}
              <li class="grid gap-4 py-4 sm:grid-cols-[9rem_minmax(0,1fr)_auto] sm:items-start">
                <Field.Root disabled={ro}>
                  <Field.Label>{m.settings_guest_link_kind()}</Field.Label>
                  <Select
                    bind:value={() => link.kind, (v) => (link.kind = v as typeof link.kind)}
                    options={kindOptions}
                    disabled={ro}
                  />
                </Field.Root>
                <div class="flex min-w-0 flex-col gap-4">
                  <Field.Root invalid={!!err(`links.${i}.label`)} disabled={ro}>
                    <Field.Label>{m.settings_guest_link_label()}</Field.Label>
                    <Input
                      bind:value={link.label}
                      maxlength={LIMITS.linkLabel}
                      placeholder={m.settings_guest_link_label_placeholder()}
                      onblur={leave(`links.${i}.label`)}
                      disabled={ro}
                    />
                    <Field.Error message={err(`links.${i}.label`)} />
                  </Field.Root>
                  <Field.Root invalid={!!err(`links.${i}.url`)} disabled={ro}>
                    <Field.Label>{m.settings_guest_link_url()}</Field.Label>
                    <Input
                      bind:value={link.url}
                      inputmode="url"
                      placeholder={m.settings_guest_link_url_placeholder()}
                      maxlength={LIMITS.url}
                      onblur={() => tidyUrl(() => link.url, (u) => (link.url = u), `links.${i}.url`)}
                      disabled={ro}
                    />
                    {#if lv.state === 'ok' && !err(`links.${i}.url`)}
                      <Field.Description class="break-all">{m.settings_guest_link_goes({ url: lv.url })}</Field.Description>
                    {/if}
                    <Field.Error message={err(`links.${i}.url`)} />
                  </Field.Root>
                </div>
                {#if !ro}
                  <IconButton
                    icon="trash"
                    variant="ghost"
                    label={m.settings_guest_link_remove({ n: String(i + 1) })}
                    class="sm:mt-7"
                    onclick={() => removeLink(link.key)}
                  />
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#if !ro}
          <div class="flex flex-wrap items-center gap-3">
            <Button variant="outline" size="sm" onclick={addLink} disabled={d.links.length >= LIMITS.links}>
              <Icon name="plus" size={16} />
              {m.settings_guest_link_add()}
            </Button>
            <span class="text-sm text-muted-foreground">
              {m.settings_guest_link_count({ n: String(d.links.length), max: String(LIMITS.links) })}
            </span>
          </div>
        {/if}
      </SettingsBlock>

      <!-- 7. Featured dishes -->
      <SettingsBlock id="featured" title={m.settings_guest_featured()} description={m.settings_guest_featured_lead()} stacked>
        {#if items.isError}
          <Alert tone="warning" role="status">{m.settings_guest_featured_menu_error()}</Alert>
        {/if}
        <FeaturedPicker
          bind:ids={d.featuredIds}
          items={pickerItems}
          onSearch={(items.data?.total ?? 0) > MENU_PAGE.limit ? (q) => (dishQuery = q.trim().slice(0, 100)) : undefined}
          max={LIMITS.featured}
          currency={ws.currency}
          loading={items.isPending}
          disabled={ro}
          error={fe.featured}
        />
        <Field.Root invalid={!!err('featuredTitle')} disabled={ro}>
          <Field.Label>{m.settings_guest_featured_title()}</Field.Label>
          <Input
            bind:value={d.featuredTitle}
            maxlength={LIMITS.featuredTitle}
            placeholder={m.store_featured_title()}
            disabled={ro}
          />
          <Field.Error message={err('featuredTitle')} />
        </Field.Root>
        {#if d.featuredTitle.trim()}
        {#each translatedLangs as locale (locale)}
          <Field.Root disabled={ro}>
            <Field.Label><LanguageName text={m.settings_guest_featured_title_in({ language: slot('language') })} {locale} /></Field.Label>
            <Input
              lang={locale}
              bind:value={d.featuredTitleTranslations[locale]}
              maxlength={LIMITS.featuredTitle}
              placeholder={d.featuredTitle}
              disabled={ro}
            />
            <Field.Description>{m.settings_guest_translation_hint()}</Field.Description>
          </Field.Root>
        {/each}
        {/if}
        <fieldset class="flex flex-col gap-2">
          <legend class="mb-1 text-sm font-medium">{m.settings_guest_featured_show()}</legend>
          {#each STOREFRONT_SURFACES as s (s)}
            <Field.Root orientation="horizontal" disabled={ro} class="items-center gap-3">
              <Checkbox bind:checked={d.surfaces[s].featured} disabled={ro} />
              <Field.Label class="font-normal">{surfaceLabel(s)}</Field.Label>
            </Field.Root>
          {/each}
          <p class="text-sm text-muted-foreground">{m.settings_guest_featured_show_hint()}</p>
        </fieldset>
        <Field.Root orientation="horizontal" disabled={ro} class="flex-nowrap items-start justify-between gap-6 border-t pt-4">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_guest_surprise()}</Field.Label>
            <Field.Description>{m.settings_guest_surprise_hint()}</Field.Description>
          </div>
          <Switch
            checked={d.surfaces.online.quickActions}
            onCheckedChange={(v) => {
              d.surfaces.online.quickActions = v;
              d.surfaces.table.quickActions = v;
            }}
            disabled={ro}
            class="mt-0.5"
          />
        </Field.Root>
      </SettingsBlock>

      <SaveBar
        {forms}
        blockedReason={coverBusy
          ? m.settings_guest_cover_wait()
          : form.tried && Object.keys(fe).length > 0
            ? m.settings_guest_fix_errors()
            : null}
      />
    </div>

    {#if wide}
      <aside class="sticky top-6 flex flex-col gap-3" aria-label={m.settings_guest_preview()}>
        <div class="flex items-center justify-between gap-2">
          <h2 class="text-base font-semibold">{m.settings_guest_preview()}</h2>
          <Button variant="ghost" size="sm" onclick={() => (previewOpen = true)} aria-haspopup="dialog">
            <Icon name="fullscreen" size={16} />
            {m.settings_guest_preview_larger()}
          </Button>
        </div>
        <GuestPreview
          src={previewSrc}
          {payload}
          bind:surface
          bind:device
          bind:dark
          {forcedMode}
        />
      </aside>
    {/if}
  </div>

  <Sheet.Root bind:open={previewOpen}>
    <Sheet.Content
      side="bottom"
      class="h-[calc(100dvh-1rem)] lg:inset-x-auto lg:left-1/2 lg:w-[min(80rem,calc(100%-3rem))] lg:-translate-x-1/2"
    >
      <Sheet.Header class="pr-12">
        <Sheet.Title>{m.settings_guest_preview()}</Sheet.Title>
        <Sheet.Description>{m.settings_guest_preview_lead()}</Sheet.Description>
      </Sheet.Header>
      {#if previewOpen}
        <GuestPreview
          src={previewSrc}
          {payload}
          bind:surface
          bind:device
          bind:dark
          {forcedMode}
          fill
        />
      {/if}
    </Sheet.Content>
  </Sheet.Root>
{/if}
</div>
