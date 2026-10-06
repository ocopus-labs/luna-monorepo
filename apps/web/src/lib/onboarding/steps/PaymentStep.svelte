<script lang="ts">
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import {
    GSTIN_PATTERN,
    INDIAN_STATES,
    LAUNCH_CONFIG,
    PAYMENT_TENDERS,
    PAYMENT_TENDER_LABELS,
    UPI_VPA_PATTERN,
    findIndianState,
    suggestedGstRate,
    suggestedRegimeFor,
  } from '@ocopus/domain';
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
  import { browserStaffClient } from '$lib/session/staff';
  import type { Wizard } from '../wizard.svelte';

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
    business.paymentMethods?.filter((m) => (PAYMENT_TENDERS as readonly string[]).includes(m)) ??
    [];
  let methods = $state<string[]>(savedMethods.length ? savedMethods : ['cash']);

  // UPI (ONB-FR-20)
  let upiEnabled = $state(false);
  const vpa = new FormField('', (v) =>
    upiEnabled && !UPI_VPA_PATTERN.test(v.trim())
      ? 'Enter a UPI ID like yourshop@okhdfcbank.'
      : null,
  );
  const merchant = new FormField('', (v) => (v.length > 50 ? 'Use 50 characters or fewer.' : null));

  // Tax (ONB-FR-21)
  const suggested = suggestedRegimeFor(business.address.country || LAUNCH_CONFIG.defaultCountry);
  let regimes = $state<TaxRegimeInfo[]>([]);
  let collectTax = $state(true);
  let rate = $state(String(suggestedGstRate(business.type)));
  const gstin = new FormField('', (v) => {
    const t = v.trim().toUpperCase();
    return !t || GSTIN_PATTERN.test(t) ? null : 'A GSTIN has 15 characters, like 29ABCDE1234F1Z5.';
  });
  let gstinCheck = $state<{ ok: boolean; text: string } | null>(null);
  let checking = $state(false);
  let placeOfSupply = $state(findIndianState(business.address.state)?.gstCode ?? '');
  let composition = $state(false);
  let eInvoice = $state(false);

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
    (regime?.standardRates ?? [0, 5, 12, 18, 28]).map((r) => ({
      value: String(r),
      label: `${r}%`,
      ...(r === 5 ? { hint: 'Most standalone restaurants (no input tax credit)' } : {}),
    })),
  );
  const stateOptions = INDIAN_STATES.map((s) => ({
    value: s.gstCode,
    label: s.name,
    hint: `GST code ${s.gstCode}`,
  }));

  async function read() {
    load = { status: 'loading' };
    try {
      const [r, tax, upi] = await Promise.all([
        fetchTaxRegimes(client, business.id),
        fetchTaxSettings(client, business.id),
        isInr ? fetchUpiSettings(client, business.id) : Promise.resolve(null),
      ]);
      regimes = r;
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
    methods = on ? [...new Set([...methods, method])] : methods.filter((m) => m !== method);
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
        ? { ok: true, text: 'GSTIN format and checksum look right.' }
        : { ok: false, text: result.error ?? 'That GSTIN is not valid.' };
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
    if (methods.length === 0) {
      errors.methods = 'Choose at least one way to get paid.';
      return;
    }
    vpa.touched = true;
    gstin.touched = true;
    if (vpa.error || merchant.error) {
      vpa.ref?.focus();
      return;
    }
    if (collectTax && (gstin.error || !placeOfSupply)) {
      if (!placeOfSupply) errors.tax = 'Choose the place of supply.';
      gstin.ref?.focus();
      return;
    }
    busy = true;
    // UPI on means UPI is a payment method (Q66).
    const finalMethods = upiEnabled ? [...new Set([...methods, 'upi'])] : methods;
    const saves: Promise<void>[] = [];
    if (can.savePaymentMethods) {
      saves.push(
        updateBusinessSettings(client, business.id, { paymentMethods: finalMethods })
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
    if (isInr && can.saveUpi) {
      saves.push(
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
      saves.push(
        saveTaxSettings(
          client,
          business.id,
          collectTax
            ? {
                enabled: true,
                regime: regime.id as TaxSettingsInput['regime'],
                defaultTaxRate: Number(rate),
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
    await Promise.all(saves);
    busy = false;
    if (Object.values(errors).some(Boolean)) return;
    const tender = finalMethods
      .map((m) => PAYMENT_TENDER_LABELS[m as keyof typeof PAYMENT_TENDER_LABELS] ?? m)
      .join(', ');
    const tax = collectTax ? `GST ${rate}%` : 'No GST';
    await wizard.complete(`${tender} · ${tax}`);
  }

  const savedNote = (s: SectionStatus) => (s === 'saved' ? 'Saved' : null);
</script>

{#if load.status === 'loading'}
  <div class="flex flex-col gap-6" aria-busy="true" aria-label="Loading payment and tax settings">
    {#each [0, 1, 2] as i (i)}
      <div class="flex flex-col gap-3">
        <Skeleton class="h-4 w-36" /><Skeleton class="h-11 w-full" /><Skeleton class="h-11 w-2/3" />
      </div>
    {/each}
  </div>
{:else if load.status === 'error'}
  <ErrorState
    title="Couldn't load payment and tax settings"
    message={load.message}
    onRetry={read}
  />
{:else}
  <div class="flex flex-col gap-8">
    <section class="flex flex-col gap-4" aria-labelledby="pay-methods">
      <div class="flex items-center justify-between gap-3">
        <h3 id="pay-methods" class="text-sm font-semibold text-foreground">How customers pay</h3>
        {#if savedNote(status.methods)}<span
            class="inline-flex items-center gap-1 text-xs font-medium text-success"
            ><CircleCheck class="size-3.5" aria-hidden="true" /> Saved</span
          >{/if}
      </div>
      {#if errors.methods}<Alert tone="destructive">{errors.methods}</Alert>{/if}
      <div class="grid gap-x-6 gap-y-1 sm:grid-cols-2">
        {#each PAYMENT_TENDERS as method (method)}
          <Field.Root orientation="horizontal" disabled={!can.savePaymentMethods || busy}>
            <Checkbox
              checked={methods.includes(method) || (method === 'upi' && upiEnabled)}
              onCheckedChange={(v) => toggleMethod(method, v === true)}
            />
            <Field.Label class="font-normal">{PAYMENT_TENDER_LABELS[method]}</Field.Label>
          </Field.Root>
        {/each}
      </div>
      <p class="text-sm text-muted-foreground">
        These show up as buttons at the till. Card and online gateways are set up later in Settings.
      </p>
    </section>

    {#if isInr}
      <div class="border-t"></div>
      <section class="flex flex-col gap-4" aria-labelledby="pay-upi">
        <div class="flex items-center justify-between gap-3">
          <h3 id="pay-upi" class="text-sm font-semibold text-foreground">UPI QR on bills</h3>
          {#if savedNote(status.upi)}<span
              class="inline-flex items-center gap-1 text-xs font-medium text-success"
              ><CircleCheck class="size-3.5" aria-hidden="true" /> Saved</span
            >{/if}
        </div>
        {#if errors.upi}<Alert tone="destructive">{errors.upi}</Alert>{/if}
        <Field.Root orientation="horizontal" disabled={!can.saveUpi || busy}>
          <Switch
            bind:checked={upiEnabled}
            onCheckedChange={(v) => v && toggleMethod('upi', true)}
          />
          <Field.Label class="font-normal"
            >Show a UPI QR code so customers can scan and pay</Field.Label
          >
        </Field.Root>
        {#if upiEnabled}
          <div class="grid gap-4 sm:grid-cols-2">
            <Field.Root required disabled={!can.saveUpi || busy}>
              <Field.Label>UPI ID</Field.Label>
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
              <Field.Label>Name shown in the UPI app</Field.Label>
              <Input maxlength={50} bind:value={merchant.value} onblur={merchant.blur} />
              <Field.Error message={merchant.error} />
            </Field.Root>
          </div>
        {/if}
      </section>
    {/if}

    <div class="border-t"></div>
    <section class="flex flex-col gap-4" aria-labelledby="pay-tax">
      <div class="flex items-center justify-between gap-3">
        <h3 id="pay-tax" class="text-sm font-semibold text-foreground">GST</h3>
        {#if savedNote(status.tax)}<span
            class="inline-flex items-center gap-1 text-xs font-medium text-success"
            ><CircleCheck class="size-3.5" aria-hidden="true" /> Saved</span
          >{/if}
      </div>
      {#if errors.tax}<Alert tone="destructive">{errors.tax}</Alert>{/if}
      <Field.Root orientation="horizontal" disabled={!can.saveTax || busy}>
        <Switch bind:checked={collectTax} />
        <Field.Label class="font-normal">Charge GST on bills</Field.Label>
      </Field.Root>
      {#if collectTax}
        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root>
            <Field.Label>Tax regime</Field.Label>
            <Input
              value={regime ? `${regime.name}` : 'India GST'}
              readonly
              aria-readonly="true"
              class="bg-muted/60"
            />
          </Field.Root>
          <Field.Root required disabled={!can.saveTax || busy}>
            <Field.Label>Default GST rate</Field.Label>
            <Select options={rateOptions} bind:value={rate} />
          </Field.Root>
          <Field.Root disabled={!can.saveTax || busy}>
            <Field.Label>{regime?.registrationLabel ?? 'GSTIN'}</Field.Label>
            <div class="flex gap-2">
              <Input
                autocapitalize="characters"
                spellcheck={false}
                maxlength={15}
                placeholder="29ABCDE1234F1Z5"
                class="font-medium tracking-wide uppercase"
                bind:value={gstin.value}
                bind:ref={gstin.ref}
                onblur={gstin.blur}
                oninput={() => (gstinCheck = null)}
              />
              <Button
                variant="outline"
                loading={checking}
                disabled={!gstin.value.trim()}
                onclick={checkGstin}>Check</Button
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
              <Field.Description>Optional. Printed on tax invoices.</Field.Description>
            {/if}
          </Field.Root>
          <Field.Root required disabled={!can.saveTax || busy}>
            <Field.Label>Place of supply</Field.Label>
            <Select
              options={stateOptions}
              placeholder="Choose a state…"
              bind:value={placeOfSupply}
            />
            <Field.Description>Decides CGST + SGST or IGST on each bill.</Field.Description>
          </Field.Root>
        </div>
        <div class="flex flex-col gap-1">
          <Field.Root orientation="horizontal" disabled={!can.saveTax || busy}>
            <Switch bind:checked={composition} />
            <Field.Label class="font-normal"
              >I'm registered under the composition scheme</Field.Label
            >
          </Field.Root>
          <Field.Root orientation="horizontal" disabled={!can.saveTax || busy}>
            <Switch bind:checked={eInvoice} />
            <Field.Label class="font-normal">Generate e-invoices</Field.Label>
          </Field.Root>
        </div>
      {/if}
      <p class="rounded-lg bg-muted px-3 py-2.5 text-sm text-muted-foreground">
        Tax is calculated by the server on every order: discounts first, then service charge, then
        tax. Service charge is set in Settings → Tax &amp; charges.
      </p>
    </section>
  </div>
{/if}
