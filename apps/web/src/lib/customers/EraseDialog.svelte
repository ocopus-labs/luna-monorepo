<script lang="ts">
  import {
    eraseCustomer,
    invalidateCustomers,
    toPresentedError,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, Dialog, Field, Input, toast } from '@ocopus/ui';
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
  }
  let { p, client, customer, open = $bindable(false) }: Props = $props();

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
      await eraseCustomer(client, p.businessId, customer.id, typed);
      await invalidateCustomers(queryClient, p.businessId);
      toast.success('Personal data erased');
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
      <Dialog.Title>Erase {customer.name}?</Dialog.Title>
      <Dialog.Description>This can’t be undone.</Dialog.Description>
    </Dialog.Header>
    {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}
    <div class="grid gap-4 text-sm sm:grid-cols-2">
      <div class="flex flex-col gap-1.5">
        <p class="font-medium text-foreground">Removed</p>
        <p class="leading-5 text-muted-foreground">
          Name, phone, email, address, GSTIN, notes, tags, marketing consent and any points
          balance. Copies on their orders and receipts are blanked too.
        </p>
      </div>
      <div class="flex flex-col gap-1.5">
        <p class="font-medium text-foreground">Kept</p>
        <p class="leading-5 text-muted-foreground">
          Their orders and invoices, shown as “Erased customer”, because GST records must be
          kept. The consent history stays, without anything that identifies them.
        </p>
      </div>
    </div>
    <Field.Root>
      <Field.Label>Type {customer.name} to confirm</Field.Label>
      <Input bind:value={typed} autocomplete="off" spellcheck={false} />
    </Field.Root>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
      <Button variant="destructive" loading={busy} disabled={!matches} onclick={erase}
        >Erase personal data</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
