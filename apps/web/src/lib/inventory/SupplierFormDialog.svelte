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
  import { GSTIN_PATTERN, SUPPLIER_LIMITS } from '@ocopus/domain/browser';
  import { Alert, Button, Checkbox, Dialog, Field, Input, Textarea, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { categoryOptions } from './format';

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
    nameTaken ?? (touched && !name.trim() ? m.inv_supplier_err_name() : null),
  );
  const emailError = $derived(
    touched && email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
      ? m.inv_supplier_err_email()
      : null,
  );
  const taxError = $derived(
    taxServerError ??
      (touched && taxId.trim() && !GSTIN_PATTERN.test(taxId.trim().toUpperCase())
        ? m.inv_supplier_err_gstin()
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
      toast.success(
        supplier
          ? m.inv_toast_saved({ name: saved.name })
          : m.inv_toast_added({ name: saved.name }),
      );
      onSaved?.(saved);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SUPPLIER_NAME_TAKEN') {
        nameTaken = m.inv_supplier_name_taken({ name: name.trim() });
      } else if (e instanceof ApiError && e.code === 'TAX_REGISTRATION_INVALID') {
        taxServerError = m.inv_supplier_err_gstin();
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
        <Dialog.Title
          >{supplier
            ? m.inv_edit_name({ name: supplier.name })
            : m.inv_new_supplier()}</Dialog.Title
        >
        <Dialog.Description>{m.inv_supplier_form_lead()}</Dialog.Description>
      </Dialog.Header>

      <Field.Root invalid={!!nameError} required>
        <Field.Label>{m.common_name()}</Field.Label>
        <Input
          bind:value={() => name, (v) => ((name = v), (nameTaken = null))}
          maxlength={SUPPLIER_LIMITS.name}
          autocomplete="organization"
        />
        <Field.Error message={nameError ?? undefined} />
      </Field.Root>

      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root>
          <Field.Label>{m.inv_contact_person()}</Field.Label>
          <Input
            bind:value={contactPerson}
            maxlength={SUPPLIER_LIMITS.contactPerson}
            autocomplete="name"
          />
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.common_phone()}</Field.Label>
          <Input
            bind:value={phone}
            type="tel"
            maxlength={SUPPLIER_LIMITS.phone}
            autocomplete="tel"
          />
        </Field.Root>
      </div>
      <Field.Root invalid={!!emailError}>
        <Field.Label>{m.inv_email()}</Field.Label>
        <Input bind:value={email} type="email" maxlength={SUPPLIER_LIMITS.email} />
        <Field.Error message={emailError ?? undefined} />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.inv_address()}</Field.Label>
        <Textarea bind:value={address} rows={2} maxlength={SUPPLIER_LIMITS.address} />
      </Field.Root>

      <fieldset class="flex flex-col gap-3">
        <legend class="mb-2 text-sm font-medium text-foreground">{m.inv_supplier_what()}</legend>
        <div class="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3">
          {#each categoryOptions() as c (c.value)}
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
          <Field.Label>{m.inv_payment_terms()}</Field.Label>
          <Input
            bind:value={paymentTerms}
            maxlength={SUPPLIER_LIMITS.paymentTerms}
            placeholder={m.inv_payment_terms_placeholder()}
          />
        </Field.Root>
        <Field.Root invalid={!!taxError}>
          <Field.Label>{m.inv_gstin()}</Field.Label>
          <Input
            bind:value={() => taxId, (v) => ((taxId = v.toUpperCase()), (taxServerError = null))}
            maxlength={15}
            autocomplete="off"
            class="font-mono uppercase"
          />
          <Field.Error message={taxError ?? undefined} />
        </Field.Root>
      </div>
      <Field.Root>
        <Field.Label>{m.inv_notes()}</Field.Label>
        <Textarea bind:value={notes} rows={2} maxlength={SUPPLIER_LIMITS.notes} />
      </Field.Root>

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
        <Button type="submit" loading={busy}
          >{supplier ? m.inv_save_supplier() : m.inv_add_supplier()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
