<script lang="ts">
  import {
    fetchTaxRegimes,
    invoiceNumberPreview,
    offeredRegimes,
    saveBusinessSettings,
    saveTaxSettingsView,
    settingsKeys,
    toPresentedError,
    uiDateLocale,
    unknownRegime,
    validateTaxNumber,
    type TaxSettingsView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    DEFAULT_INVOICE_PREFIX,
    GSTIN_PATTERN,
    INDIAN_STATES,
    INVOICE_NUMBER_MAX_LENGTH,
    INVOICE_PREFIX_MAX_LENGTH,
    isValidInvoicePrefix,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Badge, Button, Field, Icon, Input, Select, Switch } from '@ocopus/ui';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace, taxQuery } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import RateInEffect from '$lib/settings/RateInEffect.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import ReadOnlyRow from '$lib/settings/ReadOnlyRow.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';

  /**
   * Settings › Tax and charges (PRD 16 §5.7, settings-brief §4.7): the rate in
   * effect, GST (the only regime at launch) and the POS service charge. GST
   * and the service charge are separate sections with their own versions;
   * the server prices every order, so nothing here computes tax.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const tax = taxQuery(ws);
  const business = businessQuery(ws);
  const access = $derived(ws.access);
  const writable = $derived(access.sections.tax.write);

  const regimes = createQuery(() => ({
    queryKey: settingsKeys.regimes(ws.businessId),
    queryFn: () => fetchTaxRegimes(ws.client, ws.businessId),
    staleTime: 0,
  }));
  const gst = $derived(
    offeredRegimes(regimes.data ?? []).find((r) => r.id === 'gst_india') ?? null,
  );
  const rateOptions = $derived(
    (gst?.standardRates.length ? gst.standardRates : [0, 5, 12, 18, 28]).map((r) => ({
      value: String(r),
      label: `${r}%`,
    })),
  );

  // Month names in the UI language (Western digits), for the financial year start.
  const monthOptions = $derived.by(() => {
    const fmt = new Intl.DateTimeFormat(uiDateLocale(), { month: 'long', timeZone: 'UTC' });
    return Array.from({ length: 12 }, (_, i) => ({
      value: String(i + 1),
      label: fmt.format(new Date(Date.UTC(2026, i, 1))),
    }));
  });
  const stateOptions = INDIAN_STATES.map((s) => ({ value: s.gstCode, label: s.name }));
  const stateName = (code: string) => INDIAN_STATES.find((s) => s.gstCode === code)?.name ?? '';

  interface Gst {
    enabled: boolean;
    regime: string;
    registrationNumber: string;
    legalName: string;
    regionCode: string;
    placeOfSupply: string;
    defaultTaxRate: string;
    invoicePrefix: string;
    financialYearStart: string;
    compositionScheme: boolean;
    /** TAX-2 */
    pricesIncludeTax: boolean;
    eInvoiceEnabled: boolean;
    autoGenerateEinvoice: boolean;
    /** TAX-3: '' = not set. */
    aatoBand: string;
  }

  const toGst = (t: TaxSettingsView): Gst => ({
    enabled: t.enabled,
    regime: t.regime,
    registrationNumber: t.registrationNumber,
    legalName: t.legalName,
    regionCode: t.regionCode,
    placeOfSupply: t.gstConfig.placeOfSupply || t.regionCode,
    defaultTaxRate: String(t.defaultTaxRate || 5),
    invoicePrefix: t.invoicePrefix || 'INV',
    // Always a month: the API resolves it (stored, or April for an Indian business).
    financialYearStart: String(t.financialYearStart),
    compositionScheme: t.gstConfig.compositionScheme,
    pricesIncludeTax: t.pricesIncludeTax,
    eInvoiceEnabled: t.gstConfig.eInvoiceEnabled,
    autoGenerateEinvoice: t.gstConfig.autoGenerateEinvoice,
    aatoBand: t.gstConfig.aatoBand ?? '',
  });

  // TAX-3: the 30-day IRN reporting limit applies from ₹10 crore.
  const aatoOptions = $derived([
    { value: 'under_5cr', label: m.settings_tax_aato_under_5cr() },
    { value: '5cr_to_10cr', label: m.settings_tax_aato_5cr_to_10cr() },
    { value: '10cr_plus', label: m.settings_tax_aato_10cr_plus() },
  ]);
  const isAatoBand = (v: string): v is 'under_5cr' | '5cr_to_10cr' | '10cr_plus' =>
    v === 'under_5cr' || v === '5cr_to_10cr' || v === '10cr_plus';

  /**
   * The prefix as stored. One saved before OFF-00 may be longer than 4
   * characters; it stays as it is (the server derives a compliant prefix
   * from it) and is only sent back when the owner changes it.
   */
  const storedPrefix = $derived(tax.data?.invoicePrefix || DEFAULT_INVOICE_PREFIX);
  const prefixChanged = (d: Gst) =>
    (d.invoicePrefix.trim() || DEFAULT_INVOICE_PREFIX) !== storedPrefix;

  const forms = new PageForms();
  const gstForm = forms.add(
    new SectionForm<Gst>({
      label: m.settings_tax_gst,
      seed: () => (tax.data ? toGst(tax.data) : null),
      editable: () => writable,
      validate: (d) => {
        const e: Record<string, string> = {};
        if (!d.enabled) return e;
        if (unknownRegime({ enabled: true, regime: d.regime }))
          e.regime = m.settings_tax_unknown_regime({ regime: d.regime });
        const gstin = d.registrationNumber.trim();
        if (gstin && !GSTIN_PATTERN.test(gstin)) e.registrationNumber = m.settings_tax_err_gstin();
        if (d.legalName.length > 255) e.legalName = m.settings_err_max_chars({ max: 255 });
        if (!d.regionCode) e.regionCode = m.settings_tax_err_state();
        if (
          prefixChanged(d) &&
          !isValidInvoicePrefix(d.invoicePrefix.trim() || DEFAULT_INVOICE_PREFIX)
        )
          e.invoicePrefix = m.settings_tax_err_prefix({ max: INVOICE_PREFIX_MAX_LENGTH });
        return e;
      },
      save: async (d) => {
        const version = tax.data?.version ?? 0;
        const saved = await saveTaxSettingsView(
          ws.client,
          ws.businessId,
          d.enabled
            ? {
                enabled: true,
                regime: 'gst_india',
                registrationNumber: d.registrationNumber.trim().toUpperCase(),
                legalName: d.legalName.trim(),
                regionCode: d.regionCode,
                regionName: stateName(d.regionCode),
                defaultTaxRate: Number(d.defaultTaxRate),
                ...(prefixChanged(d) && {
                  invoicePrefix: d.invoicePrefix.trim() || DEFAULT_INVOICE_PREFIX,
                }),
                financialYearStart: Number(d.financialYearStart),
                pricesIncludeTax: d.pricesIncludeTax,
                gstConfig: {
                  placeOfSupply: d.placeOfSupply || d.regionCode,
                  compositionScheme: d.compositionScheme,
                  eInvoiceEnabled: d.eInvoiceEnabled,
                  autoGenerateEinvoice: d.eInvoiceEnabled && d.autoGenerateEinvoice,
                  ...(isAatoBand(d.aatoBand) && { einvoice: { aatoBand: d.aatoBand } }),
                },
                expectedVersion: version,
              }
            : { enabled: false, expectedVersion: version },
        );
        ws.queryClient.setQueryData(settingsKeys.tax(ws.businessId), saved);
        return toGst(saved);
      },
      refetch: () => tax.refetch(),
      fieldFor: (e) =>
        e.code === 'TAX_REGISTRATION_INVALID'
          ? 'registrationNumber'
          : e.code === 'INVOICE_PREFIX_INVALID' || e.code === 'SERIES_PREFIX_TAKEN'
            ? 'invoicePrefix'
            : null,
    }),
  );

  interface Charge {
    percent: string;
  }
  const RATE = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/;
  const chargeForm = forms.add(
    new SectionForm<Charge>({
      label: m.settings_tax_service_charge,
      seed: () =>
        business.data
          ? {
              percent:
                business.data.serviceCharge === null ? '' : String(business.data.serviceCharge),
            }
          : null,
      editable: () => access.defaultsWrite && writable,
      validate: (d): Record<string, string> =>
        RATE.test(d.percent.trim()) ? {} : { percent: m.settings_tax_err_percent() },
      save: async (d) => {
        const saved = await saveBusinessSettings(ws.client, ws.businessId, {
          serviceCharge: Number(d.percent.trim()),
          expectedVersions: { serviceCharge: business.data?.versions.serviceCharge ?? 0 },
        });
        ws.queryClient.setQueryData(settingsKeys.business(ws.businessId), saved);
        return { percent: saved.serviceCharge === null ? '' : String(saved.serviceCharge) };
      },
      refetch: () => business.refetch(),
    }),
  );

  // GSTIN check against the server's checksum (POST …/tax/validate).
  let checking = $state(false);
  let check = $state<{ ok: boolean; text: string } | null>(null);
  async function validateGstin() {
    if (!gstForm.draft) return;
    const value = gstForm.draft.registrationNumber.trim().toUpperCase();
    if (!value) return;
    checking = true;
    check = null;
    try {
      const r = await validateTaxNumber(ws.client, ws.businessId, {
        regime: 'gst_india',
        registrationNumber: value,
      });
      check = r.valid
        ? { ok: true, text: m.settings_tax_valid_gstin() }
        : { ok: false, text: r.error ?? m.settings_tax_invalid_gstin() };
    } catch (error) {
      check = { ok: false, text: toPresentedError(error).message };
    } finally {
      checking = false;
    }
  }
  $effect(() => {
    void gstForm.draft?.registrationNumber;
    check = null;
  });

  function setState(code: string) {
    if (!gstForm.draft) return;
    const follow =
      !gstForm.draft.placeOfSupply || gstForm.draft.placeOfSupply === gstForm.draft.regionCode;
    gstForm.draft.regionCode = code;
    if (follow) gstForm.draft.placeOfSupply = code;
  }

  const ge = $derived(gstForm.visibleErrors);
  const ce = $derived(chargeForm.visibleErrors);
  const stored = $derived(tax.data ? unknownRegime(tax.data) : null);
  const preview = $derived(
    gstForm.draft
      ? invoiceNumberPreview(
          gstForm.draft.invoicePrefix.trim() || DEFAULT_INVOICE_PREFIX,
          Number(gstForm.draft.financialYearStart),
          ws.timezone,
        )
      : null,
  );
  const example = $derived(preview?.thisYear ?? '');
  /** The stored prefix can't be used as is (until a new one is saved). */
  const legacyPrefix = $derived(!!gstForm.draft && !isValidInvoicePrefix(storedPrefix));
  /** How the stored prefix prints, for the warning (independent of the draft). */
  const storedPreview = $derived(
    gstForm.draft && legacyPrefix
      ? invoiceNumberPreview(storedPrefix, Number(gstForm.draft.financialYearStart), ws.timezone)
      : null,
  );
  const interState = $derived(
    !!gstForm.draft &&
      !!gstForm.draft.placeOfSupply &&
      gstForm.draft.placeOfSupply !== gstForm.draft.regionCode,
  );
</script>

<svelte:head
  ><title>{m.settings_head({ section: m.settings_rail_tax(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<PageHeader title={m.settings_rail_tax()} lead={m.settings_tax_lead()} />

{#if tax.data || business.data}
  <div class="pb-8">
    <RateInEffect tax={tax.data ?? null} flatRate={business.data?.taxRate} />
  </div>
{/if}

<SettingsBlock id="gst" title={m.settings_tax_gst()} description={m.settings_tax_gst_desc()}>
  {#snippet aside()}
    {#if tax.data}
      <Badge tone={tax.data.enabled ? 'success' : 'neutral'}
        >{tax.data.enabled ? m.settings_on() : m.settings_off()}</Badge
      >
    {/if}
  {/snippet}
  {#if tax.isError}
    <SectionError
      what={m.settings_tax_noun_gst()}
      message={toPresentedError(tax.error).message}
      onRetry={() => tax.refetch()}
      retrying={tax.isFetching}
    />
  {:else if !gstForm.loaded || !gstForm.draft}
    <FormSkeleton rows={4} />
  {:else if !gstForm.editable}
    {@const d = gstForm.draft}
    <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
      <ReadOnlyRow
        label={m.settings_tax_gst()}
        value={d.enabled ? m.settings_tax_collecting() : m.settings_tax_not_collecting()}
      />
      {#if d.enabled}
        <ReadOnlyRow label={m.settings_tax_gstin()} value={d.registrationNumber} />
        <ReadOnlyRow label={m.settings_tax_legal_name()} value={d.legalName} />
        <ReadOnlyRow label={m.settings_tax_state()} value={stateName(d.regionCode)} />
        <ReadOnlyRow label={m.settings_tax_default_rate()} value="{d.defaultTaxRate}%" />
        <ReadOnlyRow label={m.settings_tax_invoice_numbers()} value={example} />
      {/if}
    </div>
    <ReadOnlyNote text={MANAGERS_PLUS} />
  {:else}
    {@const d = gstForm.draft}
    <ConflictAlert form={gstForm} />
    {#if stored && d.regime === stored}
      <Alert
        tone="destructive"
        title={m.settings_tax_unknown_regime({ regime: stored })}
        role="alert"
      >
        {m.settings_tax_unknown_regime_body()}
        {#snippet actions()}
          <Button variant="outline" size="sm" onclick={() => (d.regime = 'gst_india')}
            >{m.settings_tax_use_gst()}</Button
          >
        {/snippet}
      </Alert>
    {/if}

    <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <Field.Label class="text-sm font-medium text-foreground"
          >{m.settings_tax_charge_gst()}</Field.Label
        >
        <Field.Description>
          {d.enabled ? m.settings_tax_charge_on() : m.settings_tax_charge_off()}
        </Field.Description>
      </div>
      <Switch bind:checked={d.enabled} class="mt-0.5" />
    </Field.Root>

    {#if d.enabled}
      <div class="flex flex-col gap-5 border-t pt-5">
        <div class="flex flex-col gap-2">
          <Field.Root invalid={!!ge.registrationNumber}>
            <Field.Label>{gst?.registrationLabel ?? m.settings_tax_gstin()}</Field.Label>
            <div class="flex max-w-md gap-2">
              <Input
                bind:value={
                  () => d.registrationNumber,
                  (v) => (d.registrationNumber = String(v ?? '').toUpperCase())
                }
                maxlength={15}
                autocapitalize="characters"
                spellcheck={false}
                class="font-mono uppercase"
              />
              <Button
                variant="outline"
                loading={checking}
                disabled={!d.registrationNumber.trim()}
                onclick={validateGstin}>{m.settings_tax_validate()}</Button
              >
            </div>
            <Field.Description>{m.settings_tax_gstin_empty_hint()}</Field.Description>
            <Field.Error message={ge.registrationNumber} />
          </Field.Root>
          {#if check}
            <p
              class="flex items-center gap-1.5 text-sm {check.ok
                ? 'text-success-soft-foreground'
                : 'text-destructive'}"
              role="status"
            >
              <Icon name={check.ok ? 'check-circle' : 'x-circle'} size={16} />
              {check.text}
            </p>
          {/if}
        </div>

        <Field.Root invalid={!!ge.legalName}>
          <Field.Label>{m.settings_tax_legal_name()}</Field.Label>
          <Input bind:value={d.legalName} maxlength={255} autocomplete="organization" />
          <Field.Description>{m.settings_tax_legal_name_hint()}</Field.Description>
          <Field.Error message={ge.legalName} />
        </Field.Root>

        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root invalid={!!ge.regionCode} required>
            <Field.Label>{m.settings_tax_state_reg()}</Field.Label>
            <Select
              options={stateOptions}
              placeholder={m.settings_tax_choose_state()}
              bind:value={() => d.regionCode, setState}
            />
            <Field.Error message={ge.regionCode} />
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.settings_tax_place_of_supply()}</Field.Label>
            <Select
              options={stateOptions}
              placeholder={m.settings_tax_same_state_ph()}
              bind:value={d.placeOfSupply}
            />
            <Field.Description>
              {interState ? m.settings_tax_inter_state() : m.settings_tax_intra_state()}
            </Field.Description>
          </Field.Root>
        </div>

        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root>
            <Field.Label>{m.settings_tax_default_gst_rate()}</Field.Label>
            <Select options={rateOptions} bind:value={d.defaultTaxRate} />
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.settings_tax_fy_starts()}</Field.Label>
            <Select options={monthOptions} bind:value={d.financialYearStart} />
          </Field.Root>
        </div>

        {#if storedPreview}
          <Alert tone="warning" title={m.settings_tax_new_prefix_title()} role="status">
            {m.settings_tax_prefix_limit({ max: INVOICE_NUMBER_MAX_LENGTH })}
            <RichText
              text={storedPreview.format === 'compact'
                ? m.settings_tax_prefix_compact({
                    derived: slot('derived'),
                    stored: slot('stored'),
                    example: slot('example'),
                  })
                : m.settings_tax_prefix_next_fy({
                    fy: String(storedPreview.nextFinancialYear ?? ''),
                    derived: slot('derived'),
                    stored: slot('stored'),
                    example: slot('example'),
                  })}
            >
              {#snippet part(name)}<span class="font-mono"
                  >{name === 'derived'
                    ? storedPreview.derivedPrefix
                    : name === 'stored'
                      ? storedPrefix
                      : storedPreview.format === 'compact'
                        ? storedPreview.thisYear
                        : storedPreview.nextYear}</span
                >{/snippet}
            </RichText>
            {m.settings_tax_prefix_keep({ max: INVOICE_PREFIX_MAX_LENGTH })}
          </Alert>
        {/if}

        <Field.Root invalid={!!ge.invoicePrefix}>
          <Field.Label>{m.settings_tax_invoice_prefix()}</Field.Label>
          <Input
            bind:value={d.invoicePrefix}
            maxlength={legacyPrefix && !prefixChanged(d) ? undefined : INVOICE_PREFIX_MAX_LENGTH}
            autocapitalize="characters"
            spellcheck={false}
            class="max-w-40 font-mono"
          />
          <Field.Description>
            {m.settings_tax_prefix_hint({
              max: INVOICE_PREFIX_MAX_LENGTH,
              total: INVOICE_NUMBER_MAX_LENGTH,
            })}
            <RichText
              text={preview?.nextYear
                ? m.settings_tax_prefix_both_years({
                    example: slot('example'),
                    fy: String(preview.nextFinancialYear ?? ''),
                    next: slot('next'),
                  })
                : m.settings_tax_prefix_this_year({ example: slot('example') })}
            >
              {#snippet part(name)}<span class="font-mono text-foreground"
                  >{name === 'next' ? preview?.nextYear : example}</span
                >{/snippet}
            </RichText>
          </Field.Description>
          <Field.Error message={ge.invoicePrefix} />
        </Field.Root>

        <ul class="flex flex-col divide-y border-y">
          <li class="py-4">
            <Field.Root
              orientation="horizontal"
              class="flex-nowrap items-start justify-between gap-6"
            >
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label class="text-sm font-medium text-foreground"
                  >{m.settings_tax_prices_include()}</Field.Label
                >
                <Field.Description>{m.settings_tax_prices_include_hint()}</Field.Description>
              </div>
              <Switch bind:checked={d.pricesIncludeTax} class="mt-0.5" />
            </Field.Root>
          </li>
          <li class="py-4">
            <Field.Root
              orientation="horizontal"
              class="flex-nowrap items-start justify-between gap-6"
            >
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label class="text-sm font-medium text-foreground"
                  >{m.settings_tax_composition()}</Field.Label
                >
                <Field.Description>{m.settings_tax_composition_hint()}</Field.Description>
              </div>
              <Switch bind:checked={d.compositionScheme} class="mt-0.5" />
            </Field.Root>
          </li>
          <li class="py-4">
            <Field.Root
              orientation="horizontal"
              class="flex-nowrap items-start justify-between gap-6"
            >
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label class="text-sm font-medium text-foreground"
                  >{m.settings_tax_einvoicing()}</Field.Label
                >
                <Field.Description>{m.settings_tax_einvoicing_hint()}</Field.Description>
              </div>
              <Switch bind:checked={d.eInvoiceEnabled} class="mt-0.5" />
            </Field.Root>
          </li>
          {#if d.eInvoiceEnabled}
            <li class="py-4 sm:pl-6">
              <Field.Root>
                <Field.Label class="text-sm font-medium text-foreground"
                  >{m.settings_tax_aato()}</Field.Label
                >
                <Select
                  options={aatoOptions}
                  placeholder={m.settings_tax_aato_unset()}
                  bind:value={d.aatoBand}
                  class="max-w-72"
                />
                <Field.Description>{m.settings_tax_aato_hint()}</Field.Description>
              </Field.Root>
            </li>
            <li class="py-4 sm:pl-6">
              <Field.Root
                orientation="horizontal"
                class="flex-nowrap items-start justify-between gap-6"
              >
                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <Field.Label class="text-sm font-medium text-foreground"
                    >{m.settings_tax_auto()}</Field.Label
                  >
                  <Field.Description>{m.settings_tax_auto_hint()}</Field.Description>
                </div>
                <Switch bind:checked={d.autoGenerateEinvoice} class="mt-0.5" />
              </Field.Root>
            </li>
          {/if}
        </ul>
      </div>
    {/if}
    <p class="text-sm text-muted-foreground">
      {m.settings_tax_keep_priced()}
    </p>
  {/if}
</SettingsBlock>

<SettingsBlock
  id="service-charge"
  title={m.settings_tax_service_charge()}
  description={m.settings_tax_service_desc()}
>
  {#if business.isError}
    <SectionError
      what={m.settings_tax_noun_service()}
      message={toPresentedError(business.error).message}
      onRetry={() => business.refetch()}
      retrying={business.isFetching}
    />
  {:else if !chargeForm.loaded || !chargeForm.draft}
    <FormSkeleton rows={1} />
  {:else if !chargeForm.editable}
    <ReadOnlyRow
      label={m.settings_tax_service_charge()}
      value={chargeForm.draft.percent === ''
        ? m.settings_tax_not_decided()
        : chargeForm.draft.percent === '0'
          ? m.settings_tax_no_service()
          : `${chargeForm.draft.percent}%`}
    />
    <ReadOnlyNote text={MANAGERS_PLUS} />
  {:else}
    <ConflictAlert form={chargeForm} />
    <Field.Root invalid={!!ce.percent}>
      <Field.Label>{m.settings_tax_service_pct()}</Field.Label>
      <Input
        bind:value={chargeForm.draft.percent}
        inputmode="decimal"
        placeholder="0"
        class="max-w-32"
      />
      <Field.Description>
        {m.settings_tax_service_hint()}
      </Field.Description>
      <Field.Error message={ce.percent} />
    </Field.Root>
    {#if business.data?.serviceCharge === null}
      <p class="flex items-center gap-2 text-sm text-warning-soft-foreground">
        <Icon name="warning" size={16} />
        {m.settings_tax_not_decided_note()}
      </p>
    {/if}
  {/if}
</SettingsBlock>

<SaveBar {forms} />
