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
    gstIndiaRateChoices,
    needsGstRateReview,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Badge,
    Button,
    ErrorState,
    FormSkeleton,
    Icon,
    Input,
    PageHeader,
    Select,
    SettingRow,
    SettingsGroup,
    Switch,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { businessVertical } from '$lib/i18n/vertical';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace, taxQuery } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import RateInEffect from '$lib/settings/RateInEffect.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';

  /**
   * Settings › Tax and charges (PRD 16 §5.7, settings-brief §4.7): the rate in
   * effect, GST (the only regime at launch) and the POS service charge. GST
   * and the service charge are separate sections with their own versions;
   * the server prices every order, so nothing here computes tax.
   *
   * UI-4f (Settings form): the rate in effect on top, then GST in three
   * groups (registration; rates and invoice numbers; e-invoicing), the
   * dependants shown only while GST or e-invoicing is on. Readers see the
   * same rows with the values as text. The service charge is a dine-in
   * charge, so only food businesses see it (hidden for shops, not
   * relabelled). "AATO" is said in words, and e-invoicing with no legal
   * name gets a warning: the legal name is printed on every e-invoice.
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
  // CQ-18: the GST 2.0 list; a saved default GST 2.0 removed (12%, 28%) stays
  // selectable and labelled, so the picker never blanks or swaps it.
  const savedRate = $derived(tax.data?.defaultTaxRate ?? null);
  const retiredRate = $derived(
    savedRate !== null && savedRate > 0 && needsGstRateReview(savedRate) ? savedRate : null,
  );
  const rateOptions = $derived(
    gstIndiaRateChoices(retiredRate)
      .filter((c) => c.retired || !gst?.standardRates.length || gst.standardRates.includes(c.rate))
      .map((c) => ({
        value: String(c.rate),
        label: c.retired ? m.settings_tax_rate_retired_option({ rate: c.rate }) : `${c.rate}%`,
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
    /** Claim ITC on purchases (never chosen = the type's default: off for food). */
    claimInputTax: boolean;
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
    // Restaurant service at 5 % is without ITC: food types default to off.
    claimInputTax: t.gstConfig.claimInputTax ?? businessVertical() !== 'restaurant',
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
                  claimInputTax: d.claimInputTax,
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
  const food = $derived(businessVertical() === 'restaurant');
  const legalNameMissing = $derived(
    !!gstForm.draft &&
      gstForm.draft.enabled &&
      gstForm.draft.eInvoiceEnabled &&
      !gstForm.draft.legalName.trim(),
  );
  /** The prefix's rule and how numbers will look, as one line. */
  const prefixLine = $derived(
    `${m.settings_tax_prefix_hint({
      max: INVOICE_PREFIX_MAX_LENGTH,
      total: INVOICE_NUMBER_MAX_LENGTH,
    })} ${
      preview?.nextYear
        ? m.settings_tax_prefix_both_years({
            example,
            fy: String(preview.nextFinancialYear ?? ''),
            next: preview.nextYear,
          })
        : m.settings_tax_prefix_this_year({ example })
    }`,
  );
</script>

<svelte:head
  ><title>{m.settings_head({ section: m.settings_rail_tax(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

{#snippet value(text: string)}
  <span class="block text-right text-sm text-foreground">{text}</span>
{/snippet}
{#snippet pricedNote()}{m.settings_tax_keep_priced()}{/snippet}
{#snippet aatoNote()}{m.settings_u4m_tax_aato_note()}{/snippet}
{#snippet chargeNote()}
  <span class="text-warning-ink">{m.settings_tax_not_decided_note()}</span>
{/snippet}

<div class="flex flex-col gap-10">
  <PageHeader
    title={m.settings_rail_tax()}
    description={food ? m.settings_tax_lead() : m.settings_u4m_tax_lead_shop()}
  />

  {#if gstForm.loaded && !gstForm.editable}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}

  <div class="flex flex-col gap-8">
    {#if !gstForm.loaded && tax.isError}
      <ErrorState
        title={m.settings_section_error_title({ what: m.settings_tax_noun_gst() })}
        message={m.settings_section_error_body({ message: toPresentedError(tax.error).message })}
        onRetry={() => tax.refetch()}
        retrying={tax.isFetching}
      />
    {:else if !gstForm.loaded || !gstForm.draft}
      <FormSkeleton rows={6} toggles />
    {:else}
      {@const d = gstForm.draft}
      {@const ro = !gstForm.editable}
      <RateInEffect tax={tax.data ?? null} flatRate={business.data?.taxRate} />
      <ConflictAlert form={gstForm} />
      {#if !ro && stored && d.regime === stored}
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
      {#if legalNameMissing}
        <Alert tone="warning" title={m.settings_u4m_tax_legal_missing_title()} role="status">
          {m.settings_u4m_tax_legal_missing_body()}
        </Alert>
      {/if}

      <SettingsGroup
        id="gst"
        title={m.settings_tax_gst()}
        description={m.settings_tax_gst_desc()}
        footnote={pricedNote}
      >
        {#snippet aside()}
          {#if tax.data}
            <Badge tone={tax.data.enabled ? 'success' : 'neutral'}
              >{tax.data.enabled ? m.settings_on() : m.settings_off()}</Badge
            >
          {/if}
        {/snippet}
        <SettingRow
          label={m.settings_tax_charge_gst()}
          description={d.enabled
            ? food
              ? m.settings_tax_charge_on()
              : m.settings_u4m_tax_charge_on_shop()
            : m.settings_tax_charge_off()}
        >
          {#snippet control()}
            {#if ro}
              {@render value(
                d.enabled ? m.settings_tax_collecting() : m.settings_tax_not_collecting(),
              )}
            {:else}
              <Switch bind:checked={d.enabled} />
            {/if}
          {/snippet}
        </SettingRow>
        {#if d.enabled}
          <SettingRow
            indent
            label={gst?.registrationLabel ?? m.settings_tax_gstin()}
            description={check ? check.text : m.settings_tax_gstin_empty_hint()}
            error={ge.registrationNumber}
          >
            {#snippet control()}
              {#if ro}
                <span class="font-mono text-sm text-foreground"
                  >{d.registrationNumber || m.settings_not_set()}</span
                >
              {:else}
                <span class="flex items-center gap-2">
                  <Input
                    bind:value={
                      () => d.registrationNumber,
                      (v) => (d.registrationNumber = String(v ?? '').toUpperCase())
                    }
                    maxlength={15}
                    autocapitalize="characters"
                    spellcheck={false}
                    class="w-48 font-mono uppercase"
                  />
                  <Button
                    variant="outline"
                    loading={checking}
                    disabled={!d.registrationNumber.trim()}
                    onclick={validateGstin}
                  >
                    {#if check}<Icon
                        name={check.ok ? 'check-circle' : 'x-circle'}
                        size={16}
                        class={check.ok ? 'text-success' : 'text-destructive'}
                      />{/if}
                    {m.settings_tax_validate()}</Button
                  >
                </span>
              {/if}
            {/snippet}
          </SettingRow>
          <SettingRow
            indent
            layout={ro ? 'inline' : 'stacked'}
            label={m.settings_tax_legal_name()}
            description={m.settings_tax_legal_name_hint()}
            error={ge.legalName}
          >
            {#snippet control()}
              {#if ro}
                {@render value(d.legalName || m.settings_not_set())}
              {:else}
                <Input
                  bind:value={d.legalName}
                  maxlength={255}
                  autocomplete="organization"
                  class="w-full max-w-md"
                />
              {/if}
            {/snippet}
          </SettingRow>
          <SettingRow indent label={m.settings_tax_state_reg()} error={ge.regionCode}>
            {#snippet control()}
              {#if ro}
                {@render value(stateName(d.regionCode) || m.settings_not_set())}
              {:else}
                <Select
                  options={stateOptions}
                  placeholder={m.settings_tax_choose_state()}
                  bind:value={() => d.regionCode, setState}
                  class="w-64"
                />
              {/if}
            {/snippet}
          </SettingRow>
          <SettingRow
            indent
            label={m.settings_tax_place_of_supply()}
            description={interState ? m.settings_tax_inter_state() : m.settings_tax_intra_state()}
          >
            {#snippet control()}
              {#if ro}
                {@render value(stateName(d.placeOfSupply || d.regionCode))}
              {:else}
                <Select
                  options={stateOptions}
                  placeholder={m.settings_tax_same_state_ph()}
                  bind:value={d.placeOfSupply}
                  class="w-64"
                />
              {/if}
            {/snippet}
          </SettingRow>
        {/if}
      </SettingsGroup>

      {#if d.enabled}
        <SettingsGroup
          id="invoices"
          title={m.settings_u4m_tax_g_invoices()}
          description={m.settings_u4m_tax_g_invoices_desc()}
        >
          <SettingRow
            label={m.settings_tax_default_gst_rate()}
            description={m.settings_u4m_tax_rate_desc()}
          >
            {#snippet control()}
              {#if ro}
                {@render value(`${d.defaultTaxRate}%`)}
              {:else}
                <Select options={rateOptions} bind:value={d.defaultTaxRate} class="w-28" />
              {/if}
              {#if retiredRate !== null && d.defaultTaxRate === String(retiredRate)}
                <p class="mt-1 text-sm text-warning" data-testid="default-rate-retired">
                  {m.settings_tax_rate_retired({ rate: retiredRate })}
                </p>
              {/if}
            {/snippet}
          </SettingRow>
          <SettingRow
            label={m.settings_tax_prices_include()}
            description={m.settings_tax_prices_include_hint()}
          >
            {#snippet control()}
              <Switch bind:checked={d.pricesIncludeTax} disabled={ro} />
            {/snippet}
          </SettingRow>
          <SettingRow
            label={m.settings_tax_composition()}
            description={m.settings_tax_composition_hint()}
          >
            {#snippet control()}
              <Switch bind:checked={d.compositionScheme} disabled={ro} />
            {/snippet}
          </SettingRow>
          {#if !d.compositionScheme}
            <SettingRow
              label={m.settings_tax_claim_itc()}
              description={m.settings_tax_claim_itc_hint()}
            >
              {#snippet control()}
                <Switch bind:checked={d.claimInputTax} disabled={ro} />
              {/snippet}
            </SettingRow>
          {/if}
          <SettingRow label={m.settings_tax_fy_starts()}>
            {#snippet control()}
              {#if ro}
                {@render value(
                  monthOptions.find((o) => o.value === d.financialYearStart)?.label ?? '',
                )}
              {:else}
                <Select options={monthOptions} bind:value={d.financialYearStart} class="w-44" />
              {/if}
            {/snippet}
          </SettingRow>
          {#if storedPreview && !ro}
            <div class="py-4 first:pt-0 last:pb-0">
              <Alert tone="warning" title={m.settings_tax_new_prefix_title()} role="status">
                {m.settings_tax_prefix_limit({ max: INVOICE_NUMBER_MAX_LENGTH })}
                {storedPreview.format === 'compact'
                  ? m.settings_tax_prefix_compact({
                      derived: storedPreview.derivedPrefix ?? storedPrefix,
                      stored: storedPrefix,
                      example: storedPreview.thisYear,
                    })
                  : m.settings_tax_prefix_next_fy({
                      fy: String(storedPreview.nextFinancialYear ?? ''),
                      derived: storedPreview.derivedPrefix ?? storedPrefix,
                      stored: storedPrefix,
                      example: storedPreview.nextYear ?? '',
                    })}
                {m.settings_tax_prefix_keep({ max: INVOICE_PREFIX_MAX_LENGTH })}
              </Alert>
            </div>
          {/if}
          <SettingRow
            label={m.settings_tax_invoice_prefix()}
            description={prefixLine}
            error={ge.invoicePrefix}
          >
            {#snippet control()}
              {#if ro}
                <span class="font-mono text-sm text-foreground">{example}</span>
              {:else}
                <Input
                  bind:value={d.invoicePrefix}
                  maxlength={legacyPrefix && !prefixChanged(d)
                    ? undefined
                    : INVOICE_PREFIX_MAX_LENGTH}
                  autocapitalize="characters"
                  spellcheck={false}
                  class="w-24 font-mono"
                />
              {/if}
            {/snippet}
          </SettingRow>
        </SettingsGroup>

        <SettingsGroup
          id="einvoice"
          title={m.settings_tax_einvoicing()}
          description={m.settings_u4m_tax_g_einvoice_desc()}
          footnote={d.eInvoiceEnabled ? aatoNote : undefined}
        >
          <SettingRow
            label={m.settings_tax_einvoicing()}
            description={m.settings_tax_einvoicing_hint()}
          >
            {#snippet control()}
              <Switch bind:checked={d.eInvoiceEnabled} disabled={ro} />
            {/snippet}
          </SettingRow>
          {#if d.eInvoiceEnabled}
            <SettingRow
              indent
              label={m.settings_u4m_tax_aato()}
              description={m.settings_u4m_tax_aato_hint()}
            >
              {#snippet control()}
                {#if ro}
                  {@render value(
                    aatoOptions.find((o) => o.value === d.aatoBand)?.label ??
                      m.settings_tax_aato_unset(),
                  )}
                {:else}
                  <Select
                    options={aatoOptions}
                    placeholder={m.settings_tax_aato_unset()}
                    bind:value={d.aatoBand}
                    class="w-56"
                  />
                {/if}
              {/snippet}
            </SettingRow>
            <SettingRow
              indent
              label={m.settings_tax_auto()}
              description={m.settings_tax_auto_hint()}
            >
              {#snippet control()}
                <Switch bind:checked={d.autoGenerateEinvoice} disabled={ro} />
              {/snippet}
            </SettingRow>
          {/if}
        </SettingsGroup>
      {/if}
    {/if}

    {#if food}
      <SettingsGroup
        id="service-charge"
        title={m.settings_tax_service_charge()}
        description={m.settings_tax_service_desc()}
        footnote={chargeForm.loaded && business.data?.serviceCharge === null
          ? chargeNote
          : undefined}
      >
        {#if !chargeForm.loaded && business.isError}
          <ErrorState
            title={m.settings_section_error_title({ what: m.settings_tax_noun_service() })}
            message={m.settings_section_error_body({
              message: toPresentedError(business.error).message,
            })}
            onRetry={() => business.refetch()}
            retrying={business.isFetching}
            class="items-start text-left"
          />
        {:else if !chargeForm.loaded || !chargeForm.draft}
          <FormSkeleton rows={1} />
        {:else}
          <ConflictAlert form={chargeForm} />
          <SettingRow
            label={m.settings_tax_service_pct()}
            description={m.settings_tax_service_hint()}
            error={ce.percent}
          >
            {#snippet control()}
              {#if !chargeForm.editable}
                {@render value(
                  chargeForm.draft!.percent === ''
                    ? m.settings_tax_not_decided()
                    : chargeForm.draft!.percent === '0'
                      ? m.settings_tax_no_service()
                      : `${chargeForm.draft!.percent}%`,
                )}
              {:else}
                <Input
                  bind:value={chargeForm.draft!.percent}
                  inputmode="decimal"
                  placeholder="0"
                  class="w-20 text-right tabular-nums"
                />
              {/if}
            {/snippet}
          </SettingRow>
        {/if}
      </SettingsGroup>
    {/if}
  </div>

  <SettingsSave {forms} />
</div>
