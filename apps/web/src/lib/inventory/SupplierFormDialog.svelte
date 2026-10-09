<script lang="ts">
  import {
    ApiError,
    createSupplier,
    invalidatePurchasing,
    toPresentedError,
    updateSupplier,
    type PolicyClient,
    type Supplier,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { GSTIN_PATTERN, SUPPLIER_LIMITS } from '@ocopus/domain';
  import { Alert, Button, Checkbox, Dialog, Field, Input, Textarea, toast } from '@ocopus/ui';
  import { CATEGORY_OPTIONS } from './format';

  /**
   * Create or edit a supplier (PRD 09 INV-FR-18): one schema for both, name
   * unique per business (409 on the name field), GSTIN uppercased and
   * shape-checked here, checksum-checked by the server. On edit, a cleared
   * field is sent as null.
   */
  interface Props {
    open: boolean;
    businessId: string;
    client: PolicyClient;
    /** Edit this one; omit to create. */
    supplier?: Supplier | null;
    /** Prefill the name (the PO picker's typed text). */
    initialName?: string;
    onSaved?: (s: Supplier) => void;
  }
  let {
    open = $bindable(false),
    businessId,
    client,
    supplier = null,
    initialName = '',
    onSaved,
  }: Props = $props();
  const queryClient = useQueryClient();

  let name = $state('');
  let contactPerson = $state('');
  let phone = $state('');
  let email = $state('');
  let address = $state('');
  let categories = $state<string[]>([]);
  let paymentTerms = $state('');
  let taxId = $state('');
  let notes = $state('');
  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let nameTaken = $state<string | null>(null);
  let taxServerError = $state<string | null>(null);

  $effect(() => {
    if (!open) return;
    name = supplier?.name ?? initialName;
    contactPerson = supplier?.contactPerson ?? '';
    phone = supplier?.phone ?? '';
    email = supplier?.email ?? '';
    address = supplier?.address ?? '';
    categories = [...(supplier?.categories ?? [])];
    paymentTerms = supplier?.paymentTerms ?? '';
    taxId = supplier?.taxId ?? '';
    notes = supplier?.notes ?? '';
    touched = false;
    error = null;
    nameTaken = null;
    taxServerError = null;
  });

  const nameError = $derived(
    nameTaken ?? (touched && !name.trim() ? 'Enter the supplier’s name.' : null),
  );
  const emailError = $derived(
    touched && email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
      ? 'Enter an email like orders@supplier.in.'
      : null,
  );
  const taxError = $derived(
    taxServerError ??
      (touched && taxId.trim() && !GSTIN_PATTERN.test(taxId.trim().toUpperCase())
        ? 'Enter a valid 15-character GSTIN.'
        : null),
  );

  const clean = (v: string) => (v.trim() === '' ? null : v.trim());

  function toggle(c: string, on: boolean) {
    categories = on ? [...new Set([...categories, c])] : categories.filter((x) => x !== c);
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (nameError || emailError || taxError || busy) return;
    busy = true;
    error = null;
    const body = {
      name: name.trim(),
      contactPerson: clean(contactPerson),
      phone: clean(phone),
      email: clean(email),
      address: clean(address),
      categories,
      paymentTerms: clean(paymentTerms),
      taxId: clean(taxId)?.toUpperCase() ?? null,
      notes: clean(notes),
    };
    try {
      const saved = supplier
        ? await updateSupplier(client, businessId, supplier.id, body)
        : await createSupplier(client, businessId, body);
      await invalidatePurchasing(queryClient, businessId);
      open = false;
      toast.success(supplier ? `${saved.name} saved` : `${saved.name} added`);
      onSaved?.(saved);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SUPPLIER_NAME_TAKEN') {
        nameTaken = `A supplier named ${name.trim()} already exists.`;
      } else if (e instanceof ApiError && e.code === 'TAX_REGISTRATION_INVALID') {
        taxServerError = 'Enter a valid 15-character GSTIN.';
      } else {
        error = toPresentedError(e).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      <Dialog.Header>
        <Dialog.Title>{supplier ? `Edit ${supplier.name}` : 'New supplier'}</Dialog.Title>
        <Dialog.Description>Who you buy from, and how to reach them.</Dialog.Description>
      </Dialog.Header>

      <Field.Root invalid={!!nameError} required>
        <Field.Label>Name</Field.Label>
        <Input
          bind:value={() => name, (v) => ((name = v), (nameTaken = null))}
          maxlength={SUPPLIER_LIMITS.name}
          autocomplete="organization"
        />
        <Field.Error message={nameError ?? undefined} />
      </Field.Root>

      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root>
          <Field.Label>Contact person</Field.Label>
          <Input
            bind:value={contactPerson}
            maxlength={SUPPLIER_LIMITS.contactPerson}
            autocomplete="name"
          />
        </Field.Root>
        <Field.Root>
          <Field.Label>Phone</Field.Label>
          <Input
            bind:value={phone}
            type="tel"
            maxlength={SUPPLIER_LIMITS.phone}
            autocomplete="tel"
          />
        </Field.Root>
      </div>
      <Field.Root invalid={!!emailError}>
        <Field.Label>Email</Field.Label>
        <Input bind:value={email} type="email" maxlength={SUPPLIER_LIMITS.email} />
        <Field.Error message={emailError ?? undefined} />
      </Field.Root>
      <Field.Root>
        <Field.Label>Address</Field.Label>
        <Textarea bind:value={address} rows={2} maxlength={SUPPLIER_LIMITS.address} />
      </Field.Root>

      <fieldset class="flex flex-col gap-3">
        <legend class="mb-2 text-sm font-medium text-foreground">What they supply</legend>
        <div class="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3">
          {#each CATEGORY_OPTIONS as c (c.value)}
            <Field.Root orientation="horizontal" class="min-h-11 items-center gap-2.5">
              <Checkbox
                checked={categories.includes(c.value)}
                onCheckedChange={(v) => toggle(c.value, v === true)}
              />
              <Field.Label class="font-normal">{c.label}</Field.Label>
            </Field.Root>
          {/each}
        </div>
      </fieldset>

      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root>
          <Field.Label>Payment terms</Field.Label>
          <Input
            bind:value={paymentTerms}
            maxlength={SUPPLIER_LIMITS.paymentTerms}
            placeholder="Net 15"
          />
        </Field.Root>
        <Field.Root invalid={!!taxError}>
          <Field.Label>GSTIN</Field.Label>
          <Input
            bind:value={
              () => taxId, (v) => ((taxId = v.toUpperCase()), (taxServerError = null))
            }
            maxlength={15}
            autocomplete="off"
            class="font-mono uppercase"
          />
          <Field.Error message={taxError ?? undefined} />
        </Field.Root>
      </div>
      <Field.Root>
        <Field.Label>Notes</Field.Label>
        <Textarea bind:value={notes} rows={2} maxlength={SUPPLIER_LIMITS.notes} />
      </Field.Root>

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
        <Button type="submit" disabled={busy}
          >{busy ? 'Saving…' : supplier ? 'Save supplier' : 'Add supplier'}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
