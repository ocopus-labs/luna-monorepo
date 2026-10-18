<script lang="ts">
  import {
    createPosCustomer,
    findCustomerByPhone,
    toPresentedError,
    type PosCustomer,
  } from '@ocopus/client-core';
  import { Alert, Button, Field, Input, Sheet } from '@ocopus/ui';
  import { normaliseIndianMobile, posQuickCustomerSchema, firstIssue } from '@ocopus/validation';
  import { browserStaffClient } from '$lib/session/staff';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Attach a customer (PRD 03 POS-FR-24): find by mobile number, or add them
   * with a name. What the server says (a duplicate number, a bad format) is
   * shown under the field. Name and phone stay in memory; the sale stores
   * only the customer id (POS-FR-14).
   */
  interface Props {
    open: boolean;
    businessId: string;
    current: PosCustomer | null;
    onAttach: (customer: PosCustomer | null) => void;
    onOpenChange: (open: boolean) => void;
  }

  let { open, businessId, current, onAttach, onOpenChange }: Props = $props();
  const client = browserStaffClient();

  let phone = $state('');
  let name = $state('');
  let step = $state<'find' | 'found' | 'new'>('find');
  let found = $state.raw<PosCustomer | null>(null);
  let busy = $state(false);
  let phoneError = $state<string | null>(null);
  let nameError = $state<string | null>(null);
  let failure = $state<string | null>(null);

  function reset() {
    phone = '';
    name = '';
    step = 'find';
    found = null;
    phoneError = nameError = failure = null;
  }

  async function find(event: SubmitEvent) {
    event.preventDefault();
    failure = null;
    const normalised = normaliseIndianMobile(phone);
    if (!normalised) {
      phoneError = m.pos_customer_phone_invalid();
      return;
    }
    phoneError = null;
    busy = true;
    try {
      // The server normalises to E.164 the same way it indexes, so one
      // lookup finds the customer whatever form was stored (BE-CUS-12).
      found = await findCustomerByPhone(client, businessId, normalised);
      step = found ? 'found' : 'new';
    } catch (error) {
      failure = toPresentedError(error).message;
    } finally {
      busy = false;
    }
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    failure = null;
    nameError = firstIssue(posQuickCustomerSchema.shape.name, name);
    if (nameError) return;
    const parsed = posQuickCustomerSchema.safeParse({ name, phone });
    if (!parsed.success) {
      phoneError = parsed.error.issues[0]?.message ?? m.pos_customer_check_number();
      return;
    }
    busy = true;
    try {
      attach(await createPosCustomer(client, businessId, parsed.data));
    } catch (error) {
      failure = toPresentedError(error).message;
    } finally {
      busy = false;
    }
  }

  function attach(customer: PosCustomer | null) {
    onAttach(customer);
    reset();
    onOpenChange(false);
  }
</script>

<Sheet.Root
  {open}
  onOpenChange={(o) => {
    if (!o) reset();
    onOpenChange(o);
  }}
>
  <Sheet.Content side="right" class="w-[min(26rem,100%-2rem)]">
    <Sheet.Header class="pr-12">
      <Sheet.Title>{m.pos_customer_title()}</Sheet.Title>
      <Sheet.Description>{m.pos_customer_lead()}</Sheet.Description>
    </Sheet.Header>

    {#if current && step === 'find'}
      <div class="flex items-center justify-between gap-3 border-y py-3">
        <div class="min-w-0">
          <p class="truncate text-sm font-medium text-foreground">{current.name}</p>
          {#if current.phone}<p class="text-sm text-muted-foreground">
              •••• {current.phone.slice(-4)}
            </p>{/if}
        </div>
        <Button variant="outline" size="sm" onclick={() => attach(null)}>{m.common_remove()}</Button
        >
      </div>
    {/if}

    {#if failure}<Alert tone="destructive" role="alert">{failure}</Alert>{/if}

    {#if step === 'found' && found}
      <div class="flex flex-col gap-4">
        <div class="border-y py-3">
          <p class="text-sm font-medium text-foreground">{found.name}</p>
          <p class="text-sm text-muted-foreground">{found.phone ?? phone}</p>
        </div>
        <div class="flex gap-2">
          <Button variant="outline" size="touch" onclick={reset}>{m.common_back()}</Button>
          <Button size="touch" class="flex-1" onclick={() => attach(found)}
            >{m.pos_customer_attach()}</Button
          >
        </div>
      </div>
    {:else}
      <form class="flex flex-col gap-4" onsubmit={step === 'new' ? create : find} novalidate>
        <Field.Root invalid={!!phoneError} required>
          <Field.Label>{m.pos_customer_mobile()}</Field.Label>
          <Input
            type="tel"
            inputmode="tel"
            autocomplete="off"
            bind:value={phone}
            disabled={step === 'new'}
            placeholder="98765 43210"
            class="h-12 text-base"
          />
          {#if phoneError}<Field.Error message={phoneError} />{/if}
        </Field.Root>

        {#if step === 'new'}
          <p class="text-sm text-muted-foreground">{m.pos_customer_not_found()}</p>
          <Field.Root invalid={!!nameError} required>
            <Field.Label>{m.common_name()}</Field.Label>
            <Input bind:value={name} autocomplete="off" class="h-12 text-base" />
            {#if nameError}<Field.Error message={nameError} />{/if}
          </Field.Root>
          <div class="flex gap-2">
            <Button variant="outline" size="touch" onclick={reset}>{m.common_back()}</Button>
            <Button type="submit" size="touch" class="flex-1" disabled={busy}>
              {busy ? m.pos_customer_adding() : m.pos_customer_add_attach()}
            </Button>
          </div>
        {:else}
          <Button type="submit" size="touch" disabled={busy}
            >{busy ? m.pos_customer_looking() : m.pos_customer_find()}</Button
          >
        {/if}
      </form>
    {/if}
  </Sheet.Content>
</Sheet.Root>
