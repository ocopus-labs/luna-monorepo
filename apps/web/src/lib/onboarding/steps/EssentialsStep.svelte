<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import { LAUNCH_CONFIG, findCountry } from '@ocopus/domain/browser';
  import {
    ApiError,
    STORAGE_KEYS,
    browserStorage,
    createBusiness,
    fetchIncompleteOnboarding,
    readStored,
    removeStored,
    toPresentedError,
    updateBusiness,
    updateBusinessLogo,
    writeStored,
    type BusinessRecord,
  } from '@ocopus/client-core';
  import {
    Alert,
    Button,
    Combobox,
    Field,
    FileButton,
    Input,
    RadioGroup,
    Select,
    Textarea,
  } from '@ocopus/ui';
  import { FormField, validateFields } from '$lib/forms/field.svelte';
  import BusinessLocationField from '$lib/maps/BusinessLocationField.svelte';
  import { addressBody, type BusinessLocation } from '$lib/maps/business-location';
  import { browserStaffClient } from '$lib/session/staff';
  import {
    businessTypeLabel,
    emptyEssentials,
    imageToDataUrl,
    launchTypeOptions,
    restaurantSubtypeOptions,
    rules,
    timezoneOptions,
    type EssentialsDraft,
  } from '../essentials';
  import FormSection from '../FormSection.svelte';
  import type { Wizard } from '../wizard.svelte';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Step 1 (PRD 02 §5.2, ONB-FR-05..08): create the business, or edit its
   * essentials on a revisit. The type is locked once the business exists.
   */
  interface Props {
    wizard: Wizard;
    userId: string;
    userEmail: string;
    franchiseId: string | null;
    canEdit: boolean;
    canEditLogo: boolean;
    /** Called after a successful create with the new business (ONB-FR-06). */
    onCreated: (business: BusinessRecord) => Promise<void>;
    busy?: boolean;
  }

  let {
    wizard,
    userId,
    userEmail,
    franchiseId,
    canEdit,
    canEditLogo,
    onCreated,
    busy = $bindable(false),
  }: Props = $props();

  // The step remounts per business (keyed), so these are read once on purpose.
  // svelte-ignore state_referenced_locally
  const existing = wizard.business;
  const country = findCountry(LAUNCH_CONFIG.defaultCountry)!;
  const areas = browserStorage();
  const draft: EssentialsDraft = existing
    ? {
        name: existing.name,
        type: existing.type,
        subType: existing.subType ?? '',
        description: existing.description ?? '',
        street: existing.address.street,
        city: existing.address.city,
        state: existing.address.state,
        pincode: existing.address.postalCode,
        pin: existing.address.pin,
        pinSource: existing.address.pin ? existing.address.source : null,
        pinAccuracyM: existing.address.pin ? existing.address.accuracyM : null,
        phone: existing.phone,
        timezone: existing.timezone,
      }
    : savedDraft();

  /** The user's own pre-create draft (ONB-FR-25), merged over the defaults. */
  function savedDraft(): EssentialsDraft {
    return {
      ...emptyEssentials(),
      ...readStored<EssentialsDraft>(areas, STORAGE_KEYS.onboardingDraft, userId),
    };
  }

  const name = new FormField(draft.name, rules.name);
  const type = new FormField(draft.type, rules.type);
  let subType = $state(draft.subType);
  const description = new FormField(draft.description, rules.description);
  let street = $state(draft.street);
  const city = new FormField(draft.city, rules.city);
  const region = new FormField(draft.state, rules.state);
  const pincode = new FormField(draft.pincode, rules.pincode);
  let pin = $state(draft.pin ?? null);
  let pinSource = $state(draft.pinSource ?? null);
  let pinAccuracyM = $state(draft.pinAccuracyM ?? null);
  /**
   * MAP-3: the address parts and the pin are one location field (search →
   * confirm the pin → prefilled parts; typed parts with the Leaflet map when
   * the deploy has no Mapbox token). City, state and pincode keep their own
   * validation.
   */
  const location = $derived<BusinessLocation>({
    street,
    city: city.value,
    state: region.value,
    postalCode: pincode.value,
    pin,
    source: pinSource,
    accuracyM: pinAccuracyM,
  });
  function setLocation(next: BusinessLocation) {
    street = next.street;
    city.value = next.city;
    region.value = next.state;
    pincode.value = next.postalCode;
    pin = next.pin;
    pinSource = next.source;
    pinAccuracyM = next.accuracyM;
  }
  const phone = new FormField(draft.phone, rules.phone);
  const timezone = new FormField(draft.timezone, rules.timezone);
  let logo = $state<string | null>(existing?.logo ?? null);
  let logoError = $state<string | null>(null);
  let logoSaving = $state(false);
  let failure = $state<string | null>(null);
  let offerWithoutLogo = $state(false);

  const readOnly = $derived(!!existing && !canEdit);
  const locked = $derived(readOnly || busy);
  const zones = $derived(timezoneOptions());

  // Preview the steps for the chosen type before the business exists.
  $effect.pre(() => {
    if (!existing) wizard.draftType = type.value;
  });

  // ONB-FR-25: the pre-create draft lives under the user's own key.
  $effect(() => {
    if (existing) return;
    const snapshot: EssentialsDraft = {
      name: name.value,
      type: type.value,
      subType,
      description: description.value,
      street,
      city: city.value,
      state: region.value,
      pincode: pincode.value,
      pin,
      pinSource,
      pinAccuracyM,
      phone: phone.value,
      timezone: timezone.value,
    };
    writeStored(areas, STORAGE_KEYS.onboardingDraft, snapshot, userId);
  });

  async function pickLogo(files: File[]) {
    logoError = null;
    try {
      const dataUrl = await imageToDataUrl(files[0]!);
      if (existing && canEditLogo) {
        // ONB-FR-08: a changed logo is saved straight away on a revisit.
        logoSaving = true;
        const saved = await updateBusinessLogo(browserStaffClient(), existing.id, dataUrl);
        logo = saved.logo;
        wizard.business = saved;
      } else {
        logo = dataUrl;
      }
    } catch (error) {
      logoError =
        error instanceof ApiError ? toPresentedError(error).message : (error as Error).message;
    } finally {
      logoSaving = false;
    }
  }

  async function removeLogo() {
    logoError = null;
    if (existing && canEditLogo) {
      logoSaving = true;
      try {
        wizard.business = await updateBusinessLogo(browserStaffClient(), existing.id, '');
        logo = null;
      } catch (error) {
        logoError = toPresentedError(error).message;
      } finally {
        logoSaving = false;
      }
    } else logo = null;
  }

  const FIELD_MAP: Record<string, FormField> = {
    name,
    description,
    'address.city': city,
    'address.state': region,
    'address.postalCode': pincode,
    'contact.phone': phone,
    'settings.timezone': timezone,
  };

  /** Map a validation 400 onto fields (PRD 00 `FND-FR-43`); return what's left. */
  function mapFieldErrors(message: string): string | null {
    const rest: string[] = [];
    for (const part of message.split('; ')) {
      const key = Object.keys(FIELD_MAP).find(
        (k) => part.startsWith(`${k} `) || part.startsWith(`${k.split('.').pop()} `),
      );
      if (key) FIELD_MAP[key]!.setServerError(part.charAt(0).toUpperCase() + part.slice(1));
      else rest.push(part);
    }
    return rest.length ? rest.join('; ') : null;
  }

  function summary(): string {
    return m.onboarding_ess_summary({
      type: businessTypeLabel(type.value),
      city: city.value.trim(),
    });
  }

  export async function submit(options: { withoutLogo?: boolean } = {}): Promise<void> {
    failure = null;
    offerWithoutLogo = false;
    if (readOnly) {
      await wizard.complete(summary());
      return;
    }
    const fields = [name, type, description, city, region, pincode, phone, timezone];
    if (!validateFields(fields)) return;
    busy = true;
    // The API rewrites the whole address: the pin and its source go with it.
    const address = addressBody(location, country.id);
    const contact = {
      email: userEmail,
      ...(phone.value.trim() ? { phone: phone.value.trim() } : {}),
    };
    try {
      if (existing) {
        wizard.business = await updateBusiness(browserStaffClient(), existing.id, {
          name: name.value.trim(),
          ...(existing.type === 'restaurant' && subType ? { subType } : {}),
          description: description.value.trim(),
          address,
          contact,
          settings: { timezone: timezone.value, currency: existing.currency },
        });
        await wizard.complete(summary());
        return;
      }
      const created = await createBusiness(
        browserStaffClient(),
        {
          name: name.value.trim(),
          type: type.value as 'restaurant',
          ...(type.value === 'restaurant' && subType ? { subType } : {}),
          ...(description.value.trim() ? { description: description.value.trim() } : {}),
          ...(logo && !options.withoutLogo ? { logo } : {}),
          // ML-3: only the franchise path accepts it (the API refuses it elsewhere).
          ...(wizard.warehouse && franchiseId ? { businessKind: 'warehouse' as const } : {}),
          address,
          contact,
          settings: { timezone: timezone.value, currency: country.defaultCurrency },
        },
        franchiseId,
      );
      removeStored(areas, STORAGE_KEYS.onboardingDraft, userId);
      await onCreated(created);
    } catch (error) {
      await handleCreateError(error);
    } finally {
      busy = false;
    }
  }

  async function handleCreateError(error: unknown) {
    const presented = toPresentedError(error);
    if (presented.kind === 'network' && !existing) {
      // ONB-FR-07: the create may have committed before the connection
      // dropped. Resume a business with this name from the last 10 minutes
      // instead of creating a second one.
      const match = await fetchIncompleteOnboarding(browserStaffClient())
        .then((list) =>
          list.find((b) => b.name.trim().toLowerCase() === name.value.trim().toLowerCase()),
        )
        .catch(() => undefined);
      if (match) {
        removeStored(areas, STORAGE_KEYS.onboardingDraft, userId);
        window.location.assign(`/business/setup?resume=${encodeURIComponent(match.id)}`);
        return;
      }
    }
    if (presented.status === 400) {
      const left = mapFieldErrors(presented.message);
      failure = left;
      if (!left) return;
    } else {
      failure = presented.message;
    }
    if (logo && !existing && presented.status >= 400) offerWithoutLogo = true;
  }
</script>

<div class="flex flex-col">
  {#if failure}
    <Alert tone="destructive" class="mb-6">
      {failure}
      {#snippet actions()}
        {#if offerWithoutLogo}
          <Button size="sm" variant="outline" onclick={() => submit({ withoutLogo: true })}>
            {m.onboarding_ess_create_without_logo()}
          </Button>
        {/if}
      {/snippet}
    </Alert>
  {/if}

  {#if readOnly}
    <Alert tone="info" role="none" class="mb-6">
      {m.onboarding_ess_read_only()}
    </Alert>
  {/if}

  <FormSection
    id="ess-about"
    title={m.onboarding_ess_about()}
    description={wizard.warehouse ? m.onboarding_wh_about_desc() : m.onboarding_ess_about_desc()}
  >
    <Field.Root required disabled={locked}>
      <Field.Label>{m.onboarding_ess_name()}</Field.Label>
      <Input
        name="business-name"
        autocomplete="organization"
        maxlength={100}
        bind:value={name.value}
        bind:ref={name.ref}
        onblur={name.blur}
      />
      {#if name.error}<Field.Error message={name.error} />{:else}<Field.Description
          >{wizard.warehouse
            ? m.onboarding_wh_name_hint()
            : m.onboarding_ess_name_hint()}</Field.Description
        >{/if}
    </Field.Root>

    {#if existing}
      <div class="flex flex-col gap-1.5">
        <p class="text-sm font-medium text-foreground">{m.onboarding_ess_type()}</p>
        <div class="flex items-center gap-3 py-1">
          <Icon name="lock" class="size-4 shrink-0 text-muted-foreground" />
          <div class="flex min-w-0 flex-col">
            <span class="text-sm font-medium text-foreground"
              >{businessTypeLabel(existing.type)}</span
            >
            <span class="text-sm text-muted-foreground">{m.onboarding_ess_type_later()}</span>
          </div>
        </div>
      </div>
    {:else}
      <Field.Root required>
        <Field.Label>{m.onboarding_ess_type_question()}</Field.Label>
        <RadioGroup
          variant="card"
          columns={2}
          name="business-type"
          options={launchTypeOptions()}
          bind:value={type.value}
          onValueChange={(v) => {
            type.touched = true;
            subType = '';
            wizard.draftType = v;
          }}
        />
        <Field.Error message={type.error} />
      </Field.Root>
    {/if}

    {#if (existing?.type ?? type.value) === 'restaurant'}
      <Field.Root disabled={locked}>
        <Field.Label>{m.onboarding_ess_style()}</Field.Label>
        <Select
          options={restaurantSubtypeOptions()}
          placeholder={m.onboarding_ess_style_placeholder()}
          bind:value={subType}
        />
      </Field.Root>
    {/if}

    <Field.Root disabled={locked}>
      <Field.Label>{m.onboarding_ess_description()}</Field.Label>
      <Textarea
        name="description"
        rows={3}
        maxlength={500}
        bind:value={description.value}
        onblur={description.blur}
      />
      <Field.Error message={description.error} />
    </Field.Root>

    <div class="flex flex-col gap-2">
      <p class="text-sm font-medium text-foreground" id="logo-label">{m.onboarding_ess_logo()}</p>
      <div class="flex items-center gap-4">
        <div
          class="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-muted"
          aria-hidden={!logo}
        >
          {#if logo}
            <img
              src={logo}
              alt={m.onboarding_ess_current_logo()}
              class="size-full object-contain"
            />
          {:else}
            <Icon name="image" class="size-6 text-muted-foreground" />
          {/if}
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <FileButton
            accept="image/png,image/jpeg,image/webp"
            size="sm"
            disabled={readOnly || logoSaving || (!!existing && !canEditLogo)}
            onSelect={pickLogo}
            aria-describedby="logo-hint"
          >
            {logo ? m.onboarding_ess_replace() : m.onboarding_ess_upload_logo()}
          </FileButton>
          {#if logo && !readOnly}
            <Button variant="ghost" size="sm" disabled={logoSaving} onclick={removeLogo}
              >{m.common_remove()}</Button
            >
          {/if}
        </div>
      </div>
      <p id="logo-hint" class="text-sm text-muted-foreground">
        {m.onboarding_ess_logo_hint()}
      </p>
      {#if logoError}<p class="text-sm font-medium text-destructive" role="alert">
          {logoError}
        </p>{/if}
    </div>
  </FormSection>

  <FormSection
    id="ess-where"
    title={m.onboarding_ess_where()}
    description={m.onboarding_ess_where_desc()}
  >
    <BusinessLocationField
      value={location}
      onChange={setLocation}
      label={m.onboarding_ess_location()}
      errors={{
        city: city.error ?? undefined,
        state: region.error ?? undefined,
        pincode: pincode.error ?? undefined,
      }}
      disabled={locked}
      businessId={existing?.id ?? null}
      fallbackHint={m.onboarding_ess_location_hint()}
    />
    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root disabled={locked}>
        <Field.Label>{m.onboarding_ess_country()}</Field.Label>
        <Input value={country.name} readonly aria-readonly="true" class="bg-muted/60" />
      </Field.Root>
    </div>
    <Field.Root disabled={locked}>
      <Field.Label>{m.common_phone()}</Field.Label>
      <Input
        type="tel"
        name="phone"
        autocomplete="tel"
        inputmode="tel"
        class="sm:max-w-xs"
        bind:value={phone.value}
        bind:ref={phone.ref}
        onblur={phone.blur}
      />
      {#if phone.error}<Field.Error message={phone.error} />{:else}<Field.Description
          >{m.onboarding_ess_phone_hint()}</Field.Description
        >{/if}
    </Field.Root>
  </FormSection>

  <FormSection
    id="ess-region"
    title={m.onboarding_ess_time_money()}
    description={m.onboarding_ess_time_money_desc()}
  >
    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root required disabled={locked}>
        <Field.Label>{m.onboarding_ess_timezone()}</Field.Label>
        <Combobox
          options={zones}
          bind:value={timezone.value}
          onClose={() => (timezone.touched = true)}
        />
        <Field.Error message={timezone.error} />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.onboarding_ess_currency()}</Field.Label>
        <Input
          value={m.onboarding_ess_currency_value()}
          readonly
          aria-readonly="true"
          class="bg-muted/60"
        />
        <Field.Description>{m.onboarding_ess_currency_hint()}</Field.Description>
      </Field.Root>
    </div>
  </FormSection>
</div>
