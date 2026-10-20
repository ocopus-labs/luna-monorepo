<script lang="ts">
  import {
    eraseCustomer,
    invalidateCustomers,
    toPresentedError,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, Dialog, Field, Input, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { CustomersPage } from './access';

  /**
   * Erase a customer's personal data (customers-brief §5.2, D11): says what
   * is removed and what is kept for GST, and needs the name typed. The row
   * stays as "Erased customer"; their old phone and email find nothing.
   */
  interface Props {
    p: CustomersPage;
    client: PolicyClient;
    customer: { id: string; name: string };
    open: boolean;
    /** The open erasure request this answers (from the privacy queue); the API closes it. */
    requestId?: string;
    onRequestClosed?: () => void;
  }
  let {
    p,
    client,
    customer,
    open = $bindable(false),
    requestId,
    onRequestClosed,
  }: Props = $props();

  const queryClient = useQueryClient();
  let typed = $state('');
  let busy = $state(false);
  let failure = $state<string | null>(null);

  $effect(() => {
    if (open) {
      typed = '';
      failure = null;
    }
  });

  const fold = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();
  const matches = $derived(fold(typed) === fold(customer.name) && typed.trim() !== '');

  async function erase() {
    busy = true;
    failure = null;
    try {
      await eraseCustomer(client, p.businessId, customer.id, typed, requestId);
      await invalidateCustomers(queryClient, p.businessId);
      toast.success(m.cust_erase_toast());
      if (requestId) {
        toast.success(m.cust_dsr_closed_toast());
        onRequestClosed?.();
      }
      open = false;
    } catch (e) {
      failure = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="w-[min(32rem,calc(100%-2rem))]">
    <Dialog.Header>
      <Dialog.Title>{m.cust_erase_title({ name: customer.name })}</Dialog.Title>
      <Dialog.Description>{m.cust_erase_cant_undo()}</Dialog.Description>
    </Dialog.Header>
    {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}
    <div class="grid gap-4 text-sm sm:grid-cols-2">
      <div class="flex flex-col gap-1.5">
        <p class="font-medium text-foreground">{m.cust_erase_removed()}</p>
        <p class="leading-5 text-muted-foreground">
          {m.cust_erase_removed_body()}
        </p>
      </div>
      <div class="flex flex-col gap-1.5">
        <p class="font-medium text-foreground">{m.cust_erase_kept()}</p>
        <p class="leading-5 text-muted-foreground">
          {m.cust_erase_kept_body()}
        </p>
      </div>
    </div>
    <Field.Root>
      <Field.Label>{m.cust_erase_type_to_confirm({ name: customer.name })}</Field.Label>
      <Input bind:value={typed} autocomplete="off" spellcheck={false} />
    </Field.Root>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
      <Button variant="destructive" loading={busy} disabled={!matches} onclick={erase}
        >{m.cust_erase_confirm()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
