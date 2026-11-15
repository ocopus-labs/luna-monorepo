<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import {
    GSTIN_PATTERN,
    INDIAN_STATES,
    LAUNCH_CONFIG,
    PAYMENT_TENDERS,
    UPI_VPA_PATTERN,
    findIndianState,
    suggestedGstRate,
    gstIndiaRateChoices,
    needsGstRateReview,
    suggestedRegimeFor,
    type PaymentTender,
  } from '@ocopus/domain/browser';
  import {
    fetchTaxRegimes,
    fetchTaxSettings,
    fetchUpiSettings,
    saveTaxSettings,
    saveUpiSettings,
    toPresentedError,
    updateBusinessSettings,
    validateTaxNumber,
    type TaxRegimeInfo,
    type TaxSettingsInput,
  } from '@ocopus/client-core';
  import {
    Alert,
    Button,
    Checkbox,
    ErrorState,
    Field,
    Input,
    Select,
    Skeleton,
    Switch,
  } from '@ocopus/ui';
  import { FormField } from '$lib/forms/field.svelte';
  import { gstinPlaceholder } from '../gstin';
  import { browserStaffClient } from '$lib/session/staff';
  import FormSection from '../FormSection.svelte';
  import type { Wizard } from '../wizard.svelte';
  import { m } from '@ocopus/i18n/messages';
  import { tenderLabel } from '$lib/settings/money-labels';

  /**
   * Step 5 (PRD 02 §5.6, ONB-FR-19..23): payment methods, UPI and GST, saved
   * independently; the step moves on only when every attempted save worked.
   * GST is the only regime offered at launch; the server does all tax maths.
   */
  interface Props {
    wizard: Wizard;
    can: { savePaymentMethods: boolean; saveUpi: boolean; saveTax: boolean };
    busy?: boolean;
  }

  let { wizard, can, busy = $bindable(false) }: Props = $props();
  // The step remounts per business, so it is read once on purpose.
  // svelte-ignore state_referenced_locally
  const business = wizard.business!;
  const client = browserStaffClient();
  // ML-3: a warehouse takes no payments (its payment routes are refused), so
  // this step is its GST registration only. Read once, like `business`.
  // svelte-ignore state_referenced_locally
  const takesPayments = !wizard.warehouse;
  const isInr = business.currency === 'INR';

  type SectionStatus = 'idle' | 'saved' | 'error';
  let status = $state<{ methods: SectionStatus; upi: SectionStatus; tax: SectionStatus }>({
    methods: 'idle',
    upi: 'idle',
    tax: 'idle',
  });
  let errors = $state<{ methods?: string; upi?: string; tax?: string }>({});

  // Methods (ONB-FR-19)
  const savedMethods =
    business.paymentMethods?.filter((t) => (PAYMENT_TENDERS as readonly string[]).includes(t)) ??
    [];
  // QA ONB-6: a new business starts with the tenders almost every shop takes
  // at the till ticked (cash, card and, in India, UPI), not cash alone.
  let methods = $state<string[]>(
    savedMethods.length ? savedMethods : isInr ? ['cash', 'card', 'upi'] : ['cash', 'card'],
  );

  // UPI (ONB-FR-20)
  let upiEnabled = $state(false);
  const vpa = new FormField('', (v) =>
    upiEnabled && !UPI_VPA_PATTERN.test(v.trim()) ? m.onboarding_pay_upi_rule() : null,
  );
  const merchant = new FormField('', (v) => (v.length > 50 ? m.onboarding_pay_max_50() : null));

  // Tax (ONB-FR-21)
  const suggested = suggestedRegimeFor(business.address.country || LAUNCH_CONFIG.defaultCountry);
  let regimes = $state<TaxRegimeInfo[]>([]);
  let collectTax = $state(true);
  let rate = $state(String(suggestedGstRate(business.type, business.subType)));
  const gstin = new FormField('', (v) => {
    const t = v.trim().toUpperCase();
    return !t || GSTIN_PATTERN.test(t) ? null : m.onboarding_pay_gstin_rule();
  });
  let gstinCheck = $state<{ ok: boolean; text: string } | null>(null);
  let checking = $state(false);
  let placeOfSupply = $state(findIndianState(business.address.state)?.gstCode ?? '');
  let composition = $state(false);
  let eInvoice = $state(false);
  // QA ONB-4: retail sells at the MRP on the tag, which includes GST. The
  // server stores that default on a new retail business; this shows the
  // stored value (read below), so a business created before keeps its own.
  const retail = business.type === 'retail';
  let pricesIncludeTax = $state(false);

  let load = $state<
    { status: 'loading' } | { status: 'error'; message: string } | { status: 'data' }
  >({
    status: 'loading',
  });

  const offered = $derived(
    regimes.filter((r) => (LAUNCH_CONFIG.launchTaxRegimes as readonly string[]).includes(r.id)),
  );
  const regime = $derived(offered.find((r) => r.id === suggested) ?? offered[0] ?? null);
  const rateOptions = $derived(
    // CQ-18: GST 2.0 rates; a saved retired rate (12%, 28%) stays selectable.
    gstIndiaRateChoices(needsGstRateReview(rate) ? Number(rate) : null)
      .filter(
        (c) => c.retired || !regime?.standardRates.length || regime.standardRates.includes(c.rate),
      )
      .map(({ rate: r, retired }) => ({
        value: String(r),
        label: retired ? m.settings_tax_rate_retired_option({ rate: r }) : `${r}%`,
        ...(retired ? {} : rateHint(r)),
      })),
  );
  const stateOptions = $derived(
    INDIAN_STATES.map((s) => ({
      value: s.gstCode,
      label: s.name,
      hint: m.onboarding_pay_gst_code({ code: s.gstCode }),
    })),
  );

  /** QA ONB-5: retail hints follow the apparel slab; food service keeps its own. */
  function rateHint(r: number): { hint?: string } {
    if (retail) {
      if (r === 5) return { hint: m.onboarding_pay_rate_hint_apparel() };
      if (r === 18) return { hint: m.onboarding_pay_rate_hint_other_goods() };
      return {};
    }
    return r === 5 ? { hint: m.onboarding_pay_rate_hint() } : {};
  }

  async function read() {
    load = { status: 'loading' };
    try {
      const [r, tax, upi] = await Promise.all([
        fetchTaxRegimes(client, business.id),
        fetchTaxSettings(client, business.id),
        isInr && takesPayments ? fetchUpiSettings(client, business.id) : Promise.resolve(null),
      ]);
      regimes = r;
      pricesIncludeTax = tax.pricesIncludeTax ?? false;
      if (wizard.server.completed?.payment || tax.regime === 'gst_india') {
        collectTax = tax.enabled;
        if (tax.defaultTaxRate) rate = String(tax.defaultTaxRate);
        gstin.reset(tax.registrationNumber);
        if (tax.regionCode) placeOfSupply = tax.regionCode;
        composition = tax.gstConfig.compositionScheme ?? false;
        eInvoice = tax.gstConfig.eInvoiceEnabled ?? false;
      }
      if (upi) {
        upiEnabled = upi.enabled;
        vpa.reset(upi.vpa);
        merchant.reset(upi.merchantName || business.name.slice(0, 50));
      } else merchant.reset(business.name.slice(0, 50));
      load = { status: 'data' };
    } catch (error) {
      load = { status: 'error', message: toPresentedError(error).message };
    }
  }

  $effect(() => {
    void read();
  });

  function toggleMethod(method: string, on: boolean) {
    methods = on ? [...new Set([...methods, method])] : methods.filter((t) => t !== method);
    if (method === 'upi' && !on) upiEnabled = false;
  }

  async function checkGstin() {
    gstinCheck = null;
    gstin.touched = true;
    if (!gstin.value.trim() || gstin.error) return;
    checking = true;
    try {
      const result = await validateTaxNumber(client, business.id, {
        regime: 'gst_india',
        registrationNumber: gstin.value.trim().toUpperCase(),
      });
      gstinCheck = result.valid
        ? { ok: true, text: m.onboarding_pay_gstin_ok() }
        : { ok: false, text: result.error ?? m.onboarding_pay_gstin_bad() };
      if (result.valid) {
        const code = gstin.value.trim().slice(0, 2);
        if (!placeOfSupply && INDIAN_STATES.some((s) => s.gstCode === code)) placeOfSupply = code;
      }
    } catch (error) {
      gstinCheck = { ok: false, text: toPresentedError(error).message };
    } finally {
      checking = false;
    }
  }

  export async function submit(): Promise<void> {
    errors = {};
    if (takesPayments && methods.length === 0) {
      errors.methods = m.onboarding_pay_need_method();
      return;
    }
    vpa.touched = true;
    gstin.touched = true;
    if (vpa.error || merchant.error) {
      vpa.ref?.focus();
      return;
    }
    if (collectTax && (gstin.error || !placeOfSupply)) {
      if (!placeOfSupply) errors.tax = m.onboarding_pay_need_place();
      gstin.ref?.focus();
      return;
    }
    busy = true;
    // UPI on means UPI is a payment method (Q66).
    const finalMethods = upiEnabled ? [...new Set([...methods, 'upi'])] : methods;
    // One at a time, so each section reports its own result in order.
    const saves: (() => Promise<void>)[] = [];
    if (takesPayments && can.savePaymentMethods) {
      saves.push(() =>
        updateBusinessSettings(client, business.id, {
          paymentMethods: finalMethods as PaymentTender[],
        })
          .then((b) => {
            wizard.business = b;
            status.methods = 'saved';
          })
          .catch((e) => {
            status.methods = 'error';
            errors.methods = toPresentedError(e).message;
          }),
      );
    }
    if (takesPayments && isInr && can.saveUpi) {
      saves.push(() =>
        saveUpiSettings(client, business.id, {
          enabled: upiEnabled,
          ...(vpa.value.trim() ? { vpa: vpa.value.trim() } : {}),
          ...(merchant.value.trim() ? { merchantName: merchant.value.trim() } : {}),
        })
          .then(() => void (status.upi = 'saved'))
          .catch((e) => {
            status.upi = 'error';
            errors.upi = toPresentedError(e).message;
          }),
      );
    }
    if (can.saveTax && regime) {
      const state = INDIAN_STATES.find((s) => s.gstCode === placeOfSupply);
      saves.push(() =>
        saveTaxSettings(
          client,
          business.id,
          collectTax
            ? {
                enabled: true,
                regime: regime.id as TaxSettingsInput['regime'],
                defaultTaxRate: Number(rate),
                pricesIncludeTax,
                ...(gstin.value.trim()
                  ? { registrationNumber: gstin.value.trim().toUpperCase() }
                  : {}),
                ...(state ? { regionCode: state.gstCode, regionName: state.name } : {}),
                gstConfig: {
                  compositionScheme: composition,
                  eInvoiceEnabled: eInvoice,
                  ...(state ? { placeOfSupply: state.gstCode } : {}),
                },
              }
            : { enabled: false },
        )
          .then(() => void (status.tax = 'saved'))
          .catch((e) => {
            status.tax = 'error';
            errors.tax = toPresentedError(e).message;
          }),
      );
    }
    for (const save of saves) await save();
    busy = false;
    if (Object.values(errors).some(Boolean)) return;
    const tender = finalMethods
      .map((t) =>
        (PAYMENT_TENDERS as readonly string[]).includes(t) ? tenderLabel(t as PaymentTender) : t,
      )
      .join(', ');
    const tax = collectTax ? m.onboarding_pay_gst_rate({ rate }) : m.onboarding_pay_no_gst();
    await wizard.complete(takesPayments ? `${tender} · ${tax}` : tax);
  }
</script>

{#if load.status === 'loading'}
  <div class="flex flex-col gap-6" aria-busy="true" aria-label={m.onboarding_pay_loading()}>
    {#each [0, 1, 2] as i (i)}
      <div class="flex flex-col gap-3">
        <Skeleton class="h-4 w-36" /><Skeleton class="h-11 w-full" /><Skeleton class="h-11 w-2/3" />
      </div>
    {/each}
  </div>
{:else if load.status === 'error'}
  <ErrorState title={m.onboarding_pay_load_failed()} message={load.message} onRetry={read} />
{:else}
  {#snippet saved(state: SectionStatus)}
    {#if state === 'saved'}<span
        class="inline-flex items-center gap-1 text-xs font-medium text-success"
        ><Icon name="check-circle" class="size-3.5" /> {m.onboarding_saved()}</span
      >{/if}
  {/snippet}
  <div class="flex flex-col">
    {#if takesPayments}
      <FormSection
        id="pay-methods"
        title={m.onboarding_pay_methods()}
        description={m.onboarding_pay_methods_desc()}
      >
        {#snippet aside()}{@render saved(status.methods)}{/snippet}
        {#if errors.methods}<Alert tone="destructive">{errors.methods}</Alert>{/if}
        <div class="grid gap-x-6 gap-y-1 sm:grid-cols-2">
          {#each PAYMENT_TENDERS as method (method)}
            <Field.Root orientation="horizontal" disabled={!can.savePaymentMethods || busy}>
              <Checkbox
                checked={methods.includes(method) || (method === 'upi' && upiEnabled)}
                onCheckedChange={(v) => toggleMethod(method, v === true)}
              />
              <Field.Label class="font-normal">{tenderLabel(method)}</Field.Label>
            </Field.Root>
          {/each}
        </div>
        <p class="text-sm text-muted-foreground">
          {m.onboarding_pay_card_later()}
        </p>
      </FormSection>

      {#if isInr}
        <FormSection
          id="pay-upi"
          title={m.onboarding_pay_upi()}
          description={m.onboarding_pay_upi_desc()}
        >
          {#snippet aside()}{@render saved(status.upi)}{/snippet}
          {#if errors.upi}<Alert tone="destructive">{errors.upi}</Alert>{/if}
          <Field.Root orientation="horizontal" disabled={!can.saveUpi || busy}>
            <Switch
              bind:checked={upiEnabled}
              onCheckedChange={(v) => v && toggleMethod('upi', true)}
            />
            <Field.Label class="font-normal">{m.onboarding_pay_upi_toggle()}</Field.Label>
          </Field.Root>
          {#if upiEnabled}
            <div class="grid gap-4 sm:grid-cols-2">
              <Field.Root required disabled={!can.saveUpi || busy}>
                <Field.Label>{m.onboarding_pay_upi_id()}</Field.Label>
                <Input
                  autocapitalize="off"
                  spellcheck={false}
                  placeholder="yourshop@okhdfcbank"
                  bind:value={vpa.value}
                  bind:ref={vpa.ref}
                  onblur={vpa.blur}
                />
                <Field.Error message={vpa.error} />
              </Field.Root>
              <Field.Root disabled={!can.saveUpi || busy}>
                <Field.Label>{m.onboarding_pay_upi_name()}</Field.Label>
                <Input maxlength={50} bind:value={merchant.value} onblur={merchant.blur} />
                <Field.Error message={merchant.error} />
              </Field.Root>
            </div>
          {/if}
        </FormSection>
      {/if}
    {/if}

    <FormSection
      id="pay-tax"
      title={m.onboarding_pay_gst()}
      description={wizard.warehouse ? m.onboarding_wh_gst_desc() : m.onboarding_pay_gst_desc()}
    >
      {#snippet aside()}{@render saved(status.tax)}{/snippet}
      {#if errors.tax}<Alert tone="destructive">{errors.tax}</Alert>{/if}
      <Field.Root orientation="horizontal" disabled={!can.saveTax || busy}>
        <Switch bind:checked={collectTax} />
        <Field.Label class="font-normal"
          >{wizard.warehouse
            ? m.onboarding_wh_charge_gst()
            : m.onboarding_pay_charge_gst()}</Field.Label
        >
      </Field.Root>
      {#if collectTax}
        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root>
            <Field.Label>{m.onboarding_pay_regime()}</Field.Label>
            <Input
              value={regime ? `${regime.name}` : m.onboarding_pay_regime_fallback()}
              readonly
              aria-readonly="true"
              class="bg-muted/60"
            />
          </Field.Root>
          <Field.Root required disabled={!can.saveTax || busy}>
            <Field.Label>{m.onboarding_pay_default_rate()}</Field.Label>
            <Select options={rateOptions} bind:value={rate} />
            {#if retail}
              <Field.Description>{m.onboarding_pay_apparel_note()}</Field.Description>
            {/if}
          </Field.Root>
          <!-- CQ-22 (R-22): the whole row, so 15 characters and Check fit side by side. -->
          <Field.Root class="sm:col-span-2" disabled={!can.saveTax || busy}>
            <Field.Label>{regime?.registrationLabel ?? 'GSTIN'}</Field.Label>
            <div class="flex max-w-md items-start gap-2">
              <!-- i18n-ignore-start -->
              <Input
                autocapitalize="characters"
                spellcheck={false}
                maxlength={15}
                placeholder={gstinPlaceholder(placeOfSupply)}
                class="min-w-0 flex-1 font-medium tracking-wide uppercase"
                bind:value={gstin.value}
                bind:ref={gstin.ref}
                onblur={gstin.blur}
                oninput={() => (gstinCheck = null)}
              />
              <!-- i18n-ignore-end -->
              <Button
                variant="outline"
                class="shrink-0"
                loading={checking}
                disabled={!gstin.value.trim()}
                onclick={checkGstin}>{m.onboarding_pay_check()}</Button
              >
            </div>
            {#if gstin.error}
              <Field.Error message={gstin.error} />
            {:else if gstinCheck}
              <p
                class={gstinCheck.ok
                  ? 'text-sm font-medium text-success'
                  : 'text-sm font-medium text-destructive'}
                role="status"
              >
                {gstinCheck.text}
              </p>
            {:else}
              <Field.Description>{m.onboarding_pay_gstin_hint()}</Field.Description>
            {/if}
          </Field.Root>
          <Field.Root required disabled={!can.saveTax || busy}>
            <Field.Label>{m.onboarding_pay_place()}</Field.Label>
            <Select
              options={stateOptions}
              placeholder={m.onboarding_pay_choose_state()}
              bind:value={placeOfSupply}
            />
            <Field.Description>{m.onboarding_pay_place_hint()}</Field.Description>
          </Field.Root>
        </div>
        <Field.Root
          orientation="horizontal"
          class="flex-nowrap items-start gap-3"
          disabled={!can.saveTax || busy}
        >
          <Switch bind:checked={pricesIncludeTax} class="mt-0.5" />
          <div class="flex min-w-0 flex-col gap-0.5">
            <Field.Label class="font-normal"
              >{retail
                ? m.onboarding_pay_prices_include()
                : m.onboarding_pay_prices_include_plain()}</Field.Label
            >
            <Field.Description>
              {retail
                ? m.onboarding_pay_prices_include_retail()
                : m.onboarding_pay_prices_include_other()}
            </Field.Description>
          </div>
        </Field.Root>
        <div class="flex flex-col gap-1">
          <Field.Root
            orientation="horizontal"
            class="flex-nowrap items-start gap-3"
            disabled={!can.saveTax || busy}
          >
            <Switch bind:checked={composition} class="mt-0.5" />
            <div class="flex min-w-0 flex-col gap-0.5">
              <Field.Label class="font-normal">{m.onboarding_pay_composition()}</Field.Label>
              <!-- CQ-22 (A-18): what the scheme is, in plain words. -->
              <Field.Description>{m.settings_tax_composition_hint()}</Field.Description>
            </div>
          </Field.Root>
          <Field.Root orientation="horizontal" disabled={!can.saveTax || busy}>
            <Switch bind:checked={eInvoice} />
            <Field.Label class="font-normal">{m.onboarding_pay_einvoice()}</Field.Label>
          </Field.Root>
        </div>
      {/if}
      <p class="rounded-lg bg-muted px-3 py-2.5 text-sm text-muted-foreground">
        {m.onboarding_pay_server_note()}
      </p>
    </FormSection>
  </div>
{/if}
