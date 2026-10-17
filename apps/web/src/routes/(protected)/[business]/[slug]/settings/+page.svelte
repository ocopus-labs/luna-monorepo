<script lang="ts">
  import {
    ApiError,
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
    getBusinessTypeConfig,
  } from '@ocopus/domain/browser';
  import {
    Button,
    Combobox,
    Field,
    FileButton,
    Icon,
    Input,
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
    phone: string;
    email: string;
    website: string;
  }
  interface Defaults {
    timezone: string;
    taxRate: string;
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
    phone: b.phone,
    email: b.email,
    website: b.website,
  });
  const toDefaults = (b: SettingsBusiness): Defaults => ({ timezone: b.timezone, taxRate: b.taxRate });
  const INACTIVE_OFF = 'off';
  const toPrivacy = (b: SettingsBusiness): Privacy => ({
    contactEmail: b.privacy.contactEmail ?? '',
    contactPhone: b.privacy.contactPhone ?? '',
    noticeUrl: b.privacy.noticeUrl ?? '',
    inactiveYears: b.privacy.inactiveGuestEraseYears ? String(b.privacy.inactiveGuestEraseYears) : INACTIVE_OFF,
  });
  const INACTIVE_NEVER = 'Never (keep guests until you erase them)';
  const inactiveOptions = [
    { value: INACTIVE_OFF, label: INACTIVE_NEVER },
    ...RETENTION.inactiveGuest.allowedYears.map((y) => ({
      value: String(y),
      label: `After ${y} ${y === 1 ? 'year' : 'years'} without a visit`,
    })),
  ];
  type InactiveYears = (typeof RETENTION.inactiveGuest.allowedYears)[number];
  /** The API value for the draft: null = off, else one of the allowed years. */
  const inactiveYearsOf = (v: string): InactiveYears | null =>
    (RETENTION.inactiveGuest.allowedYears as readonly number[]).find((y) => String(y) === v) as
      | InactiveYears
      | undefined ?? null;
  const inactiveLabel = (v: string) =>
    inactiveOptions.find((o) => o.value === v)?.label ?? INACTIVE_NEVER;

  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const RATE = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/;

  function accept(saved: SettingsBusiness) {
    ws.queryClient.setQueryData(settingsKeys.business(ws.businessId), saved);
  }

  const forms = new PageForms();
  const identity = forms.add(
    new SectionForm<Identity>({
      label: 'Identity',
      seed: () => (business.data ? toIdentity(business.data) : null),
      editable: () => access.identityWrite,
      validate: (d) => {
        const e: Record<string, string> = {};
        const name = d.name.trim();
        if (name.length < 2) e.name = 'Enter at least 2 characters.';
        else if (name.length > 100) e.name = 'Keep it to 100 characters.';
        if (d.description.length > 500) e.description = 'Keep it to 500 characters.';
        if (d.postalCode && !INDIAN_PINCODE_PATTERN.test(d.postalCode.trim()))
          e.postalCode = 'Enter the 6-digit pincode, for example 400001.';
        if (d.email && !EMAIL.test(d.email.trim())) e.email = 'Enter an email like name@example.com.';
        if (d.website && !/^https?:\/\/\S+\.\S+/.test(d.website.trim()))
          e.website = 'Enter the full address, starting with https://';
        const digits = d.phone.replace(/\D/g, '');
        if (d.phone && (digits.length < 10 || digits.length > 12)) e.phone = 'Enter a 10-digit mobile number.';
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
      label: 'Defaults',
      seed: () => (business.data ? toDefaults(business.data) : null),
      editable: () => access.defaultsWrite,
      validate: (d) => {
        const e: Record<string, string> = {};
        if (!d.timezone) e.timezone = 'Choose a time zone.';
        if (!RATE.test(d.taxRate.trim())) e.taxRate = 'Enter a rate from 0 to 100, up to 2 decimals.';
        return e;
      },
      save: async (d) => {
        const base = business.data!;
        const changed = {
          ...(d.timezone !== base.timezone ? { timezone: d.timezone } : {}),
          ...(d.taxRate.trim() !== base.taxRate ? { taxRate: d.taxRate.trim() } : {}),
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
      label: 'Guest privacy',
      seed: () => (business.data ? toPrivacy(business.data) : null),
      editable: () => access.defaultsWrite && access.isOwner,
      validate: (d) => {
        const e: Record<string, string> = {};
        if (d.contactEmail && !EMAIL.test(d.contactEmail.trim()))
          e.contactEmail = 'Enter an email like privacy@example.com.';
        // Same rule as the API (PrivacySettingsDto): digits, spaces, dashes, optional +.
        if (d.contactPhone.trim() && !/^\+?[0-9][0-9 -]{5,18}[0-9]$/.test(d.contactPhone.trim()))
          e.contactPhone = 'Use digits, spaces or dashes, like +91 98200 00000.';
        if (d.noticeUrl && !/^https:\/\/\S+\.\S+/.test(d.noticeUrl.trim()))
          e.noticeUrl = 'Enter the full address, starting with https://';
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

  const zones = timezoneOptions();
  const stateOptions = INDIAN_STATES.map((s) => ({ value: s.name, label: s.name }));
  const typeLabel = $derived(
    business.data ? (getBusinessTypeConfig(business.data.type as Parameters<typeof getBusinessTypeConfig>[0])?.label ?? business.data.type) : '',
  );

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
      toast.success('Logo updated');
    } catch (error) {
      logoError = error instanceof ApiError ? toPresentedError(error).message : (error as Error).message;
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
      toast.success('Logo removed');
    } catch (error) {
      logoError = toPresentedError(error).message;
    } finally {
      logoBusy = false;
    }
  }

  const ie = $derived(identity.visibleErrors);
  const de = $derived(defaults.visibleErrors);
</script>

<svelte:head><title>General · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader title="General" lead="How {ws.name} appears on receipts, the storefront and to your team." />

{#if business.isError}
  <SectionError
    what="the business details"
    message={toPresentedError(business.error).message}
    onRetry={() => business.refetch()}
    retrying={business.isFetching}
  />
{:else}
  <SettingsBlock
    id="identity"
    title="Identity"
    description="Name, address and contact, printed on receipts and shown on your online store."
  >
    {#if !identity.loaded}
      <FormSkeleton rows={4} />
    {:else if !identity.editable && identity.draft}
      {@const d = identity.draft}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow label="Business name" value={d.name} />
        <ReadOnlyRow label="Website" value={d.website} />
        <ReadOnlyRow
          label="Address"
          value={[d.street, d.city, d.state, d.postalCode].filter(Boolean).join(', ')}
        />
        <ReadOnlyRow label="Phone" value={d.phone} />
        <ReadOnlyRow label="Email" value={d.email} />
        <ReadOnlyRow label="Description" value={d.description} />
      </div>
      <ReadOnlyNote text={OWNERS_ONLY} />
    {:else if identity.draft}
      <ConflictAlert form={identity} />
      <div class="flex flex-col gap-5">
        <Field.Root invalid={!!ie.name} required>
          <Field.Label>Business name</Field.Label>
          <Input bind:value={identity.draft.name} maxlength={100} autocomplete="organization" />
          <Field.Error message={ie.name} />
        </Field.Root>
        <Field.Root invalid={!!ie.description}>
          <Field.Label>Description</Field.Label>
          <Textarea bind:value={identity.draft.description} rows={3} maxlength={500} showCount />
          <Field.Description>One or two lines for your online store.</Field.Description>
          <Field.Error message={ie.description} />
        </Field.Root>
        <Field.Root>
          <Field.Label>Street address</Field.Label>
          <Input bind:value={identity.draft.street} autocomplete="street-address" maxlength={255} />
        </Field.Root>
        <div class="grid gap-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_7rem]">
          <Field.Root>
            <Field.Label>City</Field.Label>
            <Input bind:value={identity.draft.city} autocomplete="address-level2" maxlength={100} />
          </Field.Root>
          <Field.Root>
            <Field.Label>State</Field.Label>
            <Select
              options={stateOptions}
              placeholder="Choose a state"
              bind:value={identity.draft.state}
            />
          </Field.Root>
          <Field.Root invalid={!!ie.postalCode}>
            <Field.Label>Pincode</Field.Label>
            <Input
              bind:value={identity.draft.postalCode}
              inputmode="numeric"
              maxlength={6}
              autocomplete="postal-code"
            />
            <Field.Error message={ie.postalCode} />
          </Field.Root>
        </div>
        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root invalid={!!ie.phone}>
            <Field.Label>Phone</Field.Label>
            <Input bind:value={identity.draft.phone} type="tel" inputmode="tel" autocomplete="tel" />
            <Field.Error message={ie.phone} />
          </Field.Root>
          <Field.Root invalid={!!ie.email}>
            <Field.Label>Email</Field.Label>
            <Input bind:value={identity.draft.email} type="email" autocomplete="email" />
            <Field.Error message={ie.email} />
          </Field.Root>
        </div>
        <Field.Root invalid={!!ie.website}>
          <Field.Label>Website</Field.Label>
          <Input bind:value={identity.draft.website} type="url" placeholder="https://" />
          <Field.Error message={ie.website} />
        </Field.Root>
        <ReadOnlyRow label="Country" value="India" />
      </div>
    {/if}
  </SettingsBlock>

  {#if access.logoWrite || business.data?.logo}
    <SettingsBlock
      id="logo"
      title="Logo"
      description="Shown in the app, on receipts and on your online store. Saved as soon as you choose it."
    >
      {#if !business.data}
        <FormSkeleton rows={1} />
      {:else}
        <div class="flex items-center gap-4">
          <div
            class="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-muted"
          >
            {#if business.data.logo}
              <img src={business.data.logo} alt="{ws.name} logo" class="size-full object-contain" />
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
                {logoBusy ? 'Saving…' : business.data.logo ? 'Replace' : 'Upload logo'}
              </FileButton>
              {#if business.data.logo}
                <Button variant="ghost" size="sm" disabled={logoBusy} onclick={removeLogo}>Remove</Button>
              {/if}
            </div>
          {/if}
        </div>
        <p id="logo-hint" class="text-sm text-muted-foreground">
          PNG, JPG or WebP up to 5&nbsp;MB; we resize it for you.
        </p>
        {#if logoError}<p class="text-sm font-medium text-destructive" role="alert">{logoError}</p>{/if}
      {/if}
    </SettingsBlock>
  {/if}

  <SettingsBlock
    id="defaults"
    title="Defaults"
    description="The business clock and the fallback tax rate. Dates on every screen use this time zone."
  >
    {#if !defaults.loaded || !defaults.draft}
      <FormSkeleton rows={2} />
    {:else if !defaults.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow label="Time zone" value={defaults.draft.timezone} />
        <ReadOnlyRow label="Flat tax rate" value="{defaults.draft.taxRate}%" />
      </div>
      <RateInEffect tax={tax.data ?? null} flatRate={business.data?.taxRate} href={null} />
      <ReadOnlyNote text={MANAGERS_PLUS} />
    {:else}
      <ConflictAlert form={defaults} />
      <Field.Root invalid={!!de.timezone}>
        <Field.Label>Time zone</Field.Label>
        <Combobox
          options={zones}
          bind:value={defaults.draft.timezone}
          placeholder="Search time zones…"
          limit={60}
          class="max-w-md"
          disabled={!defaults.editable}
        />
        <Field.Description>The business's own clock, not this device's.</Field.Description>
        <Field.Error message={de.timezone} />
      </Field.Root>
      <Field.Root invalid={!!de.taxRate} disabled={gstOn || !defaults.editable}>
        <Field.Label>Flat tax rate (%)</Field.Label>
        <Input
          bind:value={defaults.draft.taxRate}
          inputmode="decimal"
          class="max-w-32"
          disabled={gstOn || !defaults.editable}
        />
        <Field.Description>
          {#if gstOn}
            Not used while GST is on: the GST default rate applies.
          {:else}
            Charged on every order when GST is off. Items with their own rate keep it.
          {/if}
        </Field.Description>
        <Field.Error message={de.taxRate} />
      </Field.Root>
      <RateInEffect
        tax={tax.data ?? null}
        flatRate={business.data?.taxRate}
        href={access.sections.tax.read ? `${ws.base}/tax` : null}
      />
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="guest-privacy"
    title="Guest privacy"
    description="Guests see a one-line notice under every name and phone field, linking to a privacy page we host for you. Tell them who to contact about their data."
  >
    {#if !privacy.loaded || !privacy.draft}
      <FormSkeleton rows={3} />
    {:else if !privacy.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow label="Privacy email" value={privacy.draft.contactEmail || 'Not set'} />
        <ReadOnlyRow label="Privacy phone" value={privacy.draft.contactPhone || 'Not set'} />
        <ReadOnlyRow label="Your own notice" value={privacy.draft.noticeUrl || 'Not set'} />
        <ReadOnlyRow label="Erase inactive guests" value={inactiveLabel(privacy.draft.inactiveYears)} />
      </div>
      <ReadOnlyNote text={OWNERS_ONLY} />
    {:else}
      <ConflictAlert form={privacy} />
      <Field.Root invalid={!!pe.contactEmail}>
        <Field.Label
          >Privacy email <span class="font-normal text-muted-foreground">(recommended)</span
          ></Field.Label
        >
        <Input
          bind:value={privacy.draft.contactEmail}
          type="email"
          autocomplete="off"
          class="max-w-md"
        />
        <Field.Description>Shown publicly on your guest privacy page.</Field.Description>
        <Field.Error message={pe.contactEmail} />
      </Field.Root>
      <Field.Root invalid={!!pe.contactPhone}>
        <Field.Label
          >Privacy phone <span class="font-normal text-muted-foreground">(optional)</span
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
          >Your own privacy notice <span class="font-normal text-muted-foreground">(optional)</span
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
        <Field.Description>If you have one, we link to it from the guest page.</Field.Description>
        <Field.Error message={pe.noticeUrl} />
      </Field.Root>
      <Field.Root>
        <Field.Label>Erase inactive guests</Field.Label>
        <Select options={inactiveOptions} bind:value={privacy.draft.inactiveYears} class="max-w-md" />
        <Field.Description
          >Guest records with no order or booking for this long are erased: name, phone, email and
          address, on the record and on past orders. We email you {RETENTION.inactiveGuest.noticeHours}
          hours before each erase. Invoices the law needs keep the buyer’s name and address.</Field.Description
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
          <Icon name="arrow-up-right" size={16} /> View guest privacy page
          <span class="sr-only">(opens in a new tab)</span>
        </Button>
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="type"
    title="Business type"
    description="Decides which features are offered and how the menu and orders are named."
  >
    {#if business.data}
      <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-sm text-foreground">{typeLabel}</p>
        {#if access.typeChange}
          <Button variant="outline" size="sm" href="{ws.base}/features#business-type"
            >Change in Features</Button
          >
        {/if}
      </div>
    {:else}
      <FormSkeleton rows={1} />
    {/if}
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
