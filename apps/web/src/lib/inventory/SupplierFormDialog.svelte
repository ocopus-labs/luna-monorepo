<script lang="ts">
  import {
    ApiError,
    createSupplier,
    invalidatePurchasing,
    toPresentedError,
    updateSupplier,
    type BrandSupplier,
    type PolicyClient,
    type Supplier,
    type UpdateSupplierInput,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import {
    BANK_ACCOUNT_NUMBER_PATTERN,
    GSTIN_PATTERN,
    IFSC_PATTERN,
    INDIAN_STATES,
    PAN_PATTERN,
    PINCODE_PATTERN,
    SUPPLIER_CODE_PATTERN,
    SUPPLIER_LIMITS,
    gstinParts,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Checkbox,
    Dialog,
    Field,
    Input,
    MoneyInput,
    Select,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';
  import { categoryOptions } from './format';

  /**
   * Create or edit a supplier (PRD 09 INV-FR-18; RX-02 supplier v2): one
   * schema for both, name and code unique per business (409 on the field),
   * GSTIN uppercased and shape-checked here, checksum-checked by the server.
   * With a GSTIN the state and PAN are taken from it (shown, not typed). Bank
   * details are write-only here: an edit shows the last 4 digits and offers
   * Replace or Remove; the server seals them. On edit, a cleared field is sent
   * as null.
   *
   * RX-51: a supplier linked to the brand's supplier master (`brandManaged`)
   * shows head office's details read-only; only notes and the opening
   * balance are sent. HQ › Suppliers reuses the form through `save` (no
   * opening balance: payables are each outlet's).
   */
  interface Props {
    open: boolean;
    businessId?: string;
    client: PolicyClient;
    /** Business currency, for the opening balance. */
    currency?: string;
    /** Edit this one; omit to create. */
    supplier?: Supplier | BrandSupplier | null;
    /** Prefill the name (the PO picker's typed text). */
    initialName?: string;
    /** RX-51: the brand's details are read-only here (notes and opening stay). */
    brandManaged?: boolean;
    /** RX-51 HQ: no opening balance on the form. */
    hideOpening?: boolean;
    /** RX-51 HQ: save somewhere else (the caller refreshes its own lists). */
    save?: (body: UpdateSupplierInput) => Promise<{ id: string; name: string }>;
    onSaved?: (s: { id: string; name: string }) => void;
  }
  let {
    open = $bindable(false),
    businessId = '',
    client,
    currency = 'INR',
    supplier = null,
    initialName = '',
    brandManaged = false,
    hideOpening = false,
    save,
    onSaved,
  }: Props = $props();
  const openingOf = (s: Supplier | BrandSupplier | null) =>
    s && 'openingBalance' in s ? s : null;
  /** The brand's details shown read-only on a linked supplier. */
  const managedRows = $derived(
    supplier
      ? [
          { label: m.common_name(), value: supplier.name },
          { label: m.inv_supplier_code(), value: supplier.code },
          { label: m.inv_gstin(), value: supplier.taxId },
          { label: m.inv_pan(), value: supplier.pan },
          { label: m.inv_contact_person(), value: supplier.contactPerson },
          { label: m.common_phone(), value: supplier.phone },
          { label: m.inv_email(), value: supplier.email },
          { label: m.inv_city(), value: supplier.city },
          {
            label: m.inv_credit_days(),
            value: supplier.creditDays != null ? String(supplier.creditDays) : null,
          },
          { label: m.inv_payment_terms(), value: supplier.paymentTerms },
          {
            label: m.inv_bank_details(),
            value: supplier.bankAccountLast4
              ? m.inv_bank_ending({ last4: supplier.bankAccountLast4 })
              : null,
          },
        ]
      : [],
  );
  const queryClient = useQueryClient();

  let name = $state('');
  let code = $state('');
  let contactPerson = $state('');
  let phone = $state('');
  let email = $state('');
  let address = $state('');
  let city = $state('');
  let pincode = $state('');
  let stateCode = $state('');
  let categories = $state<string[]>([]);
  let paymentTerms = $state('');
  let creditDays = $state('');
  let taxId = $state('');
  let pan = $state('');
  /** keep: leave the saved bank details; edit: type new ones; remove: clear. */
  let bankMode = $state<'keep' | 'edit' | 'remove'>('edit');
  let bankHolder = $state('');
  let bankAccount = $state('');
  let bankIfsc = $state('');
  let openingBalance = $state('');
  let openingBalanceOn = $state('');
  let notes = $state('');
  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let nameTaken = $state<string | null>(null);
  let codeTaken = $state<string | null>(null);
  let taxServerError = $state<string | null>(null);
  let stateServerError = $state<string | null>(null);
  let panServerError = $state<string | null>(null);

  $effect(() => {
    if (!open) return;
    name = supplier?.name ?? initialName;
    code = supplier?.code ?? '';
    contactPerson = supplier?.contactPerson ?? '';
    phone = supplier?.phone ?? '';
    email = supplier?.email ?? '';
    address = supplier?.address ?? '';
    city = supplier?.city ?? '';
    pincode = supplier?.pincode ?? '';
    stateCode = supplier?.stateCode ?? '';
    categories = [...(supplier?.categories ?? [])];
    paymentTerms = supplier?.paymentTerms ?? '';
    creditDays = supplier?.creditDays != null ? String(supplier.creditDays) : '';
    taxId = supplier?.taxId ?? '';
    pan = supplier?.pan ?? '';
    bankMode = supplier?.bankAccountLast4 ? 'keep' : 'edit';
    bankHolder = '';
    bankAccount = '';
    bankIfsc = '';
    const o = openingOf(supplier);
    openingBalance = o?.openingBalance && Number(o.openingBalance) !== 0 ? o.openingBalance : '';
    openingBalanceOn = o?.openingBalanceOn ?? '';
    notes = supplier?.notes ?? '';
    touched = false;
    error = null;
    nameTaken = null;
    codeTaken = null;
    taxServerError = null;
    stateServerError = null;
    panServerError = null;
  });

  /** State and PAN come from a well-formed GSTIN. */
  const fromGstin = $derived(gstinParts(taxId));
  const stateOptions = $derived(
    INDIAN_STATES.map((s) => ({ value: s.gstCode, label: `${s.name} (${s.gstCode})` })),
  );

  const nameError = $derived(
    nameTaken ?? (touched && !name.trim() ? m.inv_supplier_err_name() : null),
  );
  const codeError = $derived(
    codeTaken ??
      (touched && code.trim() && !SUPPLIER_CODE_PATTERN.test(code.trim().toUpperCase())
        ? m.inv_supplier_err_code()
        : null),
  );
  const emailError = $derived(
    touched && email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
      ? m.inv_supplier_err_email()
      : null,
  );
  const pincodeError = $derived(
    touched && pincode.trim() && !PINCODE_PATTERN.test(pincode.trim())
      ? m.inv_supplier_err_pincode()
      : null,
  );
  const taxError = $derived(
    taxServerError ??
      (touched && taxId.trim() && !GSTIN_PATTERN.test(taxId.trim().toUpperCase())
        ? m.inv_supplier_err_gstin()
        : null),
  );
  const panError = $derived(
    panServerError ??
      (touched && !fromGstin && pan.trim() && !PAN_PATTERN.test(pan.trim().toUpperCase())
        ? m.inv_supplier_err_pan()
        : null),
  );
  const creditDaysError = $derived.by(() => {
    if (!touched || creditDays.trim() === '') return null;
    const n = Number(creditDays);
    return Number.isInteger(n) && n >= 0 && n <= SUPPLIER_LIMITS.creditDaysMax
      ? null
      : m.inv_supplier_err_credit_days();
  });
  const bankTyped = $derived(
    bankMode === 'edit' && !!(bankHolder.trim() || bankAccount.trim() || bankIfsc.trim()),
  );
  const accountDigits = $derived(bankAccount.replace(/[\s-]/g, ''));
  const bankAccountError = $derived(
    touched && bankTyped && !BANK_ACCOUNT_NUMBER_PATTERN.test(accountDigits)
      ? m.inv_supplier_err_bank_account()
      : null,
  );
  const bankIfscError = $derived(
    touched && bankTyped && !IFSC_PATTERN.test(bankIfsc.trim().toUpperCase())
      ? m.inv_supplier_err_ifsc()
      : null,
  );

  const clean = (v: string) => (v.trim() === '' ? null : v.trim());

  /** The typed opening balance as a number (blank = 0); NaN for a stray "-". */
  const openingAmount = $derived(openingBalance.trim() === '' ? 0 : Number(openingBalance));
  const initialOpening = $derived(Number(openingOf(supplier)?.openingBalance ?? 0));
  const openingError = $derived(
    touched && !Number.isFinite(openingAmount) ? m.inv_supplier_err_opening() : null,
  );

  function toggle(c: string, on: boolean) {
    categories = on ? [...new Set([...categories, c])] : categories.filter((x) => x !== c);
  }

  function bankBody(): UpdateSupplierInput['bank'] | undefined {
    if (bankMode === 'keep') return undefined;
    if (bankMode === 'remove') return null;
    if (!bankTyped) return supplier?.bankAccountLast4 ? undefined : null;
    return {
      holder: clean(bankHolder),
      accountNumber: accountDigits,
      ifsc: bankIfsc.trim().toUpperCase(),
    };
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    const managedInvalid =
      !brandManaged &&
      !!(
        nameError ||
        codeError ||
        emailError ||
        pincodeError ||
        taxError ||
        panError ||
        creditDaysError ||
        bankAccountError ||
        bankIfscError
      );
    if (managedInvalid || openingError || busy) return;
    busy = true;
    error = null;
    const bank = bankBody();
    const opening = hideOpening
      ? {}
      : {
          // Sent only when it changed (the server keeps the stamped currency).
          ...(openingAmount !== initialOpening && { openingBalance: openingAmount }),
          openingBalanceOn: clean(openingBalanceOn),
        };
    const full = {
      name: name.trim(),
      code: clean(code)?.toUpperCase() ?? null,
      contactPerson: clean(contactPerson),
      phone: clean(phone),
      email: clean(email),
      address: clean(address),
      city: clean(city),
      pincode: clean(pincode),
      // With a GSTIN the server takes state and PAN from it.
      stateCode: fromGstin ? null : clean(stateCode),
      pan: fromGstin ? null : (clean(pan)?.toUpperCase() ?? null),
      categories,
      paymentTerms: clean(paymentTerms),
      creditDays: creditDays.trim() === '' ? null : Number(creditDays),
      taxId: clean(taxId)?.toUpperCase() ?? null,
      ...(bank !== undefined && { bank }),
      ...opening,
      notes: clean(notes),
    };
    // RX-51: a linked supplier sends only what the outlet keeps.
    const body: UpdateSupplierInput = brandManaged ? { ...opening, notes: clean(notes) } : full;
    try {
      const saved = save
        ? await save(body)
        : supplier
          ? await updateSupplier(client, businessId, supplier.id, body)
          : await createSupplier(client, businessId, full);
      if (!save) await invalidatePurchasing(queryClient, businessId);
      open = false;
      toast.success(
        supplier
          ? m.inv_toast_saved({ name: saved.name })
          : m.inv_toast_added({ name: saved.name }),
      );
      onSaved?.(saved);
    } catch (e) {
      const c = e instanceof ApiError ? e.code : null;
      if (c === 'SUPPLIER_NAME_TAKEN') {
        nameTaken = m.inv_supplier_name_taken({ name: name.trim() });
      } else if (c === 'SUPPLIER_CODE_TAKEN') {
        codeTaken = m.inv_supplier_code_taken({ code: code.trim().toUpperCase() });
      } else if (c === 'TAX_REGISTRATION_INVALID') {
        taxServerError = m.inv_supplier_err_gstin();
      } else if (c === 'SUPPLIER_STATE_MISMATCH' || c === 'SUPPLIER_STATE_INVALID') {
        stateServerError =
          c === 'SUPPLIER_STATE_MISMATCH'
            ? m.inv_supplier_err_state_mismatch()
            : m.inv_state_pick();
      } else if (c === 'SUPPLIER_PAN_MISMATCH') {
        panServerError = m.inv_supplier_err_pan_mismatch();
      } else {
        error = toPresentedError(e).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      <Dialog.Header>
        <Dialog.Title
          >{supplier
            ? m.inv_edit_name({ name: supplier.name })
            : m.inv_new_supplier()}</Dialog.Title
        >
        <Dialog.Description>{m.inv_supplier_form_lead()}</Dialog.Description>
      </Dialog.Header>

      {#if brandManaged && supplier}
        <div data-testid="supplier-brand-managed">
          <Alert tone="info">{m.inv_supplier_brand_managed()}</Alert>
        </div>
        <dl class="flex flex-col divide-y border-y text-sm">
          {#each managedRows as row (row.label)}
            <div class="grid grid-cols-[10rem_1fr] gap-3 py-2">
              <dt class="text-muted-foreground">{row.label}</dt>
              <dd class="text-foreground">{row.value || '—'}</dd>
            </div>
          {/each}
        </dl>
      {:else}
      <div class="grid gap-5 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Field.Root invalid={!!nameError} required>
          <Field.Label>{m.common_name()}</Field.Label>
          <Input
            bind:value={() => name, (v) => ((name = v), (nameTaken = null))}
            maxlength={SUPPLIER_LIMITS.name}
            autocomplete="organization"
          />
          <Field.Error message={nameError ?? undefined} />
        </Field.Root>
        <Field.Root invalid={!!codeError}>
          <Field.Label>{m.inv_supplier_code()}</Field.Label>
          <Input
            bind:value={() => code, (v) => ((code = v.toUpperCase()), (codeTaken = null))}
            maxlength={SUPPLIER_LIMITS.code}
            autocomplete="off"
            class="font-mono uppercase"
          />
          <Field.Error message={codeError ?? undefined} />
        </Field.Root>
      </div>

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
        <Textarea
          bind:value={address}
          rows={2}
          maxlength={SUPPLIER_LIMITS.address}
          autocomplete="street-address"
        />
      </Field.Root>
      <div class="grid gap-5 sm:grid-cols-[minmax(0,1fr)_9rem]">
        <Field.Root>
          <Field.Label>{m.inv_city()}</Field.Label>
          <Input bind:value={city} maxlength={SUPPLIER_LIMITS.city} autocomplete="address-level2" />
        </Field.Root>
        <Field.Root invalid={!!pincodeError}>
          <Field.Label>{m.inv_pincode()}</Field.Label>
          <Input
            bind:value={pincode}
            inputmode="numeric"
            maxlength={6}
            autocomplete="postal-code"
            class="tabular-nums"
          />
          <Field.Error message={pincodeError ?? undefined} />
        </Field.Root>
      </div>

      <fieldset class="flex flex-col gap-3">
        <legend class="mb-2 text-sm font-medium text-foreground">{m.inv_supplier_what()}</legend>
        <div class="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3">
          {#each categoryOptions(businessVertical(), supplier?.categories ?? []) as c (c.value)}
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

      <fieldset class="flex flex-col gap-5 border-t pt-5">
        <legend class="sr-only">{m.inv_identity()}</legend>
        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root invalid={!!taxError}>
            <Field.Label>{m.inv_gstin()}</Field.Label>
            <Input
              bind:value={
                () => taxId,
                (v) => (
                  (taxId = v.toUpperCase()),
                  (taxServerError = null),
                  (stateServerError = null),
                  (panServerError = null)
                )
              }
              maxlength={15}
              autocomplete="off"
              class="font-mono uppercase"
            />
            <Field.Error message={taxError ?? undefined} />
          </Field.Root>
          <Field.Root invalid={!!panError}>
            <Field.Label>{m.inv_pan()}</Field.Label>
            <Input
              value={fromGstin ? fromGstin.pan : pan}
              oninput={(e) => {
                pan = e.currentTarget.value.toUpperCase();
                panServerError = null;
              }}
              disabled={!!fromGstin}
              maxlength={10}
              autocomplete="off"
              class="font-mono uppercase"
            />
            {#if fromGstin}<Field.Description>{m.inv_state_from_gstin()}</Field.Description>{/if}
            <Field.Error message={panError ?? undefined} />
          </Field.Root>
        </div>
        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root invalid={!!stateServerError}>
            <Field.Label>{m.inv_state()}</Field.Label>
            <Select
              value={fromGstin ? fromGstin.stateCode : stateCode}
              options={stateOptions}
              placeholder={m.inv_state_pick()}
              disabled={!!fromGstin}
              onValueChange={(v) => {
                stateCode = v;
                stateServerError = null;
              }}
            />
            <Field.Description
              >{fromGstin ? m.inv_state_from_gstin() : m.inv_state_needed_desc()}</Field.Description
            >
            <Field.Error message={stateServerError ?? undefined} />
          </Field.Root>
          <Field.Root invalid={!!creditDaysError}>
            <Field.Label>{m.inv_credit_days()}</Field.Label>
            <Input bind:value={creditDays} inputmode="numeric" maxlength={3} class="tabular-nums" />
            <Field.Description>{m.inv_credit_days_desc()}</Field.Description>
            <Field.Error message={creditDaysError ?? undefined} />
          </Field.Root>
        </div>
        <Field.Root>
          <Field.Label>{m.inv_payment_terms()}</Field.Label>
          <Input
            bind:value={paymentTerms}
            maxlength={SUPPLIER_LIMITS.paymentTerms}
            placeholder={m.inv_payment_terms_placeholder()}
          />
        </Field.Root>
      </fieldset>

      <fieldset class="flex flex-col gap-4 border-t pt-5">
        <legend class="contents">
          <span class="text-sm font-semibold text-foreground">{m.inv_bank_details()}</span>
        </legend>
        <p class="-mt-2 text-sm text-muted-foreground">{m.inv_bank_details_desc()}</p>
        {#if supplier?.bankAccountLast4 && bankMode !== 'edit'}
          <div class="flex flex-wrap items-center justify-between gap-3">
            <span class="text-sm text-foreground tabular-nums">
              {bankMode === 'remove'
                ? m.inv_bank_will_remove()
                : m.inv_bank_ending({ last4: supplier.bankAccountLast4 })}
            </span>
            <span class="flex gap-2">
              {#if bankMode === 'remove'}
                <Button size="sm" variant="outline" onclick={() => (bankMode = 'keep')}
                  >{m.inv_bank_keep()}</Button
                >
              {:else}
                <Button size="sm" variant="outline" onclick={() => (bankMode = 'edit')}
                  >{m.inv_bank_replace()}</Button
                >
                <Button size="sm" variant="destructive-ghost" onclick={() => (bankMode = 'remove')}
                  >{m.common_remove()}</Button
                >
              {/if}
            </span>
          </div>
        {:else}
          <Field.Root>
            <Field.Label>{m.inv_bank_holder()}</Field.Label>
            <Input
              bind:value={bankHolder}
              maxlength={SUPPLIER_LIMITS.bankAccountHolder}
              autocomplete="off"
              data-private
            />
          </Field.Root>
          <div class="grid gap-5 sm:grid-cols-2">
            <Field.Root invalid={!!bankAccountError}>
              <Field.Label>{m.inv_bank_account()}</Field.Label>
              <Input
                bind:value={bankAccount}
                inputmode="numeric"
                maxlength={24}
                autocomplete="off"
                class="font-mono tabular-nums"
                data-private
              />
              <Field.Error message={bankAccountError ?? undefined} />
            </Field.Root>
            <Field.Root invalid={!!bankIfscError}>
              <Field.Label>{m.inv_bank_ifsc()}</Field.Label>
              <Input
                bind:value={() => bankIfsc, (v) => (bankIfsc = v.toUpperCase())}
                maxlength={11}
                autocomplete="off"
                class="font-mono uppercase"
                data-private
              />
              <Field.Error message={bankIfscError ?? undefined} />
            </Field.Root>
          </div>
          {#if supplier?.bankAccountLast4}
            <div>
              <Button size="sm" variant="ghost" onclick={() => (bankMode = 'keep')}
                >{m.inv_bank_keep()}</Button
              >
            </div>
          {/if}
        {/if}
      </fieldset>
      {/if}

      {#if !hideOpening}
      <fieldset class="flex flex-col gap-4 border-t pt-5">
        <legend class="sr-only">{m.inv_money()}</legend>
        <div class="grid gap-5 sm:grid-cols-[minmax(0,1fr)_11rem]">
          <Field.Root invalid={!!openingError}>
            <Field.Label>{m.inv_opening_balance()}</Field.Label>
            <MoneyInput bind:value={openingBalance} {currency} allowNegative />
            <Field.Description>{m.inv_opening_balance_desc()}</Field.Description>
            <Field.Error message={openingError ?? undefined} />
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.inv_opening_balance_on()}</Field.Label>
            <Input type="date" bind:value={openingBalanceOn} />
          </Field.Root>
        </div>
      </fieldset>
      {/if}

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
