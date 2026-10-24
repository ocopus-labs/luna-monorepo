<script lang="ts">
  import {
    isIrn,
    recordEinvoiceIrn,
    toPresentedError,
    type EinvoiceDeadlineInvoice,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Alert, Button, Dialog, Field, Input, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * TAX-3: record the IRN the e-invoice portal issued for one B2B invoice,
   * which clears its alert (`POST …/tax/einvoice/irn/:orderId`).
   */
  interface Props {
    open: boolean;
    invoice: EinvoiceDeadlineInvoice | null;
    businessId: string;
    client: PolicyClient;
    onSaved: () => void;
  }
  let { open = $bindable(false), invoice, businessId, client, onSaved }: Props = $props();

  let irn = $state('');
  let ackNo = $state('');
  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (open) {
      irn = '';
      ackNo = '';
      touched = false;
      error = null;
    }
  });

  const invalid = $derived(!isIrn(irn));

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (invalid || busy || !invoice) return;
    busy = true;
    error = null;
    try {
      await recordEinvoiceIrn(client, businessId, invoice.orderId, {
        irn: irn.trim(),
        ...(ackNo.trim() ? { ackNo: ackNo.trim() } : {}),
      });
      open = false;
      toast.success(m.finance_einvoice_saved());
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
        <Dialog.Title>{m.finance_einvoice_record_title()}</Dialog.Title>
        <Dialog.Description>
          {m.finance_einvoice_record_desc({
            invoice: invoice?.invoiceNumber ?? invoice?.orderNumber ?? '',
          })}
        </Dialog.Description>
      </Dialog.Header>
      <Field.Root invalid={touched && invalid} required>
        <Field.Label>{m.finance_einvoice_irn()}</Field.Label>
        <Input
          bind:value={irn}
          autocomplete="off"
          spellcheck={false}
          maxlength={80}
          class="font-mono text-base sm:text-xs"
        />
        {#if touched && invalid}
          <Field.Error>{m.finance_einvoice_irn_error()}</Field.Error>
        {:else}
          <Field.Description>{m.finance_einvoice_irn_hint()}</Field.Description>
        {/if}
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.finance_einvoice_ack()}</Field.Label>
        <Input bind:value={ackNo} autocomplete="off" maxlength={32} />
      </Field.Root>
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" size="touch" disabled={busy}
          >{busy ? m.finance_einvoice_saving() : m.finance_einvoice_save()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
