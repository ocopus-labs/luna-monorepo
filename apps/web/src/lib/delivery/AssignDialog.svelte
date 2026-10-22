<script lang="ts">
  import {
    ApiError,
    assignDelivery,
    callNumber,
    fetchDeliveryDrivers,
    phoneLastFour,
    reassignDelivery,
    type DeliveryBoardItem,
    type DeliveryDriver,
  } from '@ocopus/client-core';
  import { DELIVERY_LIMITS } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    Dialog,
    EmptyState,
    ErrorState,
    Field,
    Input,
    RadioGroup,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import type { DeliveryWorkspace } from './workspace';
  import { deliveryWriteMessage, vehicleWord } from './workspace';

  /**
   * Assign / Reassign (delivery-brief §3.2, MANAGER+). The available drivers
   * are fetched fresh each time it opens, as radio cards (name, vehicle,
   * phone last four). "Driver is busy" refetches and keeps it open;
   * `DELIVERY_ALREADY_ASSIGNED` closes it and the board refetches.
   */
  interface Props {
    open: boolean;
    item: DeliveryBoardItem | null;
    mode: 'assign' | 'reassign';
    w: DeliveryWorkspace;
    onDone: () => void;
  }

  let { open = $bindable(false), item, mode, w, onDone }: Props = $props();

  let drivers = $state<DeliveryDriver[] | null>(null);
  let loadError = $state<string | null>(null);
  let loading = $state(false);
  let chosen = $state('');
  let reason = $state('');
  let busy = $state(false);
  let failure = $state<string | null>(null);

  async function load() {
    loading = true;
    loadError = null;
    try {
      const list = await fetchDeliveryDrivers(w.client, w.page.businessId, 'available');
      drivers = list.filter((d) => d.isActive && d.id !== item?.driver?.id);
      if (!drivers.some((d) => d.id === chosen)) chosen = drivers[0]?.id ?? '';
    } catch (e) {
      loadError = deliveryWriteMessage(e);
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (open) {
      drivers = null;
      chosen = '';
      reason = '';
      failure = null;
      void load();
    }
  });

  const options = $derived(
    (drivers ?? []).map((d) => ({
      value: d.id,
      label: d.name,
      description: [vehicleWord(d.vehicleType), m.dlv_phone_ending({ last4: phoneLastFour(d.phone) })]
        .filter(Boolean)
        .join(' · '),
    })),
  );

  async function confirm() {
    if (!item || !chosen) return;
    busy = true;
    failure = null;
    const driver = drivers?.find((d) => d.id === chosen);
    try {
      if (mode === 'assign') await assignDelivery(w.client, w.page.businessId, item.orderId, chosen);
      else await reassignDelivery(w.client, w.page.businessId, item.id, chosen, reason);
      open = false;
      toast.success(
        mode === 'assign'
          ? m.dlv_assigned_toast({ name: driver?.name ?? '', call: callNumber(item.order) })
          : m.dlv_reassigned_toast({ name: driver?.name ?? '', call: callNumber(item.order) }),
      );
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'DRIVER_BUSY') {
        failure = m.dlv_err_driver_busy();
        await load();
      } else if (
        e instanceof ApiError &&
        (e.code === 'DELIVERY_ALREADY_ASSIGNED' ||
          e.code === 'DELIVERY_NOT_REASSIGNABLE' ||
          e.code === 'DELIVERY_INVALID_TRANSITION')
      ) {
        open = false;
        toast.error(deliveryWriteMessage(e));
        onDone();
      } else {
        failure = deliveryWriteMessage(e);
      }
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title
        >{item
          ? mode === 'assign'
            ? m.dlv_assign_title({ call: callNumber(item.order) })
            : m.dlv_reassign_title({ call: callNumber(item.order) })
          : ''}</Dialog.Title
      >
      <Dialog.Description>
        {mode === 'assign' ? m.dlv_assign_desc() : m.dlv_reassign_desc()}
      </Dialog.Description>
    </Dialog.Header>

    {#if failure}<Alert tone="destructive" role="alert">{failure}</Alert>{/if}

    {#if loading && !drivers}
      <div class="flex flex-col gap-2" aria-busy="true">
        <span class="sr-only">{m.dlv_drivers_loading()}</span>
        {#each [0, 1, 2] as i (i)}<Skeleton class="h-16 w-full rounded-xl" />{/each}
      </div>
    {:else if loadError && !drivers}
      <ErrorState title={m.dlv_drivers_load_failed()} message={loadError} onRetry={load} level={3} />
    {:else if drivers && drivers.length === 0}
      <EmptyState
        icon="delivery"
        level={3}
        title={m.dlv_no_free_drivers()}
        description={m.dlv_no_free_drivers_body()}
      >
        {#snippet actions()}
          <Button variant="outline" href="{w.page.tenant}/delivery/drivers" onclick={() => (open = false)}
            >{m.dlv_open_drivers()}</Button
          >
        {/snippet}
      </EmptyState>
    {:else if drivers}
      <RadioGroup
        variant="card"
        {options}
        bind:value={chosen}
        aria-label={m.dlv_choose_driver()}
        disabled={busy}
      />
      {#if mode === 'reassign'}
        <Field.Root>
          <Field.Label>{m.dlv_reassign_reason()}</Field.Label>
          <Input bind:value={reason} maxlength={DELIVERY_LIMITS.reasonMax} disabled={busy} />
          <Field.Description>{m.dlv_reassign_reason_hint()}</Field.Description>
        </Field.Root>
      {/if}
    {/if}

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)} disabled={busy}>{m.common_cancel()}</Button>
      <Button onclick={confirm} loading={busy} disabled={!chosen || busy}
        >{mode === 'assign' ? m.dlv_action_assign() : m.dlv_action_reassign()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
