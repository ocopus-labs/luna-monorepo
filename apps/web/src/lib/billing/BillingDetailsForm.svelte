<script lang="ts">
  import {
    billingKeys,
    fetchBillingDetails,
    saveBillingDetails,
    toPresentedError,
    type BillingDetails,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { GSTIN_PATTERN, INDIAN_STATES } from '@ocopus/domain';
  import { Alert, Button, ErrorState, Field, Input, Select, Skeleton, toast } from '@ocopus/ui';

  /**
   * The billing details on this business's subscription invoices
   * (platform-admin §3.7): legal name, GSTIN (optional; without one the
   * invoice is B2C), billing state (the place of supply) and pincode. Until
   * saved they are prefilled from the business's tax settings and address.
   * The server validates the GSTIN checksum; its field error lands on the
   * field.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
  }

  let { client, businessId }: Props = $props();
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

  type Key = 'legalName' | 'gstin' | 'stateCode' | 'pincode';
  let form = $state({ legalName: '', gstin: '', stateCode: '', pincode: '' });
  let seeded = $state<BillingDetails | null>(null);
  let errors = $state<Partial<Record<Key, string>>>({});
  let failure = $state<string | null>(null);
  let saving = $state(false);

  $effect(() => {
    const d = details.data;
    if (!d || d === seeded) return;
    seeded = d;
    form = {
      legalName: d.legalName ?? '',
      gstin: d.gstin ?? '',
      stateCode: d.stateCode ?? '',
      pincode: d.pincode ?? '',
    };
    errors = {};
  });

  const stateOptions = INDIAN_STATES.map((s) => ({
    value: s.gstCode,
    label: s.name,
    hint: `GST code ${s.gstCode}`,
  }));

  const dirty = $derived(
    !!seeded &&
      (seeded.prefilled ||
        form.legalName !== (seeded.legalName ?? '') ||
        form.gstin !== (seeded.gstin ?? '') ||
        form.stateCode !== (seeded.stateCode ?? '') ||
        form.pincode !== (seeded.pincode ?? '')),
  );

  function validate(): Partial<Record<Key, string>> {
    const e: Partial<Record<Key, string>> = {};
    const name = form.legalName.trim();
    if (name && name.length < 2) e.legalName = 'Enter the name on your GST registration or PAN.';
    const gstin = form.gstin.trim().toUpperCase();
    if (gstin && !GSTIN_PATTERN.test(gstin)) {
      e.gstin = 'A GSTIN is 15 characters, like 27AAPFU0939F1ZV.';
    } else if (gstin && form.stateCode && gstin.slice(0, 2) !== form.stateCode) {
      e.gstin = 'This GSTIN is registered in another state than the billing state.';
    }
    if (form.pincode && !/^[1-9]\d{5}$/.test(form.pincode.trim())) {
      e.pincode = 'A pincode is six digits.';
    }
    return e;
  }

  const FIELD_KEYS: readonly Key[] = ['legalName', 'gstin', 'stateCode', 'pincode'];

  async function save(event: SubmitEvent) {
    event.preventDefault();
    failure = null;
    errors = validate();
    if (Object.keys(errors).length > 0) return;
    saving = true;
    try {
      const saved = await saveBillingDetails(client, businessId, {
        legalName: form.legalName.trim() || null,
        gstin: form.gstin.trim().toUpperCase() || null,
        stateCode: form.stateCode || null,
        pincode: form.pincode.trim() || null,
      });
      queryClient.setQueryData(billingKeys.details(businessId), saved);
      toast.success('Billing details saved', {
        description: 'They go on this business’s next invoice.',
      });
    } catch (error) {
      const presented = toPresentedError(error);
      const field = (presented.details as { field?: string } | undefined)?.field;
      if (
        presented.code === 'BILLING_DETAILS_INVALID' &&
        field &&
        FIELD_KEYS.includes(field as Key)
      ) {
        errors = { [field as Key]: presented.message };
      } else {
        failure = presented.message;
      }
    } finally {
      saving = false;
    }
  }
</script>

{#if section.current.status === 'loading'}
  <div class="flex max-w-md flex-col gap-5" aria-busy="true" aria-label="Loading billing details">
    {#each [0, 1, 2, 3] as i (i)}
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
  <form class="flex max-w-md flex-col gap-5" onsubmit={save} novalidate>
    {#if seeded.prefilled}
      <Alert tone="info">
        Filled in from this business’s tax settings and address. Check them, then save.
      </Alert>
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
        >Optional. Without one the invoice is for a consumer (B2C).</Field.Description
      >
      <Field.Error message={errors.gstin} />
    </Field.Root>
    <Field.Root>
      <Field.Label>Billing state</Field.Label>
      <Select options={stateOptions} placeholder="Choose a state…" bind:value={form.stateCode} />
      <Field.Description>The place of supply on the invoice.</Field.Description>
      <Field.Error message={errors.stateCode} />
    </Field.Root>
    <Field.Root>
      <Field.Label>Pincode</Field.Label>
      <Input
        bind:value={form.pincode}
        inputmode="numeric"
        autocomplete="postal-code"
        maxlength={6}
        class="max-w-40"
      />
      <Field.Error message={errors.pincode} />
    </Field.Root>
    <div>
      <Button type="submit" loading={saving} disabled={!dirty}>Save billing details</Button>
    </div>
  </form>
{/if}
