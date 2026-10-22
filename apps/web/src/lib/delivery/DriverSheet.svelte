<script lang="ts">
  import {
    ApiError,
    createDeliveryDriver,
    toPresentedError,
    updateDeliveryDriver,
    type DeliveryDriver,
  } from '@ocopus/client-core';
  import { DELIVERY_LIMITS, VEHICLE_TYPES, normalizeDriverPhone } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Field, Input, Select, Sheet, toast } from '@ocopus/ui';
  import type { DeliveryWorkspace } from './workspace';
  import { vehicleWord } from './workspace';

  /**
   * Add / edit a driver (delivery-brief §4, MANAGER+) in a right sheet with
   * one schema: name, phone (a local number is read as Indian and stored as
   * E.164 by the server) and vehicle. Availability is the server's, never
   * set here (D3).
   */
  interface Props {
    open: boolean;
    driver: DeliveryDriver | null;
    w: DeliveryWorkspace;
    onSaved: () => void;
  }

  let { open = $bindable(false), driver, w, onSaved }: Props = $props();

  let name = $state('');
  let phone = $state('');
  let vehicle = $state('');
  let busy = $state(false);
  let errors = $state<{ name?: string; phone?: string }>({});
  let failure = $state<string | null>(null);

  $effect(() => {
    if (open) {
      name = driver?.name ?? '';
      phone = driver?.phone ?? '';
      vehicle = driver?.vehicleType ?? '';
      errors = {};
      failure = null;
    }
  });

  const vehicleOptions = $derived([
    ...VEHICLE_TYPES.map((v) => ({ value: v, label: vehicleWord(v) })),
    // An unknown stored value stays selectable, as stored.
    ...(driver?.vehicleType && !(VEHICLE_TYPES as readonly string[]).includes(driver.vehicleType)
      ? [{ value: driver.vehicleType, label: driver.vehicleType }]
      : []),
  ]);

  async function save() {
    const e: typeof errors = {};
    if (!name.trim()) e.name = m.dlv_driver_err_name();
    if (!phone.trim() || !normalizeDriverPhone(phone)) e.phone = m.dlv_driver_err_phone();
    errors = e;
    if (Object.keys(e).length > 0) return;
    busy = true;
    failure = null;
    try {
      const input = { name, phone, vehicleType: vehicle || null };
      if (driver) await updateDeliveryDriver(w.client, w.page.businessId, driver.id, input);
      else await createDeliveryDriver(w.client, w.page.businessId, input);
      open = false;
      toast.success(driver ? m.dlv_driver_saved({ name: name.trim() }) : m.dlv_driver_added({ name: name.trim() }));
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'DRIVER_PHONE_INVALID') errors = { phone: m.dlv_driver_err_phone() };
      else failure = toPresentedError(err).message;
    } finally {
      busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="w-[min(26rem,100%)] gap-5">
    <Sheet.Header>
      <Sheet.Title>{driver ? m.dlv_driver_edit_title() : m.dlv_driver_add_title()}</Sheet.Title>
      <Sheet.Description>{m.dlv_driver_sheet_desc()}</Sheet.Description>
    </Sheet.Header>
    {#if failure}<Alert tone="destructive" role="alert">{failure}</Alert>{/if}
    <form
      class="flex flex-col gap-5"
      onsubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field.Root invalid={!!errors.name}>
        <Field.Label>{m.dlv_driver_name()}</Field.Label>
        <Input bind:value={name} maxlength={DELIVERY_LIMITS.nameMax} autocomplete="off" disabled={busy} />
        <Field.Error message={errors.name} />
      </Field.Root>
      <Field.Root invalid={!!errors.phone}>
        <Field.Label>{m.dlv_driver_phone()}</Field.Label>
        <Input bind:value={phone} inputmode="tel" autocomplete="off" maxlength={20} disabled={busy} />
        <Field.Description>{m.dlv_driver_phone_hint()}</Field.Description>
        <Field.Error message={errors.phone} />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.dlv_driver_vehicle()}</Field.Label>
        <Select bind:value={vehicle} options={vehicleOptions} placeholder={m.dlv_driver_vehicle_none()} disabled={busy} />
      </Field.Root>
      <div class="flex justify-end gap-2 border-t pt-4">
        <Button variant="outline" type="button" onclick={() => (open = false)} disabled={busy}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" loading={busy}>{driver ? m.common_save() : m.dlv_driver_add()}</Button>
      </div>
    </form>
  </Sheet.Content>
</Sheet.Root>
