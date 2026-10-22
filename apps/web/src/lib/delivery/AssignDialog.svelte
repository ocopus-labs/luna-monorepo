<script lang="ts">
  import {
    ApiError,
    assignDelivery,
    callNumber,
    fetchDeliveryDrivers,
    formatMoney,
    phoneLastFour,
    reassignDelivery,
    retryDelivery,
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
    /** `retry` (QA-5): send a failed delivery again. */
    mode: 'assign' | 'reassign' | 'retry';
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
  /** QA-5: the guest chose to pay online and hasn't; the amount due when asking to switch to COD. */
  let convertDue = $state<string | null>(null);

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
      convertDue = null;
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

  async function confirm(convertToCod = false) {
    if (!item || !chosen) return;
    busy = true;
    failure = null;
    const driver = drivers?.find((d) => d.id === chosen);
    try {
      if (mode === 'assign') {
        await assignDelivery(w.client, w.page.businessId, item.orderId, chosen, { convertToCod });
      } else if (mode === 'retry') {
        await retryDelivery(w.client, w.page.businessId, item.id, chosen);
      } else await reassignDelivery(w.client, w.page.businessId, item.id, chosen, reason);
      open = false;
      const call = callNumber(item.order);
      toast.success(
        mode === 'assign'
          ? m.dlv_assigned_toast({ name: driver?.name ?? '', call })
          : mode === 'retry'
            ? m.dlv_retry_toast({ name: driver?.name ?? '', call })
            : m.dlv_reassigned_toast({ name: driver?.name ?? '', call }),
      );
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'DELIVERY_AWAITING_ONLINE_PAYMENT' && mode === 'assign') {
        // An explicit choice, never automatic: ask before switching to COD.
        const due = (e.details as { balanceDue?: unknown } | undefined)?.balanceDue;
        convertDue = formatMoney(typeof due === 'string' ? due : item.order.balanceDue, w.page.currency);
      } else if (e instanceof ApiError && e.code === 'DRIVER_BUSY') {
        failure = m.dlv_err_driver_busy();
        await load();
      } else if (
        e instanceof ApiError &&
        (e.code === 'DELIVERY_ALREADY_ASSIGNED' ||
          e.code === 'DELIVERY_NOT_REASSIGNABLE' ||
          e.code === 'DELIVERY_NOT_FAILED' ||
          e.code === 'DELIVERY_ORDER_NOT_ACCEPTED' ||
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
          ? convertDue
            ? m.dlv_convert_cod_title()
            : mode === 'assign'
              ? m.dlv_assign_title({ call: callNumber(item.order) })
              : mode === 'retry'
                ? m.dlv_retry_title({ call: callNumber(item.order) })
                : m.dlv_reassign_title({ call: callNumber(item.order) })
          : ''}</Dialog.Title
      >
      <Dialog.Description>
        {convertDue
          ? m.dlv_convert_cod_body({ amount: convertDue })
          : mode === 'assign'
            ? m.dlv_assign_desc()
            : mode === 'retry'
              ? m.dlv_retry_desc()
              : m.dlv_reassign_desc()}
      </Dialog.Description>
    </Dialog.Header>

    {#if failure}<Alert tone="destructive" role="alert">{failure}</Alert>{/if}
    {#if convertDue}
      <div data-testid="delivery-convert-cod">
        <Alert tone="warning" role="none">{m.dlv_awaiting_online_payment_body()}</Alert>
      </div>
    {/if}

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
    {:else if drivers && !convertDue}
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
      {#if convertDue}
        <Button onclick={() => confirm(true)} loading={busy} disabled={!chosen || busy}
          >{m.dlv_convert_cod_confirm()}</Button
        >
      {:else}
        <Button onclick={() => confirm()} loading={busy} disabled={!chosen || busy}
          >{mode === 'assign'
            ? m.dlv_action_assign()
            : mode === 'retry'
              ? m.dlv_action_send_again()
              : m.dlv_action_reassign()}</Button
        >
      {/if}
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
