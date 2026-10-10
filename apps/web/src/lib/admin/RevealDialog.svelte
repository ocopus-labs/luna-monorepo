<script lang="ts">
  import {
    revealOrderCustomer,
    toPresentedError,
    type PolicyClient,
    type RevealedOrderCustomer,
  } from '@ocopus/client-core';
  import { Button, Dialog, Field, Textarea } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';

  /**
   * Reveal one order's customer (D19): a reason first, then the contact for
   * this response only. Nothing is cached: closing the dialog forgets it.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    order: { id: string; number: string } | null;
  }

  let { open = $bindable(false), client, businessId, order }: Props = $props();

  let reason = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let revealed = $state<RevealedOrderCustomer | null>(null);

  async function reveal() {
    if (!order) return;
    if (reason.trim().length < 3) {
      error = 'Give a reason of at least 3 characters.';
      return;
    }
    busy = true;
    error = null;
    try {
      revealed = await revealOrderCustomer(client, businessId, order.id, reason.trim());
    } catch (failure) {
      error = toPresentedError(failure).message;
    } finally {
      busy = false;
    }
  }

  function onOpenChange(next: boolean) {
    if (next) return;
    reason = '';
    error = null;
    revealed = null;
  }
</script>

<Dialog.Root bind:open {onOpenChange}>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>Customer on order #{order?.number ?? ''}</Dialog.Title>
      <Dialog.Description>
        {revealed
          ? 'Shown once. Closing this forgets it.'
          : 'The contact details are masked in the console. Your reason goes on the audit log.'}
      </Dialog.Description>
    </Dialog.Header>
    {#if revealed}
      <dl class="flex flex-col divide-y border-y text-sm" data-testid="revealed-customer">
        {#each [['Name', revealed.name], ['Phone', revealed.phone], ['Email', revealed.email], ['Delivery address', revealed.deliveryAddress]] as [label, value] (label)}
          <div class="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 py-2.5">
            <dt class="text-muted-foreground">{label}</dt>
            <dd class={value ? 'font-medium break-words' : 'text-muted-foreground'}>
              {value ?? 'Not given'}
            </dd>
          </div>
        {/each}
      </dl>
    {:else}
      <Field.Root required>
        <Field.Label>Reason</Field.Label>
        <Textarea
          bind:value={reason}
          rows={3}
          maxlength={500}
          placeholder="e.g. Owner disputes a delivery to this customer"
        />
      </Field.Root>
    {/if}
    <FormAlert message={error} />
    <Dialog.Footer>
      {#if revealed}
        <Button
          onclick={() => {
            open = false;
            onOpenChange(false);
          }}>Done</Button
        >
      {:else}
        <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
        <Button loading={busy} onclick={reveal}>Reveal</Button>
      {/if}
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
