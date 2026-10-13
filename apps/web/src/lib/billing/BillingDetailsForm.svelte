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

  const stateOptions = INDIAN_STATES.map((s) => ({
    value: s.gstCode,
    label: s.name,
    hint: `GST code ${s.gstCode}`,
  }));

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
      toast.success('Billing details saved', {
        description: 'They go on this business’s next invoice. Past invoices don’t change.',
      });
    } catch (error) {
      const presented = toPresentedError(error);
      const field = (presented.details as { field?: string } | undefined)?.field;
      if (presented.code === 'NOT_BILLING_PAYER') {
        failure =
          'Only the person who pays for this plan can change its billing details. Ask them to update them.';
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
  <div class="flex max-w-xl flex-col gap-5" aria-busy="true" aria-label="Loading billing details">
    {#each [0, 1, 2, 3, 4] as i (i)}
      <div class="flex flex-col gap-2">
        <Skeleton class="h-4 w-28" /><Skeleton class="h-11 w-full rounded-lg" />
      </div>
    {/each}
  </div>
{:else if section.current.status === 'error'}
  <ErrorState
    level={3}
    title="Couldn’t load the billing details"
    message="{section.current.error.message} Saving is off until they load."
    onRetry={() => details.refetch()}
    retrying={details.isFetching}
    class="items-start text-left"
  />
{:else if seeded}
  <form class="flex max-w-xl flex-col gap-5" onsubmit={save} novalidate>
    <fieldset class="contents" disabled={readOnly}>
      {#if seeded.prefilled}
        <Alert tone="info">
          Filled in from this business’s tax settings and address. Check them, then save.
        </Alert>
      {/if}
      {#if readOnly}
        <Alert tone="info">These details can’t be changed while this business is inactive.</Alert>
      {/if}
      {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}
      <Field.Root>
        <Field.Label>Legal name</Field.Label>
        <Input bind:value={form.legalName} autocomplete="organization" maxlength={120} />
        <Field.Description>As on your GST registration or PAN.</Field.Description>
        <Field.Error message={errors.legalName} />
      </Field.Root>
      <Field.Root>
        <Field.Label>GSTIN</Field.Label>
        <Input
          bind:value={form.gstin}
          maxlength={15}
          autocapitalize="characters"
          spellcheck={false}
          class="uppercase"
        />
        <Field.Description
          >Optional. With one you can claim the GST as input credit; without one the invoice is for
          a consumer (B2C).</Field.Description
        >
        <Field.Error message={errors.gstin} />
      </Field.Root>
      <Field.Root required>
        <Field.Label>State</Field.Label>
        <Select options={stateOptions} placeholder="Choose a state…" bind:value={form.stateCode} />
        <Field.Description
          >{b2b
            ? 'Must be the state your GSTIN is registered in.'
            : 'The place of supply on the invoice.'}</Field.Description
        >
        <Field.Error message={errors.stateCode} />
      </Field.Root>
      <Field.Root required={b2b}>
        <Field.Label>Address</Field.Label>
        <Input
          bind:value={form.addressLine1}
          autocomplete="address-line1"
          maxlength={200}
          placeholder="Building, street, area"
        />
        {#if b2b}<Field.Description>As on the GST registration.</Field.Description>{/if}
        <Field.Error message={errors.addressLine1} />
      </Field.Root>
      <div class="grid gap-5 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <Field.Root required={b2b}>
          <Field.Label>City</Field.Label>
          <Input bind:value={form.city} autocomplete="address-level2" maxlength={80} />
          <Field.Error message={errors.city} />
        </Field.Root>
        <Field.Root>
          <Field.Label>Pincode</Field.Label>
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
          >Save billing details</Button
        >
        <p class="text-sm text-muted-foreground">
          Changes apply to future invoices. Issued invoices keep the details they were issued with.
        </p>
      </div>
    </fieldset>
  </form>
{/if}
