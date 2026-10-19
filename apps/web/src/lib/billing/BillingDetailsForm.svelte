<script lang="ts">
  import {
    billingDetailsBody,
    billingKeys,
    fetchBillingDetails,
    saveBillingDetails,
    toPresentedError,
    validateBillingDetailsForm,
    type BillingDetails,
    type BillingDetailsField,
    type BillingDetailsFormValues,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { INDIAN_STATES } from '@ocopus/domain/browser';
  import { Alert, Button, ErrorState, Field, Input, Select, Skeleton, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The buyer on this business's GST tax invoices from ocopus (Razorpay brief
   * §8.2, BE-INV-12, WEB-RZP-05): legal name, GSTIN, state, address and
   * pincode. The state is required (it is the place of supply without a
   * GSTIN). A GSTIN is optional (the invoice is then B2C); with one, the
   * state must be the GSTIN's and the address goes on the invoice. Until
   * saved they are prefilled from the business's tax settings and address.
   * The server checks the GSTIN checksum; its field error lands on the field.
   * Changes apply to future invoices only.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    /** Shown but not saveable (e.g. the business is inactive). */
    readOnly?: boolean;
  }

  let { client, businessId, readOnly = false }: Props = $props();
  const queryClient = useQueryClient();

  const details = createQuery(() => ({
    queryKey: billingKeys.details(businessId),
    queryFn: () => fetchBillingDetails(client, businessId),
    staleTime: 0,
  }));
  const section = sectionState(
    () => details,
    () => ({ isEmpty: () => false }),
  );

  const EMPTY: BillingDetailsFormValues = {
    legalName: '',
    gstin: '',
    stateCode: '',
    addressLine1: '',
    city: '',
    pincode: '',
  };
  let form = $state<BillingDetailsFormValues>({ ...EMPTY });
  // Raw: compared by identity with the query data (a proxy never equals it).
  let seeded = $state.raw<BillingDetails | null>(null);
  let errors = $state<Partial<Record<BillingDetailsField, string>>>({});
  let failure = $state<string | null>(null);
  let saving = $state(false);

  const fromDetails = (d: BillingDetails): BillingDetailsFormValues => ({
    legalName: d.legalName ?? '',
    gstin: d.gstin ?? '',
    stateCode: d.stateCode ?? '',
    addressLine1: d.addressLine1 ?? '',
    city: d.city ?? '',
    pincode: d.pincode ?? '',
  });

  $effect(() => {
    const d = details.data;
    if (!d || d === seeded) return;
    seeded = d;
    form = fromDetails(d);
    errors = {};
  });

  const stateOptions = $derived(
    INDIAN_STATES.map((s) => ({
      value: s.gstCode,
      label: s.name,
      hint: m.billing_details_gst_code({ code: s.gstCode }),
    })),
  );

  const FIELDS: readonly BillingDetailsField[] = [
    'legalName',
    'gstin',
    'stateCode',
    'addressLine1',
    'city',
    'pincode',
  ];

  const dirty = $derived.by(() => {
    if (!seeded) return false;
    if (seeded.prefilled) return true;
    const saved = fromDetails(seeded);
    return FIELDS.some((k) => form[k] !== saved[k]);
  });
  const b2b = $derived(form.gstin.trim().length > 0);

  async function save(event: SubmitEvent) {
    event.preventDefault();
    failure = null;
    errors = validateBillingDetailsForm(form);
    if (Object.keys(errors).length > 0) return;
    saving = true;
    try {
      const saved = await saveBillingDetails(client, businessId, billingDetailsBody(form));
      queryClient.setQueryData(billingKeys.details(businessId), saved);
      toast.success(m.billing_details_saved(), {
        description: m.billing_details_saved_desc(),
      });
    } catch (error) {
      const presented = toPresentedError(error);
      const field = (presented.details as { field?: string } | undefined)?.field;
      if (presented.code === 'NOT_BILLING_PAYER') {
        failure = m.billing_details_not_payer();
      } else if (
        presented.code === 'BILLING_DETAILS_INVALID' &&
        field &&
        FIELDS.includes(field as BillingDetailsField)
      ) {
        errors = { [field as BillingDetailsField]: presented.message };
      } else {
        failure = presented.message;
      }
    } finally {
      saving = false;
    }
  }
</script>

{#if section.current.status === 'loading'}
  <div
    class="flex max-w-xl flex-col gap-5"
    aria-busy="true"
    aria-label={m.billing_details_loading()}
  >
    {#each [0, 1, 2, 3, 4] as i (i)}
      <div class="flex flex-col gap-2">
        <Skeleton class="h-4 w-28" /><Skeleton class="h-11 w-full rounded-lg" />
      </div>
    {/each}
  </div>
{:else if section.current.status === 'error'}
  <ErrorState
    level={3}
    title={m.billing_details_error()}
    message={m.billing_details_error_msg({ message: section.current.error.message })}
    onRetry={() => details.refetch()}
    retrying={details.isFetching}
    class="items-start text-left"
  />
{:else if seeded}
  <form class="flex max-w-xl flex-col gap-5" onsubmit={save} novalidate>
    <fieldset class="contents" disabled={readOnly}>
      {#if seeded.prefilled}
        <Alert tone="info">
          {m.billing_details_prefilled()}
        </Alert>
      {/if}
      {#if readOnly}
        <Alert tone="info">{m.billing_details_read_only()}</Alert>
      {/if}
      {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}
      <Field.Root>
        <Field.Label>{m.billing_details_legal_name()}</Field.Label>
        <Input bind:value={form.legalName} autocomplete="organization" maxlength={120} />
        <Field.Description>{m.billing_details_legal_name_desc()}</Field.Description>
        <Field.Error message={errors.legalName} />
      </Field.Root>
      <Field.Root>
        <!-- i18n-ignore-start -->
        <Field.Label>GSTIN</Field.Label>
        <!-- i18n-ignore-end -->
        <Input
          bind:value={form.gstin}
          maxlength={15}
          autocapitalize="characters"
          spellcheck={false}
          class="uppercase"
        />
        <Field.Description>{m.billing_details_gstin_desc()}</Field.Description>
        <Field.Error message={errors.gstin} />
      </Field.Root>
      <Field.Root required>
        <Field.Label>{m.billing_details_state()}</Field.Label>
        <Select
          options={stateOptions}
          placeholder={m.billing_details_state_placeholder()}
          bind:value={form.stateCode}
        />
        <Field.Description
          >{b2b ? m.billing_details_state_b2b() : m.billing_details_state_b2c()}</Field.Description
        >
        <Field.Error message={errors.stateCode} />
      </Field.Root>
      <Field.Root required={b2b}>
        <Field.Label>{m.billing_details_address()}</Field.Label>
        <Input
          bind:value={form.addressLine1}
          autocomplete="address-line1"
          maxlength={200}
          placeholder={m.billing_details_address_placeholder()}
        />
        {#if b2b}<Field.Description>{m.billing_details_address_desc()}</Field.Description>{/if}
        <Field.Error message={errors.addressLine1} />
      </Field.Root>
      <div class="grid gap-5 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <Field.Root required={b2b}>
          <Field.Label>{m.billing_details_city()}</Field.Label>
          <Input bind:value={form.city} autocomplete="address-level2" maxlength={80} />
          <Field.Error message={errors.city} />
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.billing_details_pincode()}</Field.Label>
          <Input
            bind:value={form.pincode}
            inputmode="numeric"
            autocomplete="postal-code"
            maxlength={6}
          />
          <Field.Error message={errors.pincode} />
        </Field.Root>
      </div>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-5">
        <Button type="submit" loading={saving} disabled={!dirty || readOnly}
          >{m.billing_details_save()}</Button
        >
        <p class="text-sm text-muted-foreground">
          {m.billing_details_future()}
        </p>
      </div>
    </fieldset>
  </form>
{/if}
