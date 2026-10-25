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
    INDIAN_PINCODE_PATTERN,
    INDIAN_STATES,
    RETENTION,
    defaultOrderTypeFor,
    type PosDefaultOrderType,
  } from '@ocopus/domain/browser';
  import { orderTypeLabel } from '$lib/i18n/labels';
  import LocationPicker from '$lib/store/LocationPicker.svelte';
  import {
    Button,
    Combobox,
    Field,
    FileButton,
    Icon,
    Input,
    MoneyInput,
    Select,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import { imageToDataUrl, timezoneOptions } from '$lib/onboarding/essentials';
  import { MANAGERS_PLUS, OWNERS_ONLY } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace, taxQuery } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import RateInEffect from '$lib/settings/RateInEffect.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import ReadOnlyRow from '$lib/settings/ReadOnlyRow.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import { publicEnv } from '$lib/env';
  import { guestNoticeHref } from '$lib/store/guest-notice';
  import { businessTypeLabel } from '$lib/settings/feature-labels';

  /**
   * Settings › General (PRD 16 §5.2): identity and logo (owners), defaults
   * (owners and managers), the business type read-only with a link to
   * Features. Each part saves with its own section version (BE-SET-02).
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
        if (d.postalCode && !INDIAN_PINCODE_PATTERN.test(d.postalCode.trim()))
          e.postalCode = m.settings_general_err_pincode();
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
  const stateOptions = INDIAN_STATES.map((s) => ({ value: s.name, label: s.name }));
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

  const ie = $derived(identity.visibleErrors);
  const de = $derived(defaults.visibleErrors);
</script>

<svelte:head
  ><title>{m.settings_head({ section: m.settings_rail_general(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<PageHeader title={m.settings_rail_general()} lead={m.settings_general_lead({ name: ws.name })} />

{#if business.isError}
  <SectionError
    what={m.settings_general_noun_details()}
    message={toPresentedError(business.error).message}
    onRetry={() => business.refetch()}
    retrying={business.isFetching}
  />
{:else}
  <SettingsBlock
    id="identity"
    title={m.settings_general_identity()}
    description={m.settings_general_identity_desc()}
  >
    {#if !identity.loaded}
      <FormSkeleton rows={4} />
    {:else if !identity.editable && identity.draft}
      {@const d = identity.draft}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow label={m.settings_general_business_name()} value={d.name} />
        <ReadOnlyRow label={m.settings_general_website()} value={d.website} />
        <ReadOnlyRow
          label={m.settings_general_address()}
          value={[d.street, d.city, d.state, d.postalCode].filter(Boolean).join(', ')}
        />
        <ReadOnlyRow label={m.common_phone()} value={d.phone} />
        <ReadOnlyRow label={m.settings_general_email()} value={d.email} />
        <ReadOnlyRow label={m.settings_general_description()} value={d.description} />
      </div>
      <ReadOnlyNote text={OWNERS_ONLY} />
    {:else if identity.draft}
      <ConflictAlert form={identity} />
      <div class="flex flex-col gap-5">
        <Field.Root invalid={!!ie.name} required>
          <Field.Label>{m.settings_general_business_name()}</Field.Label>
          <Input bind:value={identity.draft.name} maxlength={100} autocomplete="organization" />
          <Field.Error message={ie.name} />
        </Field.Root>
        <Field.Root invalid={!!ie.description}>
          <Field.Label>{m.settings_general_description()}</Field.Label>
          <Textarea bind:value={identity.draft.description} rows={3} maxlength={500} showCount />
          <Field.Description>{m.settings_general_description_hint()}</Field.Description>
          <Field.Error message={ie.description} />
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.settings_general_street()}</Field.Label>
          <Input bind:value={identity.draft.street} autocomplete="street-address" maxlength={255} />
        </Field.Root>
        <div class="grid gap-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_7rem]">
          <Field.Root>
            <Field.Label>{m.settings_general_city()}</Field.Label>
            <Input bind:value={identity.draft.city} autocomplete="address-level2" maxlength={100} />
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.settings_general_state()}</Field.Label>
            <Select
              options={stateOptions}
              placeholder={m.settings_general_state_placeholder()}
              bind:value={identity.draft.state}
            />
          </Field.Root>
          <Field.Root invalid={!!ie.postalCode}>
            <Field.Label>{m.settings_general_pincode()}</Field.Label>
            <Input
              bind:value={identity.draft.postalCode}
              inputmode="numeric"
              maxlength={6}
              autocomplete="postal-code"
            />
            <Field.Error message={ie.postalCode} />
          </Field.Root>
        </div>
        <div class="flex flex-col gap-2">
          <p class="text-sm font-medium text-foreground">{m.settings_general_pin()}</p>
          <p class="text-sm text-muted-foreground">{m.settings_general_pin_hint()}</p>
          <LocationPicker
            value={identity.draft.pin}
            onChange={(at) => identity.draft && (identity.draft.pin = at)}
            label={m.settings_general_pin()}
            class="h-56"
          />
        </div>
        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root invalid={!!ie.phone}>
            <Field.Label>{m.common_phone()}</Field.Label>
            <Input
              bind:value={identity.draft.phone}
              type="tel"
              inputmode="tel"
              autocomplete="tel"
            />
            <Field.Error message={ie.phone} />
          </Field.Root>
          <Field.Root invalid={!!ie.email}>
            <Field.Label>{m.settings_general_email()}</Field.Label>
            <Input bind:value={identity.draft.email} type="email" autocomplete="email" />
            <Field.Error message={ie.email} />
          </Field.Root>
        </div>
        <Field.Root invalid={!!ie.website}>
          <Field.Label>{m.settings_general_website()}</Field.Label>
          <Input bind:value={identity.draft.website} type="url" placeholder="https://" />
          <Field.Error message={ie.website} />
        </Field.Root>
        <ReadOnlyRow label={m.settings_general_country()} value={m.settings_general_india()} />
      </div>
    {/if}
  </SettingsBlock>

  {#if access.logoWrite || business.data?.logo}
    <SettingsBlock
      id="logo"
      title={m.settings_general_logo()}
      description={m.settings_general_logo_desc()}
    >
      {#if !business.data}
        <FormSkeleton rows={1} />
      {:else}
        <div class="flex items-center gap-4">
          <div
            class="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-muted"
          >
            {#if business.data.logo}
              <img
                src={business.data.logo}
                alt={m.settings_general_logo_alt({ name: ws.name })}
                class="size-full object-contain"
              />
            {:else}
              <Icon name="image" size={24} class="text-muted-foreground" />
            {/if}
          </div>
          {#if access.logoWrite}
            <div class="flex flex-wrap items-center gap-2">
              <FileButton
                accept="image/png,image/jpeg,image/webp"
                size="sm"
                disabled={logoBusy}
                onSelect={pickLogo}
                aria-describedby="logo-hint"
              >
                {logoBusy
                  ? m.common_saving()
                  : business.data.logo
                    ? m.settings_general_logo_replace()
                    : m.settings_guest_logo_upload()}
              </FileButton>
              {#if business.data.logo}
                <Button variant="ghost" size="sm" disabled={logoBusy} onclick={removeLogo}
                  >{m.common_remove()}</Button
                >
              {/if}
            </div>
          {/if}
        </div>
        <p id="logo-hint" class="text-sm text-muted-foreground">
          {m.settings_general_logo_hint()}
        </p>
        {#if logoError}<p class="text-sm font-medium text-destructive" role="alert">
            {logoError}
          </p>{/if}
      {/if}
    </SettingsBlock>
  {/if}

  <SettingsBlock
    id="defaults"
    title={m.settings_general_defaults()}
    description={m.settings_general_defaults_desc()}
  >
    {#if !defaults.loaded || !defaults.draft}
      <FormSkeleton rows={3} />
    {:else if !defaults.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow label={m.settings_general_timezone()} value={defaults.draft.timezone} />
        <ReadOnlyRow label={m.settings_general_flat_rate()} value="{defaults.draft.taxRate}%" />
        <ReadOnlyRow
          label={m.settings_general_language_label()}
          value={LOCALE_NAMES[defaults.draft.language].native}
          valueLang={defaults.draft.language}
        />
        <ReadOnlyRow
          label={m.settings_general_order_type_label()}
          value={orderTypeOptions.find((o) => o.value === defaults.draft!.orderType)?.label ?? ''}
        />
      </div>
      <RateInEffect tax={tax.data ?? null} flatRate={business.data?.taxRate} href={null} />
      <ReadOnlyNote text={MANAGERS_PLUS} />
    {:else}
      <ConflictAlert form={defaults} />
      <Field.Root invalid={!!de.timezone}>
        <Field.Label>{m.settings_general_timezone()}</Field.Label>
        <Combobox
          options={zones}
          bind:value={defaults.draft.timezone}
          placeholder={m.settings_general_timezone_search()}
          limit={60}
          class="max-w-md"
          disabled={!defaults.editable}
        />
        <Field.Description>{m.settings_general_timezone_hint()}</Field.Description>
        <Field.Error message={de.timezone} />
      </Field.Root>
      <Field.Root invalid={!!de.taxRate} disabled={gstOn || !defaults.editable}>
        <Field.Label>{m.settings_general_flat_rate_pct()}</Field.Label>
        <Input
          bind:value={defaults.draft.taxRate}
          inputmode="decimal"
          class="max-w-32"
          disabled={gstOn || !defaults.editable}
        />
        <Field.Description>
          {#if gstOn}
            {m.settings_general_rate_gst_on()}
          {:else}
            {m.settings_general_rate_gst_off()}
          {/if}
        </Field.Description>
        <Field.Error message={de.taxRate} />
      </Field.Root>
      <RateInEffect
        tax={tax.data ?? null}
        flatRate={business.data?.taxRate}
        href={access.sections.tax.read ? `${ws.base}/tax` : null}
      />
      <Field.Root disabled={!defaults.editable}>
        <Field.Label>{m.settings_general_language_label()}</Field.Label>
        <Select
          options={languageOptions}
          bind:value={defaults.draft.language}
          class="max-w-md"
          disabled={!defaults.editable}
        />
        <Field.Description>{m.settings_general_language_hint()}</Field.Description>
      </Field.Root>
      <Field.Root disabled={!defaults.editable}>
        <Field.Label>{m.settings_general_order_type_label()}</Field.Label>
        <Select
          options={orderTypeOptions}
          bind:value={defaults.draft.orderType}
          class="max-w-md"
          disabled={!defaults.editable}
        />
        <Field.Description>{m.settings_general_order_type_hint()}</Field.Description>
      </Field.Root>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="returns"
    title={m.settings_general_returns()}
    description={m.settings_general_returns_desc()}
  >
    {#if !returns.loaded || !returns.draft}
      <FormSkeleton rows={1} />
    {:else if !returns.editable}
      <ReadOnlyRow
        label={m.settings_general_staff_return_limit()}
        value={returns.draft.staffLimit
          ? formatMoney(returns.draft.staffLimit, ws.currency)
          : m.settings_general_staff_return_none()}
      />
      <ReadOnlyNote text={OWNERS_ONLY} />
    {:else}
      <ConflictAlert form={returns} />
      <Field.Root invalid={!!re.staffLimit}>
        <Field.Label>{m.settings_general_staff_return_limit()}</Field.Label>
        <MoneyInput
          bind:value={returns.draft.staffLimit}
          currency={ws.currency}
          class="max-w-xs"
          data-staff-return-limit
        />
        <Field.Description>{m.settings_general_staff_return_hint()}</Field.Description>
        <Field.Error message={re.staffLimit} />
      </Field.Root>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="guest-privacy"
    title={m.settings_general_privacy()}
    description={m.settings_general_privacy_desc()}
  >
    {#if !privacy.loaded || !privacy.draft}
      <FormSkeleton rows={3} />
    {:else if !privacy.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label={m.settings_general_privacy_email()}
          value={privacy.draft.contactEmail || m.settings_not_set()}
        />
        <ReadOnlyRow
          label={m.settings_general_privacy_phone()}
          value={privacy.draft.contactPhone || m.settings_not_set()}
        />
        <ReadOnlyRow
          label={m.settings_general_own_notice()}
          value={privacy.draft.noticeUrl || m.settings_not_set()}
        />
        <ReadOnlyRow
          label={m.settings_general_erase_inactive()}
          value={inactiveLabel(privacy.draft.inactiveYears)}
        />
      </div>
      <ReadOnlyNote text={OWNERS_ONLY} />
    {:else}
      <ConflictAlert form={privacy} />
      <Field.Root invalid={!!pe.contactEmail}>
        <Field.Label
          >{m.settings_general_privacy_email()}
          <span class="font-normal text-muted-foreground">{m.settings_paren_recommended()}</span
          ></Field.Label
        >
        <Input
          bind:value={privacy.draft.contactEmail}
          type="email"
          autocomplete="off"
          class="max-w-md"
        />
        <Field.Description>{m.settings_general_privacy_email_hint()}</Field.Description>
        <Field.Error message={pe.contactEmail} />
      </Field.Root>
      <Field.Root invalid={!!pe.contactPhone}>
        <Field.Label
          >{m.settings_general_privacy_phone()}
          <span class="font-normal text-muted-foreground">{m.settings_paren_optional()}</span
          ></Field.Label
        >
        <Input
          bind:value={privacy.draft.contactPhone}
          type="tel"
          inputmode="tel"
          autocomplete="off"
          class="max-w-xs"
        />
        <Field.Error message={pe.contactPhone} />
      </Field.Root>
      <Field.Root invalid={!!pe.noticeUrl}>
        <Field.Label
          >{m.settings_general_own_notice_label()}
          <span class="font-normal text-muted-foreground">{m.settings_paren_optional()}</span
          ></Field.Label
        >
        <Input
          bind:value={privacy.draft.noticeUrl}
          type="url"
          inputmode="url"
          autocomplete="off"
          placeholder="https://"
          class="max-w-xl"
        />
        <Field.Description>{m.settings_general_own_notice_hint()}</Field.Description>
        <Field.Error message={pe.noticeUrl} />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.settings_general_erase_inactive()}</Field.Label>
        <Select
          options={inactiveOptions}
          bind:value={privacy.draft.inactiveYears}
          class="max-w-md"
        />
        <Field.Description
          >{m.settings_general_erase_hint({
            hours: RETENTION.inactiveGuest.noticeHours,
          })}</Field.Description
        >
      </Field.Root>
    {/if}
    {#if business.data}
      <div>
        <Button
          variant="outline"
          size="sm"
          href={guestNoticeHref(ws.slug)}
          target="_blank"
          rel="noopener"
        >
          <Icon name="arrow-up-right" size={16} />
          {m.settings_general_view_privacy_page()}
          <span class="sr-only">{m.settings_new_tab()}</span>
        </Button>
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="type"
    title={m.settings_general_type()}
    description={m.settings_general_type_desc()}
  >
    {#if business.data}
      <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-sm text-foreground">{typeLabel}</p>
        {#if access.typeChange}
          <Button variant="outline" size="sm" href="{ws.base}/features#business-type"
            >{m.settings_general_type_change()}</Button
          >
        {/if}
      </div>
    {:else}
      <FormSkeleton rows={1} />
    {/if}
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
