<script lang="ts">
  import {
    ApiError,
    alterationKeys,
    cancelAlteration,
    collectAlteration,
    fetchAlteration,
    formatMoney,
    moveAlteration,
    toPresentedError,
    updateAlteration,
    type AlterationTicket,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    ErrorState,
    Field,
    Icon,
    Input,
    Select,
    Sheet,
    Skeleton,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { ALTERATION_LIMITS } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { offlineState } from '$lib/offline/status.svelte';
  import { printElement } from '$lib/pos/print';
  import { failureMessage } from '$lib/print/till';
  import type { AlterationsAccess } from './access';
  import AlterationSlip from './AlterationSlip.svelte';
  import {
    alterationStatusLabel,
    alterationStatusTone,
    businessDatePlus,
    dueChip,
    dueDateLabel,
    nextMove,
    notifyResultLabel,
    workLabel,
  } from './format';
  import { printSlipOnDevice } from './print';

  /**
   * One alteration ticket (RX-49): what it is, whose it is (name and the
   * phone's last four), the measurements and notes, the tailor, the date,
   * the charge and the ready message; the moves (start, ready, back), hand
   * back (refused while the charge is unpaid: take the payment on its bill),
   * cancel (MANAGER+), the tailor/date/notes edit and the slip. Online only.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    businessName: string;
    timezone: string;
    tenant: string;
    ticketId: string | null;
    access: AlterationsAccess;
    tailors?: readonly { userId: string; name: string }[];
  }
  let {
    open = $bindable(false),
    client,
    businessId,
    businessName,
    timezone,
    tenant,
    ticketId,
    access,
    tailors = [],
  }: Props = $props();

  const queryClient = useQueryClient();
  const q = createQuery(() => ({
    queryKey: alterationKeys.ticket(businessId, ticketId ?? ''),
    queryFn: () => fetchAlteration(client, businessId, ticketId!),
    enabled: open && !!ticketId,
  }));
  const t = $derived(q.data ?? null);

  let busy = $state<string | null>(null);
  let error = $state<string | null>(null);
  let balanceDue = $state<{ orderId: string; amount: string } | null>(null);
  /** The charge was cancelled or refunded: only a manager may hand it back. */
  let chargeVoid = $state(false);
  let editTouched = $state(false);
  let cancelOpen = $state(false);
  let reason = $state('');
  let editing = $state(false);
  let editTailor = $state('');
  let editTailorName = $state('');
  let editDue = $state('');
  let editNotes = $state('');
  let slipRef = $state<HTMLElement | null>(null);

  $effect(() => {
    if (open) {
      error = null;
      balanceDue = null;
      chargeVoid = false;
      editing = false;
    }
  });

  function done(ticket: AlterationTicket) {
    queryClient.setQueryData(alterationKeys.ticket(businessId, ticket.id), ticket);
    void queryClient.invalidateQueries({ queryKey: alterationKeys.all(businessId) });
  }

  async function run(
    key: string,
    fn: () => Promise<AlterationTicket>,
    ok: (t: AlterationTicket) => string,
  ) {
    if (offlineState.active) {
      error = m.orders_alt_offline();
      return;
    }
    busy = key;
    error = null;
    balanceDue = null;
    chargeVoid = false;
    try {
      const ticket = await fn();
      done(ticket);
      toast.success(ok(ticket));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'ALTERATION_CHARGE_VOID') {
        chargeVoid = true;
      } else if (e instanceof ApiError && e.code === 'ALTERATION_BALANCE_DUE' && t?.charge) {
        balanceDue = {
          orderId: t.charge.orderId,
          amount: formatMoney(t.charge.balanceDue, t.charge.currency),
        };
      } else {
        error = toPresentedError(e).message;
      }
    } finally {
      busy = null;
    }
  }

  const move = (to: 'received' | 'in_progress' | 'ready') =>
    run(
      `move-${to}`,
      () => moveAlteration(client, businessId, t!.id, to),
      (x) => m.orders_alt_moved({ number: x.number, status: alterationStatusLabel(x.status) }),
    );
  const collect = (waiveCharge = false) =>
    run(
      waiveCharge ? 'waive' : 'collect',
      () => collectAlteration(client, businessId, t!.id, { waiveCharge }),
      (x) => m.orders_alt_collected({ number: x.number }),
    );
  async function confirmCancel() {
    let leftOpen = false;
    await run(
      'cancel',
      async () => {
        const res = await cancelAlteration(client, businessId, t!.id, reason.trim());
        leftOpen = res.chargeBillLeftOpen;
        return res.ticket;
      },
      (x) => m.orders_alt_cancelled({ number: x.number }),
    );
    if (leftOpen) toast.warning(m.orders_alt_bill_left_open());
    cancelOpen = false;
  }

  function startEdit() {
    if (!t) return;
    editTailor = t.tailor ? (t.tailor.external ? 'external' : (t.tailor.userId ?? '')) : '';
    editTailorName = t.tailor?.external ? t.tailor.name : '';
    editDue = t.dueDate;
    editNotes = t.notes ?? '';
    editTouched = false;
    editing = true;
  }
  const editMin = $derived(businessDatePlus(timezone, 0));
  const editInvalid = $derived(
    !editDue ||
      (editDue < editMin && editDue !== t?.dueDate) ||
      (editTailor === 'external' && !editTailorName.trim()),
  );
  async function saveEdit(event: SubmitEvent) {
    event.preventDefault();
    editTouched = true;
    if (editInvalid) return;
    await run(
      'edit',
      () =>
        updateAlteration(client, businessId, t!.id, {
          tailorUserId: editTailor && editTailor !== 'external' ? editTailor : '',
          tailorName: editTailor === 'external' ? editTailorName.trim() : '',
          dueDate: editDue,
          notes: editNotes,
        }),
      () => m.orders_alt_saved(),
    );
    if (!error) editing = false;
  }

  const tailorOptions = $derived([
    { value: '', label: m.orders_alt_tailor_none() },
    ...tailors.map((x) => ({ value: x.userId, label: x.name || x.userId })),
    { value: 'external', label: m.orders_alt_tailor_external() },
  ]);
  const open_ = $derived(!!t && ['received', 'in_progress', 'ready'].includes(t.status));
  const next = $derived(t ? nextMove(t.status) : null);

  async function printSlip() {
    if (!t) return;
    try {
      if (await printSlipOnDevice(t, businessName, timezone)) {
        toast.success(m.orders_alt_slip_printing());
        return;
      }
    } catch (e) {
      toast.error(m.orders_alt_print(), { description: failureMessage(e) });
      return;
    }
    printElement(slipRef);
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="w-[min(28rem,100%-1rem)]" data-alteration-sheet>
    <Sheet.Header class="pr-12">
      <Sheet.Title
        >{t ? m.orders_alt_detail_title({ number: t.number }) : m.orders_alt_title()}</Sheet.Title
      >
      {#if t}
        <Sheet.Description>{t.itemName}</Sheet.Description>
      {/if}
    </Sheet.Header>
    {#if q.isError}
      <ErrorState
        level={3}
        title={m.orders_alt_ticket_failed()}
        message={toPresentedError(q.error).message}
        onRetry={() => q.refetch()}
        class="items-start text-left"
      />
    {:else if !t}
      <div class="flex flex-col gap-3" aria-busy="true">
        <Skeleton class="h-5 w-32" /><Skeleton class="h-4 w-56" /><Skeleton class="h-24 w-full" />
      </div>
    {:else}
      <div class="flex flex-col gap-6 overflow-y-auto pb-6">
        <div class="flex flex-wrap items-center gap-2">
          <Badge tone={alterationStatusTone(t.status)} data-alteration-status={t.status}
            >{alterationStatusLabel(t.status)}</Badge
          >
          {#if t.dueBucket}
            {@const chip = dueChip(t)}
            <Badge tone={chip.tone}>{chip.label}</Badge>
          {/if}
        </div>

        <dl class="grid grid-cols-[8rem_1fr] gap-x-4 gap-y-2 text-sm">
          <dt class="text-muted-foreground">{m.orders_alt_field_work()}</dt>
          <dd>{t.work.map(workLabel).join(', ')}{t.description ? ` · ${t.description}` : ''}</dd>
          <dt class="text-muted-foreground">{m.orders_alt_field_due()}</dt>
          <dd>{dueDateLabel(t.dueDate)}</dd>
          <dt class="text-muted-foreground">{m.orders_alt_detail_customer()}</dt>
          <dd>
            {#if t.customer}
              <span class="flex flex-wrap gap-x-2">
                <span>{t.customer.name}</span>
                {#if t.customer.phoneLast4}<span class="text-muted-foreground tabular-nums"
                    >{m.orders_alt_customer_last4({ last4: t.customer.phoneLast4 })}</span
                  >{/if}
              </span>
            {:else}<span class="text-muted-foreground">{m.orders_alt_no_customer()}</span>{/if}
          </dd>
          <dt class="text-muted-foreground">{m.orders_alt_field_tailor()}</dt>
          <dd>{t.tailor?.name ?? m.orders_alt_tailor_none()}</dd>
          <dt class="text-muted-foreground">{m.orders_alt_detail_bill()}</dt>
          <dd>
            <Button
              variant="link"
              class="h-auto p-0 tabular-nums"
              href={`${tenant}/orders/${t.orderId}`}>{t.invoiceNumber ?? t.orderNumber}</Button
            >
          </dd>
          {#if t.charge}
            <dt class="text-muted-foreground">{m.orders_alt_field_charge()}</dt>
            <dd class="flex flex-wrap items-center gap-2">
              <span>{t.charge.itemName}</span>
              {#if t.charge.state === 'paid'}
                <Badge tone="success">{m.orders_alt_charge_paid()}</Badge>
              {:else if t.charge.state === 'void'}
                <Badge tone="destructive">{m.orders_alt_charge_void()}</Badge>
              {:else}
                <Badge tone="warning"
                  >{m.orders_alt_charge_due({
                    amount: formatMoney(t.charge.balanceDue, t.charge.currency),
                  })}</Badge
                >
              {/if}
            </dd>
          {/if}
          {#if notifyResultLabel(t)}
            <dt class="text-muted-foreground">{m.orders_alt_detail_notify()}</dt>
            <dd>{notifyResultLabel(t)}</dd>
          {/if}
        </dl>

        <section class="flex flex-col gap-2 border-t pt-4" aria-labelledby="alt-measure-h">
          <h3 id="alt-measure-h" class="text-sm font-semibold text-foreground">
            {m.orders_alt_field_measurements()}
          </h3>
          {#if t.measurements.length === 0}
            <p class="text-sm text-muted-foreground">{m.orders_alt_measurements_none()}</p>
          {:else}
            <dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
              {#each t.measurements as row (row.label)}
                <dt class="text-muted-foreground">{row.label}</dt>
                <dd class="tabular-nums">{row.value}</dd>
              {/each}
            </dl>
          {/if}
          {#if t.notes && !editing}
            <p class="mt-2 text-sm whitespace-pre-line">{t.notes}</p>
          {/if}
        </section>

        {#if editing}
          <form class="flex flex-col gap-4 border-t pt-4" onsubmit={saveEdit}>
            <Field.Root>
              <Field.Label>{m.orders_alt_field_tailor()}</Field.Label>
              <Select bind:value={editTailor} options={tailorOptions} class="h-12" />
            </Field.Root>
            {#if editTailor === 'external'}
              {@const nameInvalid = editTouched && !editTailorName.trim()}
              <Field.Root required invalid={nameInvalid}>
                <Field.Label>{m.orders_alt_field_tailor_name()}</Field.Label>
                <Input
                  bind:value={editTailorName}
                  maxlength={ALTERATION_LIMITS.tailorNameMax}
                  class="h-12"
                />
                {#if nameInvalid}<Field.Error>{m.orders_alt_err_tailor_name()}</Field.Error>{/if}
              </Field.Root>
            {/if}
            <Field.Root
              required
              invalid={editTouched && editInvalid && !!editDue && editDue < editMin}
            >
              <Field.Label>{m.orders_alt_field_due()}</Field.Label>
              <Input type="date" bind:value={editDue} min={editMin} class="h-12" />
              {#if editTouched && !!editDue && editDue < editMin && editDue !== t.dueDate}<Field.Error
                  >{m.orders_alt_err_due()}</Field.Error
                >{/if}
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.orders_alt_field_notes()}</Field.Label>
              <Textarea bind:value={editNotes} rows={3} maxlength={ALTERATION_LIMITS.notesMax} />
            </Field.Root>
            <div class="flex gap-2">
              <Button type="submit" loading={busy === 'edit'}>{m.orders_alt_edit_save()}</Button>
              <Button variant="ghost" onclick={() => (editing = false)}>{m.common_cancel()}</Button>
            </div>
          </form>
        {/if}

        {#if balanceDue}
          {@const due = balanceDue}
          <Alert tone="warning" role="alert" title={m.orders_alt_balance_due_title()}>
            {m.orders_alt_balance_due_body({
              amount: due.amount,
              number: t.charge?.orderNumber ?? '',
            })}
            {#snippet actions()}
              <Button variant="outline" size="sm" href={`${tenant}/orders/${due.orderId}`}
                >{m.orders_alt_take_payment()}</Button
              >
            {/snippet}
          </Alert>
        {/if}
        {#if chargeVoid}
          <Alert tone="warning" role="alert" title={m.orders_alt_charge_void_title()}>
            {m.orders_alt_charge_void_body()}
            {#snippet actions()}
              {#if access.cancel}
                <Button
                  variant="outline"
                  size="sm"
                  loading={busy === 'waive'}
                  onclick={() => collect(true)}>{m.orders_alt_waive()}</Button
                >
              {/if}
            {/snippet}
          </Alert>
        {/if}
        {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}

        <div class="flex flex-col gap-2 border-t pt-4">
          {#if open_ && access.move && next}
            <Button
              size="touch"
              loading={busy === `move-${next.to}`}
              onclick={() => move(next.to)}
              data-alteration-next>{next.label}</Button
            >
          {/if}
          {#if t.status === 'ready' && access.collect}
            <Button
              size="touch"
              loading={busy === 'collect'}
              onclick={() => collect()}
              data-alteration-collect>{m.orders_alt_collect()}</Button
            >
          {/if}
          <div class="flex flex-wrap gap-2">
            {#if t.status === 'ready' && access.move}
              <Button variant="outline" onclick={() => move('in_progress')}
                >{m.orders_alt_move_back()}</Button
              >
            {:else if t.status === 'in_progress' && access.move}
              <Button variant="outline" onclick={() => move('received')}
                >{m.orders_alt_move_received()}</Button
              >
            {/if}
            {#if open_ && access.update && !editing}
              <Button variant="outline" onclick={startEdit}
                ><Icon name="edit" size={16} />{m.common_edit()}</Button
              >
            {/if}
            <Button variant="outline" onclick={printSlip} data-alteration-print
              ><Icon name="printer" size={16} />{m.orders_alt_print()}</Button
            >
            {#if open_ && access.cancel}
              <Button
                variant="destructive-ghost"
                onclick={() => ((reason = ''), (cancelOpen = true))}>{m.orders_alt_cancel()}</Button
              >
            {/if}
          </div>
        </div>
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>

{#if t}
  <ConfirmDialog
    bind:open={cancelOpen}
    title={m.orders_alt_cancel_title({ number: t.number })}
    description={m.orders_alt_cancel_desc()}
    confirmLabel={m.orders_alt_cancel()}
    tone="destructive"
    confirmDisabled={!reason.trim()}
    busy={busy === 'cancel'}
    onConfirm={confirmCancel}
  >
    <Field.Root required>
      <Field.Label>{m.orders_alt_cancel_reason()}</Field.Label>
      <Input bind:value={reason} maxlength={300} class="h-11" />
    </Field.Root>
  </ConfirmDialog>
  <div
    aria-hidden="true"
    class="pointer-events-none fixed top-0 left-[-200vw] w-[72mm] bg-background p-2"
  >
    <AlterationSlip ticket={t} {businessName} bind:ref={slipRef} />
  </div>
{/if}
