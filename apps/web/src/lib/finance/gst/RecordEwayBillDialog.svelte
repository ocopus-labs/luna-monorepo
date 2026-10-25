<script lang="ts">
  import { recordEwayBill, toPresentedError, type PolicyClient } from '@ocopus/client-core';
  import { isEwayBillNumber } from '@ocopus/domain/browser';
  import { Alert, Button, Dialog, Field, Input, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * RX-25: record the e-way bill number keyed on the portal for one invoice
   * (`POST …/tax/eway-bill/manual/order/:orderId`). Replaces the simulated
   * e-way bill: a number only ever comes from the portal.
   */
  interface Props {
    open: boolean;
    orderId: string;
    invoiceNumber: string | null;
    businessId: string;
    client: PolicyClient;
    onSaved: () => void;
  }
  let {
    open = $bindable(false),
    orderId,
    invoiceNumber,
    businessId,
    client,
    onSaved,
  }: Props = $props();

  let ewbNo = $state('');
  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (open) {
      ewbNo = '';
      touched = false;
      error = null;
    }
  });

  const clean = $derived(ewbNo.replace(/[\s-]/g, ''));
  const invalid = $derived(!isEwayBillNumber(clean));

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (invalid || busy) return;
    busy = true;
    error = null;
    try {
      await recordEwayBill(client, businessId, orderId, { ewbNo: clean });
      open = false;
      toast.success(m.finance_eway_recorded());
      onSaved();
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      <Dialog.Header>
        <Dialog.Title>{m.finance_eway_record_title()}</Dialog.Title>
        <Dialog.Description>
          {m.finance_eway_record_desc({ invoice: invoiceNumber ?? '' })}
        </Dialog.Description>
      </Dialog.Header>
      <Field.Root invalid={touched && invalid} required>
        <Field.Label>{m.finance_eway_number()}</Field.Label>
        <Input
          bind:value={ewbNo}
          inputmode="numeric"
          autocomplete="off"
          spellcheck={false}
          maxlength={20}
          class="font-mono"
        />
        {#if touched && invalid}
          <Field.Error>{m.finance_eway_number_error()}</Field.Error>
        {:else}
          <Field.Description>{m.finance_eway_number_hint()}</Field.Description>
        {/if}
      </Field.Root>
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" size="touch" disabled={busy}
          >{busy ? m.finance_eway_saving() : m.finance_eway_save()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
