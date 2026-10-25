<script lang="ts">
  import {
    requestEwayBillCancel,
    toPresentedError,
    type EwayBillDocument,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Alert, Button, Dialog, Field, Input, Select, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * RX-25: mark an e-way bill for cancellation (the portal allows it within
   * 24 h of generation). The owner then cancels it on the portal with the
   * cancel list and imports the result, or confirms it here.
   */
  interface Props {
    open: boolean;
    document: EwayBillDocument | null;
    businessId: string;
    client: PolicyClient;
    onSaved: () => void;
  }
  let { open = $bindable(false), document, businessId, client, onSaved }: Props = $props();

  type Reason = '1' | '2' | '3' | '4';
  let reason = $state<Reason>('2');
  let remark = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (open) {
      reason = '2';
      remark = '';
      error = null;
    }
  });

  const reasons = $derived([
    { value: '1', label: m.finance_eway_cancel_reason_duplicate() },
    { value: '2', label: m.finance_eway_cancel_reason_order() },
    { value: '3', label: m.finance_eway_cancel_reason_mistake() },
    { value: '4', label: m.finance_eway_cancel_reason_other() },
  ]);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !document?.documentId) return;
    busy = true;
    error = null;
    try {
      await requestEwayBillCancel(client, businessId, document.documentId, {
        reason,
        ...(remark.trim() ? { remark: remark.trim() } : {}),
      });
      open = false;
      toast.success(m.finance_eway_cancel_saved());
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
        <Dialog.Title>{m.finance_eway_cancel_title()}</Dialog.Title>
        <Dialog.Description>
          {m.finance_eway_cancel_desc({ number: document?.ewbNo ?? '' })}
        </Dialog.Description>
      </Dialog.Header>
      <Field.Root required>
        <Field.Label>{m.finance_eway_cancel_reason()}</Field.Label>
        <Select options={reasons} value={reason} onValueChange={(v) => (reason = v as Reason)} />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.finance_eway_cancel_remark()}</Field.Label>
        <Input bind:value={remark} maxlength={50} autocomplete="off" />
        <Field.Description>{m.finance_eway_cancel_remark_hint()}</Field.Description>
      </Field.Root>
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" variant="destructive" size="touch" disabled={busy}
          >{m.finance_eway_cancel_submit()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
