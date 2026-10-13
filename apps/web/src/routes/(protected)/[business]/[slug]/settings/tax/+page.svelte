<script lang="ts">
  import {
    fetchTaxRegimes,
    invoiceNumberPreview,
    offeredRegimes,
    saveBusinessSettings,
    saveTaxSettingsView,
    settingsKeys,
    toPresentedError,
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
  import { Alert, Badge, Button, Field, Icon, Input, Select, Switch } from '@ocopus/ui';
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
  const gst = $derived(offeredRegimes(regimes.data ?? []).find((r) => r.id === 'gst_india') ?? null);
  const rateOptions = $derived(
    (gst?.standardRates.length ? gst.standardRates : [0, 5, 12, 18, 28]).map((r) => ({
      value: String(r),
      label: `${r}%`,
    })),
  );

  const MONTHS = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  const monthOptions = MONTHS.map((m, i) => ({ value: String(i + 1), label: m }));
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
    eInvoiceEnabled: boolean;
    autoGenerateEinvoice: boolean;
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
    eInvoiceEnabled: t.gstConfig.eInvoiceEnabled,
    autoGenerateEinvoice: t.gstConfig.autoGenerateEinvoice,
  });

  /**
   * The prefix as stored. One saved before OFF-00 may be longer than 4
   * characters; it stays as it is (the server derives a compliant prefix
   * from it) and is only sent back when the owner changes it.
   */
  const storedPrefix = $derived(tax.data?.invoicePrefix || DEFAULT_INVOICE_PREFIX);
  const prefixChanged = (d: Gst) => (d.invoicePrefix.trim() || DEFAULT_INVOICE_PREFIX) !== storedPrefix;

  const forms = new PageForms();
  const gstForm = forms.add(
    new SectionForm<Gst>({
      label: 'GST',
      seed: () => (tax.data ? toGst(tax.data) : null),
      editable: () => writable,
      validate: (d) => {
        const e: Record<string, string> = {};
        if (!d.enabled) return e;
        if (unknownRegime({ enabled: true, regime: d.regime }))
          e.regime = `Unknown tax regime '${d.regime}'. Choose GST.`;
        const gstin = d.registrationNumber.trim();
        if (gstin && !GSTIN_PATTERN.test(gstin))
          e.registrationNumber = 'Enter the 15-character GSTIN, for example 29ABCDE1234F1Z5.';
        if (d.legalName.length > 255) e.legalName = 'Keep it to 255 characters.';
        if (!d.regionCode) e.regionCode = 'Choose the state you are registered in.';
        if (prefixChanged(d) && !isValidInvoicePrefix(d.invoicePrefix.trim() || DEFAULT_INVOICE_PREFIX))
          e.invoicePrefix = `Use 1 to ${INVOICE_PREFIX_MAX_LENGTH} letters or numbers, with no spaces or symbols, not starting with 0.`;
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
                gstConfig: {
                  placeOfSupply: d.placeOfSupply || d.regionCode,
                  compositionScheme: d.compositionScheme,
                  eInvoiceEnabled: d.eInvoiceEnabled,
                  autoGenerateEinvoice: d.eInvoiceEnabled && d.autoGenerateEinvoice,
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
          : e.code === 'INVOICE_PREFIX_INVALID'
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
      label: 'Service charge',
      seed: () =>
        business.data
          ? { percent: business.data.serviceCharge === null ? '' : String(business.data.serviceCharge) }
          : null,
      editable: () => access.defaultsWrite && writable,
      validate: (d): Record<string, string> =>
        RATE.test(d.percent.trim())
          ? {}
          : { percent: 'Enter a percentage from 0 to 100, up to 2 decimals. Use 0 for none.' },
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
        ? { ok: true, text: 'Valid GSTIN' }
        : { ok: false, text: r.error ?? 'Not a valid GSTIN' };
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
    const follow = !gstForm.draft.placeOfSupply || gstForm.draft.placeOfSupply === gstForm.draft.regionCode;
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

<svelte:head><title>Tax and charges · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="Tax and charges"
  lead="GST on every bill and the service charge on POS orders."
/>

{#if tax.data || business.data}
  <div class="pb-8">
    <RateInEffect tax={tax.data ?? null} flatRate={business.data?.taxRate} />
  </div>
{/if}

<SettingsBlock
  id="gst"
  title="GST"
  description="Your GST registration, printed on every invoice. Items with their own rate keep it."
>
  {#snippet aside()}
    {#if tax.data}
      <Badge tone={tax.data.enabled ? 'success' : 'neutral'}>{tax.data.enabled ? 'On' : 'Off'}</Badge>
    {/if}
  {/snippet}
  {#if tax.isError}
    <SectionError
      what="your GST settings"
      message={toPresentedError(tax.error).message}
      onRetry={() => tax.refetch()}
      retrying={tax.isFetching}
    />
  {:else if !gstForm.loaded || !gstForm.draft}
    <FormSkeleton rows={4} />
  {:else if !gstForm.editable}
    {@const d = gstForm.draft}
    <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
      <ReadOnlyRow label="GST" value={d.enabled ? 'Collecting GST' : 'Not collecting tax'} />
      {#if d.enabled}
        <ReadOnlyRow label="GSTIN" value={d.registrationNumber} />
        <ReadOnlyRow label="Legal name" value={d.legalName} />
        <ReadOnlyRow label="State" value={stateName(d.regionCode)} />
        <ReadOnlyRow label="Default rate" value="{d.defaultTaxRate}%" />
        <ReadOnlyRow label="Invoice numbers" value={example} />
      {/if}
    </div>
    <ReadOnlyNote text={MANAGERS_PLUS} />
  {:else}
    {@const d = gstForm.draft}
    <ConflictAlert form={gstForm} />
    {#if stored && d.regime === stored}
      <Alert tone="destructive" title="Unknown tax regime '{stored}'. Choose GST." role="alert">
        This regime isn't offered here, so nothing can be saved until you switch to GST.
        {#snippet actions()}
          <Button variant="outline" size="sm" onclick={() => (d.regime = 'gst_india')}>Use GST</Button>
        {/snippet}
      </Alert>
    {/if}

    <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <Field.Label class="text-sm font-medium text-foreground">Charge GST</Field.Label>
        <Field.Description>
          {d.enabled
            ? 'GST is added to POS, online and QR orders.'
            : 'Off. The flat rate in General applies, if any.'}
        </Field.Description>
      </div>
      <Switch bind:checked={d.enabled} class="mt-0.5" />
    </Field.Root>

    {#if d.enabled}
      <div class="flex flex-col gap-5 border-t pt-5">
        <div class="flex flex-col gap-2">
          <Field.Root invalid={!!ge.registrationNumber}>
            <Field.Label>{gst?.registrationLabel ?? 'GSTIN'}</Field.Label>
            <div class="flex max-w-md gap-2">
              <Input
                bind:value={() => d.registrationNumber, (v) => (d.registrationNumber = String(v ?? '').toUpperCase())}
                maxlength={15}
                autocapitalize="characters"
                spellcheck={false}
                class="font-mono uppercase"
              />
              <Button
                variant="outline"
                loading={checking}
                disabled={!d.registrationNumber.trim()}
                onclick={validateGstin}>Validate</Button
              >
            </div>
            <Field.Description>Leave empty if you aren't registered yet.</Field.Description>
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
          <Field.Label>Legal name</Field.Label>
          <Input bind:value={d.legalName} maxlength={255} autocomplete="organization" />
          <Field.Description>As on your GST certificate.</Field.Description>
          <Field.Error message={ge.legalName} />
        </Field.Root>

        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root invalid={!!ge.regionCode} required>
            <Field.Label>State of registration</Field.Label>
            <Select
              options={stateOptions}
              placeholder="Choose a state"
              bind:value={() => d.regionCode, setState}
            />
            <Field.Error message={ge.regionCode} />
          </Field.Root>
          <Field.Root>
            <Field.Label>Place of supply</Field.Label>
            <Select options={stateOptions} placeholder="Same as the state" bind:value={d.placeOfSupply} />
            <Field.Description>
              {interState ? 'Other state: IGST on each bill.' : 'Same state: CGST + SGST on each bill.'}
            </Field.Description>
          </Field.Root>
        </div>

        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root>
            <Field.Label>Default GST rate</Field.Label>
            <Select options={rateOptions} bind:value={d.defaultTaxRate} />
                      </Field.Root>
          <Field.Root>
            <Field.Label>Financial year starts</Field.Label>
            <Select options={monthOptions} bind:value={d.financialYearStart} />
          </Field.Root>
        </div>

        {#if storedPreview}
          <Alert tone="warning" title="Choose a new invoice prefix" role="status">
            GST invoice numbers can be at most {INVOICE_NUMBER_MAX_LENGTH} characters.
            {#if storedPreview.format === 'compact'}
              New invoices use <span class="font-mono">{storedPreview.derivedPrefix}</span> instead of
              <span class="font-mono">{storedPrefix}</span>, for example
              <span class="font-mono">{storedPreview.thisYear}</span>.
            {:else}
              From {storedPreview.nextFinancialYear}, new invoices will use
              <span class="font-mono">{storedPreview.derivedPrefix}</span> instead of
              <span class="font-mono">{storedPrefix}</span>, for example
              <span class="font-mono">{storedPreview.nextYear}</span>.
            {/if}
            Invoices you've already issued keep their numbers. Enter up to {INVOICE_PREFIX_MAX_LENGTH} letters or
            numbers below to choose your own.
          </Alert>
        {/if}

        <Field.Root invalid={!!ge.invoicePrefix}>
          <Field.Label>Invoice prefix</Field.Label>
          <Input
            bind:value={d.invoicePrefix}
            maxlength={legacyPrefix && !prefixChanged(d) ? undefined : INVOICE_PREFIX_MAX_LENGTH}
            autocapitalize="characters"
            spellcheck={false}
            class="max-w-40 font-mono"
          />
          <Field.Description>
            Up to {INVOICE_PREFIX_MAX_LENGTH} letters or numbers. GST limits invoice numbers to
            {INVOICE_NUMBER_MAX_LENGTH} characters. This financial year they look like
            <span class="font-mono text-foreground">{example}</span>{#if preview?.nextYear}; from
              {preview.nextFinancialYear}, like <span class="font-mono text-foreground">{preview.nextYear}</span>{/if}.
          </Field.Description>
          <Field.Error message={ge.invoicePrefix} />
        </Field.Root>

        <ul class="flex flex-col divide-y border-y">
          <li class="py-4">
            <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label class="text-sm font-medium text-foreground">Composition scheme</Field.Label>
                <Field.Description>You pay a fixed rate on turnover and don't charge GST separately.</Field.Description>
              </div>
              <Switch bind:checked={d.compositionScheme} class="mt-0.5" />
            </Field.Root>
          </li>
          <li class="py-4">
            <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label class="text-sm font-medium text-foreground">E-invoicing</Field.Label>
                <Field.Description>Generate and check e-invoices from each order.</Field.Description>
              </div>
              <Switch bind:checked={d.eInvoiceEnabled} class="mt-0.5" />
            </Field.Root>
          </li>
          {#if d.eInvoiceEnabled}
            <li class="py-4 sm:pl-6">
              <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <Field.Label class="text-sm font-medium text-foreground">Generate automatically</Field.Label>
                  <Field.Description>Create the e-invoice when a B2B order is paid.</Field.Description>
                </div>
                <Switch bind:checked={d.autoGenerateEinvoice} class="mt-0.5" />
              </Field.Root>
            </li>
          {/if}
        </ul>
      </div>
    {/if}
    <p class="text-sm text-muted-foreground">
      Orders placed before a change keep the tax they were priced with.
    </p>
  {/if}
</SettingsBlock>

<SettingsBlock
  id="service-charge"
  title="Service charge"
  description="A percentage added to POS bills. Online and QR orders carry no service charge."
>
  {#if business.isError}
    <SectionError
      what="the service charge"
      message={toPresentedError(business.error).message}
      onRetry={() => business.refetch()}
      retrying={business.isFetching}
    />
  {:else if !chargeForm.loaded || !chargeForm.draft}
    <FormSkeleton rows={1} />
  {:else if !chargeForm.editable}
    <ReadOnlyRow
      label="Service charge"
      value={chargeForm.draft.percent === ''
        ? 'Not decided yet'
        : chargeForm.draft.percent === '0'
          ? 'No service charge'
          : `${chargeForm.draft.percent}%`}
    />
    <ReadOnlyNote text={MANAGERS_PLUS} />
  {:else}
    <ConflictAlert form={chargeForm} />
    <Field.Root invalid={!!ce.percent}>
      <Field.Label>Service charge (%)</Field.Label>
      <Input
        bind:value={chargeForm.draft.percent}
        inputmode="decimal"
        placeholder="0"
        class="max-w-32"
      />
      <Field.Description>
        Added to POS bills after discounts and taxed with the order. Enter 0 for none.
      </Field.Description>
      <Field.Error message={ce.percent} />
    </Field.Root>
    {#if business.data?.serviceCharge === null}
      <p class="flex items-center gap-2 text-sm text-warning-soft-foreground">
        <Icon name="warning" size={16} />
        Not decided yet. Save 0 if you don't charge one.
      </p>
    {/if}
  {/if}
</SettingsBlock>

<SaveBar {forms} />
