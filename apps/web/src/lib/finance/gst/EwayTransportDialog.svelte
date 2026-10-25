<script lang="ts">
  import {
    saveEwayBillTransport,
    toPresentedError,
    type EwayBillDocument,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { ewayBillTransportProblems, type EwayBillTransportMode } from '@ocopus/domain/browser';
  import { Alert, Button, Dialog, Field, Input, Select, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { ewayModeLabel, ewayProblemLabel } from './eway-bill-labels';

  /**
   * RX-25: one document's transport details (Part-B and the transporter).
   * Before the number exists they go in the next bulk file; after, a vehicle
   * change waits for the Part-B file (the distance is fixed by then).
   */
  interface Props {
    open: boolean;
    document: EwayBillDocument | null;
    businessId: string;
    client: PolicyClient;
    onSaved: () => void;
  }
  let { open = $bindable(false), document, businessId, client, onSaved }: Props = $props();

  type Mode = EwayBillTransportMode;
  type Reason = '1' | '2' | '3' | '4';
  let distance = $state('');
  let mode = $state<Mode>('1');
  let vehicleNo = $state('');
  let vehicleType = $state<'R' | 'O'>('R');
  let transporterId = $state('');
  let transporterName = $state('');
  let transDocNo = $state('');
  let transDocDate = $state('');
  let reason = $state<Reason>('1');
  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  const generated = $derived(!!document?.ewbNo);

  $effect(() => {
    if (open && document) {
      const t = document.transport;
      distance = document.distanceKm != null ? String(document.distanceKm) : '';
      mode = ((t?.mode as Mode | undefined) ?? '1') as Mode;
      vehicleNo = t?.vehicleNo ?? '';
      vehicleType = t?.vehicleType === 'O' ? 'O' : 'R';
      transporterId = t?.transporterId ?? '';
      transporterName = t?.transporterName ?? '';
      transDocNo = t?.transDocNo ?? '';
      transDocDate = t?.transDocDate ?? '';
      reason = t?.vehicleNo || t?.transDocNo ? '1' : '4';
      touched = false;
      error = null;
    }
  });

  const modes = $derived(
    (['1', '2', '3', '4'] as const).map((v) => ({ value: v, label: ewayModeLabel(v) })),
  );
  const vehicleTypes = $derived([
    { value: 'R', label: m.finance_eway_vehicle_regular() },
    { value: 'O', label: m.finance_eway_vehicle_odc() },
  ]);
  const reasons = $derived([
    { value: '1', label: m.finance_eway_reason_breakdown() },
    { value: '2', label: m.finance_eway_reason_transhipment() },
    { value: '3', label: m.finance_eway_reason_others() },
    { value: '4', label: m.finance_eway_reason_first_time() },
  ]);

  const km = $derived(distance.trim() === '' ? null : Number(distance));
  const problems = $derived(
    ewayBillTransportProblems(km != null && Number.isFinite(km) ? km : null, {
      mode,
      vehicleNo,
      vehicleType,
      transporterId,
      transporterName,
      transDocNo,
      transDocDate: transDocDate || null,
    }),
  );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (problems.length || busy || !document) return;
    busy = true;
    error = null;
    try {
      await saveEwayBillTransport(client, businessId, document.sourceKind, document.sourceId, {
        distanceKm: km ?? 0,
        mode,
        vehicleNo: vehicleNo.trim() || null,
        vehicleType: vehicleNo.trim() ? vehicleType : null,
        transporterId: transporterId.trim() || null,
        transporterName: transporterName.trim() || null,
        transDocNo: transDocNo.trim() || null,
        transDocDate: transDocDate || null,
        ...(generated && { partBReason: reason }),
      });
      open = false;
      toast.success(generated ? m.finance_eway_transport_saved_partb() : m.finance_eway_transport_saved());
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
        <Dialog.Title>{m.finance_eway_transport_title()}</Dialog.Title>
        <Dialog.Description>
          {generated
            ? m.finance_eway_transport_desc_partb({ document: document?.docNumber ?? '' })
            : m.finance_eway_transport_desc({ document: document?.docNumber ?? '' })}
        </Dialog.Description>
      </Dialog.Header>
      <div class="grid gap-4 sm:grid-cols-2">
        <Field.Root
          required
          invalid={touched && problems.some((p) => p === 'distance_missing' || p === 'distance_too_far')}
        >
          <Field.Label>{m.finance_eway_distance()}</Field.Label>
          <Input
            type="number"
            inputmode="numeric"
            min={0}
            max={4000}
            bind:value={distance}
            disabled={generated}
          />
          <Field.Description>{m.finance_eway_distance_hint()}</Field.Description>
        </Field.Root>
        <Field.Root required>
          <Field.Label>{m.finance_eway_mode()}</Field.Label>
          <Select options={modes} value={mode} onValueChange={(v) => (mode = v as Mode)} />
        </Field.Root>
        <Field.Root invalid={touched && problems.includes('vehicle_invalid')}>
          <Field.Label>{m.finance_eway_vehicle_no()}</Field.Label>
          <Input
            bind:value={vehicleNo}
            autocomplete="off"
            spellcheck={false}
            maxlength={20}
            class="uppercase"
          />
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.finance_eway_vehicle_type()}</Field.Label>
          <Select
            options={vehicleTypes}
            value={vehicleType}
            onValueChange={(v) => (vehicleType = v === 'O' ? 'O' : 'R')}
          />
        </Field.Root>
        <Field.Root invalid={touched && problems.includes('transporter_invalid')}>
          <Field.Label>{m.finance_eway_transporter_id()}</Field.Label>
          <Input
            bind:value={transporterId}
            autocomplete="off"
            spellcheck={false}
            maxlength={15}
            class="uppercase"
            disabled={generated}
          />
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.finance_eway_transporter_name()}</Field.Label>
          <Input bind:value={transporterName} autocomplete="off" maxlength={100} disabled={generated} />
        </Field.Root>
        <Field.Root invalid={touched && problems.includes('trans_doc_missing')}>
          <Field.Label>{m.finance_eway_trans_doc_no()}</Field.Label>
          <Input bind:value={transDocNo} autocomplete="off" maxlength={16} />
        </Field.Root>
        <Field.Root invalid={touched && problems.includes('trans_doc_missing')}>
          <Field.Label>{m.finance_eway_trans_doc_date()}</Field.Label>
          <Input type="date" bind:value={transDocDate} />
        </Field.Root>
      </div>
      {#if generated}
        <Field.Root required>
          <Field.Label>{m.finance_eway_reason()}</Field.Label>
          <Select options={reasons} value={reason} onValueChange={(v) => (reason = v as Reason)} />
        </Field.Root>
      {/if}
      {#if touched && problems.length}
        <Alert tone="destructive">{problems.map(ewayProblemLabel).join(' · ')}</Alert>
      {/if}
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
