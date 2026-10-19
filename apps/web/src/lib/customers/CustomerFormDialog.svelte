<script lang="ts">
  import {
    ApiError,
    createCustomer,
    customerKeys,
    fetchConsentNotice,
    invalidateCustomers,
    toPresentedError,
    updateCustomer,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { normaliseIndianMobile } from '@ocopus/validation';
  import {
    Alert,
    Button,
    Checkbox,
    Dialog,
    Field,
    Input,
    Select,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { CustomersAccess, CustomersPage } from './access';

  /**
   * New / edit customer (customers-brief §5.1). Phone is required and
   * normalised to E.164 (the server refuses anything else with
   * `CUSTOMER_PHONE_INVALID`); GSTIN is validated as 15 characters. Managers
   * see one UNTICKED box for email marketing consent with the notice in full
   * (CRM-FR-19); STAFF never see it. A phone that already exists links to
   * the existing customer instead of failing.
   */
  interface Existing {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    address: unknown;
    taxId: string | null;
    tags: string[];
    notes: string | null;
    status: string;
  }
  interface Props {
    p: CustomersPage;
    access: CustomersAccess;
    client: PolicyClient;
    open: boolean;
    customer: Existing | null;
    onClose: () => void;
    onSaved: (id: string) => void;
    onOpenExisting: (id: string) => void;
  }
  let { p, access, client, open, customer, onClose, onSaved, onOpenExisting }: Props = $props();

  const queryClient = useQueryClient();
  const editing = $derived(!!customer);
  const notice = createQuery(() => ({
    queryKey: customerKeys.notice(p.businessId),
    queryFn: () => fetchConsentNotice(client, p.businessId),
    enabled: open && !editing && access.recordConsent,
    staleTime: 5 * 60_000,
  }));

  type Addr = { street?: string; city?: string; state?: string; postalCode?: string };
  let name = $state('');
  let phone = $state('');
  let email = $state('');
  let street = $state('');
  let city = $state('');
  let pincode = $state('');
  let gstin = $state('');
  let tags = $state('');
  let notes = $state('');
  let status = $state('active');
  let consent = $state(false);
  let errs = $state<Record<string, string | null>>({});
  let failure = $state<string | null>(null);
  let existingId = $state<string | null>(null);
  let busy = $state(false);

  // Reset from the record each time the dialog opens; nothing persists.
  $effect(() => {
    if (!open) return;
    const a = (customer?.address ?? null) as Addr | null;
    name = customer?.name ?? '';
    phone = customer?.phone ?? '';
    email = customer?.email ?? '';
    street = a?.street ?? '';
    city = a?.city ?? '';
    pincode = a?.postalCode ?? '';
    gstin = customer?.taxId ?? '';
    tags = (customer?.tags ?? []).join(', ');
    notes = customer?.notes ?? '';
    status = customer?.status === 'inactive' ? 'inactive' : 'active';
    consent = false;
    errs = {};
    failure = null;
    existingId = null;
  });

  const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

  function validate(): boolean {
    const next: Record<string, string | null> = {};
    if (!name.trim()) next.name = m.cust_form_err_name();
    if (!normaliseIndianMobile(phone)) next.phone = m.cust_form_err_phone();
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
      next.email = m.cust_form_err_email();
    if (pincode.trim() && !/^\d{6}$/.test(pincode.trim())) next.pincode = m.cust_form_err_pincode();
    if (gstin.trim() && !GSTIN.test(gstin.trim().toUpperCase()))
      next.gstin = m.cust_form_err_gstin();
    if (notes.length > 2000) next.notes = m.cust_form_err_notes();
    if (consent && !email.trim()) next.email = m.cust_form_err_consent_email();
    errs = next;
    return Object.values(next).every((v) => !v);
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    failure = null;
    existingId = null;
    if (!validate()) return;
    busy = true;
    const address =
      street.trim() || city.trim() || pincode.trim()
        ? {
            ...(street.trim() ? { street: street.trim() } : {}),
            ...(city.trim() ? { city: city.trim() } : {}),
            ...(pincode.trim() ? { postalCode: pincode.trim() } : {}),
          }
        : undefined;
    const body = {
      name: name.trim(),
      phone: normaliseIndianMobile(phone)!,
      // `null` clears a stored email on edit (the API re-indexes it).
      ...(email.trim()
        ? { email: email.trim() }
        : editing
          ? { email: null as unknown as string }
          : {}),
      ...(address ? { address } : {}),
      ...(gstin.trim() ? { taxId: gstin.trim().toUpperCase() } : {}),
      tags: tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      ...(notes.trim() ? { notes: notes.trim() } : editing ? { notes: '' } : {}),
    };
    try {
      if (customer) {
        const saved = await updateCustomer(client, p.businessId, customer.id, { ...body, status });
        toast.success(m.cust_form_toast_updated());
        await invalidateCustomers(queryClient, p.businessId);
        onSaved(saved.id);
      } else {
        const saved = await createCustomer(client, p.businessId, {
          ...body,
          ...(access.recordConsent && consent && notice.data ? { marketingConsent: true } : {}),
        });
        toast.success(consent ? m.cust_form_toast_added_consent() : m.cust_form_toast_added());
        await invalidateCustomers(queryClient, p.businessId);
        onSaved(saved.id);
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CUSTOMER_PHONE_EXISTS') {
        errs = { ...errs, phone: m.cust_form_err_phone_exists() };
        existingId = (e.details as { customerId?: string } | undefined)?.customerId ?? null;
      } else if (e instanceof ApiError && e.code === 'CUSTOMER_PHONE_INVALID') {
        errs = { ...errs, phone: toPresentedError(e).message };
      } else {
        failure = toPresentedError(e).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root
  {open}
  onOpenChange={(o) => {
    if (!o) onClose();
  }}
>
  <Dialog.Content
    class="max-h-[min(52rem,calc(100dvh-2rem))] w-[min(36rem,calc(100%-2rem))] overflow-y-auto"
  >
    <Dialog.Header>
      <Dialog.Title
        >{editing
          ? m.cust_form_title_edit({ name: customer?.name ?? '' })
          : m.cust_new_customer()}</Dialog.Title
      >
      <Dialog.Description
        >{editing ? m.cust_form_desc_edit() : m.cust_form_desc_new()}</Dialog.Description
      >
    </Dialog.Header>
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}
      <div class="grid gap-4 sm:grid-cols-2">
        <Field.Root invalid={!!errs.name} required class="sm:col-span-2">
          <Field.Label>{m.common_name()}</Field.Label>
          <Input bind:value={name} maxlength={255} autocomplete="off" />
          <Field.Error message={errs.name} />
        </Field.Root>
        <Field.Root invalid={!!errs.phone} required>
          <Field.Label>{m.cust_field_mobile()}</Field.Label>
          <Input bind:value={phone} type="tel" inputmode="tel" maxlength={20} autocomplete="off" />
          <Field.Description>{m.cust_form_phone_hint()}</Field.Description>
          <Field.Error message={errs.phone}>
            {#if existingId}
              {errs.phone}
              <Button
                variant="link"
                class="h-auto min-h-11 px-0 align-baseline"
                onclick={() => onOpenExisting(existingId!)}>{m.cust_form_open_existing()}</Button
              >
            {/if}
          </Field.Error>
        </Field.Root>
        <Field.Root invalid={!!errs.email}>
          <Field.Label>{m.cust_field_email()}</Field.Label>
          <Input bind:value={email} type="email" maxlength={255} autocomplete="off" />
          <Field.Error message={errs.email} />
        </Field.Root>
        <Field.Root class="sm:col-span-2">
          <Field.Label>{m.cust_field_address()}</Field.Label>
          <Input
            bind:value={street}
            maxlength={255}
            autocomplete="off"
            placeholder={m.cust_form_address_placeholder()}
          />
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.cust_field_city()}</Field.Label>
          <Input bind:value={city} maxlength={100} autocomplete="off" />
        </Field.Root>
        <Field.Root invalid={!!errs.pincode}>
          <Field.Label>{m.cust_field_pin_code()}</Field.Label>
          <Input bind:value={pincode} inputmode="numeric" maxlength={6} autocomplete="off" />
          <Field.Error message={errs.pincode} />
        </Field.Root>
        <Field.Root invalid={!!errs.gstin} class="sm:col-span-2">
          <Field.Label>{m.cust_field_gstin()}</Field.Label>
          <Input
            bind:value={gstin}
            maxlength={15}
            autocomplete="off"
            class="font-mono uppercase"
            spellcheck={false}
          />
          <Field.Description>{m.cust_form_gstin_hint()}</Field.Description>
          <Field.Error message={errs.gstin} />
        </Field.Root>
        <Field.Root class="sm:col-span-2">
          <Field.Label>{m.cust_field_tags()}</Field.Label>
          <Input
            bind:value={tags}
            maxlength={400}
            autocomplete="off"
            placeholder={m.cust_form_tags_placeholder()}
          />
          <Field.Description>{m.cust_form_tags_hint()}</Field.Description>
        </Field.Root>
        <Field.Root invalid={!!errs.notes} class="sm:col-span-2">
          <Field.Label>{m.cust_field_notes()}</Field.Label>
          <Textarea bind:value={notes} rows={3} maxlength={2000} />
          <Field.Description>{m.cust_form_notes_hint()}</Field.Description>
          <Field.Error message={errs.notes} />
        </Field.Root>
        {#if editing}
          <Field.Root class="sm:col-span-2">
            <Field.Label>{m.cust_field_status()}</Field.Label>
            <Select
              bind:value={status}
              options={[
                { value: 'active', label: m.cust_status_active() },
                { value: 'inactive', label: m.cust_status_inactive() },
              ]}
            />
          </Field.Root>
        {/if}
      </div>

      {#if !editing && access.recordConsent}
        <div class="flex flex-col gap-2 border-t pt-4">
          <Field.Root orientation="horizontal" class="items-start gap-3">
            <Checkbox bind:checked={consent} disabled={!notice.data} />
            <Field.Label class="text-sm leading-5 font-normal text-foreground"
              >{m.cust_form_consent_label({ business: p.businessName })}</Field.Label
            >
          </Field.Root>
          {#if notice.data}
            <blockquote
              class="border-l-2 border-primary pl-4 text-xs leading-5 text-muted-foreground"
            >
              {notice.data.text}
            </blockquote>
          {:else if notice.isError}
            <p class="text-xs text-muted-foreground">{m.cust_form_notice_failed()}</p>
          {/if}
        </div>
      {/if}

      <Dialog.Footer>
        <Button variant="outline" type="button" onclick={onClose}>{m.common_cancel()}</Button>
        <Button type="submit" loading={busy}
          >{editing ? m.cust_form_save_changes() : m.cust_form_add_customer()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
