<script lang="ts">
  import { LOCALE_NAMES, LUNA_LOCALES, type LunaLocale } from '@ocopus/i18n';
  import { m } from '@ocopus/i18n/messages';
  import {
    ApiError,
    formatMoney,
    saveBusinessSettings,
    saveIdentity,
    saveLogo,
    settingsKeys,
    toPresentedError,
    type SettingsBusiness,
  } from '@ocopus/client-core';
  import {
    RETENTION,
    defaultOrderTypeFor,
    type PosDefaultOrderType,
  } from '@ocopus/domain/browser';
  import { orderTypeLabel } from '$lib/i18n/labels';
  import LocationPicker from '$lib/store/LocationPicker.svelte';
  import { LocationField, type AddressFields, type LocationValue } from '@ocopus/ui/maps';
  import { mapboxSetup } from '$lib/maps/provider';
  import { indianLocationErrors } from '$lib/maps/location-errors';
  import { recentPlacesStore } from '$lib/maps/recent-places';
  import { page } from '$app/state';
  import {
    Button,
    Combobox,
    ErrorState,
    Field,
    FileButton,
    FormSkeleton,
    Icon,
    Img,
    Input,
    MoneyInput,
    PageHeader,
    Select,
    SettingRow,
    SettingsGroup,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { businessVertical } from '$lib/i18n/vertical';
  import { cloudImage } from '$lib/media/image';
  import { imageToDataUrl, timezoneOptions } from '$lib/onboarding/essentials';
  import { MANAGERS_PLUS, OWNERS_ONLY } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace, taxQuery } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import RateInEffect from '$lib/settings/RateInEffect.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';
  import { publicEnv } from '$lib/env';
  import { guestNoticeHref } from '$lib/store/guest-notice';
  import { businessTypeLabel } from '$lib/settings/feature-labels';

  /**
   * Settings › General (PRD 16 §5.2): identity and logo (owners), defaults
   * (owners and managers), the business type read-only with a link to
   * Features. Each part saves with its own section version (BE-SET-02).
   *
   * UI-4f: the Settings-form archetype (archetypes.md §1): groups of
   * label/description rows (`SettingsGroup`, `SettingRow`) and one shared
   * `FormFooter` (`SettingsSave`). Readers see the same rows with the values
   * as text. The till's starting order type (dine-in vs takeaway) is a
   * food-service setting, hidden for other verticals.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const business = businessQuery(ws);
  const tax = taxQuery(ws);
  const access = $derived(ws.access);

  interface Identity {
    name: string;
    description: string;
    street: string;
    city: string;
    state: string;
    postalCode: string;
    /** CX6: the outlet's map pin (distance bands are measured from it). */
    pin: { lat: number; lng: number } | null;
    phone: string;
    email: string;
    website: string;
  }
  interface Defaults {
    timezone: string;
    taxRate: string;
    /** Default staff language (i18n PR 5); 'en' = English (stored as null). */
    language: LunaLocale;
    /** QA P1-8: the till's starting order type; 'auto' = by business type (stored as null). */
    orderType: 'auto' | PosDefaultOrderType;
  }
  /** RX-19: how much STAFF may give back on one bill (earlier returns on it included); '' or '0' = none (stored as null). */
  interface Returns {
    staffLimit: string;
  }
  interface Privacy {
    contactEmail: string;
    contactPhone: string;
    noticeUrl: string;
    /** Years without a visit before guests are erased; 'off' (the default) = never (compliance PR-3). */
    inactiveYears: string;
  }

  const toIdentity = (b: SettingsBusiness): Identity => ({
    name: b.name,
    description: b.description,
    street: b.address.street,
    city: b.address.city,
    state: b.address.state,
    postalCode: b.address.postalCode,
    pin:
      b.address.lat !== null && b.address.lng !== null
        ? { lat: b.address.lat, lng: b.address.lng }
        : null,
    phone: b.phone,
    email: b.email,
    website: b.website,
  });
  const toDefaults = (b: SettingsBusiness): Defaults => ({
    timezone: b.timezone,
    taxRate: b.taxRate,
    language: b.staffLanguage ?? 'en',
    orderType: b.defaultOrderType ?? 'auto',
  });
  const orderTypeOptions = $derived([
    {
      value: 'auto',
      label: m.settings_general_order_type_auto({
        type: orderTypeLabel(defaultOrderTypeFor(null, business.data?.type)),
      }),
    },
    { value: 'dine_in', label: orderTypeLabel('dine_in') },
    { value: 'takeaway', label: orderTypeLabel('takeaway') },
  ]);
  // Each language named in its own script, marked as such (WCAG 3.1.2).
  const languageOptions = LUNA_LOCALES.map((l) => ({
    value: l,
    label: LOCALE_NAMES[l].native,
    lang: l,
  }));
  const INACTIVE_OFF = 'off';
  const toPrivacy = (b: SettingsBusiness): Privacy => ({
    contactEmail: b.privacy.contactEmail ?? '',
    contactPhone: b.privacy.contactPhone ?? '',
    noticeUrl: b.privacy.noticeUrl ?? '',
    inactiveYears: b.privacy.inactiveGuestEraseYears
      ? String(b.privacy.inactiveGuestEraseYears)
      : INACTIVE_OFF,
  });
  const inactiveOptions = $derived([
    { value: INACTIVE_OFF, label: m.settings_general_inactive_never() },
    ...RETENTION.inactiveGuest.allowedYears.map((y) => ({
      value: String(y),
      label: m.settings_general_inactive_after({ count: y }),
    })),
  ]);
  type InactiveYears = (typeof RETENTION.inactiveGuest.allowedYears)[number];
  /** The API value for the draft: null = off, else one of the allowed years. */
  const inactiveYearsOf = (v: string): InactiveYears | null =>
    ((RETENTION.inactiveGuest.allowedYears as readonly number[]).find((y) => String(y) === v) as
      InactiveYears | undefined) ?? null;
  const inactiveLabel = (v: string) =>
    inactiveOptions.find((o) => o.value === v)?.label ?? m.settings_general_inactive_never();

  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const RATE = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/;

  function accept(saved: SettingsBusiness) {
    ws.queryClient.setQueryData(settingsKeys.business(ws.businessId), saved);
  }

  const forms = new PageForms();
  const identity = forms.add(
    new SectionForm<Identity>({
      label: m.settings_general_identity,
      seed: () => (business.data ? toIdentity(business.data) : null),
      editable: () => access.identityWrite,
      validate: (d) => {
        const e: Record<string, string> = {};
        const name = d.name.trim();
        if (name.length < 2) e.name = m.settings_general_err_name_short();
        else if (name.length > 100) e.name = m.settings_keep_to({ max: 100 });
        if (d.description.length > 500) e.description = m.settings_keep_to({ max: 500 });
        // MAP-2: the shared Indian address rules (indianAddressSchema); all optional here.
        const place = indianLocationErrors(addressOf(d), { required: false });
        if (place.pincode) e.postalCode = place.pincode;
        if (place.state) e.state = place.state;
        if (d.email && !EMAIL.test(d.email.trim())) e.email = m.settings_general_err_email();
        if (d.website && !/^https?:\/\/\S+\.\S+/.test(d.website.trim()))
          e.website = m.settings_general_err_url();
        const digits = d.phone.replace(/\D/g, '');
        if (d.phone && (digits.length < 10 || digits.length > 12))
          e.phone = m.settings_general_err_phone();
        return e;
      },
      save: async (d) => {
        const saved = await saveIdentity(ws.client, ws.businessId, {
          name: d.name.trim(),
          description: d.description.trim(),
          address: {
            street: d.street.trim(),
            city: d.city.trim(),
            state: d.state,
            postalCode: d.postalCode.trim(),
            country: 'IN',
            // The API rewrites the whole address: send the pin back or it is dropped.
            ...(d.pin ? { lat: d.pin.lat, lng: d.pin.lng } : {}),
          },
          contact: {
            ...(d.email.trim() ? { email: d.email.trim() } : {}),
            ...(d.phone.trim() ? { phone: d.phone.trim() } : {}),
            ...(d.website.trim() ? { website: d.website.trim() } : {}),
          },
          expectedVersion: business.data?.versions.identity ?? 0,
        });
        accept(saved);
        await ws.refreshContext();
        return toIdentity(saved);
      },
      refetch: () => business.refetch(),
    }),
  );

  const gstOn = $derived(!!tax.data?.enabled && tax.data.regime === 'gst_india');
  const defaults = forms.add(
    new SectionForm<Defaults>({
      label: m.settings_general_defaults,
      seed: () => (business.data ? toDefaults(business.data) : null),
      editable: () => access.defaultsWrite,
      validate: (d) => {
        const e: Record<string, string> = {};
        if (!d.timezone) e.timezone = m.settings_general_err_timezone();
        if (!RATE.test(d.taxRate.trim())) e.taxRate = m.settings_general_err_rate();
        return e;
      },
      save: async (d) => {
        const base = business.data!;
        const changed = {
          ...(d.timezone !== base.timezone ? { timezone: d.timezone } : {}),
          ...(d.taxRate.trim() !== base.taxRate ? { taxRate: d.taxRate.trim() } : {}),
          ...(d.language !== (base.staffLanguage ?? 'en')
            ? { language: d.language === 'en' ? null : d.language }
            : {}),
          ...(d.orderType !== (base.defaultOrderType ?? 'auto')
            ? { defaultOrderType: d.orderType === 'auto' ? null : d.orderType }
            : {}),
        };
        const saved = await saveBusinessSettings(ws.client, ws.businessId, {
          ...changed,
          expectedVersions: { defaults: base.versions.defaults },
        });
        accept(saved);
        await ws.refreshContext();
        return toDefaults(saved);
      },
      refetch: () => business.refetch(),
    }),
  );

  // Guest privacy (compliance PR-5): who guests contact about their data
  // here. Owners only (the API answers ROLE_REQUIRED to a manager).
  const privacy = forms.add(
    new SectionForm<Privacy>({
      label: m.settings_general_privacy,
      seed: () => (business.data ? toPrivacy(business.data) : null),
      editable: () => access.defaultsWrite && access.isOwner,
      validate: (d) => {
        const e: Record<string, string> = {};
        if (d.contactEmail && !EMAIL.test(d.contactEmail.trim()))
          e.contactEmail = m.settings_general_err_privacy_email();
        // Same rule as the API (PrivacySettingsDto): digits, spaces, dashes, optional +.
        if (d.contactPhone.trim() && !/^\+?[0-9][0-9 -]{5,18}[0-9]$/.test(d.contactPhone.trim()))
          e.contactPhone = m.settings_general_err_privacy_phone();
        if (d.noticeUrl && !/^https:\/\/\S+\.\S+/.test(d.noticeUrl.trim()))
          e.noticeUrl = m.settings_general_err_url();
        return e;
      },
      save: async (d) => {
        const saved = await saveBusinessSettings(ws.client, ws.businessId, {
          privacy: {
            contactEmail: d.contactEmail.trim() || null,
            contactPhone: d.contactPhone.trim() || null,
            noticeUrl: d.noticeUrl.trim() || null,
            inactiveGuestEraseYears: inactiveYearsOf(d.inactiveYears),
          },
          expectedVersions: { privacy: business.data?.versions.privacy ?? 0 },
        });
        accept(saved);
        return toPrivacy(saved);
      },
      refetch: () => business.refetch(),
    }),
  );
  const pe = $derived(privacy.visibleErrors);

  // RX-19: the staff return limit. Owners only (the API answers
  // ROLE_REQUIRED to a manager); it lives in the defaults section.
  const toReturns = (b: SettingsBusiness): Returns => ({
    staffLimit: b.staffReturnLimit > 0 ? String(b.staffReturnLimit) : '',
  });
  const returns = forms.add(
    new SectionForm<Returns>({
      label: m.settings_general_returns,
      seed: () => (business.data ? toReturns(business.data) : null),
      editable: () => access.defaultsWrite && access.isOwner,
      validate: (d) => {
        const v = d.staffLimit.trim();
        const e: Record<string, string> = {};
        if (v && !(/^\d{1,8}(\.\d{1,2})?$/.test(v) && Number(v) <= 10_000_000))
          e.staffLimit = m.settings_general_err_staff_return_limit();
        return e;
      },
      save: async (d) => {
        const v = d.staffLimit.trim();
        const saved = await saveBusinessSettings(ws.client, ws.businessId, {
          staffReturnLimit: v && Number(v) > 0 ? Number(v) : null,
          expectedVersions: { defaults: business.data?.versions.defaults ?? 0 },
        });
        accept(saved);
        await ws.refreshContext();
        return toReturns(saved);
      },
      refetch: () => business.refetch(),
    }),
  );
  const re = $derived(returns.visibleErrors);

  const zones = $derived(timezoneOptions());
  // MAP-2: the address and pin are one `LocationField` (search → pin →
  // prefilled parts). The business keeps street/city/state/pincode + pin;
  // `placeId`/`source`/`accuracyM` live only in the field until MAP-3's
  // migration stores them.
  const mapbox = mapboxSetup();
  const userId = page.data.user?.id as string | undefined;
  const recentPlaces = userId ? recentPlacesStore(userId, ws.businessId) : null;
  const ADDRESS_FIELDS = ['line1', 'city', 'state', 'pincode'] as const;
  let locationMeta = $state<Pick<LocationValue, 'placeId' | 'source' | 'accuracyM'>>({
    placeId: null,
    source: 'typed',
    accuracyM: null,
  });
  function addressOf(d: Identity): AddressFields {
    return { line1: d.street, landmark: '', area: '', city: d.city, state: d.state, pincode: d.postalCode };
  }
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  function setLocation(v: LocationValue) {
    const d = identity.draft;
    if (!d) return;
    d.street = v.address.line1;
    d.city = v.address.city;
    d.state = v.address.state;
    d.postalCode = v.address.pincode;
    d.pin = v.at ? { lat: round6(v.at.lat), lng: round6(v.at.lng) } : null;
    locationMeta = { placeId: v.placeId, source: v.source, accuracyM: v.accuracyM };
  }
  const typeLabel = $derived(business.data ? businessTypeLabel(business.data.type) : '');

  // Logo: applied at once (D13), independent of the form.
  let logoBusy = $state(false);
  let logoError = $state<string | null>(null);
  async function pickLogo(files: File[]) {
    logoError = null;
    logoBusy = true;
    try {
      const dataUrl = await imageToDataUrl(files[0]!);
      accept(await saveLogo(ws.client, ws.businessId, dataUrl));
      await ws.refreshContext();
      toast.success(m.settings_general_logo_updated());
    } catch (error) {
      logoError =
        error instanceof ApiError ? toPresentedError(error).message : (error as Error).message;
    } finally {
      logoBusy = false;
    }
  }
  async function removeLogo() {
    logoError = null;
    logoBusy = true;
    try {
      accept(await saveLogo(ws.client, ws.businessId, ''));
      await ws.refreshContext();
      toast.success(m.settings_general_logo_removed());
    } catch (error) {
      logoError = toPresentedError(error).message;
    } finally {
      logoBusy = false;
    }
  }

  const vertical = $derived(businessVertical());
  /** Dine-in vs takeaway only exists where food is served. */
  const orderTypes = $derived(vertical === 'restaurant');
  const ie = $derived(identity.visibleErrors);
  const de = $derived(defaults.visibleErrors);
</script>

<svelte:head
  ><title>{m.settings_head({ section: m.settings_rail_general(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader
    title={m.settings_rail_general()}
    description={m.settings_general_lead({ name: ws.name })}
  />

  {#snippet value(text: string | null | undefined, lang?: string)}
    <span
      lang={text ? lang : undefined}
      class={[
        'block max-w-[22rem] text-right text-sm break-words',
        text ? 'text-foreground' : 'text-muted-foreground',
      ]}>{text || m.settings_not_set()}</span
    >
  {/snippet}

  {#if business.isError && !business.data}
    <ErrorState
      title={m.settings_section_error_title({ what: m.settings_general_noun_details() })}
      message={m.settings_section_error_body({ message: toPresentedError(business.error).message })}
      onRetry={() => business.refetch()}
      retrying={business.isFetching}
    />
  {:else if !identity.loaded}
    <FormSkeleton rows={8} />
  {:else}
    <div class="flex flex-col gap-8">
      <SettingsGroup
        id="identity"
        title={m.settings_general_identity()}
        description={m.settings_general_identity_desc()}
      >
        {#if !identity.editable && identity.draft}
          {@const d = identity.draft}
          <SettingRow label={m.settings_general_business_name()}>
            {#snippet control()}{@render value(d.name)}{/snippet}
          </SettingRow>
          <SettingRow label={m.settings_general_address()}>
            {#snippet control()}{@render value(
                [d.street, d.city, d.state, d.postalCode].filter(Boolean).join(', '),
              )}{/snippet}
          </SettingRow>
          <SettingRow label={m.common_phone()}>
            {#snippet control()}{@render value(d.phone)}{/snippet}
          </SettingRow>
          <SettingRow label={m.settings_general_email()}>
            {#snippet control()}{@render value(d.email)}{/snippet}
          </SettingRow>
          <SettingRow label={m.settings_general_website()}>
            {#snippet control()}{@render value(d.website)}{/snippet}
          </SettingRow>
          {#if d.description}
            <SettingRow label={m.settings_general_description()} layout="stacked">
              {#snippet control()}<p class="text-sm text-pretty text-foreground">
                  {d.description}
                </p>{/snippet}
            </SettingRow>
          {/if}
        {:else if identity.draft}
          {@const d = identity.draft}
          <ConflictAlert form={identity} />
          <SettingRow label={m.settings_general_business_name()} layout="stacked" error={ie.name}>
            {#snippet control()}
              <Input
                bind:value={identity.draft!.name}
                maxlength={100}
                autocomplete="organization"
                required
              />
            {/snippet}
          </SettingRow>
          <SettingRow
            label={m.settings_general_description()}
            description={m.settings_general_description_hint()}
            layout="stacked"
            error={ie.description}
          >
            {#snippet control()}
              <Textarea
                bind:value={identity.draft!.description}
                rows={3}
                maxlength={500}
                showCount
              />
            {/snippet}
          </SettingRow>
          <div class="flex flex-col gap-2 py-4">
            <p class="text-sm font-medium text-foreground">{m.settings_general_pin()}</p>
            <p class="text-[0.8125rem] leading-5 text-muted-foreground">
              {m.settings_general_pin_hint()}
            </p>
            <LocationField
              value={{ address: addressOf(d), at: d.pin, ...locationMeta }}
              onChange={setLocation}
              token={mapbox?.token ?? ''}
              style={mapbox?.style ?? null}
              bias={{ country: 'IN', proximity: d.pin }}
              label={m.settings_general_pin()}
              fields={ADDRESS_FIELDS}
              errors={{ pincode: ie.postalCode, state: ie.state }}
              recent={recentPlaces}
            >
              {#snippet fallbackMap()}
                <LocationPicker
                  value={d.pin}
                  onChange={(at) => identity.draft && (identity.draft.pin = at)}
                  label={m.settings_general_pin()}
                  hint={m.settings_u4_general_pin_tap()}
                  class="h-56"
                />
              {/snippet}
            </LocationField>
            <p class="text-xs text-muted-foreground">{m.settings_u4_general_country()}</p>
          </div>
          <SettingRow label={m.common_phone()} error={ie.phone}>
            {#snippet control()}
              <Input
                bind:value={identity.draft!.phone}
                type="tel"
                inputmode="tel"
                autocomplete="tel"
                class="w-56"
              />
            {/snippet}
          </SettingRow>
          <SettingRow label={m.settings_general_email()} error={ie.email}>
            {#snippet control()}
              <Input
                bind:value={identity.draft!.email}
                type="email"
                autocomplete="email"
                class="w-72"
              />
            {/snippet}
          </SettingRow>
          <SettingRow label={m.settings_general_website()} error={ie.website}>
            {#snippet control()}
              <Input
                bind:value={identity.draft!.website}
                type="url"
                placeholder="https://"
                class="w-72"
              />
            {/snippet}
          </SettingRow>
        {/if}
        {#snippet footnote()}{#if !identity.editable}<ReadOnlyNote
              text={OWNERS_ONLY}
            />{/if}{/snippet}
      </SettingsGroup>

      {#if access.logoWrite || business.data?.logo}
        <SettingsGroup
          id="logo"
          title={m.settings_general_logo()}
          description={m.settings_general_logo_desc()}
        >
          <SettingRow
            label={m.settings_general_logo()}
            description={m.settings_general_logo_hint()}
            error={logoError}
          >
            {#snippet control()}
              <div class="flex items-center gap-3">
                <div
                  class="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-muted"
                >
                  {#if business.data?.logo}
                    <Img
                      image={cloudImage(business.data.logo, 'logo')}
                      alt={m.settings_general_logo_alt({ name: ws.name })}
                      class="size-full object-contain"
                    >
                      {#snippet fallback()}<Icon
                          name="image"
                          size={24}
                          class="text-muted-foreground"
                        />{/snippet}
                    </Img>
                  {:else}
                    <Icon name="image" size={24} class="text-muted-foreground" />
                  {/if}
                </div>
                {#if access.logoWrite}
                  <div class="flex flex-col items-start gap-1">
                    <FileButton
                      accept="image/png,image/jpeg,image/webp"
                      variant="outline"
                      disabled={logoBusy}
                      onSelect={pickLogo}
                    >
                      {logoBusy
                        ? m.common_saving()
                        : business.data?.logo
                          ? m.settings_general_logo_replace()
                          : m.settings_guest_logo_upload()}
                    </FileButton>
                    {#if business.data?.logo}
                      <Button variant="ghost" disabled={logoBusy} onclick={removeLogo}
                        >{m.common_remove()}</Button
                      >
                    {/if}
                  </div>
                {/if}
              </div>
            {/snippet}
          </SettingRow>
        </SettingsGroup>
      {/if}

      {#if defaults.draft}
        {@const dd = defaults.draft}
        <SettingsGroup
          id="defaults"
          title={m.settings_general_defaults()}
          description={m.settings_general_defaults_desc()}
        >
          <ConflictAlert form={defaults} />
          <SettingRow
            label={m.settings_general_timezone()}
            description={m.settings_general_timezone_hint()}
            error={de.timezone}
          >
            {#snippet control()}
              {#if defaults.editable}
                <Combobox
                  options={zones}
                  bind:value={defaults.draft!.timezone}
                  placeholder={m.settings_general_timezone_search()}
                  limit={60}
                  class="w-64"
                />
              {:else}{@render value(dd.timezone)}{/if}
            {/snippet}
          </SettingRow>
          {#if !gstOn}
            <SettingRow
              label={m.settings_general_flat_rate_pct()}
              description={m.settings_general_rate_gst_off()}
              error={de.taxRate}
            >
              {#snippet control()}
                {#if defaults.editable}
                  <Input
                    bind:value={defaults.draft!.taxRate}
                    inputmode="decimal"
                    class="w-20 text-right tabular-nums"
                  />
                {:else}{@render value(`${dd.taxRate}%`)}{/if}
              {/snippet}
            </SettingRow>
          {/if}
          <SettingRow
            label={m.settings_general_language_label()}
            description={m.settings_general_language_hint()}
          >
            {#snippet control()}
              {#if defaults.editable}
                <Select
                  options={languageOptions}
                  bind:value={defaults.draft!.language}
                  class="w-48"
                />
              {:else}{@render value(LOCALE_NAMES[dd.language].native, dd.language)}{/if}
            {/snippet}
          </SettingRow>
          {#if orderTypes}
            <SettingRow
              label={m.settings_general_order_type_label()}
              description={m.settings_general_order_type_hint()}
            >
              {#snippet control()}
                {#if defaults.editable}
                  <Select
                    options={orderTypeOptions}
                    bind:value={defaults.draft!.orderType}
                    class="w-64"
                  />
                {:else}{@render value(
                    orderTypeOptions.find((o) => o.value === dd.orderType)?.label ?? '',
                  )}{/if}
              {/snippet}
            </SettingRow>
          {/if}
          {#snippet footnote()}
            <div class="flex flex-col gap-2">
              <RateInEffect
                tax={tax.data ?? null}
                flatRate={business.data?.taxRate}
                href={access.sections.tax.read ? `${ws.base}/tax` : null}
              />
              {#if !defaults.editable}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
            </div>
          {/snippet}
        </SettingsGroup>
      {/if}

      {#if returns.draft}
        <SettingsGroup
          id="returns"
          title={m.settings_general_returns()}
          description={m.settings_general_returns_desc()}
        >
          <ConflictAlert form={returns} />
          <SettingRow
            label={m.settings_general_staff_return_limit()}
            description={m.settings_general_staff_return_hint()}
            error={re.staffLimit}
          >
            {#snippet control()}
              {#if returns.editable}
                <MoneyInput
                  bind:value={returns.draft!.staffLimit}
                  currency={ws.currency}
                  class="w-36"
                  data-staff-return-limit
                />
              {:else}{@render value(
                  returns.draft!.staffLimit
                    ? formatMoney(returns.draft!.staffLimit, ws.currency)
                    : m.settings_general_staff_return_none(),
                )}{/if}
            {/snippet}
          </SettingRow>
          {#snippet footnote()}{#if !returns.editable}<ReadOnlyNote
                text={OWNERS_ONLY}
              />{/if}{/snippet}
        </SettingsGroup>
      {/if}

      {#if privacy.draft}
        {@const pd = privacy.draft}
        <SettingsGroup
          id="guest-privacy"
          title={m.settings_general_privacy()}
          description={m.settings_general_privacy_desc()}
        >
          <ConflictAlert form={privacy} />
          <SettingRow
            label={m.settings_general_privacy_email()}
            description={m.settings_general_privacy_email_hint()}
            error={pe.contactEmail}
          >
            {#snippet control()}
              {#if privacy.editable}
                <Input
                  bind:value={privacy.draft!.contactEmail}
                  type="email"
                  autocomplete="off"
                  class="w-72"
                />
              {:else}{@render value(pd.contactEmail)}{/if}
            {/snippet}
          </SettingRow>
          <SettingRow label={m.settings_general_privacy_phone()} error={pe.contactPhone}>
            {#snippet control()}
              {#if privacy.editable}
                <Input
                  bind:value={privacy.draft!.contactPhone}
                  type="tel"
                  inputmode="tel"
                  autocomplete="off"
                  class="w-56"
                />
              {:else}{@render value(pd.contactPhone)}{/if}
            {/snippet}
          </SettingRow>
          <SettingRow
            label={m.settings_general_own_notice_label()}
            description={m.settings_general_own_notice_hint()}
            layout={privacy.editable ? 'stacked' : 'inline'}
            error={pe.noticeUrl}
          >
            {#snippet control()}
              {#if privacy.editable}
                <Input
                  bind:value={privacy.draft!.noticeUrl}
                  type="url"
                  inputmode="url"
                  autocomplete="off"
                  placeholder="https://"
                />
              {:else}{@render value(pd.noticeUrl)}{/if}
            {/snippet}
          </SettingRow>
          <SettingRow
            label={m.settings_general_erase_inactive()}
            description={m.settings_general_erase_hint({
              hours: RETENTION.inactiveGuest.noticeHours,
            })}
            layout={privacy.editable ? 'stacked' : 'inline'}
          >
            {#snippet control()}
              {#if privacy.editable}
                <Select options={inactiveOptions} bind:value={privacy.draft!.inactiveYears} />
              {:else}{@render value(inactiveLabel(pd.inactiveYears))}{/if}
            {/snippet}
          </SettingRow>
          {#snippet footnote()}
            <div class="flex flex-wrap items-center justify-between gap-3">
              {#if !privacy.editable}<ReadOnlyNote text={OWNERS_ONLY} />{:else}<span></span>{/if}
              <Button
                variant="outline"
                href={guestNoticeHref(ws.slug)}
                target="_blank"
                rel="noopener"
              >
                <Icon name="arrow-up-right" size={16} />
                {m.settings_general_view_privacy_page()}
                <span class="sr-only">{m.settings_new_tab()}</span>
              </Button>
            </div>
          {/snippet}
        </SettingsGroup>
      {/if}

      <SettingsGroup
        id="type"
        title={m.settings_general_type()}
        description={m.settings_general_type_desc()}
      >
        <SettingRow label={typeLabel}>
          {#snippet control()}
            {#if access.typeChange}
              <Button variant="outline" href="{ws.base}/features#business-type"
                >{m.settings_general_type_change()}</Button
              >
            {/if}
          {/snippet}
        </SettingRow>
      </SettingsGroup>
    </div>

    <SettingsSave {forms} />
  {/if}
</div>
